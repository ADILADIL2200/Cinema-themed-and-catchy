import crypto from 'node:crypto';
import { and, eq, inArray, lt, sql } from 'drizzle-orm';
import type Stripe from 'stripe';
import { db } from '../db/index.ts';
import {
  auditLogs,
  bookings,
  bookingSeats,
  halls,
  movies,
  notifications,
  payments,
  processedWebhookEvents,
  seats,
  showtimes,
  tickets,
  users,
} from '../db/schema.ts';
import {
  calculateBookingPrice,
  HOLD_DURATION_MINUTES,
  VIP_SURCHARGE_CENTS,
} from '../shared/schemas.ts';
import { signQrToken, verifyQrToken } from './crypto.ts';

const TAX_RATE = Number(process.env['TAX_RATE'] ?? '0.08');
const CURRENCY = (process.env['CURRENCY'] ?? 'USD').toUpperCase();

export class AppError extends Error {
  status: number;
  constructor(message: string, status = 400) {
    super(message);
    this.status = status;
  }
}

export async function writeAuditLog(params: {
  actorUserId?: number | null;
  actorEmail: string;
  action: string;
  entity: string;
  entityId?: string;
  details?: string;
}): Promise<void> {
  try {
    await db.insert(auditLogs).values({
      actorUserId: params.actorUserId ?? null,
      actorEmail: params.actorEmail,
      action: params.action,
      entity: params.entity,
      entityId: params.entityId ?? '',
      details: params.details ?? '',
    });
  } catch (err) {
    console.error('Audit log write failed:', err);
  }
}

/**
 * Pure domain transaction enforcing double-booking immunity at the PostgreSQL level:
 * 1. Locks the target showtime row (`FOR UPDATE`).
 * 2. Purges lazily expired HELD rows for the requested seats (scale-to-zero friendly).
 * 3. Inserts new `booking_seats` guarded by the UNIQUE (showtime_id, seat_id) constraint.
 * On contention (unique violation 23505), throws 409 Conflict cleanly.
 */
