import 'dotenv/config';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import express, { type Request, type Response, type NextFunction } from 'express';
import cors from 'cors';
import helmet from 'helmet';
import rateLimit from 'express-rate-limit';
import multer from 'multer';
import QRCode from 'qrcode';
import { and, desc, eq, gte, inArray, sql } from 'drizzle-orm';
import { db } from './src/db/index.ts';
import {
  auditLogs,
  bookings,
  bookingSeats,
  halls,
  movies,
  notifications,
  payments,
  reviews,
  seats,
  showtimes,
  tickets,
  users,
} from './src/db/schema.ts';
import { seedDatabase } from './src/db/seedData.ts';
import {
  changePasswordSchema,
  checkoutSchema,
  checkIntervalsOverlap,
  demoLoginSchema,
  formatMoney,
  hallInputSchema,
  holdSeatsSchema,
  loginSchema,
  movieInputSchema,
  profileUpdateSchema,
  registerSchema,
  reviewSchema,
  scanTicketSchema,
  sendNotificationSchema,
  showtimeInputSchema,
  userBlockSchema,
} from './src/shared/schemas.ts';
import {
  isDemoModeEnabled,
  requireAdmin,
  requireAuth,
  type AuthRequest,
} from './src/server/auth.ts';
import {
  generateReceiptPdfBuffer,
  getStripeTestClient,
  hashPassword,
  signDemoToken,
  signUserToken,
  verifyCronSecret,
  verifyPassword,
  verifyStripeWebhookSignature,
} from './src/server/crypto.ts';
import {
  AppError,
  confirmBookingPayment,
  escapeCsvCell,
  holdSeatsTransaction,
  processStripeWebhookEvent,
  runMaintenanceSweep,
  scanAndUseTicket,
  writeAuditLog,
} from './src/server/services.ts';

const PORT = Number(process.env['PORT'] ?? 3000);
const CURRENCY = (process.env['CURRENCY'] ?? 'USD').toUpperCase();
const UPLOADS_DIR = path.resolve(process.cwd(), 'uploads');
fs.mkdirSync(UPLOADS_DIR, { recursive: true });

const app = express();
app.set('trust proxy', 1);

// Security headers (CSP tailored for Google Fonts, YouTube nocookie embeds, and iframe preview)
app.use(
  helmet({
    frameguard: false, // Allows preview inside AI Studio iframe; restrict via frame-ancestors in prod
    crossOriginEmbedderPolicy: false,
    contentSecurityPolicy: {
      directives: {
        defaultSrc: ["'self'"],
        scriptSrc: ["'self'", "'unsafe-inline'", "'unsafe-eval'", 'https://apis.google.com'],
        styleSrc: ["'self'", "'unsafe-inline'", 'https://fonts.googleapis.com'],
        fontSrc: ["'self'", 'https://fonts.gstatic.com', 'data:'],
        imgSrc: ["'self'", 'data:', 'blob:', 'https:'],
        frameSrc: [
          "'self'",
          'https://www.youtube-nocookie.com',
          'https://www.youtube.com',
          'https://checkout.stripe.com',
          'https://*.firebaseapp.com',
          'https://accounts.google.com',
        ],
        connectSrc: [
          "'self'",
          'https://identitytoolkit.googleapis.com',
          'https://securetoken.googleapis.com',
          'https://www.googleapis.com',
          'https://api.stripe.com',
        ],
      },
    },
  }),
);

// Strict CORS locked to configured frontend origin (no wildcard on authenticated endpoints)
const configuredOrigins = new Set(
  [
    process.env['APP_URL']?.trim(),
    'http://localhost:3000',
    'http://127.0.0.1:3000',
  ].filter(Boolean) as string[],
);

app.use(
  cors({
    origin(origin, callback) {
      if (!origin) return callback(null, true); // same-origin / server-to-server
      if (configuredOrigins.has(origin)) return callback(null, true);
      return callback(null, false);
    },
    credentials: true,
    methods: ['GET', 'POST', 'PATCH', 'PUT', 'DELETE', 'OPTIONS'],
    allowedHeaders: ['Content-Type', 'Authorization', 'X-Cron-Secret'],
  }),
);

// Rate limiters protecting sensitive endpoints
const authLimiter = rateLimit({
  windowMs: 15 * 60_000,
  max: 40,
  standardHeaders: true,
  legacyHeaders: false,
  message: { error: 'Too many sign-in attempts. Please wait a few minutes.' },
});

const bookingLimiter = rateLimit({
  windowMs: 60_000,
  max: 25,
  standardHeaders: true,
  legacyHeaders: false,
  message: { error: 'Too many booking requests. Please slow down.' },
});

const uploadLimiter = rateLimit({
  windowMs: 15 * 60_000,
  max: 20,
  standardHeaders: true,
  legacyHeaders: false,
  message: { error: 'Upload rate limit exceeded. Try again later.' },
});

const scanLimiter = rateLimit({
  windowMs: 60_000,
  max: 60,
  standardHeaders: true,
  legacyHeaders: false,
  message: { error: 'Too many scan requests.' },
});

// Stripe webhook MUST receive raw Buffer BEFORE express.json()
app.post(
  '/api/webhooks/stripe',
  express.raw({ type: 'application/json' }),
  async (req: Request, res: Response) => {
    const signature = req.headers['stripe-signature'];
    const webhookSecret = process.env['STRIPE_WEBHOOK_SECRET']?.trim();
    if (!webhookSecret) {
      res.status(503).json({ error: 'Stripe webhook secret is not configured.' });
      return;
    }
    if (typeof signature !== 'string') {
      res.status(400).json({ error: 'Missing stripe-signature header.' });
      return;
    }

    try {
      const event = verifyStripeWebhookSignature(req.body as Buffer, signature, webhookSecret);
      const outcome = await processStripeWebhookEvent(event);
      res.json({ received: true, ...outcome });
    } catch (err) {
      console.error('Stripe webhook verification failed:', err);
      res.status(400).json({ error: 'Webhook signature verification failed.' });
    }
  },
);

app.use(express.json({ limit: '1mb' }));

// Safe static serving for uploaded poster/avatar assets
app.use(
  '/uploads',
  (_req, res, next) => {
    res.setHeader('X-Content-Type-Options', 'nosniff');
    next();
  },
  express.static(UPLOADS_DIR),
);

const ALLOWED_IMAGE_EXT: Record<string, string> = {
  'image/jpeg': '.jpg',
  'image/png': '.png',
  'image/webp': '.webp',
};

const upload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: 2 * 1024 * 1024 },
  fileFilter: (_req, file, cb) => {
    if (!ALLOWED_IMAGE_EXT[file.mimetype]) {
      cb(new AppError('Only JPEG, PNG, or WEBP images up to 2 MB are allowed.', 400));
      return;
    }
    cb(null, true);
  },
});

function hasValidImageMagicBytes(buf: Buffer, mime: string): boolean {
  if (buf.length < 12) return false;
  if (mime === 'image/jpeg') return buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff;
  if (mime === 'image/png') {
    return buf[0] === 0x89 && buf[1] === 0x50 && buf[2] === 0x4e && buf[3] === 0x47;
  }
  if (mime === 'image/webp') {
    return (
      buf.subarray(0, 4).toString('ascii') === 'RIFF' &&
      buf.subarray(8, 12).toString('ascii') === 'WEBP'
    );
  }
  return false;
}

function handleError(res: Response, err: unknown, fallback = 'Internal server error') {
  if (err instanceof AppError) {
    res.status(err.status).json({ error: err.message });
    return;
  }
  console.error(fallback, err);
  res.status(500).json({ error: fallback });
}

// =========================================================================
// Public Health & Config
// =========================================================================
app.get('/api/health', (_req, res) => {
  res.json({
    ok: true,
    currency: CURRENCY,
    demoMode: isDemoModeEnabled(),
    stripeConfigured: Boolean(process.env['STRIPE_SECRET_KEY']?.startsWith('sk_test_')),
  });
});

