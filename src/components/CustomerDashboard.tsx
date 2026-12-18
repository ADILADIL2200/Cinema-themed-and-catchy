import { useEffect, useState } from 'react';
import { Bell, Check, Copy, Download, QrCode, Upload, User } from 'lucide-react';
import { formatMoney, type AppLocale } from '../shared/schemas.ts';
import { t } from '../shared/i18n.ts';
import { authFetch } from '../lib/firebase.ts';
import type { AppUser, CustomerBooking, NotificationItem } from '../types/app.ts';
import { PosterArt } from './PosterArt.tsx';

interface CustomerDashboardProps {
  initialTab?: 'tickets' | 'notifications' | 'profile';
  user: AppUser;
  locale: AppLocale;
  currency: string;
  notifications: NotificationItem[];
  onRefreshNotifications: () => void;
  onUserUpdated: (u: AppUser) => void;
  onNotify: (msg: string) => void;
}

export function CustomerDashboard({
  initialTab = 'tickets',
  user,
  locale,
  currency,
  notifications,
  onRefreshNotifications,
  onUserUpdated,
  onNotify,
}: CustomerDashboardProps) {
  const [tab, setTab] = useState<'tickets' | 'notifications' | 'profile'>(initialTab);
  const [ticketFilter, setTicketFilter] = useState<'upcoming' | 'past'>('upcoming');
  const [bookings, setBookings] = useState<CustomerBooking[]>([]);
  const [loading, setLoading] = useState(true);
  const [name, setName] = useState(user.name);
  const [phone, setPhone] = useState(user.phone);
  const [currentPassword, setCurrentPassword] = useState('');
  const [newPassword, setNewPassword] = useState('');
  const [saving, setSaving] = useState(false);
  const [changingPw, setChangingPw] = useState(false);
  const [copiedId, setCopiedId] = useState<number | null>(null);
  const [error, setError] = useState('');

  useEffect(() => {
    setTab(initialTab);
  }, [initialTab]);

  useEffect(() => {
    setLoading(true);
    authFetch('/api/bookings/mine')
      .then((r) => r.json())
      .then((d) => setBookings(d.bookings ?? []))
      .catch(() => setError('Could not load your bookings.'))
      .finally(() => setLoading(false));
  }, []);

  const now = Date.now();
  const filteredBookings = bookings.filter((b) => {
    const showMs = new Date(b.startsAt).getTime();
    const isUpcoming = b.status === 'CONFIRMED' && showMs >= now - 2 * 60 * 60_000;
    return ticketFilter === 'upcoming' ? isUpcoming : !isUpcoming;
  });

  const handleDownloadPdf = async (bookingId: number, receiptNumber: string) => {
    try {
      const res = await authFetch(`/api/bookings/${bookingId}/receipt.pdf`);
      if (!res.ok) throw new Error('PDF generation failed');
      const blob = await res.blob();
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = `receipt-${receiptNumber}.pdf`;
      a.click();
      URL.revokeObjectURL(url);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to download receipt');
    }
  };

  const handleMarkRead = async (id: number) => {
    await authFetch(`/api/notifications/${id}/read`, { method: 'PATCH' });
    onRefreshNotifications();
  };

  const handleMarkAllRead = async () => {
    await authFetch('/api/notifications/read-all', { method: 'POST' });
    onRefreshNotifications();
    onNotify('All notifications marked read.');
  };

  const handleSaveProfile = async (e: React.FormEvent) => {
    e.preventDefault();
    setSaving(true);
    setError('');
    try {
      const res = await authFetch('/api/profile', {
        method: 'PATCH',
        body: JSON.stringify({ name, phone }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error ?? 'Profile update failed');
      onUserUpdated(data.user);
      onNotify('Profile saved.');
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to save profile');
    } finally {
      setSaving(false);
    }
  };

  const handleChangePassword = async (e: React.FormEvent) => {
    e.preventDefault();
    setChangingPw(true);
    setError('');
    try {
      const res = await authFetch('/api/profile/password', {
        method: 'POST',
        body: JSON.stringify({ currentPassword, newPassword }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error ?? 'Could not change password');
      setCurrentPassword('');
      setNewPassword('');
      onNotify('Password updated.');
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Password change failed');
    } finally {
      setChangingPw(false);
    }
  };

  const handleAvatarUpload = async (file: File) => {
    const fd = new FormData();
    fd.append('file', file);
    try {
      const res = await authFetch('/api/uploads/image?purpose=avatar', {
        method: 'POST',
        body: fd,
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error ?? 'Upload failed');
      onUserUpdated({ ...user, avatarUrl: data.url });
      onNotify('Avatar updated.');
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Avatar upload failed');
    }
  };

  const copyToken = (id: number, token: string) => {
    navigator.clipboard?.writeText(token).catch(() => {});
    setCopiedId(id);
    window.setTimeout(() => setCopiedId(null), 1500);
    onNotify('QR token copied — paste it into the Admin Scanner to test single-use validation.');
  };

  return (
    <div className="mx-auto max-w-6xl px-4 py-8 sm:px-6 lg:px-8">
      <div className="flex flex-wrap items-center justify-between gap-4 border-b border-[#DDD8CD] pb-6">
        <div className="min-w-0">
          <h1 className="font-display text-2xl font-semibold text-[#1F2421] sm:text-3xl">{user.name}</h1>
          <p className="mt-1 break-words text-sm text-[#69716B]">
            {user.email} · {user.role === 'ADMIN' ? 'Administrator' : 'Member'}
          </p>
        </div>

        <div className="flex w-full items-center gap-1 overflow-x-auto rounded-lg bg-[#ECE8DF] p-1 sm:w-auto">
          <button
            type="button"
            onClick={() => setTab('tickets')}
            className={`inline-flex flex-1 items-center justify-center gap-1.5 rounded-md px-2.5 py-2 text-xs font-medium whitespace-nowrap shrink-0 transition-colors sm:flex-initial sm:gap-2 sm:px-3.5 ${
              tab === 'tickets' ? 'bg-[#FCFBF8] text-[#2E5E52] shadow-sm font-semibold' : 'text-[#5A625C] hover:text-[#1F2421]'
            }`}
          >
            <QrCode className="h-3.5 w-3.5" />
            {t(locale, 'navTickets')}
          </button>
          <button
            type="button"
            onClick={() => setTab('notifications')}
            className={`inline-flex flex-1 items-center justify-center gap-1.5 rounded-md px-2.5 py-2 text-xs font-medium whitespace-nowrap shrink-0 transition-colors sm:flex-initial sm:gap-2 sm:px-3.5 ${
              tab === 'notifications'
                ? 'bg-[#FCFBF8] text-[#2E5E52] shadow-sm font-semibold'
                : notifications.some((n) => !n.isRead)
                  ? 'font-semibold text-[#C0392B] hover:text-[#992D22]'
                  : 'text-[#5A625C] hover:text-[#1F2421]'
            }`}
          >
            <Bell className="h-3.5 w-3.5" />
            {t(locale, 'notificationsTitle')}
            {notifications.filter((n) => !n.isRead).length > 0 && (
              <span className="inline-flex min-w-[18px] items-center justify-center rounded-full bg-[#C0392B] px-1.5 py-0.5 font-mono text-[10px] font-bold leading-none text-white">
                {notifications.filter((n) => !n.isRead).length}
              </span>
            )}
          </button>
          <button
            type="button"
            onClick={() => setTab('profile')}
            className={`inline-flex flex-1 items-center justify-center gap-1.5 rounded-md px-2.5 py-2 text-xs font-medium whitespace-nowrap shrink-0 transition-colors sm:flex-initial sm:gap-2 sm:px-3.5 ${
              tab === 'profile' ? 'bg-[#FCFBF8] text-[#2E5E52] shadow-sm font-semibold' : 'text-[#5A625C] hover:text-[#1F2421]'
            }`}
          >
            <User className="h-3.5 w-3.5" />
            {t(locale, 'profileTitle')}
          </button>
        </div>
      </div>

      {error && (
        <div className="mt-6 rounded-xl border border-[#E7C5C2] bg-[#F8EAE8] px-4 py-3 text-sm text-[#8D3430]">
          {error}
        </div>
      )}

      {/* Tickets Tab */}
      {tab === 'tickets' && (
        <div className="mt-8 space-y-6">
          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={() => setTicketFilter('upcoming')}
              className={`rounded-md px-3.5 py-1.5 text-xs font-semibold transition-colors ${
                ticketFilter === 'upcoming'
                  ? 'bg-[#2E5E52] text-[#FCFBF8]'
                  : 'border border-[#DDD8CD] bg-[#FCFBF8] text-[#5A625C] hover:text-[#1F2421]'
              }`}
            >
              {t(locale, 'upcoming')}
            </button>
            <button
              type="button"
              onClick={() => setTicketFilter('past')}
              className={`rounded-md px-3.5 py-1.5 text-xs font-semibold transition-colors ${
                ticketFilter === 'past'
                  ? 'bg-[#2E5E52] text-[#FCFBF8]'
                  : 'border border-[#DDD8CD] bg-[#FCFBF8] text-[#5A625C] hover:text-[#1F2421]'
              }`}
            >
              {t(locale, 'past')}
            </button>
          </div>

          {loading ? (
            <div className="space-y-4">
              {Array.from({ length: 2 }).map((_, i) => (
                <div key={i} className="h-44 animate-pulse rounded-2xl bg-[#E8E3D9]" />
              ))}
            </div>
          ) : filteredBookings.length === 0 ? (
            <div className="rounded-2xl border border-[#DDD8CD] bg-[#FCFBF8] p-12 text-center text-sm text-[#69716B]">
              {t(locale, 'noTickets')}
            </div>
          ) : (
            <div className="space-y-4">
              {filteredBookings.map((b) => (
                <div
                  key={b.id}
                  className="grid gap-5 rounded-2xl border border-[#DDD8CD] bg-[#FCFBF8] p-4 shadow-sm sm:p-5 md:grid-cols-[96px_1fr_180px] md:gap-6"
                >
                  <PosterArt
                    posterUrl={b.posterUrl}
                    title={b.movieTitle}
                    className="hidden aspect-[3/4] w-24 rounded-lg border border-[#DDD8CD] md:block"
                  />

                  <div className="flex min-w-0 flex-col justify-between gap-4">
                    <div>
                      <div className="flex flex-wrap items-center gap-2 text-xs text-[#69716B]">
                        <span className="font-mono text-[#3A413D]">#{b.receiptNumber}</span>
                        <span>·</span>
                        <span>{b.status}</span>
                        {b.ticketUsedAt && (
                          <>
                            <span>·</span>
                            <span className="font-medium text-[#8E6324]">USED</span>
                          </>
                        )}
                      </div>
                      <h3 className="mt-1 font-display text-xl font-semibold text-[#1F2421]">
                        {b.movieTitle}
                      </h3>
                      <p className="mt-1 text-sm text-[#5A625C]">
                        {b.hallName} · {b.format} ·{' '}
                        {new Date(b.startsAt).toLocaleString(
                          locale === 'FR' ? 'fr-FR' : 'en-US',
                          { dateStyle: 'medium', timeStyle: 'short' },
                        )}
                      </p>
                      <p className="mt-2 font-mono text-xs text-[#4A524D]">
                        Seats: {b.seats.map((s) => `${s.label}${s.tier === 'VIP' ? ' (VIP)' : ''}`).join(', ') || '—'}
                      </p>
                      {b.attendeePhotoUrl && (
                        <div className="mt-3 flex items-center gap-2.5 text-xs text-[#5A625C]">
                          <img
                            src={b.attendeePhotoUrl}
                            alt={`Attendee ${b.customerName}`}
                            className="h-9 w-9 rounded-md border border-[#DDD8CD] object-cover"
                          />
                          <span>Attendee photo included on PDF receipt</span>
                        </div>
                      )}
                    </div>

                    <div className="flex flex-wrap items-center gap-3">
                      <span className="font-mono text-base font-semibold tabular-nums text-[#2E5E52]">
                        {formatMoney(b.totalCents, b.currency || currency, locale)}
                      </span>
                      <button
                        type="button"
                        onClick={() => handleDownloadPdf(b.id, b.receiptNumber)}
                        className="inline-flex items-center gap-1.5 rounded-lg border border-[#D8D3C8] bg-[#F3F0E9] px-3 py-1.5 text-xs font-medium text-[#1F2421] hover:border-[#2E5E52]/50 hover:bg-[#EAF1ED]"
                      >
                        <Download className="h-3.5 w-3.5" />
                        {t(locale, 'downloadPdf')}
                      </button>
                      {b.qrToken && (
                        <button
                          type="button"
                          onClick={() => copyToken(b.id, b.qrToken!)}
                          className="inline-flex items-center gap-1.5 rounded-lg px-3 py-1.5 text-xs text-[#5A625C] hover:bg-[#EFECE5] hover:text-[#1F2421]"
                        >
                          {copiedId === b.id ? (
                            <Check className="h-3.5 w-3.5 text-[#2E6A4E]" />
                          ) : (
                            <Copy className="h-3.5 w-3.5" />
                          )}
                          Copy QR token
                        </button>
                      )}
                    </div>
                  </div>

                  <div className="flex flex-col items-center justify-center rounded-xl border border-[#E1DCD1] bg-white p-3">
                    {b.qrDataUrl ? (
                      <>
                        <img src={b.qrDataUrl} alt={`QR ${b.ticketCode}`} className="h-32 w-32" />
                        <span className="mt-1 font-mono text-[10px] font-semibold text-[#2F3631]">
                          {b.ticketCode}
                        </span>
                      </>
                    ) : (
                      <span className="text-xs text-[#7B827C]">No active ticket</span>
                    )}
                  </div>
                </div>
              ))}
            </div>
          )}
        </div>
      )}

      {/* Notifications Tab */}
      {tab === 'notifications' && (
        <div className="mt-8 space-y-4">
          <div className="flex items-center justify-between">
            <h2 className="font-display text-xl font-semibold text-[#1F2421]">
              {t(locale, 'notificationsTitle')}
            </h2>
            {notifications.some((n) => !n.isRead) && (
              <button
                type="button"
                onClick={handleMarkAllRead}
                className="text-xs font-medium text-[#2E5E52] hover:underline"
              >
                {t(locale, 'markAllRead')}
              </button>
            )}
          </div>

          {notifications.length === 0 ? (
            <p className="rounded-2xl border border-[#DDD8CD] bg-[#FCFBF8] p-8 text-center text-sm text-[#69716B]">
              {t(locale, 'noNotifications')}
            </p>
          ) : (
            <div className="space-y-2.5">
              {notifications.map((n) => (
                <div
                  key={n.id}
                  className={`flex flex-wrap items-start justify-between gap-4 rounded-2xl border p-4 transition-colors ${
                    n.isRead
                      ? 'border-[#DDD8CD] bg-[#FCFBF8] opacity-75'
                      : 'border-[#EBBAB6] bg-[#FDF1F0]'
                  }`}
                >
                  <div className="min-w-0 flex-1 space-y-1">
                    <div className="flex flex-wrap items-center gap-2 text-xs text-[#69716B]">
                      {!n.isRead && (
                        <span className="rounded bg-[#C0392B] px-1.5 py-0.5 font-mono text-[10px] font-bold text-white">
                          UNREAD
                        </span>
                      )}
                      <span
                        className={`font-medium ${
                          n.isRead ? 'text-[#2E5E52]' : 'text-[#B42318]'
                        }`}
                      >
                        {n.type.replaceAll('_', ' ')}
                      </span>
                      <span>·</span>
                      <span className="font-mono tabular-nums">
                        {new Date(n.createdAt).toLocaleString()}
                      </span>
                    </div>
                    <p
                      className={`break-words font-semibold ${
                        n.isRead ? 'text-[#1F2421]' : 'text-[#8D231A]'
                      }`}
                    >
                      {n.title}
                    </p>
                    <p className="break-words text-sm text-[#4A524D]">{n.message}</p>
                  </div>
                  {!n.isRead && (
                    <button
                      type="button"
                      onClick={() => handleMarkRead(n.id)}
                      className="shrink-0 rounded-md border border-[#E5B0AC] bg-white px-2.5 py-1.5 text-xs font-medium text-[#B42318] hover:bg-[#FAE4E2]"
                    >
                      {t(locale, 'markRead')}
                    </button>
                  )}
                </div>
              ))}
            </div>
          )}
        </div>
      )}

      {/* Profile Tab */}
      {tab === 'profile' && (
        <div className="mt-8 grid items-start gap-6 md:grid-cols-[240px_1fr] md:gap-8">
          <div className="space-y-4 rounded-2xl border border-[#DDD8CD] bg-[#FCFBF8] p-5 text-center">
            {user.avatarUrl ? (
              <img
                src={user.avatarUrl}
                alt={user.name}
                className="mx-auto h-24 w-24 rounded-full object-cover border border-[#DDD8CD]"
              />
            ) : (
              <div className="mx-auto flex h-24 w-24 items-center justify-center rounded-full bg-[#EAF1ED] font-display text-2xl font-semibold text-[#2E5E52]">
                {user.name.slice(0, 1).toUpperCase()}
              </div>
            )}
            <label className="inline-flex cursor-pointer items-center gap-2 rounded-lg border border-[#D8D3C8] bg-[#F3F0E9] px-3 py-2 text-xs font-medium text-[#1F2421] hover:border-[#2E5E52]/50 hover:bg-[#EAF1ED]">
              <Upload className="h-3.5 w-3.5" />
              Upload Avatar (2 MB)
              <input
                type="file"
                accept="image/png,image/jpeg"
                className="hidden"
                onChange={(e) => {
                  const file = e.target.files?.[0];
                  if (file) handleAvatarUpload(file);
                }}
              />
            </label>
          </div>

          <form
            onSubmit={handleSaveProfile}
            className="space-y-4 rounded-2xl border border-[#DDD8CD] bg-[#FCFBF8] p-4 sm:p-6"
          >
            <p className="text-xs text-[#69716B]">{t(locale, 'demoBanner')}</p>
            <label className="block text-sm">
              <span className="font-medium text-[#4A524D]">Display Name</span>
              <input
                value={name}
                onChange={(e) => setName(e.target.value)}
                required
                className="mt-1.5 w-full rounded-lg border border-[#D8D3C8] bg-white px-3 py-2 text-base text-[#1F2421] sm:text-sm"
              />
            </label>
            <label className="block text-sm">
              <span className="font-medium text-[#4A524D]">Phone (optional)</span>
              <input
                value={phone}
                onChange={(e) => setPhone(e.target.value)}
                className="mt-1.5 w-full rounded-lg border border-[#D8D3C8] bg-white px-3 py-2 text-base text-[#1F2421] sm:text-sm"
              />
            </label>
            <button
              type="submit"
              disabled={saving}
              className="rounded-lg bg-[#2E5E52] px-5 py-2.5 text-sm font-semibold text-[#FCFBF8] hover:bg-[#244B41] disabled:opacity-60"
            >
              {saving ? 'Saving...' : t(locale, 'saveProfile')}
            </button>
          </form>

          {!user.isDemoAccount && user.uid.startsWith('usr_') && (
            <form
              onSubmit={handleChangePassword}
              className="space-y-4 rounded-2xl border border-[#DDD8CD] bg-[#FCFBF8] p-4 sm:p-6 md:col-start-2"
            >
              <h3 className="font-display text-lg font-semibold text-[#1F2421]">
                {t(locale, 'changePassword')}
              </h3>
              <div className="grid gap-4 sm:grid-cols-2">
                <label className="block text-sm">
                  <span className="font-medium text-[#4A524D]">{t(locale, 'currentPassword')}</span>
                  <input
                    type="password"
                    required
                    value={currentPassword}
                    onChange={(e) => setCurrentPassword(e.target.value)}
                    className="mt-1.5 w-full rounded-lg border border-[#D8D3C8] bg-white px-3 py-2 text-base text-[#1F2421] sm:text-sm"
                  />
                </label>
                <label className="block text-sm">
                  <span className="font-medium text-[#4A524D]">{t(locale, 'newPassword')}</span>
                  <input
                    type="password"
                    required
                    minLength={8}
                    value={newPassword}
                    onChange={(e) => setNewPassword(e.target.value)}
                    className="mt-1.5 w-full rounded-lg border border-[#D8D3C8] bg-white px-3 py-2 text-base text-[#1F2421] sm:text-sm"
                  />
                </label>
              </div>
              <button
                type="submit"
                disabled={changingPw}
                className="rounded-lg border border-[#D8D3C8] bg-[#F3F0E9] px-4 py-2 text-sm font-medium text-[#1F2421] hover:border-[#2E5E52]/50 hover:bg-[#EAF1ED] disabled:opacity-60"
              >
                {changingPw ? 'Updating...' : t(locale, 'changePassword')}
              </button>
            </form>
          )}
        </div>
      )}
    </div>
  );
}
