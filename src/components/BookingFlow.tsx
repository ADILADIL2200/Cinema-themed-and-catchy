import { useEffect, useMemo, useState } from 'react';
import {
  ArrowLeft,
  Camera,
  CheckCircle2,
  Clock,
  Download,
  Info,
  Play,
  Star,
  Trash2,
} from 'lucide-react';
import {
  calculateBookingPrice,
  formatDuration,
  formatMoney,
  type AppLocale,
} from '../shared/schemas.ts';
import { t } from '../shared/i18n.ts';
import { authFetch } from '../lib/firebase.ts';
import type {
  AppUser,
  MovieItem,
  MovieReview,
  SeatMapPayload,
  ShowtimeSummary,
} from '../types/app.ts';
import { PosterArt } from './PosterArt.tsx';

interface BookingFlowProps {
  movie: MovieItem;
  initialShowtime?: ShowtimeSummary | null;
  user: AppUser | null;
  locale: AppLocale;
  currency: string;
  stripeConfigured: boolean;
  onRequireAuth: () => void;
  onUserUpdated: (user: AppUser) => void;
  onWatchTrailer: (movie: MovieItem) => void;
  onClose: () => void;
  onViewTickets: () => void;
  onNotify: (msg: string) => void;
}

interface HoldState {
  bookingId: number;
  receiptNumber: string;
  holdExpiresAt: string;
  seatLabels: string[];
  subtotalCents: number;
  vipSurchargeCents: number;
  taxCents: number;
  totalCents: number;
}

interface ConfirmedState {
  bookingId: number;
  receiptNumber: string;
  totalCents: number;
  ticketCode: string;
  qrDataUrl: string;
  seatLabels: string[];
}