// =========================================================================
// Demo Auth Endpoints (Recruiter One-Click Login, gated by DEMO_MODE)
// =========================================================================
app.post('/api/auth/demo', authLimiter, async (req, res) => {
  if (!isDemoModeEnabled()) {
    res.status(403).json({ error: 'Demo login is disabled in this environment.' });
    return;
  }

  const parsed = demoLoginSchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: parsed.error.issues[0]?.message ?? 'Invalid role' });
    return;
  }

  const isAdmin = parsed.data.role === 'ADMIN';
  const uid = isAdmin ? 'demo-admin-lumiere' : 'demo-customer-lumiere';
  const email = isAdmin ? 'admin@lumiere.demo' : 'claire.martin@lumiere.demo';
  const name = isAdmin ? 'Nora Vance (Demo Admin)' : 'Claire Martin';

  try {
    const [user] = await db
      .insert(users)
      .values({ uid, email, name, role: parsed.data.role, isDemoAccount: true })
      .onConflictDoUpdate({
        target: users.uid,
        set: { role: parsed.data.role, isDemoAccount: true },
      })
      .returning();

    const token = signDemoToken({ uid, email, role: parsed.data.role, name: user?.name ?? name });
    res.json({
      token,
      user: {
        id: user!.id,
        uid: user!.uid,
        email: user!.email,
        name: user!.name,
        phone: user!.phone,
        avatarUrl: user!.avatarUrl,
        role: user!.role,
        isDemoAccount: true,
      },
    });
  } catch (err) {
    handleError(res, err, 'Failed to start demo session');
  }
});

// =========================================================================
// Email + Password Personal Accounts (Isolated User Spaces)
// =========================================================================
app.post('/api/auth/register', authLimiter, async (req, res) => {
  const parsed = registerSchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: parsed.error.issues[0]?.message ?? 'Invalid registration data' });
    return;
  }

  try {
    const emailNormalized = parsed.data.email.trim().toLowerCase();
    const existing = await db
      .select({ id: users.id })
      .from(users)
      .where(sql`lower(${users.email}) = ${emailNormalized}`)
      .limit(1);

    if (existing.length > 0) {
      res.status(409).json({ error: 'An account with this email already exists.' });
      return;
    }

    const passwordHash = await hashPassword(parsed.data.password);
    const uid = `usr_${crypto.randomUUID()}`;
    const [created] = await db
      .insert(users)
      .values({
        uid,
        email: emailNormalized,
        name: parsed.data.name,
        phone: parsed.data.phone ?? '',
        role: 'USER',
        passwordHash,
        isDemoAccount: false,
      })
      .returning();

    const token = signUserToken({
      uid: created!.uid,
      email: created!.email,
      role: 'USER',
      name: created!.name,
    });

    await db.insert(notifications).values({
      userId: created!.id,
      type: 'ANNOUNCEMENT',
      title: 'Welcome to Lumière Cinema',
      message: 'Your personal ticket space is ready. Bookings, photos, and PDF receipts stay private to your account.',
    });

    res.status(201).json({
      token,
      user: {
        id: created!.id,
        uid: created!.uid,
        email: created!.email,
        name: created!.name,
        phone: created!.phone,
        avatarUrl: created!.avatarUrl,
        role: 'USER',
        isDemoAccount: false,
      },
    });
  } catch (err) {
    handleError(res, err, 'Failed to create account');
  }
});

app.post('/api/auth/login', authLimiter, async (req, res) => {
  const parsed = loginSchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: parsed.error.issues[0]?.message ?? 'Invalid login data' });
    return;
  }

  try {
    const emailNormalized = parsed.data.email.trim().toLowerCase();
    const rows = await db
      .select()
      .from(users)
      .where(sql`lower(${users.email}) = ${emailNormalized}`)
      .limit(1);

    const user = rows[0];
    if (!user || !user.passwordHash) {
      res.status(401).json({ error: 'Invalid email or password.' });
      return;
    }

    if (user.lockedUntil && new Date(user.lockedUntil).getTime() > Date.now()) {
      res.status(429).json({
        error: 'Account temporarily locked after repeated failed attempts. Try again in 15 minutes.',
      });
      return;
    }

    const ok = await verifyPassword(parsed.data.password, user.passwordHash);
    if (!ok) {
      const nextAttempts = (user.failedLoginAttempts ?? 0) + 1;
      const shouldLock = nextAttempts >= 5;
      await db
        .update(users)
        .set({
          failedLoginAttempts: shouldLock ? 0 : nextAttempts,
          lockedUntil: shouldLock ? new Date(Date.now() + 15 * 60_000) : null,
        })
        .where(eq(users.id, user.id));
      res.status(shouldLock ? 429 : 401).json({
        error: shouldLock
          ? 'Too many failed attempts. Account locked for 15 minutes.'
          : 'Invalid email or password.',
      });
      return;
    }

    if (user.isBlocked) {
      res.status(403).json({ error: 'Account is blocked. Please contact the cinema.' });
      return;
    }

    await db
      .update(users)
      .set({ failedLoginAttempts: 0, lockedUntil: null })
      .where(eq(users.id, user.id));

    const role = user.role === 'ADMIN' ? 'ADMIN' : 'USER';
    const token = signUserToken({
      uid: user.uid,
      email: user.email,
      role,
      name: user.name,
    });

    res.json({
      token,
      user: {
        id: user.id,
        uid: user.uid,
        email: user.email,
        name: user.name,
        phone: user.phone,
        avatarUrl: user.avatarUrl,
        role,
        isDemoAccount: user.isDemoAccount,
      },
    });
  } catch (err) {
    handleError(res, err, 'Login failed');
  }
});

app.get('/api/auth/me', requireAuth, async (req: AuthRequest, res) => {
  res.json({ user: req.authUser });
});

app.post('/api/profile/password', requireAuth, authLimiter, async (req: AuthRequest, res) => {
  const parsed = changePasswordSchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: parsed.error.issues[0]?.message ?? 'Invalid password input' });
    return;
  }
  try {
    const [row] = await db.select().from(users).where(eq(users.id, req.authUser!.id)).limit(1);
    if (!row || !row.passwordHash) {
      res.status(400).json({
        error: 'Password changes apply only to email/password accounts.',
      });
      return;
    }
    const ok = await verifyPassword(parsed.data.currentPassword, row.passwordHash);
    if (!ok) {
      res.status(401).json({ error: 'Current password is incorrect.' });
      return;
    }
    const newHash = await hashPassword(parsed.data.newPassword);
    await db.update(users).set({ passwordHash: newHash }).where(eq(users.id, row.id));
    res.json({ ok: true });
  } catch (err) {
    handleError(res, err, 'Failed to change password');
  }
});

app.patch('/api/profile', requireAuth, async (req: AuthRequest, res) => {
  const parsed = profileUpdateSchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: parsed.error.issues[0]?.message ?? 'Invalid profile' });
    return;
  }
  try {
    const [updated] = await db
      .update(users)
      .set({ name: parsed.data.name, phone: parsed.data.phone ?? '' })
      .where(eq(users.id, req.authUser!.id))
      .returning();
    res.json({
      user: {
        id: updated!.id,
        uid: updated!.uid,
        email: updated!.email,
        name: updated!.name,
        phone: updated!.phone,
        avatarUrl: updated!.avatarUrl,
        role: updated!.role,
        isDemoAccount: updated!.isDemoAccount,
      },
    });
  } catch (err) {
    handleError(res, err, 'Failed to update profile');
  }
});

app.delete('/api/profile/avatar', requireAuth, async (req: AuthRequest, res) => {
  try {
    await db.update(users).set({ avatarUrl: '' }).where(eq(users.id, req.authUser!.id));
    res.json({ ok: true });
  } catch (err) {
    handleError(res, err, 'Failed to remove photo');
  }
});

// Validated image upload (poster, avatar, or optional ticket photo)
app.post(
  '/api/uploads/image',
  requireAuth,
  uploadLimiter,
  upload.single('file'),
  async (req: AuthRequest, res) => {
    try {
      const purpose = String(req.query['purpose'] ?? '');
      if (purpose === 'poster' && req.authUser!.role !== 'ADMIN') {
        res.status(403).json({ error: 'Admin access required to upload movie posters.' });
        return;
      }
      const file = req.file;
      if (!file) {
        res.status(400).json({ error: 'No image file provided' });
        return;
      }
      if (
        (purpose === 'avatar' || purpose === 'ticket_photo') &&
        file.mimetype !== 'image/jpeg' &&
        file.mimetype !== 'image/png'
      ) {
        res.status(400).json({
          error: 'Please upload a JPEG or PNG photo so it embeds cleanly in your PDF ticket.',
        });
        return;
      }
      const ext = ALLOWED_IMAGE_EXT[file.mimetype];
      if (!ext || !hasValidImageMagicBytes(file.buffer, file.mimetype)) {
        res.status(400).json({ error: 'Invalid or corrupted image file' });
        return;
      }
      const filename = `${crypto.randomUUID()}${ext}`;
      const targetPath = path.resolve(UPLOADS_DIR, filename);
      if (!targetPath.startsWith(UPLOADS_DIR + path.sep)) {
        res.status(400).json({ error: 'Invalid upload path' });
        return;
      }
      fs.writeFileSync(targetPath, file.buffer);
      const url = `/uploads/${filename}`;

      if (purpose === 'avatar' || purpose === 'ticket_photo') {
        await db.update(users).set({ avatarUrl: url }).where(eq(users.id, req.authUser!.id));
      }

      res.json({ url });
    } catch (err) {
      handleError(res, err, 'Upload failed');
    }
  },
);