export async function holdSeatsTransaction(params: {
  userId: number;
  userName: string;
  userEmail: string;
  userPhone: string;
  showtimeId: number;
  seatIds: number[];
}) {
  const uniqueSeatIds = [...new Set(params.seatIds)];
  if (uniqueSeatIds.length === 0) {
    throw new AppError('Select at least one seat', 400);
  }

  try {
    return await db.transaction(async (tx) => {
      // Serialize concurrent hold attempts on this showtime
      const lockedShowtimeRows = await tx
        .select()
        .from(showtimes)
        .where(eq(showtimes.id, params.showtimeId))
        .for('update');

      const showtime = lockedShowtimeRows[0];
      if (!showtime) {
        throw new AppError('Showtime not found', 404);
      }
      if (new Date(showtime.startsAt).getTime() < Date.now() - 15 * 60_000) {
        throw new AppError('This screening has already started', 400);
      }

      // Verify all requested seats belong to this showtime's hall
      const seatRows = await tx
        .select()
        .from(seats)
        .where(and(eq(seats.hallId, showtime.hallId), inArray(seats.id, uniqueSeatIds)));

      if (seatRows.length !== uniqueSeatIds.length) {
        throw new AppError('One or more selected seats do not belong to this hall', 400);
      }

      const now = new Date();
      const expiresAt = new Date(now.getTime() + HOLD_DURATION_MINUTES * 60_000);

      // Lazy expiry cleanup: any HELD seat with hold_expires_at < NOW() is free to reclaim.
      const expiredSeats = await tx
        .select({ bookingId: bookingSeats.bookingId })
        .from(bookingSeats)
        .where(
          and(
            eq(bookingSeats.showtimeId, params.showtimeId),
            inArray(bookingSeats.seatId, uniqueSeatIds),
            eq(bookingSeats.status, 'HELD'),
            lt(bookingSeats.holdExpiresAt, now),
          ),
        );

      if (expiredSeats.length > 0) {
        await tx
          .delete(bookingSeats)
          .where(
            and(
              eq(bookingSeats.showtimeId, params.showtimeId),
              inArray(bookingSeats.seatId, uniqueSeatIds),
              eq(bookingSeats.status, 'HELD'),
              lt(bookingSeats.holdExpiresAt, now),
            ),
          );
        const expiredBookingIds = [...new Set(expiredSeats.map((e) => e.bookingId))];
        await tx
          .update(bookings)
          .set({ status: 'EXPIRED' })
          .where(and(inArray(bookings.id, expiredBookingIds), eq(bookings.status, 'HELD')));
      }

      // Check for any remaining active hold or confirmed seat (belt + suspenders)
      const conflicting = await tx
        .select({ seatId: bookingSeats.seatId, status: bookingSeats.status })
        .from(bookingSeats)
        .where(
          and(
            eq(bookingSeats.showtimeId, params.showtimeId),
            inArray(bookingSeats.seatId, uniqueSeatIds),
          ),
        )
        .for('update');

      if (conflicting.length > 0) {
        throw new AppError('One or more selected seats were just taken. Please pick others.', 409);
      }

      // Server-side authoritative pricing
      const price = calculateBookingPrice(
        showtime.priceCents,
        seatRows.map((s) => (s.tier === 'VIP' ? 'VIP' : 'STANDARD')),
        { taxRate: TAX_RATE, currency: CURRENCY },
      );

      const receiptNumber = `LUM-${now.getUTCFullYear()}-${crypto
        .randomBytes(3)
        .toString('hex')
        .toUpperCase()}`;

      const [booking] = await tx
        .insert(bookings)
        .values({
          receiptNumber,
          userId: params.userId,
          showtimeId: params.showtimeId,
          status: 'HELD',
          subtotalCents: price.subtotalCents,
          vipSurchargeCents: price.vipSurchargeCents,
          taxCents: price.taxCents,
          totalCents: price.totalCents,
          currency: price.currency,
          customerName: params.userName,
          customerEmail: params.userEmail,
          customerPhone: params.userPhone,
          holdExpiresAt: expiresAt,
        })
        .returning();

      if (!booking) {
        throw new AppError('Could not create booking hold', 500);
      }

      await tx.insert(bookingSeats).values(
        seatRows.map((seat) => ({
          bookingId: booking.id,
          showtimeId: params.showtimeId,
          seatId: seat.id,
          status: 'HELD',
          holdExpiresAt: expiresAt,
          priceCents: showtime.priceCents + (seat.tier === 'VIP' ? VIP_SURCHARGE_CENTS : 0),
        })),
      );

      return {
        booking,
        seats: seatRows.map((s) => ({
          id: s.id,
          label: `${s.rowLabel}${s.seatNumber}`,
          tier: s.tier,
        })),
        price,
        holdExpiresAt: expiresAt.toISOString(),
      };
    });
  } catch (err: unknown) {
    if (err instanceof AppError) throw err;
    const pgCode =
      (err as { code?: string; cause?: { code?: string } })?.code ??
      (err as { cause?: { code?: string } })?.cause?.code;
    if (pgCode === '23505') {
      throw new AppError('One or more selected seats were just taken. Please pick others.', 409);
    }
    console.error('holdSeatsTransaction failed:', err);
    throw new AppError('Unable to lock seats right now. Please retry.', 500);
  }
}

/**
 * Confirms a held booking inside a transaction, creating the payment record,
 * HMAC-signed single-use QR ticket, customer/admin notifications, and low-seat alert.
 */
