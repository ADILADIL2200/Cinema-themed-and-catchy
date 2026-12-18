import { z } from 'zod';

/**
 * Shared Zod schemas & domain math used by both the React frontend and Express API.
 * Keeping validation and pricing contracts in one module guarantees client/server parity.
 */

export const SUPPORTED_LANGUAGES = ['EN', 'FR'] as const;
export type AppLocale = (typeof SUPPORTED_LANGUAGES)[number];

export const SEAT_TIERS = ['STANDARD', 'VIP'] as const;
export type SeatTier = (typeof SEAT_TIERS)[number];

export const BOOKING_STATUSES = [
  'HELD',
  'CONFIRMED',
  'CANCELLED',
  'REFUNDED',
  'EXPIRED',
] as const;
export type BookingStatus = (typeof BOOKING_STATUSES)[number];

export const HOLD_DURATION_MINUTES = 10;
export const DEFAULT_TAX_RATE = 0.08;
export const VIP_SURCHARGE_CENTS = 500; // +$5.00 per VIP seat

const safeHttpOrRelativeUrl = z
  .string()
  .trim()
  .refine(
    (val) => {
      if (val === '') return true;
      if (val.startsWith('/src/assets/') || val.startsWith('/uploads/') || val.startsWith('poster:')) {
        return true;
      }
      try {
        const parsed = new URL(val);
        return parsed.protocol === 'https:' || parsed.protocol === 'http:';
      } catch {
        return false;
      }
    },
    { message: 'Must be a valid http(s) URL or local asset path' },
  );

const safeYoutubeEmbedUrl = z
  .string()
  .trim()
  .refine(
    (val) => {
      if (val === '') return true;
      try {
        const parsed = new URL(val);
        const host = parsed.hostname.replace(/^www\./, '');
        return (
          parsed.protocol === 'https:' &&
          (host === 'youtube.com' ||
            host === 'youtube-nocookie.com' ||
            host === 'youtu.be')
        );
      } catch {
        return false;
      }
    },
    { message: 'Trailer URL must be an https YouTube link' },
  );

export const demoLoginSchema = z.object({
  role: z.enum(['USER', 'ADMIN']),
});

export const registerSchema = z.object({
  name: z.string().trim().min(2, 'Name must be at least 2 characters').max(80),
  email: z.string().trim().toLowerCase().email('Enter a valid email address').max(160),
  password: z
    .string()
    .min(8, 'Password must be at least 8 characters')
    .max(128, 'Password is too long'),
  phone: z.string().trim().max(24).optional().default(''),
});

export const loginSchema = z.object({
  email: z.string().trim().toLowerCase().email('Enter a valid email address'),
  password: z.string().min(1, 'Enter your password').max(128),
});

export const changePasswordSchema = z.object({
  currentPassword: z.string().min(1, 'Enter your current password').max(128),
  newPassword: z
    .string()
    .min(8, 'New password must be at least 8 characters')
    .max(128, 'Password is too long'),
});

export const profileUpdateSchema = z.object({
  name: z.string().trim().min(2, 'Name must be at least 2 characters').max(80),
  phone: z.string().trim().max(24).optional().default(''),
});

export const holdSeatsSchema = z.object({
  showtimeId: z.number().int().positive(),
  seatIds: z
    .array(z.number().int().positive())
    .min(1, 'Select at least 1 seat')
    .max(8, 'Maximum 8 seats per booking'),
});

export const checkoutSchema = z.object({
  bookingId: z.number().int().positive(),
  mode: z.enum(['stripe', 'demo_card']).default('demo_card'),
  customerName: z.string().trim().min(2).max(80).optional(),
  customerPhone: z.string().trim().max(24).optional(),
});

export const reviewSchema = z.object({
  movieId: z.number().int().positive(),
  rating: z.number().int().min(1).max(5),
  comment: z.string().trim().min(3, 'Please write a short comment').max(600),
});

export const movieInputSchema = z.object({
  title: z.string().trim().min(1).max(120),
  genre: z.string().trim().min(2).max(40),
  durationMinutes: z.number().int().min(30).max(360),
  language: z.string().trim().min(2).max(20),
  ageRating: z.string().trim().min(1).max(16),
  description: z.string().trim().min(10).max(1000),
  director: z.string().trim().max(80).optional().default(''),
  releaseYear: z.number().int().min(1900).max(2035).optional().default(2026),
  posterUrl: safeHttpOrRelativeUrl.optional().default('poster:midnight-gold'),
  trailerUrl: safeYoutubeEmbedUrl.optional().default(''),
  isFeatured: z.boolean().optional().default(false),
});

