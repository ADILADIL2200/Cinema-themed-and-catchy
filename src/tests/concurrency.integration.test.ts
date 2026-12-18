import 'dotenv/config';
import { and, eq, gte } from 'drizzle-orm';
import type Stripe from 'stripe';
import { describe, expect, it } from 'vitest';
import { db, pool } from '../db/index.ts';
import {
  bookings,
  bookingSeats,
  processedWebhookEvents,
  seats,
  showtimes,
  users,
} from '../db/schema.ts';
import {
  holdSeatsTransaction,
  processStripeWebhookEvent,
} from '../server/services.ts';

const hasDb = Boolean(process.env['SQL_HOST'] && process.env['SQL_DB_NAME']);

describe.skipIf(!hasDb)('PostgreSQL concurrency & webhook idempotency', () => {
  it('allows exactly 1 winner out of 50 parallel requests for the same seat', async () => {
    const [demoUser] = await db
      .select()
      .from(users)
      .where(eq(users.uid, 'demo-customer-lumiere'))
      .limit(1);
    const [show] = await db
      .select()
      .from(showtimes)
      .where(gte(showtimes.startsAt, new Date(Date.now() + 3600_000)))
      .limit(1);
    expect(demoUser).toBeTruthy();
    expect(show).toBeTruthy();

    // Pick a seat that is not currently confirmed in this showtime
    const hallSeats = await db.select().from(seats).where(eq(seats.hallId, show!.hallId));
    const taken = await db
      .select({ seatId: bookingSeats.seatId })
      .from(bookingSeats)
      .where(eq(bookingSeats.showtimeId, show!.id));
    const takenIds = new Set(taken.map((t) => t.seatId));
    const freeSeat = hallSeats.find((s) => !takenIds.has(s.id));
    expect(freeSeat).toBeTruthy();

    const attempts = Array.from({ length: 50 }, () =>
      holdSeatsTransaction({
        userId: demoUser!.id,
        userName: demoUser!.name,
        userEmail: demoUser!.email,
        userPhone: '',
        showtimeId: show!.id,
        seatIds: [freeSeat!.id],
      })
        .then((res) => ({ ok: true as const, bookingId: res.booking.id }))
        .catch((err: { status?: number }) => ({ ok: false as const, status: err.status ?? 500 })),
    );

    const results = await Promise.all(attempts);
    const winners = results.filter((r) => r.ok);
    const conflicts = results.filter((r) => !r.ok && r.status === 409);

    try {
      expect(winners.length).toBe(1);
      expect(conflicts.length).toBe(49);
    } finally {
      // Clean up the single winning test hold
      for (const w of winners) {
        await db
          .delete(bookingSeats)
          .where(and(eq(bookingSeats.bookingId, w.bookingId), eq(bookingSeats.seatId, freeSeat!.id)));
        await db.delete(bookings).where(eq(bookings.id, w.bookingId));
      }
    }
  });

  it('processes a Stripe webhook event ID exactly once (idempotency)', async () => {
    const eventId = `evt_idemp_test_${Date.now()}`;
    const fakeEvent = {
      id: eventId,
      type: 'charge.succeeded',
      data: { object: {} },
    } as unknown as Stripe.Event;

    try {
      const first = await processStripeWebhookEvent(fakeEvent);
      const second = await processStripeWebhookEvent(fakeEvent);
      expect(first.duplicate).toBe(false);
      expect(second.duplicate).toBe(true);
    } finally {
      await db.delete(processedWebhookEvents).where(eq(processedWebhookEvents.eventId, eventId));
      await pool.end();
    }
  });
});