export async function confirmBookingPayment(params: {
  bookingId: number;
  provider: 'stripe_test' | 'demo_card';
  providerRef: string;
  customerName?: string;
  customerPhone?: string;
  expectedUserId?: number;
}) {
  return await db.transaction(async (tx) => {
    const locked = await tx
      .select()
      .from(bookings)
      .where(eq(bookings.id, params.bookingId))
      .for('update');

    const booking = locked[0];
    if (!booking) {
      throw new AppError('Booking not found', 404);
    }
    if (params.expectedUserId !== undefined && booking.userId !== params.expectedUserId) {
      throw new AppError('Not authorized to access this booking', 403);
    }

    // Idempotent return if already confirmed
    if (booking.status === 'CONFIRMED') {
      const [existingTicket] = await tx
        .select()
        .from(tickets)
        .where(eq(tickets.bookingId, booking.id));
      const [existingPayment] = await tx
        .select()
        .from(payments)
        .where(eq(payments.bookingId, booking.id));
      return { booking, ticket: existingTicket ?? null, payment: existingPayment ?? null };
    }

    if (booking.status !== 'HELD') {
      throw new AppError(`Booking cannot be paid (status: ${booking.status})`, 400);
    }

    const now = new Date();
    if (booking.holdExpiresAt && new Date(booking.holdExpiresAt).getTime() < now.getTime()) {
      await tx.delete(bookingSeats).where(eq(bookingSeats.bookingId, booking.id));
      await tx.update(bookings).set({ status: 'EXPIRED' }).where(eq(bookings.id, booking.id));
      throw new AppError('Your 10-minute seat hold expired. Please select seats again.', 409);
    }

    const updatedRows = await tx
      .update(bookings)
      .set({
        status: 'CONFIRMED',
        confirmedAt: now,
        holdExpiresAt: null,
        customerName: params.customerName?.trim() || booking.customerName,
        customerPhone: params.customerPhone?.trim() ?? booking.customerPhone,
      })
      .where(eq(bookings.id, booking.id))
      .returning();

    const updatedBooking = updatedRows[0]!;

    await tx
      .update(bookingSeats)
      .set({ status: 'CONFIRMED', holdExpiresAt: null })
      .where(eq(bookingSeats.bookingId, booking.id));

    const [payment] = await tx
      .insert(payments)
      .values({
        bookingId: booking.id,
        provider: params.provider,
        providerRef: params.providerRef,
        amountCents: updatedBooking.totalCents,
        currency: updatedBooking.currency,
        status: 'SUCCEEDED',
      })
      .returning();

    const ticketCode = `TKT-${booking.id}-${crypto.randomBytes(3).toString('hex').toUpperCase()}`;
    const qrToken = signQrToken({
      ticketCode,
      bookingId: booking.id,
      showtimeId: booking.showtimeId,
    });

    const [ticket] = await tx
      .insert(tickets)
      .values({
        bookingId: booking.id,
        showtimeId: booking.showtimeId,
        ticketCode,
        qrToken,
      })
      .returning();

    const [showMeta] = await tx
      .select({
        movieTitle: movies.title,
        hallName: halls.name,
        hallId: halls.id,
        startsAt: showtimes.startsAt,
      })
      .from(showtimes)
      .innerJoin(movies, eq(showtimes.movieId, movies.id))
      .innerJoin(halls, eq(showtimes.hallId, halls.id))
      .where(eq(showtimes.id, booking.showtimeId));

    // Customer notification
    await tx.insert(notifications).values({
      userId: booking.userId,
      bookingId: booking.id,
      type: 'BOOKING_CONFIRMED',
      title: `Ticket confirmed — ${showMeta?.movieTitle ?? 'Screening'}`,
      message: `Receipt #${updatedBooking.receiptNumber}. Present your QR code once at ${
        showMeta?.hallName ?? 'the entrance'
      }.`,
    });

    // Notify admins about new booking (and low seats if < 20% remaining)
    const admins = await tx.select({ id: users.id }).from(users).where(eq(users.role, 'ADMIN'));
    if (admins.length > 0 && showMeta) {
      await tx.insert(notifications).values(
        admins.map((a) => ({
          userId: a.id,
          bookingId: booking.id,
          type: 'BOOKING_CONFIRMED',
          title: `New booking #${updatedBooking.receiptNumber}`,
          message: `${updatedBooking.customerName} booked ${showMeta.movieTitle}.`,
        })),
      );

      const [{ totalSeats }] = await tx
        .select({ totalSeats: sql<number>`count(*)::int` })
        .from(seats)
        .where(eq(seats.hallId, showMeta.hallId));
      const [{ takenSeats }] = await tx
        .select({ takenSeats: sql<number>`count(*)::int` })
        .from(bookingSeats)
        .where(
          and(
            eq(bookingSeats.showtimeId, booking.showtimeId),
            eq(bookingSeats.status, 'CONFIRMED'),
          ),
        );

      if ((totalSeats ?? 0) > 0 && (takenSeats ?? 0) / (totalSeats ?? 1) >= 0.8) {
        await tx.insert(notifications).values(
          admins.map((a) => ({
            userId: a.id,
            bookingId: booking.id,
            type: 'LOW_SEAT',
            title: `Low seats — ${showMeta.movieTitle}`,
            message: `${(totalSeats ?? 0) - (takenSeats ?? 0)} seats remaining in ${showMeta.hallName}.`,
          })),
        );
      }
    }

    return { booking: updatedBooking, ticket, payment };
  });
}