// =========================================================================
// Public Catalog & Lazy-Expiry Seat Map
// =========================================================================
app.get('/api/movies', async (req, res) => {
  try {
    const allMovies = await db.select().from(movies).orderBy(desc(movies.isFeatured), movies.id);
    const now = new Date();
    const upcomingShowtimes = await db
      .select({
        id: showtimes.id,
        movieId: showtimes.movieId,
        hallId: showtimes.hallId,
        hallName: halls.name,
        startsAt: showtimes.startsAt,
        endsAt: showtimes.endsAt,
        priceCents: showtimes.priceCents,
        language: showtimes.language,
        format: showtimes.format,
      })
      .from(showtimes)
      .innerJoin(halls, eq(showtimes.hallId, halls.id))
      .where(gte(showtimes.startsAt, new Date(now.getTime() - 15 * 60_000)))
      .orderBy(showtimes.startsAt);

    const reviewAgg = await db
      .select({
        movieId: reviews.movieId,
        avgRating: sql<number>`round(avg(${reviews.rating})::numeric, 1)::float`,
        reviewCount: sql<number>`count(*)::int`,
      })
      .from(reviews)
      .groupBy(reviews.movieId);

    const ratingsByMovie = new Map(reviewAgg.map((r) => [r.movieId, r]));
    const showsByMovie = new Map<number, typeof upcomingShowtimes>();
    for (const st of upcomingShowtimes) {
      const list = showsByMovie.get(st.movieId) ?? [];
      list.push(st);
      showsByMovie.set(st.movieId, list);
    }

    const search = String(req.query['q'] ?? '').trim().toLowerCase();
    const genre = String(req.query['genre'] ?? '').trim();

    const data = allMovies
      .filter((m) => {
        if (genre && genre !== 'ALL' && m.genre !== genre) return false;
        if (
          search &&
          !m.title.toLowerCase().includes(search) &&
          !m.director.toLowerCase().includes(search)
        ) {
          return false;
        }
        return true;
      })
      .map((m) => ({
        ...m,
        avgRating: ratingsByMovie.get(m.id)?.avgRating ?? null,
        reviewCount: ratingsByMovie.get(m.id)?.reviewCount ?? 0,
        showtimes: showsByMovie.get(m.id) ?? [],
      }));

    res.json({ movies: data, currency: CURRENCY });
  } catch (err) {
    handleError(res, err, 'Failed to load movies');
  }
});

app.get('/api/movies/:id/reviews', async (req, res) => {
  const movieId = Number(req.params['id']);
  if (!Number.isInteger(movieId) || movieId <= 0) {
    res.status(400).json({ error: 'Invalid movie id' });
    return;
  }
  try {
    const list = await db
      .select({
        id: reviews.id,
        rating: reviews.rating,
        comment: reviews.comment,
        createdAt: reviews.createdAt,
        authorName: users.name,
      })
      .from(reviews)
      .innerJoin(users, eq(reviews.userId, users.id))
      .where(eq(reviews.movieId, movieId))
      .orderBy(desc(reviews.createdAt));
    res.json({ reviews: list });
  } catch (err) {
    handleError(res, err, 'Failed to load reviews');
  }
});

app.get('/api/showtimes/:id/seats', async (req, res) => {
  const showtimeId = Number(req.params['id']);
  if (!Number.isInteger(showtimeId) || showtimeId <= 0) {
    res.status(400).json({ error: 'Invalid showtime id' });
    return;
  }

  try {
    const [showMeta] = await db
      .select({
        id: showtimes.id,
        startsAt: showtimes.startsAt,
        endsAt: showtimes.endsAt,
        priceCents: showtimes.priceCents,
        language: showtimes.language,
        format: showtimes.format,
        hallId: halls.id,
        hallName: halls.name,
        rowsCount: halls.rowsCount,
        seatsPerRow: halls.seatsPerRow,
        movieId: movies.id,
        movieTitle: movies.title,
        posterUrl: movies.posterUrl,
        durationMinutes: movies.durationMinutes,
      })
      .from(showtimes)
      .innerJoin(halls, eq(showtimes.hallId, halls.id))
      .innerJoin(movies, eq(showtimes.movieId, movies.id))
      .where(eq(showtimes.id, showtimeId));

    if (!showMeta) {
      res.status(404).json({ error: 'Showtime not found' });
      return;
    }

    const allSeats = await db
      .select()
      .from(seats)
      .where(eq(seats.hallId, showMeta.hallId))
      .orderBy(seats.rowLabel, seats.seatNumber);

    // Lazy expiry evaluation at query time:
    // Any HELD seat whose hold_expires_at < NOW() is treated as AVAILABLE immediately!
    const now = Date.now();
    const occupied = await db
      .select({
        seatId: bookingSeats.seatId,
        status: bookingSeats.status,
        holdExpiresAt: bookingSeats.holdExpiresAt,
      })
      .from(bookingSeats)
      .where(eq(bookingSeats.showtimeId, showtimeId));

    const stateBySeat = new Map<number, 'TAKEN' | 'HELD'>();
    for (const row of occupied) {
      if (row.status === 'CONFIRMED') {
        stateBySeat.set(row.seatId, 'TAKEN');
      } else if (
        row.status === 'HELD' &&
        row.holdExpiresAt &&
        new Date(row.holdExpiresAt).getTime() > now
      ) {
        stateBySeat.set(row.seatId, 'HELD');
      }
    }

    res.json({
      showtime: showMeta,
      seats: allSeats.map((s) => ({
        id: s.id,
        rowLabel: s.rowLabel,
        seatNumber: s.seatNumber,
        label: `${s.rowLabel}${s.seatNumber}`,
        tier: s.tier,
        state: stateBySeat.get(s.id) ?? 'AVAILABLE',
      })),
    });
  } catch (err) {
    handleError(res, err, 'Failed to load seat map');
  }
});

// =========================================================================
// Customer Booking, Checkout, Tickets, PDF, Reviews, Notifications
// =========================================================================
app.post('/api/bookings/hold', requireAuth, bookingLimiter, async (req: AuthRequest, res) => {
  const parsed = holdSeatsSchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: parsed.error.issues[0]?.message ?? 'Invalid seat selection' });
    return;
  }

  try {
    const result = await holdSeatsTransaction({
      userId: req.authUser!.id,
      userName: req.authUser!.name,
      userEmail: req.authUser!.email,
      userPhone: req.authUser!.phone,
      showtimeId: parsed.data.showtimeId,
      seatIds: parsed.data.seatIds,
    });
    res.status(201).json(result);
  } catch (err) {
    handleError(res, err, 'Failed to lock seats');
  }
});

