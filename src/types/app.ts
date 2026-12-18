export interface AppUser {
  id: number;
  uid: string;
  email: string;
  name: string;
  phone: string;
  avatarUrl: string;
  role: 'USER' | 'ADMIN';
  isBlocked?: boolean;
  isDemoAccount?: boolean;
}

export interface ShowtimeSummary {
  id: number;
  movieId: number;
  hallId: number;
  hallName: string;
  startsAt: string;
  endsAt: string;
  priceCents: number;
  language: string;
  format: string;
}

export interface MovieItem {
  id: number;
  title: string;
  genre: string;
  durationMinutes: number;
  language: string;
  ageRating: string;
  description: string;
  director: string;
  releaseYear: number;
  posterUrl: string;
  trailerUrl: string;
  isFeatured: boolean;
  avgRating: number | null;
  reviewCount: number;
  showtimes: ShowtimeSummary[];
}

export interface SeatMapItem {
  id: number;
  rowLabel: string;
  seatNumber: number;
  label: string;
  tier: 'STANDARD' | 'VIP' | string;
  state: 'AVAILABLE' | 'HELD' | 'TAKEN';
}

export interface SeatMapPayload {
  showtime: {
    id: number;
    startsAt: string;
    endsAt: string;
    priceCents: number;
    language: string;
    format: string;
    hallId: number;
    hallName: string;
    rowsCount: number;
    seatsPerRow: number;
    movieId: number;
    movieTitle: string;
    posterUrl: string;
    durationMinutes: number;
  };
  seats: SeatMapItem[];
}

export interface CustomerBooking {
  id: number;
  receiptNumber: string;
  status: string;
  subtotalCents: number;
  vipSurchargeCents: number;
  taxCents: number;
  totalCents: number;
  currency: string;
  customerName: string;
  customerEmail: string;
  customerPhone: string;
  holdExpiresAt: string | null;
  confirmedAt: string | null;
  createdAt: string;
  movieId: number;
  movieTitle: string;
  posterUrl: string;
  hallName: string;
  startsAt: string;
  format: string;
  ticketCode: string | null;
  qrToken: string | null;
  qrDataUrl: string | null;
  ticketUsedAt: string | null;
  paymentStatus: string | null;
  paymentProvider: string | null;
  attendeePhotoUrl?: string | null;
  seats: Array<{ label: string; tier: string }>;
}

export interface NotificationItem {
  id: number;
  bookingId: number | null;
  type: string;
  title: string;
  message: string;
  isRead: boolean;
  createdAt: string;
}

export interface MovieReview {
  id: number;
  rating: number;
  comment: string;
  createdAt: string;
  authorName: string;
}