/**
 * Idempotent Stripe webhook event handler keyed on processed_webhook_events.event_id.
 */
export async function processStripeWebhookEvent(event: Stripe.Event): Promise<{
  duplicate: boolean;
  handled: boolean;
}> {
  const inserted = await db
    .insert(processedWebhookEvents)
    .values({ eventId: event.id, eventType: event.type })
    .onConflictDoNothing()
    .returning();

  if (inserted.length === 0) {
    return { duplicate: true, handled: false };
  }

  if (event.type === 'checkout.session.completed') {
    const session = event.data.object as Stripe.Checkout.Session;
    const bookingIdRaw = session.metadata?.['bookingId'];
    const bookingId = Number(bookingIdRaw);
    if (Number.isInteger(bookingId) && bookingId > 0) {
      await confirmBookingPayment({
        bookingId,
        provider: 'stripe_test',
        providerRef: session.id,
      });
      return { duplicate: false, handled: true };
    }
  }

  if (event.type === 'checkout.session.expired' || event.type === 'payment_intent.payment_failed') {
    const obj = event.data.object as { metadata?: Record<string, string> };
    const bookingId = Number(obj.metadata?.['bookingId']);
    if (Number.isInteger(bookingId) && bookingId > 0) {
      const [b] = await db.select().from(bookings).where(eq(bookings.id, bookingId));
      if (b && b.status === 'HELD') {
        await db.delete(bookingSeats).where(eq(bookingSeats.bookingId, bookingId));
        await db.update(bookings).set({ status: 'EXPIRED' }).where(eq(bookings.id, bookingId));
        await db.insert(notifications).values({
          userId: b.userId,
          bookingId: b.id,
          type: 'PAYMENT_FAILED',
          title: 'Payment not completed',
          message: `Your hold for receipt #${b.receiptNumber} was released. You can retry anytime.`,
        });
      }
      return { duplicate: false, handled: true };
    }
  }

  return { duplicate: false, handled: false };
}

/**
 * Atomic single-use QR entry scanner: verifies HMAC signature and marks used_at exactly once.
 */
