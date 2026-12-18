import { relations } from 'drizzle-orm';
import {
  boolean,
  index,
  integer,
  pgTable,
  serial,
  text,
  timestamp,
  uniqueIndex,
} from 'drizzle-orm/pg-core';

export const users = pgTable(
  'users',
  {
    id: serial('id').primaryKey(),
    uid: text('uid').notNull().unique(),
    email: text('email').notNull(),
    name: text('name').notNull(),
    phone: text('phone').notNull().default(''),
    avatarUrl: text('avatar_url').notNull().default(''),
    role: text('role').notNull().default('USER'), // 'USER' | 'ADMIN'
    passwordHash: text('password_hash'),
    failedLoginAttempts: integer('failed_login_attempts').notNull().default(0),
    lockedUntil: timestamp('locked_until', { withTimezone: true }),
    isBlocked: boolean('is_blocked').notNull().default(false),
    isDemoAccount: boolean('is_demo_account').notNull().default(false),
    createdAt: timestamp('created_at').defaultNow().notNull(),
  },
  (table) => [index('users_email_idx').on(table.email)],
);

export const movies = pgTable(
  'movies',
  {
    id: serial('id').primaryKey(),
    title: text('title').notNull(),
    genre: text('genre').notNull(),
    durationMinutes: integer('duration_minutes').notNull(),
    language: text('language').notNull().default('EN'),
    ageRating: text('age_rating').notNull().default('PG-13'),
    description: text('description').notNull(),
    director: text('director').notNull().default(''),
    releaseYear: integer('release_year').notNull().default(2026),
    posterUrl: text('poster_url').notNull(),
    trailerUrl: text('trailer_url').notNull().default(''),
    isFeatured: boolean('is_featured').notNull().default(false),
    createdAt: timestamp('created_at').defaultNow().notNull(),
  },
  (table) => [index('movies_genre_idx').on(table.genre)],
);

export const halls = pgTable('halls', {
  id: serial('id').primaryKey(),
  name: text('name').notNull().unique(),
  description: text('description').notNull().default(''),
  rowsCount: integer('rows_count').notNull(),
  seatsPerRow: integer('seats_per_row').notNull(),
  createdAt: timestamp('created_at').defaultNow().notNull(),
});

export const seats = pgTable(
  'seats',
  {
    id: serial('id').primaryKey(),
    hallId: integer('hall_id')
      .notNull()
      .references(() => halls.id, { onDelete: 'cascade' }),
    rowLabel: text('row_label').notNull(),
    seatNumber: integer('seat_number').notNull(),
    tier: text('tier').notNull().default('STANDARD'), // 'STANDARD' | 'VIP'
  },
  (table) => [
    uniqueIndex('seats_hall_row_num_uniq').on(table.hallId, table.rowLabel, table.seatNumber),
    index('seats_hall_idx').on(table.hallId),
  ],
);

export const showtimes = pgTable(
  'showtimes',
  {
    id: serial('id').primaryKey(),
    movieId: integer('movie_id')
      .notNull()
      .references(() => movies.id, { onDelete: 'cascade' }),
    hallId: integer('hall_id')
      .notNull()
      .references(() => halls.id, { onDelete: 'cascade' }),
    startsAt: timestamp('starts_at', { withTimezone: true }).notNull(),
    endsAt: timestamp('ends_at', { withTimezone: true }).notNull(),
    priceCents: integer('price_cents').notNull(),
    language: text('language').notNull().default('EN'),
    format: text('format').notNull().default('2D Laser'),
    createdAt: timestamp('created_at').defaultNow().notNull(),
  },
  (table) => [
    index('showtimes_movie_idx').on(table.movieId),
    index('showtimes_hall_starts_idx').on(table.hallId, table.startsAt),
    index('showtimes_starts_idx').on(table.startsAt),
  ],
);