app.post('/api/bookings/checkout', requireAuth, bookingLimiter, async (req: AuthRequest, res) => {
  const parsed = checkoutSchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: parsed.error.issues[0]?.message ?? 'Invalid checkout request' });
    return;
  }

  try {
    if (parsed.data.mode === 'stripe') {
      const stripe = getStripeTestClient();
      if (stripe) {
        const [b] = await db
          .select()
          .from(bookings)
          .where(eq(bookings.id, parsed.data.bookingId));
        if (!b || b.userId !== req.authUser!.id) {
          res.status(404).json({ error: 'Booking not found' });
          return;
        }
        if (b.status !== 'HELD') {
          res.status(400).json({ error: `Booking is not payable (${b.status})` });
          return;
        }
        const origin = process.env['APP_URL']?.trim() || 'http://localhost:3000';
        const session = await stripe.checkout.sessions.create({
          mode: 'payment',
          line_items: [
            {
              price_data: {
                currency: b.currency.toLowerCase(),
                product_data: { name: `Lumière Cinema Tickets (#${b.receiptNumber})` },
                unit_amount: b.totalCents,
              },
              quantity: 1,
            },
          ],
          metadata: { bookingId: String(b.id) },
          success_url: `${origin}/?checkout=success&booking=${b.id}`,
          cancel_url: `${origin}/?checkout=cancelled&booking=${b.id}`,
        });
        res.json({ checkoutUrl: session.url, sessionId: session.id, mode: 'stripe' });
        return;
      }
      // Graceful fallback note when Stripe test keys aren't configured in environment
      res.status(400).json({
        error: 'Stripe test keys are not configured yet. Use Demo Payment below.',
      });
      return;
    }

    const confirmed = await confirmBookingPayment({
      bookingId: parsed.data.bookingId,
      provider: 'demo_card',
      providerRef: `ch_demo_${crypto.randomBytes(6).toString('hex')}`,
      customerName: parsed.data.customerName,
      customerPhone: parsed.data.customerPhone,
      expectedUserId: req.authUser!.id,
    });

    const qrDataUrl = confirmed.ticket
      ? await QRCode.toDataURL(confirmed.ticket.qrToken, { width: 320, margin: 2 })
      : null;

    res.json({ ...confirmed, qrDataUrl, mode: 'demo_card' });
  } catch (err) {
    handleError(res, err, 'Checkout failed');
  }
});

app.get('/api/bookings/mine', requireAuth, async (req: AuthRequest, res) => {
  try {
    const rows = await db
      .select({
        id: bookings.id,
        receiptNumber: bookings.receiptNumber,
        status: bookings.status,
        subtotalCents: bookings.subtotalCents,
        vipSurchargeCents: bookings.vipSurchargeCents,
        taxCents: bookings.taxCents,
        totalCents: bookings.totalCents,
        currency: bookings.currency,
        customerName: bookings.customerName,
        customerEmail: bookings.customerEmail,
        customerPhone: bookings.customerPhone,
        holdExpiresAt: bookings.holdExpiresAt,
        confirmedAt: bookings.confirmedAt,
        createdAt: bookings.createdAt,
        movieId: movies.id,
        movieTitle: movies.title,
        posterUrl: movies.posterUrl,
        hallName: halls.name,
        startsAt: showtimes.startsAt,
        format: showtimes.format,
        ticketCode: tickets.ticketCode,
        qrToken: tickets.qrToken,
        ticketUsedAt: tickets.usedAt,
        paymentStatus: payments.status,
        paymentProvider: payments.provider,
        attendeePhotoUrl: users.avatarUrl,
      })
      .from(bookings)
      .innerJoin(users, eq(bookings.userId, users.id))
      .innerJoin(showtimes, eq(bookings.showtimeId, showtimes.id))
      .innerJoin(movies, eq(showtimes.movieId, movies.id))
      .innerJoin(halls, eq(showtimes.hallId, halls.id))
      .leftJoin(tickets, eq(tickets.bookingId, bookings.id))
      .leftJoin(payments, eq(payments.bookingId, bookings.id))
      .where(eq(bookings.userId, req.authUser!.id))
      .orderBy(desc(bookings.createdAt));

    const bookingIds = rows.map((r) => r.id);
    const seatRows =
      bookingIds.length > 0
        ? await db
            .select({
              bookingId: bookingSeats.bookingId,
              label: sql<string>`${seats.rowLabel} || ${seats.seatNumber}::text`,
              tier: seats.tier,
            })
            .from(bookingSeats)
            .innerJoin(seats, eq(bookingSeats.seatId, seats.id))
            .where(inArray(bookingSeats.bookingId, bookingIds))
        : [];

    const seatsMap = new Map<number, Array<{ label: string; tier: string }>>();
    for (const sr of seatRows) {
      const list = seatsMap.get(sr.bookingId) ?? [];
      list.push({ label: sr.label, tier: sr.tier });
      seatsMap.set(sr.bookingId, list);
    }

    const hydrated = await Promise.all(
      rows.map(async (r) => ({
        ...r,
        seats: seatsMap.get(r.id) ?? [],
        qrDataUrl: r.qrToken ? await QRCode.toDataURL(r.qrToken, { width: 280, margin: 1 }) : null,
      })),
    );

    res.json({ bookings: hydrated });
  } catch (err) {
    handleError(res, err, 'Failed to load bookings');
  }
});

// Downloadable PDF Receipt (ownership / admin verified to prevent IDOR)
app.get('/api/bookings/:id/receipt.pdf', requireAuth, async (req: AuthRequest, res) => {
  const bookingId = Number(req.params['id']);
  if (!Number.isInteger(bookingId) || bookingId <= 0) {
    res.status(400).json({ error: 'Invalid booking id' });
    return;
  }

  try {
    const [b] = await db
      .select({
        id: bookings.id,
        userId: bookings.userId,
        receiptNumber: bookings.receiptNumber,
        status: bookings.status,
        subtotalCents: bookings.subtotalCents,
        vipSurchargeCents: bookings.vipSurchargeCents,
        taxCents: bookings.taxCents,
        totalCents: bookings.totalCents,
        currency: bookings.currency,
        customerName: bookings.customerName,
        customerEmail: bookings.customerEmail,
        customerPhone: bookings.customerPhone,
        createdAt: bookings.createdAt,
        movieTitle: movies.title,
        hallName: halls.name,
        startsAt: showtimes.startsAt,
        ticketCode: tickets.ticketCode,
        qrToken: tickets.qrToken,
        userAvatarUrl: users.avatarUrl,
      })
      .from(bookings)
      .innerJoin(users, eq(bookings.userId, users.id))
      .innerJoin(showtimes, eq(bookings.showtimeId, showtimes.id))
      .innerJoin(movies, eq(showtimes.movieId, movies.id))
      .innerJoin(halls, eq(showtimes.hallId, halls.id))
      .leftJoin(tickets, eq(tickets.bookingId, bookings.id))
      .where(eq(bookings.id, bookingId));

    if (!b) {
      res.status(404).json({ error: 'Booking not found' });
      return;
    }
    if (b.userId !== req.authUser!.id && req.authUser!.role !== 'ADMIN') {
      res.status(403).json({ error: 'Not authorized to download this receipt' });
      return;
    }

    const seatRows = await db
      .select({ label: sql<string>`${seats.rowLabel} || ${seats.seatNumber}::text` })
      .from(bookingSeats)
      .innerJoin(seats, eq(bookingSeats.seatId, seats.id))
      .where(eq(bookingSeats.bookingId, bookingId));

    const qrDataUrl = b.qrToken
      ? await QRCode.toDataURL(b.qrToken, { width: 320, margin: 1 })
      : '';

    // Safely resolve optional uploaded attendee photo strictly within UPLOADS_DIR
    let attendeePhotoPath: string | null = null;
    if (b.userAvatarUrl && b.userAvatarUrl.startsWith('/uploads/')) {
      const safeFilename = path.basename(b.userAvatarUrl);
      const candidate = path.resolve(UPLOADS_DIR, safeFilename);
      if (
        candidate.startsWith(UPLOADS_DIR + path.sep) &&
        /\.(jpe?g|png)$/i.test(safeFilename) &&
        fs.existsSync(candidate)
      ) {
        attendeePhotoPath = candidate;
      }
    }

    const pdf = await generateReceiptPdfBuffer({
      receiptNumber: b.receiptNumber,
      bookingDate: new Date(b.createdAt).toUTCString(),
      status: b.status,
      customerName: b.customerName,
      customerEmail: b.customerEmail,
      customerPhone: b.customerPhone,
      movieTitle: b.movieTitle,
      showtimeLabel: new Date(b.startsAt).toUTCString(),
      hallName: b.hallName,
      seatLabels: seatRows.map((s) => s.label),
      subtotalLabel: formatMoney(b.subtotalCents - b.vipSurchargeCents, b.currency),
      vipLabel: formatMoney(b.vipSurchargeCents, b.currency),
      taxLabel: formatMoney(b.taxCents, b.currency),
      totalLabel: formatMoney(b.totalCents, b.currency),
      ticketCode: b.ticketCode ?? 'PENDING',
      qrDataUrl,
      attendeePhotoPath,
    });

    res.setHeader('Content-Type', 'application/pdf');
    res.setHeader('Content-Disposition', `attachment; filename="receipt-${b.receiptNumber}.pdf"`);
    res.send(pdf);
  } catch (err) {
    handleError(res, err, 'Failed to generate receipt PDF');
  }
});

