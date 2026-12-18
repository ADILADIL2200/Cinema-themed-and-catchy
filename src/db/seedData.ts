import crypto from 'node:crypto';
import { eq, sql } from 'drizzle-orm';
import { db } from './index.ts';
import {
  auditLogs,
  bookings,
  bookingSeats,
  halls,
  movies,
  notifications,
  payments,
  processedWebhookEvents,
  reviews,
  seats,
  showtimes,
  tickets,
  users,
} from './schema.ts';
import { calculateBookingPrice, checkIntervalsOverlap } from '../shared/schemas.ts';
import { signQrToken } from '../server/crypto.ts';

const DEMO_MOVIES = [
  {
    title: 'Midnight Meridian',
    genre: 'Thriller',
    durationMinutes: 128,
    language: 'EN',
    ageRating: 'R',
    director: 'Claire Delacroix',
    releaseYear: 2026,
    description:
      'An archivist tracing a vanished night train discovers an unindexed ledger linking three European ministries during the winter solstice of 1984.',
    posterUrl: '/src/assets/images/poster_midnight_meridian_1797616929832.jpg',
    trailerUrl: 'https://www.youtube.com/watch?v=aqz-KE-bpKQ',
    isFeatured: true,
  },
  {
    title: 'Glass Horizon',
    genre: 'Sci-Fi',
    durationMinutes: 144,
    language: 'EN',
    ageRating: 'PG-13',
    director: 'Kenji Takahashi',
    releaseYear: 2026,
    description:
      'After a solar eclipse freezes communication relays on a ringed ocean moon, two atmospheric engineers walk across mirror-flat salt plains to rekindle the beacon.',
    posterUrl: '/src/assets/images/poster_glass_horizon_1797616931233.jpg',
    trailerUrl: 'https://www.youtube.com/watch?v=YE7VzlLtp-4',
    isFeatured: true,
  },
  {
    title: 'Velvet Coda',
    genre: 'Drama',
    durationMinutes: 112,
    language: 'FR',
    ageRating: 'PG-13',
    director: 'Sami Benali',
    releaseYear: 2026,
    description:
      'Over a single rainy weekend in Paris, a retired saxophonist and an ambitious sound engineer race to record one final live album before their cellar club closes forever.',
    posterUrl: '/src/assets/images/poster_velvet_coda_1797616929303.jpg',
    trailerUrl: 'https://www.youtube.com/watch?v=ScMzIvxBSi4',
    isFeatured: false,
  },
  {
    title: 'Northern Tide',
    genre: 'Mystery',
    durationMinutes: 119,
    language: 'EN',
    ageRating: 'PG-13',
    director: 'Maren Solberg',
    releaseYear: 2026,
    description:
      'A coastal meteorologist stationed alone on a volcanic cliff uncovers decades of radio transmissions broadcast from a lighthouse that sank in 1962.',
    posterUrl: '/src/assets/images/poster_northern_tide_1797616930555.jpg',
    trailerUrl: 'https://www.youtube.com/watch?v=LXb3EKWsInQ',
    isFeatured: false,
  },
  {
    title: 'Paper Architects',
    genre: 'Documentary',
    durationMinutes: 98,
    language: 'EN',
    ageRating: 'PG',
    director: 'Hannah Lindqvist',
    releaseYear: 2025,
    description:
      'An intimate study of three generations of concrete and timber visionaries shaping calm civic spaces, captured entirely in natural late-afternoon light.',
    posterUrl: '/src/assets/images/poster_paper_architects_1797616931965.jpg',
    trailerUrl: 'https://www.youtube.com/watch?v=ysz5S6PUM-U',
    isFeatured: false,
  },
  {
    title: 'Sunlit Fracture',
    genre: 'Drama',
    durationMinutes: 106,
    language: 'FR',
    ageRating: 'PG',
    director: 'Nadia Cherkaoui',
    releaseYear: 2026,
    description:
      'Two estranged sisters inherit a shuttered ceramic studio overlooking the Atlas foothills and must decide whether to sell or fire one last kiln together.',
    posterUrl: 'poster:sunlit-fracture',
    trailerUrl: 'https://www.youtube.com/watch?v=aqz-KE-bpKQ',
    isFeatured: false,
  },
  {
    title: 'The Quiet Cartographer',
    genre: 'Mystery',
    durationMinutes: 121,
    language: 'EN',
    ageRating: 'PG-13',
    director: 'David Okafor',
    releaseYear: 2025,
    description:
      'A map restorer in Lisbon finds faint pencil coastlines drawn beneath a 17th-century atlas—pointing to a fictional harbor that someone keeps trying to erase.',
    posterUrl: 'poster:cartographer',
    trailerUrl: 'https://www.youtube.com/watch?v=YE7VzlLtp-4',
    isFeatured: false,
  },
  {
    title: 'Night Ferry to Tangier',
    genre: 'Thriller',
    durationMinutes: 114,
    language: 'FR',
    ageRating: 'R',
    director: 'Youssef Amrani',
    releaseYear: 2026,
    description:
      'During the last crossing before a storm shuts the strait, four strangers realize their luggage holds identical brass keys to the same locker.',
    posterUrl: 'poster:night-ferry',
    trailerUrl: 'https://www.youtube.com/watch?v=ScMzIvxBSi4',
    isFeatured: false,
  },
  {
    title: 'Static & Silk',
    genre: 'Sci-Fi',
    durationMinutes: 109,
    language: 'EN',
    ageRating: 'PG-13',
    director: 'Elena Rostova',
    releaseYear: 2026,
    description:
      'In a quiet near-future city where memories are archived on magnetic tape, a young repair technician accidentally splices someone else’s summer onto her own.',
    posterUrl: 'poster:static-silk',
    trailerUrl: 'https://www.youtube.com/watch?v=LXb3EKWsInQ',
    isFeatured: false,
  },
  {
    title: 'After the Monsoon',
    genre: 'Documentary',
    durationMinutes: 94,
    language: 'EN',
    ageRating: 'G',
    director: 'Arjun Mehta',
    releaseYear: 2025,
    description:
      'Following a coastal cinema collective that restores a 35mm traveling projector each autumn to screen classics beneath the open sky.',
    posterUrl: 'poster:after-monsoon',
    trailerUrl: 'https://www.youtube.com/watch?v=ysz5S6PUM-U',
    isFeatured: false,
  },
];