export function BookingFlow({
  movie,
  initialShowtime,
  user,
  locale,
  currency,
  stripeConfigured,
  onRequireAuth,
  onUserUpdated,
  onWatchTrailer,
  onClose,
  onViewTickets,
  onNotify,
}: BookingFlowProps) {
  const [step, setStep] = useState<1 | 2 | 3 | 4>(initialShowtime ? 2 : 1);
  const [selectedShowtime, setSelectedShowtime] = useState<ShowtimeSummary | null>(
    initialShowtime ?? movie.showtimes[0] ?? null,
  );
  const [seatMap, setSeatMap] = useState<SeatMapPayload | null>(null);
  const [loadingSeats, setLoadingSeats] = useState(false);
  const [selectedSeatIds, setSelectedSeatIds] = useState<number[]>([]);
  const [hold, setHold] = useState<HoldState | null>(null);
  const [secondsLeft, setSecondsLeft] = useState<number>(600);
  const [confirmed, setConfirmed] = useState<ConfirmedState | null>(null);
  const [customerName, setCustomerName] = useState(user?.name ?? '');
  const [customerPhone, setCustomerPhone] = useState(user?.phone ?? '');
  const [uploadingPhoto, setUploadingPhoto] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [reviews, setReviews] = useState<MovieReview[]>([]);
  const [newRating, setNewRating] = useState(5);
  const [newComment, setNewComment] = useState('');

  useEffect(() => {
    if (user) {
      setCustomerName((prev) => prev || user.name);
      setCustomerPhone((prev) => prev || user.phone);
    }
  }, [user]);

  useEffect(() => {
    fetch(`/api/movies/${movie.id}/reviews`)
      .then((r) => r.json())
      .then((d) => setReviews(d.reviews ?? []))
      .catch(() => setReviews([]));
  }, [movie.id]);

  const loadSeats = async (showtimeId: number) => {
    setLoadingSeats(true);
    setError('');
    try {
      const res = await fetch(`/api/showtimes/${showtimeId}/seats`);
      const data = await res.json();
      if (!res.ok) throw new Error(data.error ?? 'Could not load seat map');
      setSeatMap(data);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to load seats');
    } finally {
      setLoadingSeats(false);
    }
  };

  useEffect(() => {
    if (step === 2 && selectedShowtime) {
      loadSeats(selectedShowtime.id);
    }
  }, [step, selectedShowtime?.id]);

  // Countdown timer for active 10-minute seat hold
  useEffect(() => {
    if (!hold || step !== 3) return;
    const tick = () => {
      const diff = Math.max(0, Math.floor((new Date(hold.holdExpiresAt).getTime() - Date.now()) / 1000));
      setSecondsLeft(diff);
    };
    tick();
    const id = window.setInterval(tick, 1000);
    return () => window.clearInterval(id);
  }, [hold, step]);

  const groupedRows = useMemo(() => {
    const map = new Map<string, SeatMapPayload['seats']>();
    for (const s of seatMap?.seats ?? []) {
      const list = map.get(s.rowLabel) ?? [];
      list.push(s);
      map.set(s.rowLabel, list);
    }
    return [...map.entries()];
  }, [seatMap]);

  const livePricePreview = useMemo(() => {
    if (!seatMap || selectedSeatIds.length === 0) return null;
    const chosen = seatMap.seats.filter((s) => selectedSeatIds.includes(s.id));
    return calculateBookingPrice(
      seatMap.showtime.priceCents,
      chosen.map((s) => (s.tier === 'VIP' ? 'VIP' : 'STANDARD')),
      { currency },
    );
  }, [seatMap, selectedSeatIds, currency]);

  const toggleSeat = (seatId: number) => {
    setError('');
    setSelectedSeatIds((prev) => {
      if (prev.includes(seatId)) return prev.filter((id) => id !== seatId);
      if (prev.length >= 8) {
        setError('Maximum 8 seats per booking.');
        return prev;
      }
      return [...prev, seatId];
    });
  };

  const handleLockSeats = async () => {
    if (!user) {
      onRequireAuth();
      return;
    }
    if (!selectedShowtime || selectedSeatIds.length === 0) {
      setError('Select at least one available seat.');
      return;
    }
    setBusy(true);
    setError('');
    try {
      const res = await authFetch('/api/bookings/hold', {
        method: 'POST',
        body: JSON.stringify({
          showtimeId: selectedShowtime.id,
          seatIds: selectedSeatIds,
        }),
      });
      const data = await res.json();
      if (!res.ok) {
        await loadSeats(selectedShowtime.id);
        setSelectedSeatIds([]);
        throw new Error(data.error ?? 'Could not lock seats');
      }
      setHold({
        bookingId: data.booking.id,
        receiptNumber: data.booking.receiptNumber,
        holdExpiresAt: data.holdExpiresAt,
        seatLabels: data.seats.map((s: { label: string }) => s.label),
        subtotalCents: data.price.subtotalCents,
        vipSurchargeCents: data.price.vipSurchargeCents,
        taxCents: data.price.taxCents,
        totalCents: data.price.totalCents,
      });
      setStep(3);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Seat lock failed');
    } finally {
      setBusy(false);
    }
  };

  const handlePay = async (mode: 'demo_card' | 'stripe') => {
    if (!hold) return;
    if (secondsLeft <= 0) {
      setError(t(locale, 'holdExpired'));
      setStep(2);
      setHold(null);
      return;
    }
    setBusy(true);
    setError('');
    try {
      const res = await authFetch('/api/bookings/checkout', {
        method: 'POST',
        body: JSON.stringify({
          bookingId: hold.bookingId,
          mode,
          customerName: customerName.trim() || user?.name,
          customerPhone: customerPhone.trim(),
        }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error ?? 'Payment failed');

      if (mode === 'stripe' && data.checkoutUrl) {
        window.location.assign(data.checkoutUrl);
        return;
      }

      setConfirmed({
        bookingId: hold.bookingId,
        receiptNumber: data.booking.receiptNumber,
        totalCents: data.booking.totalCents,
        ticketCode: data.ticket?.ticketCode ?? '',
        qrDataUrl: data.qrDataUrl ?? '',
        seatLabels: hold.seatLabels,
      });
      setStep(4);
      onNotify(`Booking confirmed — #${data.booking.receiptNumber}`);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Checkout failed');
    } finally {
      setBusy(false);
    }
  };

  const handleTicketPhotoUpload = async (file: File) => {
    if (!user) {
      onRequireAuth();
      return;
    }
    setUploadingPhoto(true);
    setError('');
    try {
      const fd = new FormData();
      fd.append('file', file);
      const res = await authFetch('/api/uploads/image?purpose=ticket_photo', {
        method: 'POST',
        body: fd,
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error ?? 'Could not upload photo');
      onUserUpdated({ ...user, avatarUrl: data.url });
      onNotify('Photo attached to your ticket & PDF receipt.');
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Photo upload failed');
    } finally {
      setUploadingPhoto(false);
    }
  };

  const handleRemoveTicketPhoto = async () => {
    if (!user) return;
    setError('');
    try {
      const res = await authFetch('/api/profile/avatar', { method: 'DELETE' });
      if (!res.ok) throw new Error('Could not remove photo');
      onUserUpdated({ ...user, avatarUrl: '' });
      onNotify('Photo removed from ticket.');
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to remove photo');
    }
  };

  const handleDownloadPdf = async (bookingId: number, receiptNumber: string) => {
    try {
      const res = await authFetch(`/api/bookings/${bookingId}/receipt.pdf`);
      if (!res.ok) throw new Error('Could not generate PDF');
      const blob = await res.blob();
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = `receipt-${receiptNumber}.pdf`;
      a.click();
      URL.revokeObjectURL(url);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'PDF download failed');
    }
  };

  const handleSubmitReview = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!user) {
      onRequireAuth();
      return;
    }
    try {
      const res = await authFetch('/api/reviews', {
        method: 'POST',
        body: JSON.stringify({ movieId: movie.id, rating: newRating, comment: newComment }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error ?? 'Could not save review');
      setNewComment('');
      const revRes = await fetch(`/api/movies/${movie.id}/reviews`);
      const revData = await revRes.json();
      setReviews(revData.reviews ?? []);
      onNotify('Review saved.');
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Review failed');
    }
  };

  const formatTimer = (secs: number) =>
    `${String(Math.floor(secs / 60)).padStart(2, '0')}:${String(secs % 60).padStart(2, '0')}`;

  const steps = [
    { id: 1, label: t(locale, 'step1') },
    { id: 2, label: t(locale, 'step2') },
    { id: 3, label: t(locale, 'step3') },
    { id: 4, label: t(locale, 'step4') },
  ] as const;

  return (
    <div className="mx-auto max-w-6xl px-4 py-8 sm:px-6 lg:px-8">
      <button
        type="button"
        onClick={onClose}
        className="mb-6 inline-flex items-center gap-2 text-sm font-medium text-[#5A625C] transition-colors hover:text-[#1F2421]"
      >
        <ArrowLeft className="h-4 w-4" />
        {t(locale, 'back')}
      </button>

      {/* 4-step progress bar */}
      <ol className="mb-8 grid grid-cols-2 gap-3 sm:grid-cols-4">
        {steps.map((s) => {
          const active = step === s.id;
          const done = step > s.id;
          return (
            <li
              key={s.id}
              className={`border-t-2 pt-3 text-sm transition-colors ${
                active
                  ? 'border-[#2E5E52] text-[#1F2421]'
                  : done
                    ? 'border-[#2E5E52]/45 text-[#4A524D]'
                    : 'border-[#DDD8CD] text-[#7B827C]'
              }`}
            >
              <span className="font-mono text-xs text-[#7B827C]">0{s.id}</span>
              <p className="mt-0.5 font-medium">{s.label}</p>
            </li>
          );
        })}
      </ol>

      {error && (
        <div className="mb-6 rounded-xl border border-[#E7C5C2] bg-[#F8EAE8] px-4 py-3 text-sm text-[#8D3430]">
          {error}
        </div>
      )}

      {/* STEP 1: Movie Details & Showtimes */}
      {step === 1 && (
        <div className="grid gap-8 lg:grid-cols-[300px_1fr] lg:gap-10">
          <div className="mx-auto w-full max-w-[240px] space-y-4 lg:mx-0 lg:max-w-none">
            <PosterArt
              posterUrl={movie.posterUrl}
              title={movie.title}
              director={movie.director}
              genre={movie.genre}
              year={movie.releaseYear}
              className="aspect-[3/4] w-full rounded-2xl border border-[#DDD8CD] shadow-sm"
            />
            {movie.trailerUrl && (
              <button
                type="button"
                onClick={() => onWatchTrailer(movie)}
                className="flex w-full items-center justify-center gap-2 rounded-lg border border-[#D8D3C8] bg-[#FCFBF8] px-4 py-2.5 text-sm font-medium text-[#1F2421] transition-colors hover:border-[#2E5E52]/50 hover:bg-[#EAF1ED]"
              >
                <Play className="h-4 w-4 text-[#2E5E52]" />
                {t(locale, 'watchTrailer')}
              </button>
            )}
          </div>

          <div className="min-w-0 space-y-8">
            <div>
              <div className="flex flex-wrap items-center gap-2 text-xs text-[#69716B]">
                <span>{movie.genre}</span>
                <span aria-hidden="true">·</span>
                <span className="font-mono tabular-nums">{formatDuration(movie.durationMinutes)}</span>
                <span aria-hidden="true">·</span>
                <span>{movie.ageRating}</span>
                <span aria-hidden="true">·</span>
                <span>{movie.language}</span>
                {movie.avgRating !== null && (
                  <>
                    <span aria-hidden="true">·</span>
                    <span className="inline-flex items-center gap-1 font-medium text-[#8E6324]">
                      <Star className="h-3.5 w-3.5 fill-current" />
                      {movie.avgRating} ({movie.reviewCount})
                    </span>
                  </>
                )}
              </div>
              <h1 className="mt-2 font-display text-2xl font-semibold tracking-tight text-[#1F2421] sm:text-4xl">
                {movie.title}
              </h1>
              {movie.director && (
                <p className="mt-1 text-sm text-[#69716B]">Directed by {movie.director}</p>
              )}
              <p className="mt-4 max-w-2xl text-[15px] leading-relaxed text-[#4A524D]">
                {movie.description}
              </p>
            </div>

            <div>
              <h2 className="font-display text-lg font-semibold text-[#1F2421]">
                {t(locale, 'selectShowtime')}
              </h2>
              {movie.showtimes.length === 0 ? (
                <p className="mt-3 text-sm text-[#69716B]">No upcoming screenings scheduled.</p>
              ) : (
                <div className="mt-4 grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
                  {movie.showtimes.map((st) => {
                    const d = new Date(st.startsAt);
                    const isSelected = selectedShowtime?.id === st.id;
                    return (
                      <button
                        key={st.id}
                        type="button"
                        onClick={() => {
                          setSelectedShowtime(st);
                          setSelectedSeatIds([]);
                          setStep(2);
                        }}
                        className={`rounded-xl border p-4 text-left transition-colors ${
                          isSelected
                            ? 'border-[#2E5E52] bg-[#EAF1ED]'
                            : 'border-[#DDD8CD] bg-[#FCFBF8] hover:border-[#B6C5BD]'
                        }`}
                      >
                        <div className="flex items-center justify-between gap-2">
                          <span className="font-mono text-sm font-semibold tabular-nums text-[#1F2421]">
                            {d.toLocaleTimeString(locale === 'FR' ? 'fr-FR' : 'en-US', {
                              hour: '2-digit',
                              minute: '2-digit',
                            })}
                          </span>
                          <span className="font-mono text-xs font-semibold tabular-nums text-[#2E5E52]">
                            {formatMoney(st.priceCents, currency, locale)}
                          </span>
                        </div>
                        <p className="mt-1 text-xs text-[#69716B]">
                          {d.toLocaleDateString(locale === 'FR' ? 'fr-FR' : 'en-US', {
                            weekday: 'short',
                            month: 'short',
                            day: 'numeric',
                          })}
                        </p>
                        <p className="mt-2 text-xs text-[#4A524D]">
                          {st.hallName} · {st.format}
                        </p>
                      </button>
                    );
                  })}
                </div>
              )}
            </div>

            {/* Audience Reviews */}
            <div className="border-t border-[#DDD8CD] pt-6">
              <h3 className="font-display text-lg font-semibold text-[#1F2421]">
                Audience Reviews
              </h3>
              <div className="mt-4 space-y-3">
                {reviews.length === 0 ? (
                  <p className="text-sm text-[#7B827C]">No reviews yet.</p>
                ) : (
                  reviews.map((r) => (
                    <div key={r.id} className="rounded-xl border border-[#DDD8CD] bg-[#FCFBF8] p-4">
                      <div className="flex items-center justify-between text-xs text-[#69716B]">
                        <span className="font-medium text-[#1F2421]">{r.authorName}</span>
                        <span className="inline-flex items-center gap-1 font-medium text-[#8E6324]">
                          <Star className="h-3 w-3 fill-current" />
                          {r.rating}/5
                        </span>
                      </div>
                      <p className="mt-1.5 text-sm text-[#4A524D]">{r.comment}</p>
                    </div>
                  ))
                )}
              </div>

              <form onSubmit={handleSubmitReview} className="mt-5 space-y-3 rounded-xl border border-[#DDD8CD] bg-[#FCFBF8] p-4">
                <div className="flex items-center justify-between">
                  <span className="text-sm font-medium text-[#1F2421]">
                    {t(locale, 'writeReview')}
                  </span>
                  <div className="flex items-center gap-1">
                    {[1, 2, 3, 4, 5].map((n) => (
                      <button
                        key={n}
                        type="button"
                        onClick={() => setNewRating(n)}
                        aria-label={`Rate ${n} stars`}
                        className="p-1"
                      >
                        <Star
                          className={`h-4 w-4 ${
                            n <= newRating ? 'fill-[#B48135] text-[#B48135]' : 'text-[#CFC9BC]'
                          }`}
                        />
                      </button>
                    ))}
                  </div>
                </div>
                <textarea
                  value={newComment}
                  onChange={(e) => setNewComment(e.target.value)}
                  rows={2}
                  placeholder="Share a brief thought on the screening..."
                  className="w-full rounded-lg border border-[#D8D3C8] bg-white px-3 py-2 text-base text-[#1F2421] placeholder:text-[#8E958F] sm:text-sm"
                />
                <button
                  type="submit"
                  className="rounded-lg border border-[#D8D3C8] bg-[#EFECE5] px-4 py-2 text-xs font-semibold text-[#1F2421] transition-colors hover:bg-[#E4DFD4]"
                >
                  {t(locale, 'submitReview')}
                </button>
              </form>
            </div>
          </div>
        </div>
      )}

      {/* STEP 2: Interactive Visual Seat Map */}
      {step === 2 && selectedShowtime && (
        <div className="grid gap-6 lg:grid-cols-[1fr_340px] lg:gap-8">
          <div className="min-w-0 rounded-2xl border border-[#DDD8CD] bg-[#FCFBF8] p-4 sm:p-6">
            <div className="mb-6 flex flex-wrap items-center justify-between gap-4">
              <div className="min-w-0">
                <h2 className="font-display text-xl font-semibold text-[#1F2421] sm:text-2xl">
                  {movie.title}
                </h2>
                <p className="mt-1 text-sm text-[#69716B]">
                  {selectedShowtime.hallName} ·{' '}
                  {new Date(selectedShowtime.startsAt).toLocaleString(
                    locale === 'FR' ? 'fr-FR' : 'en-US',
                    { weekday: 'short', month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' },
                  )}
                </p>
              </div>
              <button
                type="button"
                onClick={() => setStep(1)}
                className="text-xs font-medium text-[#2E5E52] hover:underline"
              >
                Change showtime
              </button>
            </div>

            {/* Curved Cinema Screen Indicator */}
            <div className="mx-auto mb-8 max-w-lg text-center">
              <div className="h-2 w-full rounded-full bg-gradient-to-r from-transparent via-[#2E5E52]/55 to-transparent" />
              <p className="mt-2 font-mono text-[11px] tracking-[0.28em] text-[#7B827C]">
                {t(locale, 'screenLabel')}
              </p>
            </div>

            {loadingSeats ? (
              <div className="space-y-3 py-8">
                {Array.from({ length: 5 }).map((_, i) => (
                  <div key={i} className="mx-auto h-9 max-w-md animate-pulse rounded bg-[#ECE8DF]" />
                ))}
              </div>
            ) : (
              <>
                <p className="mb-2 text-center text-[11px] text-[#7B827C] sm:hidden">
                  Swipe sideways to view all seats
                </p>
                <div className="overflow-x-auto pb-2">
                  <div className="mx-auto w-fit min-w-full space-y-2 sm:space-y-2.5">
                    {groupedRows.map(([rowLabel, rowSeats]) => (
                      <div key={rowLabel} className="flex items-center justify-center gap-1.5 sm:gap-2">
                        <span className="w-5 shrink-0 text-center font-mono text-[11px] text-[#7B827C] sm:w-6 sm:text-xs">{rowLabel}</span>
                        <div className="flex items-center gap-1 sm:gap-1.5">
                          {rowSeats.map((seat) => {
                            const isSelected = selectedSeatIds.includes(seat.id);
                            const isUnavailable = seat.state === 'TAKEN' || seat.state === 'HELD';
                            const isVip = seat.tier === 'VIP';
                            let cls =
                              'h-8 w-8 shrink-0 rounded-t-md rounded-b-sm font-mono text-[11px] transition-all focus-visible:ring-2 focus-visible:ring-[#2E5E52] sm:h-9 sm:w-9';
                          if (seat.state === 'TAKEN') {
                            cls += ' cursor-not-allowed bg-[#E5E1D8] text-[#9A968D] line-through';
                          } else if (seat.state === 'HELD') {
                            cls += ' cursor-not-allowed border border-[#DFCCA6] bg-[#F5ECDA] text-[#8E6324]';
                          } else if (isSelected) {
                            cls += ' bg-[#2E5E52] font-semibold text-[#FCFBF8] scale-105 shadow-sm';
                          } else if (isVip) {
                            cls += ' border border-[#C9A86A] bg-[#F9F3E6] text-[#7A551C] hover:bg-[#EFE2C6]';
                          } else {
                            cls += ' border border-[#CFCAC0] bg-white text-[#343B37] hover:border-[#2E5E52] hover:bg-[#EAF1ED]';
                          }
                          return (
                            <button
                              key={seat.id}
                              type="button"
                              disabled={isUnavailable}
                              onClick={() => toggleSeat(seat.id)}
                              aria-label={`Seat ${seat.label} ${seat.tier} ${isSelected ? 'selected' : seat.state}`}
                              className={cls}
                            >
                              {seat.seatNumber}
                            </button>
                          );
                        })}
                      </div>
                      <span className="w-5 shrink-0 text-center font-mono text-[11px] text-[#7B827C] sm:w-6 sm:text-xs">{rowLabel}</span>
                    </div>
                  ))}
                  </div>
                </div>
              </>
            )}

            {/* Clear legend with text labels (no hue-only signaling) */}
            <div className="mt-8 flex flex-wrap items-center justify-center gap-5 border-t border-[#E1DCD1] pt-5 text-xs text-[#5A625C]">
              <span className="flex items-center gap-2">
                <span className="h-3.5 w-3.5 rounded-sm border border-[#CFCAC0] bg-white" />
                {t(locale, 'seatAvailable')}
              </span>
              <span className="flex items-center gap-2">
                <span className="h-3.5 w-3.5 rounded-sm border border-[#C9A86A] bg-[#F9F3E6]" />
                {t(locale, 'seatVip')}
              </span>
              <span className="flex items-center gap-2">
                <span className="h-3.5 w-3.5 rounded-sm bg-[#2E5E52]" />
                {t(locale, 'seatSelected')}
              </span>
              <span className="flex items-center gap-2">
                <span className="h-3.5 w-3.5 rounded-sm border border-[#DFCCA6] bg-[#F5ECDA]" />
                {t(locale, 'seatHeld')}
              </span>
              <span className="flex items-center gap-2">
                <span className="h-3.5 w-3.5 rounded-sm bg-[#E5E1D8]" />
                {t(locale, 'seatTaken')}
              </span>
            </div>
          </div>

          {/* Contiguous Summary Panel */}
          <aside className="h-fit min-w-0 space-y-5 rounded-2xl border border-[#DDD8CD] bg-[#FCFBF8] p-4 sm:p-6 lg:sticky lg:top-24">
            <h3 className="font-display text-lg font-semibold text-[#1F2421]">
              {t(locale, 'orderSummary')}
            </h3>
            <div className="space-y-2 text-sm text-[#4A524D]">
              <div className="flex items-start justify-between gap-4">
                <span className="shrink-0 text-[#69716B]">Selected seats</span>
                <span className="max-w-[65%] break-words text-right font-mono text-[#1F2421]">
                  {selectedSeatIds.length === 0
                    ? '—'
                    : (seatMap?.seats ?? [])
                        .filter((s) => selectedSeatIds.includes(s.id))
                        .map((s) => s.label)
                        .join(', ')}
                </span>
              </div>
              {livePricePreview && (
                <>
                  <div className="flex justify-between">
                    <span className="text-[#69716B]">{t(locale, 'subtotal')}</span>
                    <span className="font-mono tabular-nums">
                      {formatMoney(
                        livePricePreview.subtotalCents - livePricePreview.vipSurchargeCents,
                        currency,
                        locale,
                      )}
                    </span>
                  </div>
                  {livePricePreview.vipSurchargeCents > 0 && (
                    <div className="flex justify-between">
                      <span className="text-[#69716B]">{t(locale, 'vipSurcharge')}</span>
                      <span className="font-mono tabular-nums">
                        {formatMoney(livePricePreview.vipSurchargeCents, currency, locale)}
                      </span>
                    </div>
                  )}
                  <div className="flex justify-between">
                    <span className="text-[#69716B]">{t(locale, 'taxes')}</span>
                    <span className="font-mono tabular-nums">
                      {formatMoney(livePricePreview.taxCents, currency, locale)}
                    </span>
                  </div>
                  <div className="flex justify-between border-t border-[#E1DCD1] pt-3 text-base font-semibold text-[#1F2421]">
                    <span>{t(locale, 'total')}</span>
                    <span className="font-mono tabular-nums text-[#2E5E52]">
                      {formatMoney(livePricePreview.totalCents, currency, locale)}
                    </span>
                  </div>
                </>
              )}
            </div>

            <button
              type="button"
              disabled={busy || selectedSeatIds.length === 0}
              onClick={handleLockSeats}
              className="w-full rounded-lg bg-[#2E5E52] px-4 py-3 text-sm font-semibold text-[#FCFBF8] transition-colors hover:bg-[#244B41] disabled:opacity-50"
            >
              {busy ? 'Locking seats...' : t(locale, 'lockAndContinue')}
            </button>
            <p className="text-center text-xs text-[#7B827C]">
              Seats lock atomically for 10 minutes inside PostgreSQL.
            </p>
          </aside>
        </div>
      )}

      {/* STEP 3: Review & Test-Mode Checkout */}
      {step === 3 && hold && (
        <div className="grid gap-6 lg:grid-cols-[1fr_360px] lg:gap-8">
          <div className="min-w-0 space-y-6">
            {/* Mandatory Demo Checkout Banner */}
            <div className="flex items-start gap-3 rounded-2xl border border-[#E2D6BD] bg-[#F3EDE0] p-4 text-sm text-[#5C451C]">
              <Info className="mt-0.5 h-4 w-4 shrink-0 text-[#8E6324]" />
              <div className="min-w-0">
                <p className="font-semibold">{t(locale, 'paymentBanner')}</p>
                <p className="mt-0.5 text-xs text-[#6F5831]">{t(locale, 'demoBanner')}</p>
              </div>
            </div>

            <div className="rounded-2xl border border-[#DDD8CD] bg-[#FCFBF8] p-4 sm:p-6">
              <div className="flex flex-wrap items-center justify-between gap-3 border-b border-[#E1DCD1] pb-4">
                <h2 className="font-display text-xl font-semibold text-[#1F2421] sm:text-2xl">
                  {t(locale, 'step3')}
                </h2>
                <div className="inline-flex items-center gap-2 font-mono text-xs font-semibold tabular-nums text-[#2E5E52] sm:text-sm">
                  <Clock className="h-4 w-4" />
                  <span>
                    {t(locale, 'holdRemaining')} {formatTimer(secondsLeft)}
                  </span>
                </div>
              </div>

              <div className="mt-5 grid gap-4 sm:grid-cols-2">
                <label className="block text-sm">
                  <span className="font-medium text-[#4A524D]">Full Name</span>
                  <input
                    value={customerName}
                    onChange={(e) => setCustomerName(e.target.value)}
                    className="mt-1.5 w-full rounded-lg border border-[#D8D3C8] bg-white px-3 py-2 text-base text-[#1F2421] sm:text-sm"
                  />
                </label>
                <label className="block text-sm">
                  <span className="font-medium text-[#4A524D]">Phone (optional, demo)</span>
                  <input
                    value={customerPhone}
                    onChange={(e) => setCustomerPhone(e.target.value)}
                    placeholder="+1 555 010 0000"
                    className="mt-1.5 w-full rounded-lg border border-[#D8D3C8] bg-white px-3 py-2 text-base text-[#1F2421] sm:text-sm"
                  />
                </label>
              </div>

              {/* Optional Attendee Photo for Ticket & Downloaded PDF */}
              <div className="mt-5 flex flex-col gap-4 rounded-xl border border-[#DDD8CD] bg-[#F6F4EF] p-4 sm:flex-row sm:items-center sm:justify-between">
                <div className="flex items-center gap-3.5">
                  {user?.avatarUrl ? (
                    <img
                      src={user.avatarUrl}
                      alt={user.name}
                      className="h-14 w-14 rounded-lg border border-[#DDD8CD] object-cover"
                    />
                  ) : (
                    <div className="flex h-14 w-14 items-center justify-center rounded-lg border border-dashed border-[#C8C2B5] bg-[#FCFBF8] text-[#7B827C]">
                      <Camera className="h-5 w-5" />
                    </div>
                  )}
                  <div className="max-w-sm">
                    <p className="text-sm font-medium text-[#1F2421]">
                      {t(locale, 'addPhotoOptional')}
                    </p>
                    <p className="mt-0.5 text-xs text-[#69716B]">
                      {t(locale, 'includePhotoHint')}
                    </p>
                  </div>
                </div>

                <div className="flex items-center gap-2">
                  <label className="inline-flex cursor-pointer items-center gap-2 rounded-lg border border-[#D8D3C8] bg-[#FCFBF8] px-3.5 py-2 text-xs font-medium text-[#1F2421] transition-colors hover:border-[#2E5E52]/50 hover:bg-[#EAF1ED]">
                    <Camera className="h-3.5 w-3.5 text-[#2E5E52]" />
                    <span>{uploadingPhoto ? 'Uploading...' : user?.avatarUrl ? 'Change Photo' : 'Upload Photo'}</span>
                    <input
                      type="file"
                      accept="image/jpeg,image/png"
                      className="hidden"
                      disabled={uploadingPhoto}
                      onChange={(e) => {
                        const file = e.target.files?.[0];
                        if (file) handleTicketPhotoUpload(file);
                        e.currentTarget.value = '';
                      }}
                    />
                  </label>
                  {user?.avatarUrl && (
                    <button
                      type="button"
                      onClick={handleRemoveTicketPhoto}
                      className="inline-flex items-center gap-1 rounded-lg px-2.5 py-2 text-xs text-[#69716B] hover:bg-[#F8EAE8] hover:text-[#8D3430]"
                    >
                      <Trash2 className="h-3.5 w-3.5" />
                      {t(locale, 'removePhoto')}
                    </button>
                  )}
                </div>
              </div>

              <div className="mt-6 flex flex-col gap-3 sm:flex-row sm:flex-wrap">
                <button
                  type="button"
                  disabled={busy}
                  onClick={() => handlePay('demo_card')}
                  className="w-full rounded-lg bg-[#2E5E52] px-5 py-3 text-sm font-semibold text-[#FCFBF8] transition-colors hover:bg-[#244B41] disabled:opacity-60 sm:flex-1"
                >
                  {busy ? 'Processing...' : t(locale, 'payDemoCard')}
                </button>
                {stripeConfigured && (
                  <button
                    type="button"
                    disabled={busy}
                    onClick={() => handlePay('stripe')}
                    className="w-full rounded-lg border border-[#D8D3C8] bg-[#F3F0E9] px-5 py-3 text-sm font-medium text-[#1F2421] transition-colors hover:border-[#2E5E52]/60 sm:w-auto"
                  >
                    {t(locale, 'payStripeTest')}
                  </button>
                )}
              </div>
            </div>
          </div>

          <aside className="h-fit min-w-0 space-y-4 rounded-2xl border border-[#DDD8CD] bg-[#FCFBF8] p-4 sm:p-6">
            <div className="flex gap-4">
              <PosterArt
                posterUrl={movie.posterUrl}
                title={movie.title}
                className="h-24 w-16 shrink-0 rounded-lg border border-[#DDD8CD]"
              />
              <div>
                <h3 className="font-display text-lg font-semibold text-[#1F2421]">
                  {movie.title}
                </h3>
                <p className="text-xs text-[#69716B]">{selectedShowtime?.hallName}</p>
                <p className="mt-1 font-mono text-xs text-[#4A524D]">
                  Seats: {hold.seatLabels.join(', ')}
                </p>
              </div>
            </div>
            <div className="space-y-2 border-t border-[#E1DCD1] pt-4 text-sm">
              <div className="flex justify-between text-[#69716B]">
                <span>{t(locale, 'subtotal')}</span>
                <span className="font-mono tabular-nums text-[#1F2421]">
                  {formatMoney(hold.subtotalCents - hold.vipSurchargeCents, currency, locale)}
                </span>
              </div>
              {hold.vipSurchargeCents > 0 && (
                <div className="flex justify-between text-[#69716B]">
                  <span>{t(locale, 'vipSurcharge')}</span>
                  <span className="font-mono tabular-nums text-[#1F2421]">
                    {formatMoney(hold.vipSurchargeCents, currency, locale)}
                  </span>
                </div>
              )}
              <div className="flex justify-between text-[#69716B]">
                <span>{t(locale, 'taxes')}</span>
                <span className="font-mono tabular-nums text-[#1F2421]">
                  {formatMoney(hold.taxCents, currency, locale)}
                </span>
              </div>
              <div className="flex justify-between border-t border-[#E1DCD1] pt-3 text-base font-semibold text-[#1F2421]">
                <span>{t(locale, 'total')}</span>
                <span className="font-mono tabular-nums text-[#2E5E52]">
                  {formatMoney(hold.totalCents, currency, locale)}
                </span>
              </div>
            </div>
          </aside>
        </div>
      )}

      {/* STEP 4: Confirmation + Single-Use QR Ticket + PDF */}
      {step === 4 && confirmed && (
        <div className="mx-auto max-w-2xl rounded-2xl border border-[#DDD8CD] bg-[#FCFBF8] p-5 text-center shadow-sm sm:p-8">
          <CheckCircle2 className="mx-auto h-10 w-10 text-[#2E6A4E]" />
          <h2 className="mt-4 font-display text-2xl font-semibold text-[#1F2421] sm:text-3xl">
            {t(locale, 'bookingConfirmed')}
          </h2>
          <p className="mt-1 break-words font-mono text-xs text-[#69716B] sm:text-sm">
            {t(locale, 'receiptNumber')} {confirmed.receiptNumber} ·{' '}
            {formatMoney(confirmed.totalCents, currency, locale)}
          </p>

          <div className="mx-auto mt-6 flex flex-wrap items-center justify-center gap-4 sm:gap-5">
            {user?.avatarUrl && (
              <div className="flex flex-col items-center rounded-xl border border-[#DDD8CD] bg-[#F6F4EF] p-3">
                <img
                  src={user.avatarUrl}
                  alt={`Attendee ${customerName || user.name}`}
                  className="h-28 w-28 rounded-lg object-cover sm:h-32 sm:w-32"
                />
                <span className="mt-2 font-mono text-[10px] tracking-wider text-[#69716B]">
                  ATTENDEE PHOTO
                </span>
              </div>
            )}
            <div className="inline-block rounded-xl border border-[#DDD8CD] bg-white p-3 sm:p-4">
              {confirmed.qrDataUrl && (
                <img
                  src={confirmed.qrDataUrl}
                  alt={`Entry QR code for ticket ${confirmed.ticketCode}`}
                  className="h-40 w-40 sm:h-48 sm:w-48"
                />
              )}
            </div>
          </div>
          <p className="mt-3 break-words font-mono text-xs text-[#69716B]">
            {confirmed.ticketCode} · Seats: {confirmed.seatLabels.join(', ')}
          </p>

          <div className="mt-7 flex flex-col items-stretch justify-center gap-3 sm:mt-8 sm:flex-row sm:flex-wrap sm:items-center">
            <button
              type="button"
              onClick={() => handleDownloadPdf(confirmed.bookingId, confirmed.receiptNumber)}
              className="inline-flex w-full items-center justify-center gap-2 rounded-lg bg-[#2E5E52] px-5 py-2.5 text-sm font-semibold text-[#FCFBF8] hover:bg-[#244B41] sm:w-auto"
            >
              <Download className="h-4 w-4" />
              {t(locale, 'downloadPdf')}
            </button>
            <button
              type="button"
              onClick={onViewTickets}
              className="w-full rounded-lg border border-[#D8D3C8] bg-[#F3F0E9] px-5 py-2.5 text-sm font-medium text-[#1F2421] hover:border-[#2E5E52]/50 hover:bg-[#EAF1ED] sm:w-auto"
            >
              {t(locale, 'viewMyTickets')}
            </button>
            <button
              type="button"
              onClick={onClose}
              className="w-full px-4 py-2.5 text-sm text-[#69716B] hover:text-[#1F2421] sm:w-auto"
            >
              {t(locale, 'bookAnother')}
            </button>
          </div>
        </div>
      )}
    </div>
  );
}