app.post('/api/reviews', requireAuth, async (req: AuthRequest, res) => {
  const parsed = reviewSchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: parsed.error.issues[0]?.message ?? 'Invalid review' });
    return;
  }
  try {
    const [review] = await db
      .insert(reviews)
      .values({
        userId: req.authUser!.id,
        movieId: parsed.data.movieId,
        rating: parsed.data.rating,
        comment: parsed.data.comment,
      })
      .onConflictDoUpdate({
        target: [reviews.userId, reviews.movieId],
        set: { rating: parsed.data.rating, comment: parsed.data.comment },
      })
      .returning();
    res.status(201).json({ review });
  } catch (err) {
    handleError(res, err, 'Failed to save review');
  }
});

// In-app Notifications (database-only, polled every 30s)
app.get('/api/notifications', requireAuth, async (req: AuthRequest, res) => {
  try {
    const rows = await db
      .select()
      .from(notifications)
      .where(eq(notifications.userId, req.authUser!.id))
      .orderBy(desc(notifications.createdAt))
      .limit(50);
    const unreadCount = rows.filter((n) => !n.isRead).length;
    res.json({ notifications: rows, unreadCount });
  } catch (err) {
    handleError(res, err, 'Failed to load notifications');
  }
});

app.patch('/api/notifications/:id/read', requireAuth, async (req: AuthRequest, res) => {
  const id = Number(req.params['id']);
  if (!Number.isInteger(id) || id <= 0) {
    res.status(400).json({ error: 'Invalid notification id' });
    return;
  }
  try {
    await db
      .update(notifications)
      .set({ isRead: true })
      .where(and(eq(notifications.id, id), eq(notifications.userId, req.authUser!.id)));
    res.json({ ok: true });
  } catch (err) {
    handleError(res, err, 'Failed to mark notification read');
  }
});

app.post('/api/notifications/read-all', requireAuth, async (req: AuthRequest, res) => {
  try {
    await db
      .update(notifications)
      .set({ isRead: true })
      .where(eq(notifications.userId, req.authUser!.id));
    res.json({ ok: true });
  } catch (err) {
    handleError(res, err, 'Failed to mark notifications read');
  }
});

// =========================================================================
// Protected Admin API (/api/admin/* — server-verified ADMIN role)
// =========================================================================
app.get('/api/admin/overview', requireAuth, requireAdmin, async (_req, res) => {
  try {
    const now = new Date();
    const startOfToday = new Date();
    startOfToday.setUTCHours(0, 0, 0, 0);

    const [allBookings, allBookingSeats, allHalls, allSeats, allShowtimes, allMovies] =
      await Promise.all([
        db
          .select({
            id: bookings.id,
            showtimeId: bookings.showtimeId,
            status: bookings.status,
            totalCents: bookings.totalCents,
            holdExpiresAt: bookings.holdExpiresAt,
            createdAt: bookings.createdAt,
            confirmedAt: bookings.confirmedAt,
          })
          .from(bookings),
        db
          .select({
            bookingId: bookingSeats.bookingId,
            showtimeId: bookingSeats.showtimeId,
            status: bookingSeats.status,
            holdExpiresAt: bookingSeats.holdExpiresAt,
          })
          .from(bookingSeats),
        db.select().from(halls).orderBy(halls.id),
        db.select({ id: seats.id, hallId: seats.hallId }).from(seats),
        db.select().from(showtimes).orderBy(showtimes.startsAt),
        db.select().from(movies),
      ]);

    const movieById = new Map(allMovies.map((m) => [m.id, m]));
    const hallById = new Map(allHalls.map((h) => [h.id, h]));
    const showtimeById = new Map(allShowtimes.map((s) => [s.id, s]));

    const hallSeatCount = new Map<number, number>();
    for (const s of allSeats) {
      hallSeatCount.set(s.hallId, (hallSeatCount.get(s.hallId) ?? 0) + 1);
    }

    const seatsByBooking = new Map<number, number>();
    const soldByShowtime = new Map<number, number>();
    const heldByShowtime = new Map<number, number>();
    for (const bs of allBookingSeats) {
      if (bs.status === 'CONFIRMED') {
        seatsByBooking.set(bs.bookingId, (seatsByBooking.get(bs.bookingId) ?? 0) + 1);
        soldByShowtime.set(bs.showtimeId, (soldByShowtime.get(bs.showtimeId) ?? 0) + 1);
      } else if (bs.status === 'HELD' && bs.holdExpiresAt && new Date(bs.holdExpiresAt) > now) {
        heldByShowtime.set(bs.showtimeId, (heldByShowtime.get(bs.showtimeId) ?? 0) + 1);
      }
    }

    const confirmedBookings = allBookings.filter((b) => b.status === 'CONFIRMED');
    const totalSeatsSold = allBookingSeats.filter((bs) => bs.status === 'CONFIRMED').length;
    const upcomingShowtimesRaw = allShowtimes.filter((s) => new Date(s.startsAt) >= now);

    const todayRevenueCents = confirmedBookings
      .filter((b) => new Date(b.confirmedAt ?? b.createdAt).getTime() >= startOfToday.getTime())
      .reduce((sum, b) => sum + b.totalCents, 0);

    const totalRevenueCents = confirmedBookings.reduce((sum, b) => sum + b.totalCents, 0);
    const avgOrderCents =
      confirmedBookings.length > 0 ? Math.round(totalRevenueCents / confirmedBookings.length) : 0;

    // Booking status breakdown (using lazy expiry for HELD)
    let confirmedCount = 0;
    let activeHoldCount = 0;
    let refundedCount = 0;
    let cancelledOrExpiredCount = 0;
    for (const b of allBookings) {
      if (b.status === 'CONFIRMED') confirmedCount += 1;
      else if (b.status === 'REFUNDED') refundedCount += 1;
      else if (b.status === 'HELD' && b.holdExpiresAt && new Date(b.holdExpiresAt) > now) {
        activeHoldCount += 1;
      } else {
        cancelledOrExpiredCount += 1;
      }
    }

    // Group revenue & tickets by movie
    const revByMovieMap = new Map<
      string,
      { name: string; revenue: number; tickets: number; bookings: number }
    >();
    for (const b of confirmedBookings) {
      const st = showtimeById.get(b.showtimeId);
      const mv = st ? movieById.get(st.movieId) : undefined;
      const name = mv?.title ?? 'Unknown';
      const entry = revByMovieMap.get(name) ?? { name, revenue: 0, tickets: 0, bookings: 0 };
      entry.revenue += Number((b.totalCents / 100).toFixed(2));
      entry.tickets += seatsByBooking.get(b.id) ?? 0;
      entry.bookings += 1;
      revByMovieMap.set(name, entry);
    }

    // Group daily revenue & tickets sold
    const revByDayMap = new Map<
      string,
      { day: string; revenue: number; tickets: number; bookings: number }
    >();
    for (const b of confirmedBookings) {
      const d = new Date(b.confirmedAt ?? b.createdAt).toISOString().slice(5, 10);
      const entry = revByDayMap.get(d) ?? { day: d, revenue: 0, tickets: 0, bookings: 0 };
      entry.revenue += Number((b.totalCents / 100).toFixed(2));
      entry.tickets += seatsByBooking.get(b.id) ?? 0;
      entry.bookings += 1;
      revByDayMap.set(d, entry);
    }

    // Occupancy by hall across scheduled showtimes
    const occupancyByHall = allHalls.map((h) => {
      const capPerShow = hallSeatCount.get(h.id) ?? 0;
      const hallShows = allShowtimes.filter((s) => s.hallId === h.id);
      const upcomingCount = hallShows.filter((s) => new Date(s.startsAt) >= now).length;
      const totalCapacity = capPerShow * Math.max(1, hallShows.length);
      const soldSeats = hallShows.reduce((sum, s) => sum + (soldByShowtime.get(s.id) ?? 0), 0);
      const occupancyPct = totalCapacity > 0 ? Math.min(100, Math.round((soldSeats / totalCapacity) * 100)) : 0;
      return {
        hallId: h.id,
        hallName: h.name,
        soldSeats,
        totalCapacity,
        occupancyPct,
        upcomingCount,
      };
    });

    const overallCapacity = occupancyByHall.reduce((s, h) => s + h.totalCapacity, 0);
    const overallSold = occupancyByHall.reduce((s, h) => s + h.soldSeats, 0);
    const occupancyRate =
      overallCapacity > 0 ? Math.min(100, Math.round((overallSold / overallCapacity) * 100)) : 0;

    // Actionable upcoming showtimes table
    const upcomingShowtimes = upcomingShowtimesRaw.slice(0, 8).map((s) => {
      const totalSeats = hallSeatCount.get(s.hallId) ?? 0;
      const soldSeats = soldByShowtime.get(s.id) ?? 0;
      const heldSeats = heldByShowtime.get(s.id) ?? 0;
      const fillPct = totalSeats > 0 ? Math.min(100, Math.round((soldSeats / totalSeats) * 100)) : 0;
      return {
        id: s.id,
        movieTitle: movieById.get(s.movieId)?.title ?? 'Unknown',
        hallName: hallById.get(s.hallId)?.name ?? 'Hall',
        startsAt: s.startsAt,
        priceCents: s.priceCents,
        format: s.format,
        soldSeats,
        heldSeats,
        totalSeats,
        fillPct,
      };
    });

    res.json({
      kpis: {
        todayRevenueCents,
        totalRevenueCents,
        avgOrderCents,
        ticketsSold: totalSeatsSold,
        occupancyRate,
        upcomingShowsCount: upcomingShowtimesRaw.length,
        confirmedCount,
        activeHoldCount,
        refundedCount,
        currency: CURRENCY,
      },
      topMovies: [...revByMovieMap.values()].sort((a, b) => b.revenue - a.revenue).slice(0, 7),
      revenueByDay: [...revByDayMap.values()].sort((a, b) => a.day.localeCompare(b.day)),
      occupancyByHall,
      bookingStatusBreakdown: [
        { status: 'Confirmed', count: confirmedCount },
        { status: 'Active Holds', count: activeHoldCount },
        { status: 'Refunded', count: refundedCount },
        { status: 'Cancelled / Expired', count: cancelledOrExpiredCount },
      ],
      upcomingShowtimes,
    });
  } catch (err) {
    handleError(res, err, 'Failed to load overview');
  }
});