const DEMO_HALLS = [
  {
    name: 'Grand Auditorium',
    description: '4K Laser projection · Dolby Atmos · Wide velvet seating',
    rows: 6,
    seatsPerRow: 10,
    vipRows: ['A', 'B'],
  },
  {
    name: 'Atelier Lounge',
    description: 'Intimate 35mm & 4K screening room with acoustic timber panels',
    rows: 5,
    seatsPerRow: 8,
    vipRows: ['A'],
  },
  {
    name: 'Screening Room 3',
    description: 'Curated documentary & repertory hall',
    rows: 4,
    seatsPerRow: 8,
    vipRows: ['A'],
  },
];

const ROW_LETTERS = 'ABCDEFGHIJKL';

function makeUtcDate(dayOffset: number, hour: number, minute = 0): Date {
  const now = new Date();
  return new Date(
    Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate() + dayOffset, hour, minute, 0),
  );
}

export async function seedDatabase(options: { reset?: boolean } = {}) {
  if (options.reset) {
    // Clean domain tables in dependency order for nightly demo reset.
    await db.delete(processedWebhookEvents);
    await db.delete(auditLogs);
    await db.delete(reviews);
    await db.delete(notifications);
    await db.delete(tickets);
    await db.delete(payments);
    await db.delete(bookingSeats);
    await db.delete(bookings);
    await db.delete(showtimes);
    await db.delete(seats);
    await db.delete(halls);
    await db.delete(movies);
    // Keep non-demo real Google users if any signed in previously.
    await db.delete(users).where(eq(users.isDemoAccount, true));
  }

  // Upsert demo accounts (1 admin + 2 customers)
  const adminEmail = (process.env['ADMIN_EMAIL'] ?? 'adilouajaa@gmail.com').trim();
  const [adminUser] = await db
    .insert(users)
    .values({
      uid: 'demo-admin-lumiere',
      email: 'admin@lumiere.demo',
      name: 'Nora Vance (Demo Admin)',
      phone: '+1 555 010 0001',
      role: 'ADMIN',
      isDemoAccount: true,
    })
    .onConflictDoUpdate({
      target: users.uid,
      set: { role: 'ADMIN', name: 'Nora Vance (Demo Admin)' },
    })
    .returning();

  const [customer1] = await db
    .insert(users)
    .values({
      uid: 'demo-customer-lumiere',
      email: 'claire.martin@lumiere.demo',
      name: 'Claire Martin',
      phone: '+1 555 010 2048',
      role: 'USER',
      isDemoAccount: true,
    })
    .onConflictDoUpdate({
      target: users.uid,
      set: { role: 'USER', name: 'Claire Martin' },
    })
    .returning();

  const [customer2] = await db
    .insert(users)
    .values({
      uid: 'demo-customer-marc',
      email: 'marc.dubois@lumiere.demo',
      name: 'Marc Dubois',
      phone: '+1 555 010 4412',
      role: 'USER',
      isDemoAccount: true,
    })
    .onConflictDoUpdate({
      target: users.uid,
      set: { role: 'USER', name: 'Marc Dubois' },
    })
    .returning();

  // Check if catalog already seeded (idempotent when reset is false)
  const existingMovies = await db.select({ count: sql<number>`count(*)::int` }).from(movies);
  if ((existingMovies[0]?.count ?? 0) > 0 && !options.reset) {
    return {
      seeded: false,
      message: 'Catalog already populated. Pass reset=true to wipe and reseed demo data.',
    };
  }

  const insertedMovies = await db.insert(movies).values(DEMO_MOVIES).returning();

  const insertedHalls: Array<{ id: number; name: string }> = [];
  const hallSeatsMap = new Map<number, Array<{ id: number; rowLabel: string; seatNumber: number; tier: string }>>();

  for (const h of DEMO_HALLS) {
    const [hallRow] = await db
      .insert(halls)
      .values({
        name: h.name,
        description: h.description,
        rowsCount: h.rows,
        seatsPerRow: h.seatsPerRow,
      })
      .returning();
    if (!hallRow) continue;
    insertedHalls.push({ id: hallRow.id, name: hallRow.name });

    const seatValues: Array<{ hallId: number; rowLabel: string; seatNumber: number; tier: string }> = [];
    for (let r = 0; r < h.rows; r++) {
      const rowLabel = ROW_LETTERS[r] ?? 'Z';
      const tier = h.vipRows.includes(rowLabel) ? 'VIP' : 'STANDARD';
      for (let num = 1; num <= h.seatsPerRow; num++) {
        seatValues.push({ hallId: hallRow.id, rowLabel, seatNumber: num, tier });
      }
    }
    const createdSeats = await db.insert(seats).values(seatValues).returning();
    hallSeatsMap.set(hallRow.id, createdSeats);
  }

  // Build non-overlapping showtimes for 3 past days (for revenue charts) + next 7 days
  const showtimeSchedule: Array<{
    movieIdx: number;
    hallIdx: number;
    dayOffset: number;
    hour: number;
    priceCents: number;
    format: string;
  }> = [
    // Past 3 days so admin dashboard charts are populated immediately
    { movieIdx: 0, hallIdx: 0, dayOffset: -3, hour: 19, priceCents: 1500, format: 'Dolby Atmos' },
    { movieIdx: 1, hallIdx: 1, dayOffset: -2, hour: 18, priceCents: 1400, format: '4K Laser' },
    { movieIdx: 2, hallIdx: 0, dayOffset: -1, hour: 20, priceCents: 1500, format: '35mm Print' },
    { movieIdx: 3, hallIdx: 2, dayOffset: -1, hour: 17, priceCents: 1300, format: '2D Laser' },
    // Today through +6 (next 7 days)
    { movieIdx: 0, hallIdx: 0, dayOffset: 0, hour: 18, priceCents: 1500, format: 'Dolby Atmos' },
    { movieIdx: 1, hallIdx: 0, dayOffset: 0, hour: 21, priceCents: 1600, format: '4K Laser' },
    { movieIdx: 2, hallIdx: 1, dayOffset: 0, hour: 19, priceCents: 1400, format: '35mm Print' },
    { movieIdx: 4, hallIdx: 2, dayOffset: 0, hour: 17, priceCents: 1200, format: '2D Laser' },
    { movieIdx: 3, hallIdx: 0, dayOffset: 1, hour: 18, priceCents: 1500, format: 'Dolby Atmos' },
    { movieIdx: 5, hallIdx: 1, dayOffset: 1, hour: 19, priceCents: 1400, format: '2D Laser' },
    { movieIdx: 6, hallIdx: 2, dayOffset: 1, hour: 20, priceCents: 1300, format: '2D Laser' },
    { movieIdx: 1, hallIdx: 0, dayOffset: 2, hour: 17, priceCents: 1500, format: '4K Laser' },
    { movieIdx: 7, hallIdx: 0, dayOffset: 2, hour: 21, priceCents: 1600, format: 'Dolby Atmos' },
    { movieIdx: 8, hallIdx: 1, dayOffset: 2, hour: 18, priceCents: 1400, format: '4K Laser' },
    { movieIdx: 9, hallIdx: 2, dayOffset: 3, hour: 16, priceCents: 1200, format: '2D Laser' },
    { movieIdx: 0, hallIdx: 0, dayOffset: 3, hour: 20, priceCents: 1500, format: 'Dolby Atmos' },
    { movieIdx: 4, hallIdx: 1, dayOffset: 3, hour: 19, priceCents: 1300, format: '2D Laser' },
    { movieIdx: 2, hallIdx: 0, dayOffset: 4, hour: 18, priceCents: 1500, format: '35mm Print' },
    { movieIdx: 6, hallIdx: 1, dayOffset: 4, hour: 20, priceCents: 1400, format: '2D Laser' },
    { movieIdx: 8, hallIdx: 2, dayOffset: 4, hour: 17, priceCents: 1300, format: '2D Laser' },
    { movieIdx: 5, hallIdx: 0, dayOffset: 5, hour: 19, priceCents: 1500, format: '4K Laser' },
    { movieIdx: 7, hallIdx: 1, dayOffset: 5, hour: 21, priceCents: 1500, format: 'Dolby Atmos' },
    { movieIdx: 3, hallIdx: 2, dayOffset: 5, hour: 18, priceCents: 1300, format: '2D Laser' },
    { movieIdx: 1, hallIdx: 0, dayOffset: 6, hour: 17, priceCents: 1600, format: '4K Laser' },
    { movieIdx: 9, hallIdx: 1, dayOffset: 6, hour: 19, priceCents: 1200, format: '2D Laser' },
    { movieIdx: 0, hallIdx: 2, dayOffset: 6, hour: 20, priceCents: 1400, format: '2D Laser' },
  ];

  const insertedShowtimes: Array<{
    id: number;
    movieId: number;
    hallId: number;
    startsAt: Date;
    endsAt: Date;
    priceCents: number;
    movieTitle: string;
    dayOffset: number;
  }> = [];

  for (const item of showtimeSchedule) {
    const movie = insertedMovies[item.movieIdx];
    const hall = insertedHalls[item.hallIdx];
    if (!movie || !hall) continue;

    const startsAt = makeUtcDate(item.dayOffset, item.hour, 0);
    const endsAt = new Date(startsAt.getTime() + (movie.durationMinutes + 20) * 60_000);

    const conflict = insertedShowtimes.some(
      (s) => s.hallId === hall.id && checkIntervalsOverlap(startsAt, endsAt, s.startsAt, s.endsAt),
    );
    if (conflict) continue;

    const [st] = await db
      .insert(showtimes)
      .values({
        movieId: movie.id,
        hallId: hall.id,
        startsAt,
        endsAt,
        priceCents: item.priceCents,
        language: movie.language,
        format: item.format,
      })
      .returning();
    if (st) {
      insertedShowtimes.push({
        id: st.id,
        movieId: st.movieId,
        hallId: st.hallId,
        startsAt: st.startsAt,
        endsAt: st.endsAt,
        priceCents: st.priceCents,
        movieTitle: movie.title,
        dayOffset: item.dayOffset,
      });
    }
  }

  // Seed historical and upcoming confirmed bookings so charts & My Tickets are populated
  const bookingPlans = [
    { showIdx: 0, user: customer1!, seatSlice: [2, 5], dayOffset: -3 },
    { showIdx: 1, user: customer2!, seatSlice: [1, 3], dayOffset: -2 },
    { showIdx: 2, user: customer1!, seatSlice: [10, 14], dayOffset: -1 },
    { showIdx: 3, user: customer2!, seatSlice: [4, 7], dayOffset: -1 },
    { showIdx: 4, user: customer1!, seatSlice: [12, 14], dayOffset: 0 },
    { showIdx: 5, user: customer2!, seatSlice: [20, 23], dayOffset: 0 },
    { showIdx: 6, user: customer1!, seatSlice: [0, 2], dayOffset: 0 },
  ];

  for (let i = 0; i < bookingPlans.length; i++) {
    const plan = bookingPlans[i]!;
    const st = insertedShowtimes[plan.showIdx];
    if (!st) continue;
    const hallSeats = hallSeatsMap.get(st.hallId) ?? [];
    const chosen = hallSeats.slice(plan.seatSlice[0], plan.seatSlice[1]);
    if (chosen.length === 0) continue;

    const price = calculateBookingPrice(
      st.priceCents,
      chosen.map((s) => (s.tier === 'VIP' ? 'VIP' : 'STANDARD')),
    );
    const createdAt = makeUtcDate(plan.dayOffset, 12 + i, 15);
    const receiptNumber = `LUM-${createdAt.getUTCFullYear()}-${String(1001 + i)}`;

    const [booking] = await db
      .insert(bookings)
      .values({
        receiptNumber,
        userId: plan.user.id,
        showtimeId: st.id,
        status: 'CONFIRMED',
        subtotalCents: price.subtotalCents,
        vipSurchargeCents: price.vipSurchargeCents,
        taxCents: price.taxCents,
        totalCents: price.totalCents,
        currency: 'USD',
        customerName: plan.user.name,
        customerEmail: plan.user.email,
        customerPhone: plan.user.phone,
        confirmedAt: createdAt,
        createdAt,
      })
      .returning();

    if (!booking) continue;

    for (const s of chosen) {
      await db.insert(bookingSeats).values({
        bookingId: booking.id,
        showtimeId: st.id,
        seatId: s.id,
        status: 'CONFIRMED',
        priceCents: st.priceCents + (s.tier === 'VIP' ? 500 : 0),
        createdAt,
      });
    }

    await db.insert(payments).values({
      bookingId: booking.id,
      provider: 'demo_card',
      providerRef: `ch_demo_${crypto.randomBytes(6).toString('hex')}`,
      amountCents: price.totalCents,
      currency: 'USD',
      status: 'SUCCEEDED',
      createdAt,
    });

    const ticketCode = `TKT-${String(1001 + i)}-${crypto.randomBytes(2).toString('hex').toUpperCase()}`;
    const qrToken = signQrToken({ ticketCode, bookingId: booking.id, showtimeId: st.id });

    await db.insert(tickets).values({
      bookingId: booking.id,
      showtimeId: st.id,
      ticketCode,
      qrToken,
      usedAt: plan.dayOffset < 0 ? createdAt : null,
      scannedByUserId: plan.dayOffset < 0 ? adminUser!.id : null,
      createdAt,
    });
  }

  // Seed authentic reviews
  if (insertedMovies[0] && insertedMovies[1] && insertedMovies[2] && customer1 && customer2) {
    await db.insert(reviews).values([
      {
        userId: customer1.id,
        movieId: insertedMovies[0].id,
        rating: 5,
        comment: 'Razor-sharp pacing and gorgeous rain-soaked cinematography on the 4K screen.',
      },
      {
        userId: customer2.id,
        movieId: insertedMovies[1].id,
        rating: 5,
        comment: 'The sound design in the salt flat sequence alone is worth a VIP seat.',
      },
      {
        userId: customer1.id,
        movieId: insertedMovies[2].id,
        rating: 4,
        comment: 'Quiet, warm, and deeply humane. The final live jazz take gave chills.',
      },
    ]);
  }

  // Seed notifications for demo customer & admin
  if (customer1 && adminUser) {
    await db.insert(notifications).values([
      {
        userId: customer1.id,
        type: 'BOOKING_CONFIRMED',
        title: 'Booking confirmed — Midnight Meridian',
        message: 'Your QR ticket is ready under My Tickets. Show it once at the entrance.',
        isRead: false,
      },
      {
        userId: customer1.id,
        type: 'NEW_MOVIE',
        title: 'New premiere: Glass Horizon',
        message: 'Now showing in Grand Auditorium with Dolby Atmos and 4K Laser projection.',
        isRead: false,
      },
      {
        userId: adminUser.id,
        type: 'BOOKING_CONFIRMED',
        title: 'Demo bookings seeded',
        message: `Admin console ready. Real owner email ${adminEmail} auto-promotes on Google Sign-In.`,
        isRead: false,
      },
    ]);

    await db.insert(auditLogs).values([
      {
        actorUserId: adminUser.id,
        actorEmail: adminUser.email,
        action: 'DEMO_SEED',
        entity: 'system',
        entityId: 'catalog',
        details: `Seeded ${insertedMovies.length} movies, ${insertedHalls.length} halls, ${insertedShowtimes.length} showtimes.`,
      },
    ]);
  }

  return {
    seeded: true,
    counts: {
      movies: insertedMovies.length,
      halls: insertedHalls.length,
      showtimes: insertedShowtimes.length,
      bookings: bookingPlans.length,
    },
  };
}