export async function scanAndUseTicket(token: string, adminUserId: number) {
  const verified = verifyQrToken(token);
  if (!verified) {
    throw new AppError('Invalid or tampered QR ticket signature', 400);
  }

  const [existing] = await db
    .select({
      ticketId: tickets.id,
      ticketCode: tickets.ticketCode,
      bookingId: tickets.bookingId,
      showtimeId: tickets.showtimeId,
      usedAt: tickets.usedAt,
      customerName: bookings.customerName,
      receiptNumber: bookings.receiptNumber,
      bookingStatus: bookings.status,
      movieTitle: movies.title,
      hallName: halls.name,
      startsAt: showtimes.startsAt,
    })
    .from(tickets)
    .innerJoin(bookings, eq(tickets.bookingId, bookings.id))
    .innerJoin(showtimes, eq(tickets.showtimeId, showtimes.id))
    .innerJoin(movies, eq(showtimes.movieId, movies.id))
    .innerJoin(halls, eq(showtimes.hallId, halls.id))
    .where(and(eq(tickets.ticketCode, verified.ticketCode), eq(tickets.showtimeId, verified.showtimeId)));

  if (!existing) {
    throw new AppError('Ticket not found in database', 404);
  }
  if (existing.bookingStatus !== 'CONFIRMED') {
    throw new AppError(`Ticket is not valid (booking status: ${existing.bookingStatus})`, 409);
  }

  // Atomic conditional UPDATE prevents double entry if two doors scan simultaneously
  const updated = await db
    .update(tickets)
    .set({ usedAt: new Date(), scannedByUserId: adminUserId })
    .where(and(eq(tickets.id, existing.ticketId), sql`${tickets.usedAt} IS NULL`))
    .returning();

  if (updated.length === 0) {
    throw new AppError(
      `Ticket already USED at ${existing.usedAt ? new Date(existing.usedAt).toISOString() : 'earlier time'}`,
      409,
    );
  }

  return {
    valid: true,
    ticketCode: existing.ticketCode,
    receiptNumber: existing.receiptNumber,
    customerName: existing.customerName,
    movieTitle: existing.movieTitle,
    hallName: existing.hallName,
    startsAt: existing.startsAt,
    usedAt: updated[0]!.usedAt,
  };
}

/**
 * Single scale-to-zero maintenance task called by Cloud Scheduler or GitHub Actions cron.
 * Cleans up lazily expired holds and fires hold-expiring notifications once per invocation.
 */
export async function runMaintenanceSweep() {
  const now = new Date();
  const soon = new Date(now.getTime() + 2 * 60_000);

  const expiredRows = await db
    .delete(bookingSeats)
    .where(and(eq(bookingSeats.status, 'HELD'), lt(bookingSeats.holdExpiresAt, now)))
    .returning({ bookingId: bookingSeats.bookingId });

  const expiredIds = [...new Set(expiredRows.map((r) => r.bookingId))];
  let expiredBookingsCount = 0;
  if (expiredIds.length > 0) {
    const res = await db
      .update(bookings)
      .set({ status: 'EXPIRED' })
      .where(and(inArray(bookings.id, expiredIds), eq(bookings.status, 'HELD')))
      .returning({ id: bookings.id });
    expiredBookingsCount = res.length;
  }

  const expiringSoon = await db
    .select({ id: bookings.id, userId: bookings.userId, receiptNumber: bookings.receiptNumber })
    .from(bookings)
    .where(
      and(
        eq(bookings.status, 'HELD'),
        sql`${bookings.holdExpiresAt} > ${now} AND ${bookings.holdExpiresAt} <= ${soon}`,
      ),
    );

  let alertsSent = 0;
  for (const b of expiringSoon) {
    const existingAlert = await db
      .select({ id: notifications.id })
      .from(notifications)
      .where(and(eq(notifications.bookingId, b.id), eq(notifications.type, 'HOLD_EXPIRING')))
      .limit(1);
    if (existingAlert.length === 0) {
      await db.insert(notifications).values({
        userId: b.userId,
        bookingId: b.id,
        type: 'HOLD_EXPIRING',
        title: 'Seat hold expiring soon',
        message: `Complete checkout for #${b.receiptNumber} within 2 minutes to keep your seats.`,
      });
      alertsSent++;
    }
  }

  return { releasedSeats: expiredRows.length, expiredBookings: expiredBookingsCount, alertsSent };
}

export function escapeCsvCell(value: unknown): string {
  const str = String(value ?? '');
  const safe = /^[=+\-@\t\r]/.test(str) ? `'${str}` : str;
  if (safe.includes(',') || safe.includes('"') || safe.includes('\n')) {
    return `"${safe.replace(/"/g, '""')}"`;
  }
  return safe;
}