// Movies CRUD (Read all w/ stats, Create, Update, Delete)
app.get('/api/admin/movies', requireAuth, requireAdmin, async (_req, res) => {
  try {
    const [allMovies, allShowtimes, confirmedBookings] = await Promise.all([
      db.select().from(movies).orderBy(desc(movies.isFeatured), desc(movies.id)),
      db.select({ id: showtimes.id, movieId: showtimes.movieId }).from(showtimes),
      db
        .select({
          showtimeId: bookings.showtimeId,
          totalCents: bookings.totalCents,
        })
        .from(bookings)
        .where(eq(bookings.status, 'CONFIRMED')),
    ]);
    const showCountByMovie = new Map<number, number>();
    const movieIdByShowtime = new Map<number, number>();
    for (const s of allShowtimes) {
      showCountByMovie.set(s.movieId, (showCountByMovie.get(s.movieId) ?? 0) + 1);
      movieIdByShowtime.set(s.id, s.movieId);
    }
    const revByMovie = new Map<number, number>();
    for (const b of confirmedBookings) {
      const mid = movieIdByShowtime.get(b.showtimeId);
      if (mid) revByMovie.set(mid, (revByMovie.get(mid) ?? 0) + b.totalCents);
    }
    res.json({
      movies: allMovies.map((m) => ({
        ...m,
        showtimesCount: showCountByMovie.get(m.id) ?? 0,
        revenueCents: revByMovie.get(m.id) ?? 0,
      })),
    });
  } catch (err) {
    handleError(res, err, 'Failed to list movies');
  }
});

app.post('/api/admin/movies', requireAuth, requireAdmin, async (req: AuthRequest, res) => {
  const parsed = movieInputSchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: parsed.error.issues[0]?.message ?? 'Invalid movie payload' });
    return;
  }
  try {
    const [movie] = await db.insert(movies).values(parsed.data).returning();
    await writeAuditLog({
      actorUserId: req.authUser!.id,
      actorEmail: req.authUser!.email,
      action: 'CREATE_MOVIE',
      entity: 'movie',
      entityId: String(movie!.id),
      details: movie!.title,
    });
    // Notify customers about new movie
    const customers = await db.select({ id: users.id }).from(users).where(eq(users.role, 'USER'));
    if (customers.length > 0) {
      await db.insert(notifications).values(
        customers.map((c) => ({
          userId: c.id,
          type: 'NEW_MOVIE',
          title: `Now playing: ${movie!.title}`,
          message: `Check out showtimes for ${movie!.title} (${movie!.genre}).`,
        })),
      );
    }
    res.status(201).json({ movie });
  } catch (err) {
    handleError(res, err, 'Failed to create movie');
  }
});

app.patch('/api/admin/movies/:id', requireAuth, requireAdmin, async (req: AuthRequest, res) => {
  const id = Number(req.params['id']);
  if (!Number.isInteger(id) || id <= 0) {
    res.status(400).json({ error: 'Invalid movie id' });
    return;
  }
  const parsed = movieInputSchema.partial().safeParse(req.body);
  if (!parsed.success || Object.keys(parsed.data).length === 0) {
    res.status(400).json({ error: parsed.success ? 'No fields to update' : parsed.error.issues[0]?.message ?? 'Invalid update payload' });
    return;
  }
  try {
    const [updated] = await db
      .update(movies)
      .set(parsed.data)
      .where(eq(movies.id, id))
      .returning();
    if (!updated) {
      res.status(404).json({ error: 'Movie not found' });
      return;
    }
    await writeAuditLog({
      actorUserId: req.authUser!.id,
      actorEmail: req.authUser!.email,
      action: 'UPDATE_MOVIE',
      entity: 'movie',
      entityId: String(id),
      details: `Updated ${updated.title}`,
    });
    res.json({ movie: updated });
  } catch (err) {
    handleError(res, err, 'Failed to update movie');
  }
});

app.delete('/api/admin/movies/:id', requireAuth, requireAdmin, async (req: AuthRequest, res) => {
  const id = Number(req.params['id']);
  if (!Number.isInteger(id) || id <= 0) {
    res.status(400).json({ error: 'Invalid movie id' });
    return;
  }
  try {
    const [deleted] = await db.delete(movies).where(eq(movies.id, id)).returning();
    if (!deleted) {
      res.status(404).json({ error: 'Movie not found' });
      return;
    }
    await writeAuditLog({
      actorUserId: req.authUser!.id,
      actorEmail: req.authUser!.email,
      action: 'DELETE_MOVIE',
      entity: 'movie',
      entityId: String(id),
      details: deleted.title,
    });
    res.json({ ok: true });
  } catch (err) {
    handleError(res, err, 'Failed to delete movie');
  }
});

// Halls & Seats
app.get('/api/admin/halls', requireAuth, requireAdmin, async (_req, res) => {
  try {
    const allHalls = await db.select().from(halls).orderBy(halls.id);
    const seatCounts = await db
      .select({
        hallId: seats.hallId,
        total: sql<number>`count(*)::int`,
        vip: sql<number>`count(*) filter (where ${seats.tier} = 'VIP')::int`,
      })
      .from(seats)
      .groupBy(seats.hallId);
    const byHall = new Map(seatCounts.map((c) => [c.hallId, c]));
    res.json({
      halls: allHalls.map((h) => ({
        ...h,
        totalSeats: byHall.get(h.id)?.total ?? 0,
        vipSeats: byHall.get(h.id)?.vip ?? 0,
      })),
    });
  } catch (err) {
    handleError(res, err, 'Failed to load halls');
  }
});

app.post('/api/admin/halls', requireAuth, requireAdmin, async (req: AuthRequest, res) => {
  const parsed = hallInputSchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: parsed.error.issues[0]?.message ?? 'Invalid hall data' });
    return;
  }
  const letters = 'ABCDEFGHIJKL';
  try {
    const [hall] = await db
      .insert(halls)
      .values({
        name: parsed.data.name,
        description: parsed.data.description,
        rowsCount: parsed.data.rows,
        seatsPerRow: parsed.data.seatsPerRow,
      })
      .returning();

    const seatValues: Array<{ hallId: number; rowLabel: string; seatNumber: number; tier: string }> =
      [];
    for (let r = 0; r < parsed.data.rows; r++) {
      const rowLabel = letters[r] ?? 'Z';
      const tier = parsed.data.vipRows.includes(rowLabel) ? 'VIP' : 'STANDARD';
      for (let num = 1; num <= parsed.data.seatsPerRow; num++) {
        seatValues.push({ hallId: hall!.id, rowLabel, seatNumber: num, tier });
      }
    }
    await db.insert(seats).values(seatValues);
    await writeAuditLog({
      actorUserId: req.authUser!.id,
      actorEmail: req.authUser!.email,
      action: 'CREATE_HALL',
      entity: 'hall',
      entityId: String(hall!.id),
      details: `${hall!.name} (${seatValues.length} seats)`,
    });
    res.status(201).json({ hall, seatCount: seatValues.length });
  } catch (err) {
    handleError(res, err, 'Failed to create hall (name may already exist)');
  }
});