export const hallInputSchema = z.object({
  name: z.string().trim().min(2).max(60),
  description: z.string().trim().max(200).optional().default(''),
  rows: z.number().int().min(3).max(12),
  seatsPerRow: z.number().int().min(4).max(16),
  vipRows: z.array(z.string().trim().min(1).max(2)).optional().default(['A', 'B']),
});

export const showtimeInputSchema = z.object({
  movieId: z.number().int().positive(),
  hallId: z.number().int().positive(),
  startsAt: z.string().datetime({ offset: true }).or(z.string().min(10)),
  priceCents: z.number().int().min(100).max(50000),
  language: z.string().trim().min(2).max(20).optional().default('EN'),
  format: z.string().trim().min(2).max(20).optional().default('2D Laser'),
});

export const scanTicketSchema = z.object({
  token: z.string().trim().min(6, 'Enter or paste a valid ticket QR token').max(512),
});

export const sendNotificationSchema = z.object({
  targetUserId: z.number().int().positive().nullable().optional(),
  type: z
    .enum([
      'BOOKING_CONFIRMED',
      'PAYMENT_FAILED',
      'HOLD_EXPIRING',
      'SHOWTIME_CHANGED',
      'REFUND_PROCESSED',
      'NEW_MOVIE',
      'ANNOUNCEMENT',
      'LOW_SEAT',
    ])
    .default('ANNOUNCEMENT'),
  title: z.string().trim().min(2).max(120),
  message: z.string().trim().min(4).max(600),
});

export const userBlockSchema = z.object({
  isBlocked: z.boolean(),
});

export interface PriceBreakdown {
  subtotalCents: number;
  vipSurchargeCents: number;
  taxCents: number;
  totalCents: number;
  seatCount: number;
  vipCount: number;
  currency: string;
  taxRate: number;
}

/**
 * Authoritative pricing formula executed on the server (and mirrored for live UI preview).
 * Server never trusts prices supplied by the browser.
 */
export function calculateBookingPrice(
  basePriceCents: number,
  seatTiers: ReadonlyArray<SeatTier>,
  options: { taxRate?: number; vipSurchargeCents?: number; currency?: string } = {},
): PriceBreakdown {
  const taxRate = options.taxRate ?? DEFAULT_TAX_RATE;
  const vipSurcharge = options.vipSurchargeCents ?? VIP_SURCHARGE_CENTS;
  const currency = options.currency ?? 'USD';

  const seatCount = seatTiers.length;
  const vipCount = seatTiers.filter((t) => t === 'VIP').length;
  const baseSubtotal = basePriceCents * seatCount;
  const vipSurchargeCents = vipCount * vipSurcharge;
  const subtotalCents = baseSubtotal + vipSurchargeCents;
  const taxCents = Math.round(subtotalCents * taxRate);
  const totalCents = subtotalCents + taxCents;

  return {
    subtotalCents,
    vipSurchargeCents,
    taxCents,
    totalCents,
    seatCount,
    vipCount,
    currency,
    taxRate,
  };
}

export function formatMoney(cents: number, currency = 'USD', locale: AppLocale = 'EN'): string {
  const intlLocale = locale === 'FR' ? 'fr-FR' : 'en-US';
  return new Intl.NumberFormat(intlLocale, {
    style: 'currency',
    currency,
    minimumFractionDigits: 2,
  }).format(cents / 100);
}

export function formatDuration(minutes: number): string {
  const h = Math.floor(minutes / 60);
  const m = minutes % 60;
  return h > 0 ? `${h}h ${String(m).padStart(2, '0')}m` : `${m}m`;
}

export function extractYoutubeEmbedUrl(rawUrl: string | null | undefined): string | null {
  if (!rawUrl) return null;
  try {
    const url = new URL(rawUrl);
    const host = url.hostname.replace(/^www\./, '');
    let videoId = '';
    if (host === 'youtu.be') {
      videoId = url.pathname.slice(1).split('/')[0] ?? '';
    } else if (host === 'youtube.com' || host === 'youtube-nocookie.com') {
      if (url.pathname.startsWith('/embed/')) {
        videoId = url.pathname.split('/embed/')[1]?.split('/')[0] ?? '';
      } else {
        videoId = url.searchParams.get('v') ?? '';
      }
    }
    if (!/^[a-zA-Z0-9_-]{6,15}$/.test(videoId)) return null;
    return `https://www.youtube-nocookie.com/embed/${videoId}?rel=0&modestbranding=1`;
  } catch {
    return null;
  }
}

export function checkIntervalsOverlap(
  aStart: Date,
  aEnd: Date,
  bStart: Date,
  bEnd: Date,
): boolean {
  return aStart.getTime() < bEnd.getTime() && bStart.getTime() < aEnd.getTime();
}
