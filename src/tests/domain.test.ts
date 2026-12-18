import crypto from 'node:crypto';
import Stripe from 'stripe';
import { describe, expect, it } from 'vitest';
import {
  calculateBookingPrice,
  checkIntervalsOverlap,
  extractYoutubeEmbedUrl,
  holdSeatsSchema,
  movieInputSchema,
  reviewSchema,
} from '../shared/schemas.ts';
import {
  signQrToken,
  verifyQrToken,
  verifyStripeWebhookSignature,
} from '../server/crypto.ts';
import { escapeCsvCell } from '../server/services.ts';

describe('Pricing & overlap domain logic', () => {
  it('calculates Standard + VIP pricing with server tax rounding', () => {
    const res = calculateBookingPrice(1500, ['STANDARD', 'VIP', 'VIP'], {
      taxRate: 0.08,
      vipSurchargeCents: 500,
      currency: 'USD',
    });
    expect(res.seatCount).toBe(3);
    expect(res.vipCount).toBe(2);
    expect(res.vipSurchargeCents).toBe(1000);
    expect(res.subtotalCents).toBe(5500);
    expect(res.taxCents).toBe(440);
    expect(res.totalCents).toBe(5940);
  });

  it('detects overlapping showtime intervals accurately', () => {
    const aStart = new Date('2026-12-20T18:00:00Z');
    const aEnd = new Date('2026-12-20T20:15:00Z');
    const bStart = new Date('2026-12-20T20:00:00Z');
    const bEnd = new Date('2026-12-20T22:00:00Z');
    const cStart = new Date('2026-12-20T20:15:00Z');
    const cEnd = new Date('2026-12-20T22:15:00Z');

    expect(checkIntervalsOverlap(aStart, aEnd, bStart, bEnd)).toBe(true);
    expect(checkIntervalsOverlap(aStart, aEnd, cStart, cEnd)).toBe(false);
  });
});

describe('HMAC QR token security', () => {
  it('signs and verifies a valid ticket payload', () => {
    const token = signQrToken({ ticketCode: 'TKT-42-AB12', bookingId: 42, showtimeId: 7 });
    const parsed = verifyQrToken(token);
    expect(parsed).toEqual({ ticketCode: 'TKT-42-AB12', bookingId: 42, showtimeId: 7 });
  });

  it('rejects tampered payloads and wrong secrets', () => {
    const token = signQrToken({ ticketCode: 'TKT-42-AB12', bookingId: 42, showtimeId: 7 });
    const tampered = token.slice(0, -4) + (token.endsWith('AAAA') ? 'BBBB' : 'AAAA');
    expect(verifyQrToken(tampered)).toBeNull();
    expect(verifyQrToken(token, crypto.randomBytes(32).toString('hex'))).toBeNull();
    expect(verifyQrToken('INVALID.TOKEN')).toBeNull();
  });
});

describe('Stripe webhook signature verification', () => {
  it('accepts properly signed test events and rejects tampered payloads', () => {
    const secret = 'whsec_test_unit_secret_12345';
    const stripe = new Stripe('sk_test_unit_placeholder');
    const payload = JSON.stringify({
      id: 'evt_test_001',
      type: 'checkout.session.completed',
      data: { object: { id: 'cs_test_123', metadata: { bookingId: '99' } } },
    });

    const header = stripe.webhooks.generateTestHeaderString({ payload, secret });
    const verified = verifyStripeWebhookSignature(
      Buffer.from(payload, 'utf8'),
      header,
      secret,
      stripe,
    );
    expect(verified.id).toBe('evt_test_001');
    expect(verified.type).toBe('checkout.session.completed');

    expect(() =>
      verifyStripeWebhookSignature(
        Buffer.from(payload.replace('99', '100'), 'utf8'),
        header,
        secret,
        stripe,
      ),
    ).toThrow();
  });
});

describe('Shared Zod validation & safety helpers', () => {
  it('caps seat selection to 8 seats and rejects empty arrays', () => {
    expect(holdSeatsSchema.safeParse({ showtimeId: 1, seatIds: [] }).success).toBe(false);
    expect(
      holdSeatsSchema.safeParse({ showtimeId: 1, seatIds: [1, 2, 3, 4, 5, 6, 7, 8, 9] }).success,
    ).toBe(false);
    expect(holdSeatsSchema.safeParse({ showtimeId: 1, seatIds: [1, 2] }).success).toBe(true);
  });

  it('allows only safe https YouTube trailer embeds', () => {
    expect(
      movieInputSchema.safeParse({
        title: 'Test',
        genre: 'Drama',
        durationMinutes: 95,
        language: 'EN',
        ageRating: 'PG',
        description: 'A thoughtful story about cinema.',
        trailerUrl: 'javascript:alert(1)',
      }).success,
    ).toBe(false);
    expect(extractYoutubeEmbedUrl('https://www.youtube.com/watch?v=aqz-KE-bpKQ')).toBe(
      'https://www.youtube-nocookie.com/embed/aqz-KE-bpKQ?rel=0&modestbranding=1',
    );
  });

  it('validates review bounds and neutralizes CSV formula injection', () => {
    expect(reviewSchema.safeParse({ movieId: 1, rating: 6, comment: 'Great!' }).success).toBe(
      false,
    );
    expect(escapeCsvCell('=SUM(A1:A10)')).toBe("'=SUM(A1:A10)");
    expect(escapeCsvCell('Hello, "Cinema"')).toBe('"Hello, ""Cinema"""');
  });
});