export const bookings = pgTable(
  'bookings',
  {
    id: serial('id').primaryKey(),
    receiptNumber: text('receipt_number').notNull().unique(),
    userId: integer('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    showtimeId: integer('showtime_id')
      .notNull()
      .references(() => showtimes.id, { onDelete: 'cascade' }),
    status: text('status').notNull().default('HELD'), // HELD | CONFIRMED | CANCELLED | REFUNDED | EXPIRED
    subtotalCents: integer('subtotal_cents').notNull(),
    vipSurchargeCents: integer('vip_surcharge_cents').notNull().default(0),
    taxCents: integer('tax_cents').notNull(),
    totalCents: integer('total_cents').notNull(),
    currency: text('currency').notNull().default('USD'),
    customerName: text('customer_name').notNull(),
    customerEmail: text('customer_email').notNull(),
    customerPhone: text('customer_phone').notNull().default(''),
    holdExpiresAt: timestamp('hold_expires_at', { withTimezone: true }),
    confirmedAt: timestamp('confirmed_at', { withTimezone: true }),
    createdAt: timestamp('created_at').defaultNow().notNull(),
  },
  (table) => [
    index('bookings_user_idx').on(table.userId),
    index('bookings_showtime_idx').on(table.showtimeId),
    index('bookings_status_idx').on(table.status),
    index('bookings_created_idx').on(table.createdAt),
  ],
);

export const bookingSeats = pgTable(
  'booking_seats',
  {
    id: serial('id').primaryKey(),
    bookingId: integer('booking_id')
      .notNull()
      .references(() => bookings.id, { onDelete: 'cascade' }),
    showtimeId: integer('showtime_id')
      .notNull()
      .references(() => showtimes.id, { onDelete: 'cascade' }),
    seatId: integer('seat_id')
      .notNull()
      .references(() => seats.id, { onDelete: 'cascade' }),
    status: text('status').notNull().default('HELD'), // HELD | CONFIRMED
    holdExpiresAt: timestamp('hold_expires_at', { withTimezone: true }),
    priceCents: integer('price_cents').notNull(),
    createdAt: timestamp('created_at').defaultNow().notNull(),
  },
  (table) => [
    // DB-level concurrency guarantee: at most ONE active row per (showtime, seat).
    // Lazily expired HELD rows are deleted inside the transaction before inserting a new hold.
    uniqueIndex('booking_seats_showtime_seat_uniq').on(table.showtimeId, table.seatId),
    index('booking_seats_booking_idx').on(table.bookingId),
    index('booking_seats_expiry_idx').on(table.status, table.holdExpiresAt),
  ],
);

export const payments = pgTable(
  'payments',
  {
    id: serial('id').primaryKey(),
    bookingId: integer('booking_id')
      .notNull()
      .unique()
      .references(() => bookings.id, { onDelete: 'cascade' }),
    provider: text('provider').notNull(), // 'stripe_test' | 'demo_card'
    providerRef: text('provider_ref').notNull(),
    amountCents: integer('amount_cents').notNull(),
    currency: text('currency').notNull().default('USD'),
    status: text('status').notNull().default('SUCCEEDED'), // PENDING | SUCCEEDED | FAILED | REFUNDED
    createdAt: timestamp('created_at').defaultNow().notNull(),
  },
  (table) => [index('payments_provider_ref_idx').on(table.providerRef)],
);

export const tickets = pgTable(
  'tickets',
  {
    id: serial('id').primaryKey(),
    bookingId: integer('booking_id')
      .notNull()
      .unique()
      .references(() => bookings.id, { onDelete: 'cascade' }),
    showtimeId: integer('showtime_id')
      .notNull()
      .references(() => showtimes.id, { onDelete: 'cascade' }),
    ticketCode: text('ticket_code').notNull().unique(),
    qrToken: text('qr_token').notNull().unique(),
    usedAt: timestamp('used_at', { withTimezone: true }),
    scannedByUserId: integer('scanned_by_user_id').references(() => users.id, {
      onDelete: 'set null',
    }),
    createdAt: timestamp('created_at').defaultNow().notNull(),
  },
  (table) => [index('tickets_showtime_idx').on(table.showtimeId)],
);

export const notifications = pgTable(
  'notifications',
  {
    id: serial('id').primaryKey(),
    userId: integer('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    bookingId: integer('booking_id').references(() => bookings.id, {
      onDelete: 'set null',
    }),
    type: text('type').notNull(),
    title: text('title').notNull(),
    message: text('message').notNull(),
    isRead: boolean('is_read').notNull().default(false),
    createdAt: timestamp('created_at').defaultNow().notNull(),
  },
  (table) => [
    index('notifications_user_read_idx').on(table.userId, table.isRead),
    index('notifications_created_idx').on(table.createdAt),
  ],
);

export const reviews = pgTable(
  'reviews',
  {
    id: serial('id').primaryKey(),
    userId: integer('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    movieId: integer('movie_id')
      .notNull()
      .references(() => movies.id, { onDelete: 'cascade' }),
    rating: integer('rating').notNull(),
    comment: text('comment').notNull(),
    createdAt: timestamp('created_at').defaultNow().notNull(),
  },
  (table) => [
    uniqueIndex('reviews_user_movie_uniq').on(table.userId, table.movieId),
    index('reviews_movie_idx').on(table.movieId),
  ],
);

export const auditLogs = pgTable(
  'audit_logs',
  {
    id: serial('id').primaryKey(),
    actorUserId: integer('actor_user_id').references(() => users.id, {
      onDelete: 'set null',
    }),
    actorEmail: text('actor_email').notNull(),
    action: text('action').notNull(),
    entity: text('entity').notNull(),
    entityId: text('entity_id').notNull().default(''),
    details: text('details').notNull().default(''),
    createdAt: timestamp('created_at').defaultNow().notNull(),
  },
  (table) => [index('audit_logs_created_idx').on(table.createdAt)],
);

// Tracks processed Stripe webhook event IDs for strict idempotency on retries.
export const processedWebhookEvents = pgTable('processed_webhook_events', {
  eventId: text('event_id').primaryKey(),
  eventType: text('event_type').notNull(),
  processedAt: timestamp('processed_at', { withTimezone: true }).defaultNow().notNull(),
});

export const usersRelations = relations(users, ({ many }) => ({
  bookings: many(bookings),
  notifications: many(notifications),
  reviews: many(reviews),
}));

export const moviesRelations = relations(movies, ({ many }) => ({
  showtimes: many(showtimes),
  reviews: many(reviews),
}));

export const hallsRelations = relations(halls, ({ many }) => ({
  seats: many(seats),
  showtimes: many(showtimes),
}));

export const showtimesRelations = relations(showtimes, ({ one, many }) => ({
  movie: one(movies, { fields: [showtimes.movieId], references: [movies.id] }),
  hall: one(halls, { fields: [showtimes.hallId], references: [halls.id] }),
  bookings: many(bookings),
}));

export const bookingsRelations = relations(bookings, ({ one, many }) => ({
  user: one(users, { fields: [bookings.userId], references: [users.id] }),
  showtime: one(showtimes, { fields: [bookings.showtimeId], references: [showtimes.id] }),
  seats: many(bookingSeats),
  payment: one(payments, { fields: [bookings.id], references: [payments.bookingId] }),
  ticket: one(tickets, { fields: [bookings.id], references: [tickets.bookingId] }),
}));