// Showtimes CRUD with overlap prevention
app.get('/api/admin/showtimes', requireAuth, requireAdmin, async (_req, res) => {
  try {
    const rows = await db
      .select({
        id: showtimes.id,
        movieId: showtimes.movieId,
        movieTitle: movies.title,
        hallId: showtimes.hallId,
        hallName: halls.name,
        startsAt: showtimes.startsAt,
        endsAt: showtimes.endsAt,
        priceCents: showtimes.priceCents,
        language: showtimes.language,
        format: showtimes.format,
      })
      .from(showtimes)
      .innerJoin(movies, eq(showtimes.movieId, movies.id))
      .innerJoin(halls, eq(showtimes.hallId, halls.id))
      .orderBy(desc(showtimes.startsAt));

    const soldCounts = await db
      .select({
        showtimeId: bookingSeats.showtimeId,
        sold: sql<number>`count(*)::int`,
      })
      .from(bookingSeats)
      .where(eq(bookingSeats.status, 'CONFIRMED'))
      .groupBy(bookingSeats.showtimeId);
    const soldMap = new Map(soldCounts.map((c) => [c.showtimeId, c.sold]));

    res.json({
      showtimes: rows.map((r) => ({
        ...r,
        soldSeats: soldMap.get(r.id) ?? 0,
      })),
    });
  } catch (err) {
    handleError(res, err, 'Failed to load showtimes');
  }
});

app.post('/api/admin/showtimes', requireAuth, requireAdmin, async (req: AuthRequest, res) => {
  const parsed = showtimeInputSchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: parsed.error.issues[0]?.message ?? 'Invalid showtime data' });
    return;
  }
  try {
    const [movie] = await db.select().from(movies).where(eq(movies.id, parsed.data.movieId));
    if (!movie) {
      res.status(404).json({ error: 'Movie not found' });
      return;
    }
    const startsAt = new Date(parsed.data.startsAt);
    if (Number.isNaN(startsAt.getTime())) {
      res.status(400).json({ error: 'Invalid start date/time' });
      return;
    }
    const endsAt = new Date(startsAt.getTime() + (movie.durationMinutes + 20) * 60_000);

    const existing = await db
      .select()
      .from(showtimes)
      .where(eq(showtimes.hallId, parsed.data.hallId));

    const conflict = existing.find((s) =>
      checkIntervalsOverlap(startsAt, endsAt, new Date(s.startsAt), new Date(s.endsAt)),
    );
    if (conflict) {
      res.status(409).json({
        error: `Hall conflict: overlaps with an existing screening at ${new Date(
          conflict.startsAt,
        ).toISOString()}`,
      });
      return;
    }

    const [created] = await db
      .insert(showtimes)
      .values({
        movieId: parsed.data.movieId,
        hallId: parsed.data.hallId,
        startsAt,
        endsAt,
        priceCents: parsed.data.priceCents,
        language: parsed.data.language,
        format: parsed.data.format,
      })
      .returning();

    await writeAuditLog({
      actorUserId: req.authUser!.id,
      actorEmail: req.authUser!.email,
      action: 'CREATE_SHOWTIME',
      entity: 'showtime',
      entityId: String(created!.id),
      details: `${movie.title} @ ${startsAt.toISOString()}`,
    });

    res.status(201).json({ showtime: created });
  } catch (err) {
    handleError(res, err, 'Failed to schedule showtime');
  }
});

app.delete('/api/admin/showtimes/:id', requireAuth, requireAdmin, async (req: AuthRequest, res) => {
  const id = Number(req.params['id']);
  if (!Number.isInteger(id) || id <= 0) {
    res.status(400).json({ error: 'Invalid showtime id' });
    return;
  }
  try {
    const affectedBookings = await db
      .select({ userId: bookings.userId, receiptNumber: bookings.receiptNumber })
      .from(bookings)
      .where(and(eq(bookings.showtimeId, id), eq(bookings.status, 'CONFIRMED')));

    const [deleted] = await db.delete(showtimes).where(eq(showtimes.id, id)).returning();
    if (!deleted) {
      res.status(404).json({ error: 'Showtime not found' });
      return;
    }

    if (affectedBookings.length > 0) {
      await db.insert(notifications).values(
        affectedBookings.map((b) => ({
          userId: b.userId,
          type: 'SHOWTIME_CHANGED',
          title: 'Screening cancelled',
          message: `Your screening for booking #${b.receiptNumber} was cancelled by the cinema.`,
        })),
      );
    }

    await writeAuditLog({
      actorUserId: req.authUser!.id,
      actorEmail: req.authUser!.email,
      action: 'DELETE_SHOWTIME',
      entity: 'showtime',
      entityId: String(id),
      details: `Removed showtime #${id} (${affectedBookings.length} affected bookings notified)`,
    });
    res.json({ ok: true });
  } catch (err) {
    handleError(res, err, 'Failed to delete showtime');
  }
});

// Bookings list, refund, and CSV export
app.get('/api/admin/bookings', requireAuth, requireAdmin, async (_req, res) => {
  try {
    const rows = await db
      .select({
        id: bookings.id,
        receiptNumber: bookings.receiptNumber,
        status: bookings.status,
        totalCents: bookings.totalCents,
        currency: bookings.currency,
        customerName: bookings.customerName,
        customerEmail: bookings.customerEmail,
        createdAt: bookings.createdAt,
        movieTitle: movies.title,
        hallName: halls.name,
        startsAt: showtimes.startsAt,
        ticketCode: tickets.ticketCode,
        ticketUsedAt: tickets.usedAt,
        paymentProvider: payments.provider,
        paymentStatus: payments.status,
      })
      .from(bookings)
      .innerJoin(showtimes, eq(bookings.showtimeId, showtimes.id))
      .innerJoin(movies, eq(showtimes.movieId, movies.id))
      .innerJoin(halls, eq(showtimes.hallId, halls.id))
      .leftJoin(tickets, eq(tickets.bookingId, bookings.id))
      .leftJoin(payments, eq(payments.bookingId, bookings.id))
      .orderBy(desc(bookings.createdAt))
      .limit(200);
    res.json({ bookings: rows });
  } catch (err) {
    handleError(res, err, 'Failed to load bookings');
  }
});

app.post(
  '/api/admin/bookings/:id/refund',
  requireAuth,
  requireAdmin,
  async (req: AuthRequest, res) => {
    const bookingId = Number(req.params['id']);
    if (!Number.isInteger(bookingId) || bookingId <= 0) {
      res.status(400).json({ error: 'Invalid booking id' });
      return;
    }
    try {
      const [b] = await db.select().from(bookings).where(eq(bookings.id, bookingId));
      if (!b) {
        res.status(404).json({ error: 'Booking not found' });
        return;
      }
      await db.transaction(async (tx) => {
        await tx.update(bookings).set({ status: 'REFUNDED' }).where(eq(bookings.id, bookingId));
        await tx.delete(bookingSeats).where(eq(bookingSeats.bookingId, bookingId));
        await tx.update(payments).set({ status: 'REFUNDED' }).where(eq(payments.bookingId, bookingId));
        await tx.insert(notifications).values({
          userId: b.userId,
          bookingId,
          type: 'REFUND_PROCESSED',
          title: `Refund processed — #${b.receiptNumber}`,
          message: `Your demo booking refund of ${formatMoney(b.totalCents, b.currency)} has been processed.`,
        });
      });

      await writeAuditLog({
        actorUserId: req.authUser!.id,
        actorEmail: req.authUser!.email,
        action: 'REFUND_BOOKING',
        entity: 'booking',
        entityId: String(bookingId),
        details: `Receipt #${b.receiptNumber}`,
      });
      res.json({ ok: true });
    } catch (err) {
      handleError(res, err, 'Failed to refund booking');
    }
  },
);

