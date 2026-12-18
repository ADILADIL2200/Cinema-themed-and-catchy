import { useCallback, useEffect, useMemo, useState } from 'react';
import { onAuthStateChanged } from 'firebase/auth';
import { Bell, LogOut, Menu, Play, Search, X } from 'lucide-react';
import {
  extractYoutubeEmbedUrl,
  formatDuration,
  formatMoney,
  type AppLocale,
} from './shared/schemas.ts';
import { t } from './shared/i18n.ts';
import { auth, authFetch, getDemoToken, logOutAll } from './lib/firebase.ts';
import type { AppUser, MovieItem, NotificationItem, ShowtimeSummary } from './types/app.ts';
import { PosterArt } from './components/PosterArt.tsx';
import { AuthModal } from './components/AuthModal.tsx';
import { BookingFlow } from './components/BookingFlow.tsx';
import { CustomerDashboard } from './components/CustomerDashboard.tsx';
import { AdminDashboard } from './components/AdminDashboard.tsx';

type ViewMode = 'home' | 'booking' | 'customer' | 'admin';

const HERO_IMAGE = '/src/assets/images/hero_cinema_banner_1797616929675.jpg';

export default function App() {
  const [locale, setLocale] = useState<AppLocale>('EN');
  const [currency, setCurrency] = useState('USD');
  const [stripeConfigured, setStripeConfigured] = useState(false);
  const [view, setView] = useState<ViewMode>('home');
  const [customerTab, setCustomerTab] = useState<'tickets' | 'notifications' | 'profile'>('tickets');
  const [user, setUser] = useState<AppUser | null>(null);
  const [authModalOpen, setAuthModalOpen] = useState(false);
  const [authModalReason, setAuthModalReason] = useState('');
  const [pendingBooking, setPendingBooking] = useState<{
    movie: MovieItem;
    showtime?: ShowtimeSummary;
  } | null>(null);
  const [movies, setMovies] = useState<MovieItem[]>([]);
  const [loadingMovies, setLoadingMovies] = useState(true);
  const [searchQuery, setSearchQuery] = useState('');
  const [genreFilter, setGenreFilter] = useState('ALL');
  const [activeMovie, setActiveMovie] = useState<MovieItem | null>(null);
  const [activeShowtime, setActiveShowtime] = useState<ShowtimeSummary | null>(null);
  const [trailerMovie, setTrailerMovie] = useState<MovieItem | null>(null);
  const [notifications, setNotifications] = useState<NotificationItem[]>([]);
  const [unreadCount, setUnreadCount] = useState(0);
  const [notifDropdownOpen, setNotifDropdownOpen] = useState(false);
  const [mobileMenuOpen, setMobileMenuOpen] = useState(false);
  const [toast, setToast] = useState<string | null>(null);

  const showToast = useCallback((msg: string) => {
    setToast(msg);
    window.setTimeout(() => setToast(null), 3500);
  }, []);

  const loadMovies = useCallback(async () => {
    setLoadingMovies(true);
    try {
      const res = await fetch('/api/movies');
      const data = await res.json();
      setMovies(data.movies ?? []);
      if (data.currency) setCurrency(data.currency);
    } catch {
      showToast('Failed to load movie catalog.');
    } finally {
      setLoadingMovies(false);
    }
  }, [showToast]);

  const loadNotifications = useCallback(async () => {
    if (!user) {
      setNotifications([]);
      setUnreadCount(0);
      return;
    }
    try {
      const res = await authFetch('/api/notifications');
      if (res.ok) {
        const data = await res.json();
        setNotifications(data.notifications ?? []);
        setUnreadCount(data.unreadCount ?? 0);
      }
    } catch {
      // silent polling retry next cycle
    }
  }, [user]);

  useEffect(() => {
    fetch('/api/health')
      .then((r) => r.json())
      .then((d) => {
        if (d.currency) setCurrency(d.currency);
        setStripeConfigured(Boolean(d.stripeConfigured));
      })
      .catch(() => {});
    loadMovies();
  }, [loadMovies]);

  // Listen to Firebase Google Sign-In state when no demo token is active
  useEffect(() => {
    return onAuthStateChanged(auth, async (fbUser) => {
      if (getDemoToken()) return;
      if (!fbUser) {
        setUser(null);
        return;
      }
      try {
        const token = await fbUser.getIdToken();
        const res = await fetch('/api/auth/me', {
          headers: { Authorization: `Bearer ${token}` },
        });
        if (res.ok) {
          const data = await res.json();
          setUser(data.user);
        }
      } catch {
        setUser(null);
      }
    });
  }, []);

  // 30-second notification polling
  useEffect(() => {
    loadNotifications();
    if (!user) return;
    const id = window.setInterval(loadNotifications, 30_000);
    return () => window.clearInterval(id);
  }, [user, loadNotifications]);

  const genres = useMemo(() => {
    const set = new Set(movies.map((m) => m.genre));
    return ['ALL', ...Array.from(set)];
  }, [movies]);

  const visibleMovies = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    return movies.filter((m) => {
      if (genreFilter !== 'ALL' && m.genre !== genreFilter) return false;
      if (q && !m.title.toLowerCase().includes(q) && !m.director.toLowerCase().includes(q)) {
        return false;
      }
      return true;
    });
  }, [movies, searchQuery, genreFilter]);

  const featuredMovie = movies.find((m) => m.isFeatured) ?? movies[0] ?? null;

  const openBooking = (movie: MovieItem, showtime?: ShowtimeSummary) => {
    if (!user) {
      setPendingBooking({ movie, showtime });
      setAuthModalReason(t(locale, 'loginToOrder'));
      setAuthModalOpen(true);
      return;
    }
    setActiveMovie(movie);
    setActiveShowtime(showtime ?? null);
    setView('booking');
    window.scrollTo({ top: 0, behavior: 'smooth' });
  };

  const handleLogout = async () => {
    await logOutAll();
    setUser(null);
    setNotifications([]);
    setUnreadCount(0);
    setMobileMenuOpen(false);
    setNotifDropdownOpen(false);
    setView('home');
    showToast('Signed out.');
  };

  const trailerEmbed = extractYoutubeEmbedUrl(trailerMovie?.trailerUrl);

  return (
    <div className="min-h-screen bg-[#F6F4EF] text-[#1F2421]">
      {/* Top Bar — Strict 3-zone contract */}
      <header className="sticky top-0 z-40 border-b border-[#DDD8CD] bg-[#FCFBF8]/92 backdrop-blur-md">
        <div className="mx-auto flex h-16 max-w-[1440px] items-center justify-between gap-3 px-4 sm:gap-8 sm:px-6 lg:px-8">
          {/* Zone 1: Brand Wordmark */}
          <button
            type="button"
            onClick={() => {
              setView('home');
              setMobileMenuOpen(false);
              setNotifDropdownOpen(false);
            }}
            className="font-display text-lg font-bold tracking-tight text-[#1F2421] whitespace-nowrap shrink-0 sm:text-xl"
          >
            {t(locale, 'brand')}
          </button>

          {/* Zone 2: Concise single-line nav links (desktop) */}
          <nav className="hidden items-center gap-6 text-sm font-medium text-[#5A625C] md:flex">
            <button
              type="button"
              onClick={() => {
                setView('home');
                setNotifDropdownOpen(false);
              }}
              className={`whitespace-nowrap shrink-0 transition-colors hover:text-[#1F2421] ${
                view === 'home' ? 'text-[#2E5E52] font-semibold' : ''
              }`}
            >
              {t(locale, 'navMovies')}
            </button>
            <button
              type="button"
              onClick={() => {
                if (!user) {
                  setAuthModalOpen(true);
                  return;
                }
                setNotifDropdownOpen(false);
                setCustomerTab('tickets');
                setView('customer');
              }}
              className={`whitespace-nowrap shrink-0 transition-colors hover:text-[#1F2421] ${
                view === 'customer' && customerTab === 'tickets' ? 'text-[#2E5E52] font-semibold' : ''
              }`}
            >
              {t(locale, 'navTickets')}
            </button>
            <button
              type="button"
              onClick={() => {
                if (!user) {
                  setAuthModalOpen(true);
                  return;
                }
                setNotifDropdownOpen((o) => !o);
              }}
              className={`relative inline-flex items-center gap-1.5 whitespace-nowrap shrink-0 transition-colors ${
                unreadCount > 0
                  ? 'font-semibold text-[#C0392B] hover:text-[#992D22]'
                  : 'hover:text-[#1F2421]'
              }`}
            >
              <Bell className="h-4 w-4" />
              <span>{t(locale, 'navNotifications')}</span>
              {unreadCount > 0 && (
                <span className="inline-flex min-w-[18px] items-center justify-center rounded-full bg-[#C0392B] px-1.5 py-0.5 font-mono text-[10px] font-bold leading-none text-white">
                  {unreadCount}
                </span>
              )}
            </button>
            {user?.role === 'ADMIN' && (
              <button
                type="button"
                onClick={() => {
                  setNotifDropdownOpen(false);
                  setView('admin');
                }}
                className={`whitespace-nowrap shrink-0 transition-colors hover:text-[#2E5E52] ${
                  view === 'admin' ? 'text-[#2E5E52] font-semibold' : ''
                }`}
              >
                {t(locale, 'navAdmin')}
              </button>
            )}
          </nav>

          {/* Zone 3: Single Primary Action + mobile bell/menu triggers */}
          <div className="flex items-center gap-2 shrink-0 sm:gap-3">
            {user && (
              <button
                type="button"
                aria-label={t(locale, 'navNotifications')}
                onClick={() => {
                  setMobileMenuOpen(false);
                  setNotifDropdownOpen((o) => !o);
                }}
                className={`relative inline-flex h-10 w-10 items-center justify-center rounded-lg border transition-colors md:hidden ${
                  unreadCount > 0
                    ? 'border-[#EBBAB6] bg-[#FDF1F0] text-[#C0392B]'
                    : 'border-[#DDD8CD] bg-[#F6F4EF] text-[#5A625C]'
                }`}
              >
                <Bell className="h-4 w-4" />
                {unreadCount > 0 && (
                  <span className="absolute -right-1 -top-1 inline-flex min-w-[18px] items-center justify-center rounded-full bg-[#C0392B] px-1 py-0.5 font-mono text-[10px] font-bold leading-none text-white">
                    {unreadCount}
                  </span>
                )}
              </button>
            )}

            {user ? (
              <button
                type="button"
                onClick={handleLogout}
                className="inline-flex h-10 items-center gap-1.5 rounded-lg border border-[#D8D3C8] bg-[#F6F4EF] px-2.5 text-xs font-medium text-[#2F3631] whitespace-nowrap shrink-0 transition-colors hover:border-[#2E5E52]/50 hover:bg-[#EAF1ED] sm:gap-2 sm:px-3.5"
              >
                <span className="hidden max-w-[110px] truncate sm:inline">{user.name}</span>
                <LogOut className="h-3.5 w-3.5 text-[#5A625C]" />
              </button>
            ) : (
              <button
                type="button"
                onClick={() => setAuthModalOpen(true)}
                className="rounded-lg bg-[#2E5E52] px-3.5 py-2 text-xs font-semibold text-[#FCFBF8] whitespace-nowrap shrink-0 transition-colors hover:bg-[#244B41] sm:px-4"
              >
                {t(locale, 'signIn')}
              </button>
            )}

            <button
              type="button"
              aria-label={mobileMenuOpen ? 'Close menu' : 'Open menu'}
              aria-expanded={mobileMenuOpen}
              onClick={() => {
                setNotifDropdownOpen(false);
                setMobileMenuOpen((o) => !o);
              }}
              className="inline-flex h-10 w-10 items-center justify-center rounded-lg border border-[#DDD8CD] bg-[#F6F4EF] text-[#1F2421] transition-colors hover:bg-[#EAF1ED] md:hidden"
            >
              {mobileMenuOpen ? <X className="h-4 w-4" /> : <Menu className="h-4 w-4" />}
            </button>
          </div>
        </div>

        {/* Shared Notification Popover (safe viewport bounds on mobile & anchored on desktop) */}
        {notifDropdownOpen && user && (
          <div className="fixed left-3 right-3 top-[68px] z-50 rounded-2xl border border-[#DDD8CD] bg-[#FCFBF8] p-3 shadow-xl md:absolute md:left-auto md:right-6 md:top-[60px] md:w-80 lg:right-8">
            <div className="mb-2 flex items-center justify-between px-1">
              <span className="inline-flex items-center gap-1.5 text-xs font-semibold text-[#1F2421]">
                {t(locale, 'notificationsTitle')}
                {unreadCount > 0 && (
                  <span className="rounded bg-[#FDECEC] px-1.5 py-0.5 font-mono text-[10px] font-semibold text-[#B42318]">
                    {unreadCount} new
                  </span>
                )}
              </span>
              <div className="flex items-center gap-3">
                <button
                  type="button"
                  onClick={() => {
                    setNotifDropdownOpen(false);
                    setCustomerTab('notifications');
                    setView('customer');
                  }}
                  className="text-xs font-medium text-[#2E5E52] hover:underline"
                >
                  View all
                </button>
                <button
                  type="button"
                  onClick={() => setNotifDropdownOpen(false)}
                  aria-label="Close notifications"
                  className="rounded p-0.5 text-[#69716B] hover:bg-[#EFECE5]"
                >
                  <X className="h-3.5 w-3.5" />
                </button>
              </div>
            </div>
            <div className="max-h-[60vh] space-y-1.5 overflow-y-auto md:max-h-64">
              {notifications.length === 0 ? (
                <p className="p-3 text-xs text-[#69716B]">{t(locale, 'noNotifications')}</p>
              ) : (
                notifications.slice(0, 6).map((n) => (
                  <button
                    key={n.id}
                    type="button"
                    onClick={async () => {
                      await authFetch(`/api/notifications/${n.id}/read`, { method: 'PATCH' });
                      loadNotifications();
                      setNotifDropdownOpen(false);
                      setCustomerTab('notifications');
                      setView('customer');
                    }}
                    className={`w-full rounded-lg border p-2.5 text-left transition-colors ${
                      n.isRead
                        ? 'border-transparent hover:bg-[#EFECE5] opacity-70'
                        : 'border-[#F2C7C4] bg-[#FDF1F0] hover:bg-[#FAE4E2]'
                    }`}
                  >
                    <div className="flex items-start justify-between gap-2">
                      <p
                        className={`min-w-0 text-xs font-semibold ${
                          n.isRead ? 'text-[#1F2421]' : 'text-[#992D22]'
                        }`}
                      >
                        {n.title}
                      </p>
                      {!n.isRead && (
                        <span className="shrink-0 font-mono text-[10px] font-bold text-[#C0392B]">
                          NEW
                        </span>
                      )}
                    </div>
                    <p className="mt-0.5 line-clamp-2 text-[11px] text-[#5A625C]">
                      {n.message}
                    </p>
                  </button>
                ))
              )}
            </div>
          </div>
        )}

        {/* Mobile Navigation Drawer */}
        {mobileMenuOpen && (
          <nav className="border-t border-[#DDD8CD] bg-[#FCFBF8] px-4 py-3 shadow-lg md:hidden">
            <div className="flex flex-col gap-1">
              <button
                type="button"
                onClick={() => {
                  setView('home');
                  setMobileMenuOpen(false);
                }}
                className={`rounded-lg px-3 py-2.5 text-left text-sm font-medium transition-colors ${
                  view === 'home' ? 'bg-[#EAF1ED] text-[#2E5E52] font-semibold' : 'text-[#4A524D] hover:bg-[#F3F0E9]'
                }`}
              >
                {t(locale, 'navMovies')}
              </button>
              <button
                type="button"
                onClick={() => {
                  setMobileMenuOpen(false);
                  if (!user) {
                    setAuthModalOpen(true);
                    return;
                  }
                  setCustomerTab('tickets');
                  setView('customer');
                }}
                className={`rounded-lg px-3 py-2.5 text-left text-sm font-medium transition-colors ${
                  view === 'customer' && customerTab === 'tickets'
                    ? 'bg-[#EAF1ED] text-[#2E5E52] font-semibold'
                    : 'text-[#4A524D] hover:bg-[#F3F0E9]'
                }`}
              >
                {t(locale, 'navTickets')}
              </button>
              <button
                type="button"
                onClick={() => {
                  setMobileMenuOpen(false);
                  if (!user) {
                    setAuthModalOpen(true);
                    return;
                  }
                  setCustomerTab('notifications');
                  setView('customer');
                }}
                className={`flex items-center justify-between rounded-lg px-3 py-2.5 text-left text-sm font-medium transition-colors ${
                  view === 'customer' && customerTab === 'notifications'
                    ? 'bg-[#EAF1ED] text-[#2E5E52] font-semibold'
                    : unreadCount > 0
                      ? 'bg-[#FDF1F0] font-semibold text-[#C0392B]'
                      : 'text-[#4A524D] hover:bg-[#F3F0E9]'
                }`}
              >
                <span>{t(locale, 'navNotifications')}</span>
                {unreadCount > 0 && (
                  <span className="inline-flex min-w-[20px] items-center justify-center rounded-full bg-[#C0392B] px-1.5 py-0.5 font-mono text-[10px] font-bold leading-none text-white">
                    {unreadCount}
                  </span>
                )}
              </button>
              {user && (
                <button
                  type="button"
                  onClick={() => {
                    setMobileMenuOpen(false);
                    setCustomerTab('profile');
                    setView('customer');
                  }}
                  className={`rounded-lg px-3 py-2.5 text-left text-sm font-medium transition-colors ${
                    view === 'customer' && customerTab === 'profile'
                      ? 'bg-[#EAF1ED] text-[#2E5E52] font-semibold'
                      : 'text-[#4A524D] hover:bg-[#F3F0E9]'
                  }`}
                >
                  {t(locale, 'profileTitle')}
                </button>
              )}
              {user?.role === 'ADMIN' && (
                <button
                  type="button"
                  onClick={() => {
                    setMobileMenuOpen(false);
                    setView('admin');
                  }}
                  className={`rounded-lg px-3 py-2.5 text-left text-sm font-medium transition-colors ${
                    view === 'admin'
                      ? 'bg-[#EAF1ED] text-[#2E5E52] font-semibold'
                      : 'text-[#4A524D] hover:bg-[#F3F0E9]'
                  }`}
                >
                  {t(locale, 'navAdmin')}
                </button>
              )}
              {user && (
                <div className="mt-2 border-t border-[#E6E2D8] px-3 pt-2 text-xs text-[#69716B]">
                  Signed in as <span className="font-medium text-[#1F2421]">{user.name}</span>
                </div>
              )}
            </div>
          </nav>
        )}
      </header>

      {/* Subtle Portfolio Demo Notice Bar */}
      <div className="border-b border-[#E3DEC9] bg-[#F1EDE1]">
        <div className="mx-auto flex max-w-[1440px] flex-wrap items-center justify-between gap-3 px-4 py-2 text-xs text-[#695B3E] sm:px-6 lg:px-8">
          <span>{t(locale, 'demoBanner')}</span>
          <div className="flex items-center gap-1.5">
            <button
              type="button"
              onClick={() => setLocale('EN')}
              className={`rounded px-2 py-0.5 font-mono transition-colors ${
                locale === 'EN' ? 'bg-[#FCFBF8] text-[#2E5E52] shadow-sm font-semibold' : 'hover:text-[#1F2421]'
              }`}
            >
              EN
            </button>
            <button
              type="button"
              onClick={() => setLocale('FR')}
              className={`rounded px-2 py-0.5 font-mono transition-colors ${
                locale === 'FR' ? 'bg-[#FCFBF8] text-[#2E5E52] shadow-sm font-semibold' : 'hover:text-[#1F2421]'
              }`}
            >
              FR
            </button>
          </div>
        </div>
      </div>

      {/* Main Views */}
      {view === 'booking' && activeMovie && user && (
        <BookingFlow
          movie={activeMovie}
          initialShowtime={activeShowtime}
          user={user}
          locale={locale}
          currency={currency}
          stripeConfigured={stripeConfigured}
          onRequireAuth={() => {
            setAuthModalReason(t(locale, 'loginToOrder'));
            setAuthModalOpen(true);
          }}
          onUserUpdated={setUser}
          onWatchTrailer={(m) => setTrailerMovie(m)}
          onClose={() => setView('home')}
          onViewTickets={() => {
            setCustomerTab('tickets');
            setView('customer');
          }}
          onNotify={showToast}
        />
      )}

      {view === 'customer' && user && (
        <CustomerDashboard
          initialTab={customerTab}
          user={user}
          locale={locale}
          currency={currency}
          notifications={notifications}
          onRefreshNotifications={loadNotifications}
          onUserUpdated={setUser}
          onNotify={showToast}
        />
      )}

      {view === 'admin' && user?.role === 'ADMIN' && (
        <AdminDashboard
          locale={locale}
          currency={currency}
          movies={movies}
          onMoviesChanged={loadMovies}
          onNotify={showToast}
        />
      )}

      {view === 'home' && (
        <main>
          {/* Editorial Cinema Hero */}
          <section className="relative min-h-[400px] overflow-hidden border-b border-[#DDD8CD] sm:min-h-[480px]">
            <img
              src={HERO_IMAGE}
              alt="Lumière Cinema boutique auditorium"
              className="absolute inset-0 h-full w-full object-cover"
            />
            <div className="absolute inset-0 bg-gradient-to-r from-[#1F2421]/88 via-[#26302B]/70 to-[#1F2421]/25" />
            <div className="relative mx-auto flex min-h-[400px] max-w-[1440px] flex-col justify-center px-4 py-12 sm:min-h-[480px] sm:px-6 sm:py-20 lg:px-8">
              <p className="text-xs font-medium tracking-wide text-[#D4E2DA]">
                {t(locale, 'heroKicker')}
              </p>
              <h1 className="mt-3 max-w-2xl font-display text-[clamp(2rem,5vw,3.9rem)] font-semibold leading-[1.08] tracking-tight text-[#FCFBF8]">
                {t(locale, 'heroTitle')}
              </h1>
              <p className="mt-4 max-w-xl text-sm leading-relaxed text-[#E7E5DE] sm:text-base">
                {t(locale, 'heroSubtitle')}
              </p>
              <div className="mt-7 flex flex-col gap-3 sm:mt-8 sm:flex-row sm:flex-wrap sm:items-center">
                <a
                  href="#now-playing"
                  className="inline-flex justify-center rounded-lg bg-[#FCFBF8] px-5 py-3 text-sm font-semibold text-[#1F2421] shadow-sm transition-colors hover:bg-[#EAF1ED]"
                >
                  {t(locale, 'heroCta')}
                </a>
                {!user && (
                  <button
                    type="button"
                    onClick={() => setAuthModalOpen(true)}
                    className="rounded-lg border border-[#FCFBF8]/35 bg-[#1F2421]/45 px-5 py-3 text-sm font-medium text-[#FCFBF8] backdrop-blur-sm transition-colors hover:bg-[#1F2421]/65"
                  >
                    {t(locale, 'tryCustomer')} / Admin
                  </button>
                )}
                {featuredMovie?.trailerUrl && (
                  <button
                    type="button"
                    onClick={() => setTrailerMovie(featuredMovie)}
                    className="inline-flex items-center justify-center gap-2 px-3 py-2.5 text-sm font-medium text-[#F4F1EA] hover:text-white sm:justify-start sm:px-4 sm:py-3"
                  >
                    <Play className="h-4 w-4 shrink-0 text-[#C6DCD1]" />
                    <span className="truncate">
                      {t(locale, 'watchTrailer')}: {featuredMovie.title}
                    </span>
                  </button>
                )}
              </div>
            </div>
          </section>

          {/* Now Playing Catalog */}
          <section
            id="now-playing"
            className="mx-auto max-w-[1440px] px-4 py-14 sm:px-6 lg:px-8"
          >
            <div className="flex flex-col gap-4 border-b border-[#DDD8CD] pb-6 md:flex-row md:items-end md:justify-between">
              <div>
                <h2 className="font-display text-3xl font-semibold tracking-tight text-[#1F2421]">
                  {t(locale, 'nowPlaying')}
                </h2>
                <p className="mt-1 text-sm text-[#69716B]">
                  {visibleMovies.length} films · Select a poster or showtime to pick seats
                </p>
              </div>

              <div className="flex w-full flex-col gap-3 sm:flex-row sm:flex-wrap sm:items-center md:w-auto">
                <div className="relative w-full sm:w-60">
                  <Search className="pointer-events-none absolute left-3 top-2.5 h-4 w-4 text-[#7B827C]" />
                  <input
                    value={searchQuery}
                    onChange={(e) => setSearchQuery(e.target.value)}
                    placeholder={t(locale, 'searchPlaceholder')}
                    className="w-full rounded-lg border border-[#D8D3C8] bg-[#FCFBF8] py-2 pl-9 pr-3 text-base text-[#1F2421] placeholder:text-[#8E958F] sm:text-sm"
                  />
                </div>
                <div className="flex max-w-full flex-nowrap items-center gap-1 overflow-x-auto rounded-lg bg-[#ECE8DF] p-1 sm:flex-wrap">
                  {genres.map((g) => (
                    <button
                      key={g}
                      type="button"
                      onClick={() => setGenreFilter(g)}
                      className={`rounded-md px-3 py-1.5 text-xs font-medium whitespace-nowrap shrink-0 transition-colors ${
                        genreFilter === g
                          ? 'bg-[#FCFBF8] text-[#2E5E52] shadow-sm font-semibold'
                          : 'text-[#5A625C] hover:text-[#1F2421]'
                      }`}
                    >
                      {g === 'ALL' ? t(locale, 'allGenres') : g}
                    </button>
                  ))}
                </div>
              </div>
            </div>

            {loadingMovies ? (
              <div className="mt-8 grid gap-8 sm:grid-cols-2 lg:grid-cols-3">
                {Array.from({ length: 6 }).map((_, i) => (
                  <div key={i} className="space-y-3">
                    <div className="aspect-[3/4] animate-pulse rounded-2xl bg-[#E8E3D9]" />
                    <div className="h-5 w-2/3 animate-pulse rounded bg-[#E8E3D9]" />
                    <div className="h-4 w-1/2 animate-pulse rounded bg-[#E8E3D9]" />
                  </div>
                ))}
              </div>
            ) : visibleMovies.length === 0 ? (
              <div className="mt-10 rounded-2xl border border-[#DDD8CD] bg-[#FCFBF8] p-12 text-center">
                <p className="text-sm text-[#69716B]">{t(locale, 'noMovies')}</p>
                <button
                  type="button"
                  onClick={() => {
                    setSearchQuery('');
                    setGenreFilter('ALL');
                  }}
                  className="mt-4 rounded-lg bg-[#2E5E52] px-4 py-2 text-xs font-semibold text-[#FCFBF8] hover:bg-[#244B41]"
                >
                  {t(locale, 'clearFilters')}
                </button>
              </div>
            ) : (
              <div className="mt-8 grid gap-8 sm:grid-cols-2 lg:grid-cols-3">
                {visibleMovies.map((movie) => (
                  <article
                    key={movie.id}
                    className="group flex flex-col justify-between space-y-4"
                  >
                    <div className="space-y-3">
                      <button
                        type="button"
                        onClick={() => openBooking(movie)}
                        className="block w-full overflow-hidden rounded-2xl border border-[#DDD8CD] bg-[#FCFBF8] text-left shadow-sm transition-shadow hover:shadow-md focus-visible:ring-2 focus-visible:ring-[#2E5E52]"
                      >
                        <PosterArt
                          posterUrl={movie.posterUrl}
                          title={movie.title}
                          director={movie.director}
                          genre={movie.genre}
                          year={movie.releaseYear}
                          className="aspect-[3/4] w-full"
                        />
                      </button>

                      <div className="space-y-1">
                        <div className="flex items-center gap-2 text-xs text-[#69716B]">
                          <span>{movie.genre}</span>
                          <span aria-hidden="true">·</span>
                          <span className="font-mono tabular-nums">
                            {formatDuration(movie.durationMinutes)}
                          </span>
                          <span aria-hidden="true">·</span>
                          <span>{movie.ageRating}</span>
                          <span aria-hidden="true">·</span>
                          <span>{movie.language}</span>
                        </div>
                        <button
                          type="button"
                          onClick={() => openBooking(movie)}
                          className="font-display text-xl font-semibold text-[#1F2421] transition-colors hover:text-[#2E5E52]"
                        >
                          {movie.title}
                        </button>
                        <p className="line-clamp-2 text-sm text-[#5A625C]">{movie.description}</p>
                      </div>
                    </div>

                    <div className="space-y-3 border-t border-[#E1DCD1] pt-3">
                      {movie.showtimes.length > 0 && (
                        <div className="flex flex-wrap gap-2">
                          {movie.showtimes.slice(0, 3).map((st) => (
                            <button
                              key={st.id}
                              type="button"
                              onClick={() => openBooking(movie, st)}
                              className="rounded-md border border-[#D8D3C8] bg-[#FCFBF8] px-2.5 py-1.5 font-mono text-xs tabular-nums text-[#2F3631] transition-colors hover:border-[#2E5E52] hover:bg-[#EAF1ED] hover:text-[#244B41]"
                            >
                              {new Date(st.startsAt).toLocaleTimeString(
                                locale === 'FR' ? 'fr-FR' : 'en-US',
                                { hour: '2-digit', minute: '2-digit' },
                              )}
                            </button>
                          ))}
                        </div>
                      )}
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <span className="font-mono text-xs tabular-nums text-[#69716B]">
                          {movie.showtimes[0]
                            ? `From ${formatMoney(movie.showtimes[0].priceCents, currency, locale)}`
                            : 'Coming soon'}
                        </span>
                        <div className="flex items-center gap-3">
                          {movie.trailerUrl && (
                            <button
                              type="button"
                              onClick={() => setTrailerMovie(movie)}
                              className="text-xs font-medium text-[#5A625C] whitespace-nowrap hover:text-[#1F2421]"
                            >
                              {t(locale, 'watchTrailer')}
                            </button>
                          )}
                          <button
                            type="button"
                            onClick={() => openBooking(movie)}
                            className="text-xs font-semibold text-[#2E5E52] whitespace-nowrap hover:underline"
                          >
                            {t(locale, 'bookSeats')} →
                          </button>
                        </div>
                      </div>
                    </div>
                  </article>
                ))}
              </div>
            )}
          </section>
        </main>
      )}

      {/* Trailer Modal */}
      {trailerMovie && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-[#1F2421]/50 p-3 backdrop-blur-sm sm:p-4"
          role="dialog"
          aria-modal="true"
        >
          <div className="w-full max-w-3xl overflow-hidden rounded-2xl border border-[#DDD8CD] bg-[#FCFBF8] shadow-xl">
            <div className="flex items-center justify-between gap-3 border-b border-[#DDD8CD] px-4 py-3 sm:px-5">
              <h3 className="min-w-0 truncate font-display text-base font-semibold text-[#1F2421] sm:text-lg">
                {trailerMovie.title} — {t(locale, 'watchTrailer')}
              </h3>
              <button
                type="button"
                onClick={() => setTrailerMovie(null)}
                className="shrink-0 rounded-lg p-1.5 text-[#69716B] hover:bg-[#EFECE5] hover:text-[#1F2421]"
                aria-label="Close trailer"
              >
                <X className="h-5 w-5" />
              </button>
            </div>
            <div className="aspect-video bg-[#1F2421]">
              {trailerEmbed ? (
                <iframe
                  src={trailerEmbed}
                  title={`${trailerMovie.title} trailer`}
                  allow="accelerometer; autoplay; clipboard-write; encrypted-media; gyroscope; picture-in-picture"
                  allowFullScreen
                  className="h-full w-full"
                />
              ) : (
                <div className="flex h-full items-center justify-center text-sm text-[#DCD7CC]">
                  No trailer available for this title.
                </div>
              )}
            </div>
          </div>
        </div>
      )}

      <AuthModal
        open={authModalOpen}
        locale={locale}
        reasonMessage={authModalReason}
        onClose={() => {
          setAuthModalOpen(false);
          setAuthModalReason('');
        }}
        onAuthenticated={(u) => {
          setUser(u);
          setAuthModalReason('');
          showToast(`Signed in as ${u.name}`);
          if (pendingBooking) {
            setActiveMovie(pendingBooking.movie);
            setActiveShowtime(pendingBooking.showtime ?? null);
            setPendingBooking(null);
            setView('booking');
            window.scrollTo({ top: 0, behavior: 'smooth' });
            return;
          }
          if (u.role === 'ADMIN' && view === 'home') {
            setView('admin');
          }
        }}
      />

      {toast && (
        <div
          role="status"
          className="fixed bottom-4 left-4 right-4 z-50 rounded-xl border border-[#C6D5CD] bg-[#FCFBF8] px-4 py-3 text-sm font-medium text-[#1F2421] shadow-lg sm:bottom-5 sm:left-auto sm:right-5 sm:max-w-sm"
        >
          {toast}
        </div>
      )}

      <footer className="mt-16 border-t border-[#DDD8CD] bg-[#F2EFE7] py-8">
        <div className="mx-auto flex max-w-[1440px] flex-wrap items-center justify-between gap-4 px-4 text-xs text-[#69716B] sm:px-6 lg:px-8">
          <span>Lumière Cinema — Portfolio demo application. No real payments processed.</span>
          <div className="flex items-center gap-4">
            <button
              type="button"
              onClick={() => setLocale(locale === 'EN' ? 'FR' : 'EN')}
              className="hover:text-[#1F2421]"
            >
              Language: {locale}
            </button>
            <span>Original demo artwork & YouTube trailer embeds</span>
          </div>
        </div>
      </footer>
    </div>
  );
}