app.get('/api/admin/bookings/export.csv', requireAuth, requireAdmin, async (_req, res) => {
  try {
    const rows = await db
      .select({
        receiptNumber: bookings.receiptNumber,
        status: bookings.status,
        customerName: bookings.customerName,
        customerEmail: bookings.customerEmail,
        movieTitle: movies.title,
        hallName: halls.name,
        startsAt: showtimes.startsAt,
        totalCents: bookings.totalCents,
        currency: bookings.currency,
        createdAt: bookings.createdAt,
      })
      .from(bookings)
      .innerJoin(showtimes, eq(bookings.showtimeId, showtimes.id))
      .innerJoin(movies, eq(showtimes.movieId, movies.id))
      .innerJoin(halls, eq(showtimes.hallId, halls.id))
      .orderBy(desc(bookings.createdAt));

    const header = [
      'Receipt',
      'Status',
      'Customer',
      'Email',
      'Movie',
      'Hall',
      'Showtime',
      'Total',
      'Currency',
      'BookedAt',
    ].join(',');
    const lines = rows.map((r) =>
      [
        r.receiptNumber,
        r.status,
        r.customerName,
        r.customerEmail,
        r.movieTitle,
        r.hallName,
        new Date(r.startsAt).toISOString(),
        (r.totalCents / 100).toFixed(2),
        r.currency,
        new Date(r.createdAt).toISOString(),
      ]
        .map(escapeCsvCell)
        .join(','),
    );

    res.setHeader('Content-Type', 'text/csv; charset=utf-8');
    res.setHeader('Content-Disposition', 'attachment; filename="lumiere-bookings.csv"');
    res.send([header, ...lines].join('\n'));
  } catch (err) {
    handleError(res, err, 'Failed to export CSV');
  }
});

// Users & block/unblock
app.get('/api/admin/users', requireAuth, requireAdmin, async (_req, res) => {
  try {
    const list = await db
      .select({
        id: users.id,
        email: users.email,
        name: users.name,
        role: users.role,
        isBlocked: users.isBlocked,
        isDemoAccount: users.isDemoAccount,
        createdAt: users.createdAt,
      })
      .from(users)
      .orderBy(desc(users.createdAt));
    res.json({ users: list });
  } catch (err) {
    handleError(res, err, 'Failed to load users');
  }
});

app.patch('/api/admin/users/:id/block', requireAuth, requireAdmin, async (req: AuthRequest, res) => {
  const id = Number(req.params['id']);
  const parsed = userBlockSchema.safeParse(req.body);
  if (!Number.isInteger(id) || id <= 0 || !parsed.success) {
    res.status(400).json({ error: 'Invalid request' });
    return;
  }
  if (id === req.authUser!.id) {
    res.status(400).json({ error: 'You cannot block your own account' });
    return;
  }
  try {
    const [updated] = await db
      .update(users)
      .set({ isBlocked: parsed.data.isBlocked })
      .where(eq(users.id, id))
      .returning();
    if (!updated) {
      res.status(404).json({ error: 'User not found' });
      return;
    }
    await writeAuditLog({
      actorUserId: req.authUser!.id,
      actorEmail: req.authUser!.email,
      action: parsed.data.isBlocked ? 'BLOCK_USER' : 'UNBLOCK_USER',
      entity: 'user',
      entityId: String(id),
      details: updated.email,
    });
    res.json({ user: updated });
  } catch (err) {
    handleError(res, err, 'Failed to update user status');
  }
});

// Single-use QR ticket scanner
app.post('/api/admin/scan', requireAuth, requireAdmin, scanLimiter, async (req: AuthRequest, res) => {
  const parsed = scanTicketSchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: parsed.error.issues[0]?.message ?? 'Invalid QR token' });
    return;
  }
  try {
    const result = await scanAndUseTicket(parsed.data.token, req.authUser!.id);
    await writeAuditLog({
      actorUserId: req.authUser!.id,
      actorEmail: req.authUser!.email,
      action: 'SCAN_TICKET',
      entity: 'ticket',
      entityId: result.ticketCode,
      details: `${result.movieTitle} — ${result.customerName}`,
    });
    res.json(result);
  } catch (err) {
    handleError(res, err, 'Ticket validation failed');
  }
});

// Send custom in-app notification
app.post('/api/admin/notifications', requireAuth, requireAdmin, async (req: AuthRequest, res) => {
  const parsed = sendNotificationSchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: parsed.error.issues[0]?.message ?? 'Invalid notification' });
    return;
  }
  try {
    let targetIds: number[] = [];
    if (parsed.data.targetUserId) {
      targetIds = [parsed.data.targetUserId];
    } else {
      const allUsers = await db.select({ id: users.id }).from(users);
      targetIds = allUsers.map((u) => u.id);
    }
    if (targetIds.length > 0) {
      await db.insert(notifications).values(
        targetIds.map((uid) => ({
          userId: uid,
          type: parsed.data.type,
          title: parsed.data.title,
          message: parsed.data.message,
        })),
      );
    }
    await writeAuditLog({
      actorUserId: req.authUser!.id,
      actorEmail: req.authUser!.email,
      action: 'SEND_NOTIFICATION',
      entity: 'notification',
      entityId: parsed.data.targetUserId ? String(parsed.data.targetUserId) : 'broadcast',
      details: `${parsed.data.title} (${targetIds.length} recipient(s))`,
    });
    res.status(201).json({ sentCount: targetIds.length });
  } catch (err) {
    handleError(res, err, 'Failed to send notification');
  }
});

// Audit logs
app.get('/api/admin/audit-logs', requireAuth, requireAdmin, async (_req, res) => {
  try {
    const logs = await db.select().from(auditLogs).orderBy(desc(auditLogs.createdAt)).limit(150);
    res.json({ logs });
  } catch (err) {
    handleError(res, err, 'Failed to load audit logs');
  }
});

// =========================================================================
// Scale-to-Zero Protected Cron Endpoints (Cloud Scheduler / GitHub Actions)
// =========================================================================
app.post('/api/cron/maintenance', async (req, res) => {
  const header = req.headers['x-cron-secret'] ?? req.headers.authorization;
  if (!verifyCronSecret(typeof header === 'string' ? header : undefined)) {
    res.status(401).json({ error: 'Unauthorized cron call' });
    return;
  }
  try {
    const result = await runMaintenanceSweep();
    res.json({ ok: true, ...result });
  } catch (err) {
    handleError(res, err, 'Maintenance sweep failed');
  }
});

app.post('/api/cron/reset-demo', async (req, res) => {
  const header = req.headers['x-cron-secret'] ?? req.headers.authorization;
  if (!verifyCronSecret(typeof header === 'string' ? header : undefined)) {
    res.status(401).json({ error: 'Unauthorized cron call' });
    return;
  }
  if (!isDemoModeEnabled()) {
    res.status(403).json({ error: 'Demo reset is disabled outside demo mode' });
    return;
  }
  try {
    const result = await seedDatabase({ reset: true });
    res.json({ ok: true, ...result });
  } catch (err) {
    handleError(res, err, 'Demo reset failed');
  }
});

// Error handler for multer / JSON parse errors
app.use((err: unknown, _req: Request, res: Response, _next: NextFunction) => {
  if (err instanceof multer.MulterError) {
    res.status(400).json({
      error: err.code === 'LIMIT_FILE_SIZE' ? 'Image must be 2 MB or smaller' : err.message,
    });
    return;
  }
  handleError(res, err, 'Unexpected request error');
});

// =========================================================================
// Frontend Mounting (Vite Middleware in Dev / Static dist in Prod)
// =========================================================================
async function startServer() {
  if (process.env['NODE_ENV'] === 'production') {
    const distDir = path.resolve(process.cwd(), 'dist');
    app.use(express.static(distDir));
    app.use((req, res) => {
      if (req.path.startsWith('/api/')) {
        res.status(404).json({ error: 'API route not found' });
        return;
      }
      res.sendFile(path.join(distDir, 'index.html'));
    });
  } else {
    const { createServer: createViteServer } = await import('vite');
    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  }

  app.listen(PORT, '0.0.0.0', () => {
    console.log(`Lumière Cinema server listening on http://0.0.0.0:${PORT}`);
  });
}

startServer().catch((err) => {
  console.error('Server boot failed:', err);
  process.exit(1);
});
