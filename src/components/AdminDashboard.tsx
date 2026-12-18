import { useEffect, useMemo, useState } from 'react';
import {
  ArcElement,
  BarController,
  BarElement,
  CategoryScale,
  Chart as ChartJS,
  Filler,
  Legend,
  LinearScale,
  LineController,
  LineElement,
  PointElement,
  Tooltip,
  type ChartOptions,
} from 'chart.js';
import { Bar, Chart, Doughnut } from 'react-chartjs-2';
import {
  BarChart3,
  Bell,
  Building2,
  CalendarClock,
  ClipboardList,
  Download,
  Film,
  Pencil,
  Plus,
  QrCode,
  Receipt,
  Search,
  Star,
  Trash2,
  Upload,
  Users,
  X,
} from 'lucide-react';
import { formatMoney, type AppLocale } from '../shared/schemas.ts';
import { t } from '../shared/i18n.ts';
import { authFetch } from '../lib/firebase.ts';
import type { MovieItem } from '../types/app.ts';
import { PosterArt } from './PosterArt.tsx';

ChartJS.register(
  CategoryScale,
  LinearScale,
  BarElement,
  BarController,
  LineElement,
  LineController,
  PointElement,
  ArcElement,
  Tooltip,
  Legend,
  Filler,
);

interface AdminDashboardProps {
  locale: AppLocale;
  currency: string;
  movies: MovieItem[];
  onMoviesChanged: () => void;
  onNotify: (msg: string) => void;
}

type AdminTab =
  | 'overview'
  | 'movies'
  | 'halls'
  | 'showtimes'
  | 'bookings'
  | 'users'
  | 'scanner'
  | 'alerts'
  | 'audit';

interface AdminMovieRow {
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
  showtimesCount: number;
  revenueCents: number;
}

interface AdminShowtimeRow {
  id: number;
  movieId: number;
  movieTitle: string;
  hallId: number;
  hallName: string;
  startsAt: string;
  endsAt: string;
  priceCents: number;
  language: string;
  format: string;
  soldSeats: number;
}

interface OverviewPayload {
  kpis: {
    todayRevenueCents: number;
    totalRevenueCents: number;
    avgOrderCents: number;
    ticketsSold: number;
    occupancyRate: number;
    upcomingShowsCount: number;
    confirmedCount: number;
    activeHoldCount: number;
    refundedCount: number;
    currency: string;
  };
  topMovies: Array<{ name: string; revenue: number; tickets: number; bookings: number }>;
  revenueByDay: Array<{ day: string; revenue: number; tickets: number; bookings: number }>;
  occupancyByHall: Array<{
    hallId: number;
    hallName: string;
    soldSeats: number;
    totalCapacity: number;
    occupancyPct: number;
    upcomingCount: number;
  }>;
  bookingStatusBreakdown: Array<{ status: string; count: number }>;
  upcomingShowtimes: Array<{
    id: number;
    movieTitle: string;
    hallName: string;
    startsAt: string;
    priceCents: number;
    format: string;
    soldSeats: number;
    heldSeats: number;
    totalSeats: number;
    fillPct: number;
  }>;
}

const POSTER_PRESETS = [
  { label: 'Sunlit Amber', value: 'poster:sunlit-fracture' },
  { label: 'Indigo Grid', value: 'poster:cartographer' },
  { label: 'Harbor Waves', value: 'poster:night-ferry' },
  { label: 'Dusk Silk', value: 'poster:static-silk' },
  { label: 'Monsoon Sage', value: 'poster:after-monsoon' },
];

const EMPTY_MOVIE_FORM = {
  title: '',
  genre: 'Drama',
  durationMinutes: 110,
  language: 'EN',
  ageRating: 'PG-13',
  director: '',
  releaseYear: 2026,
  description: '',
  posterUrl: 'poster:sunlit-fracture',
  trailerUrl: '',
  isFeatured: false,
};

export function AdminDashboard({
  locale,
  currency,
  movies,
  onMoviesChanged,
  onNotify,
}: AdminDashboardProps) {
  const [tab, setTab] = useState<AdminTab>('overview');
  const [overview, setOverview] = useState<OverviewPayload | null>(null);
  const [loadingOverview, setLoadingOverview] = useState(false);
  const [adminMovies, setAdminMovies] = useState<AdminMovieRow[]>([]);
  const [movieSearch, setMovieSearch] = useState('');
  const [editingMovieId, setEditingMovieId] = useState<number | null>(null);
  const [movieFormOpen, setMovieFormOpen] = useState(false);
  const [movieForm, setMovieForm] = useState(EMPTY_MOVIE_FORM);
  const [uploadingPoster, setUploadingPoster] = useState(false);
  const [savingMovie, setSavingMovie] = useState(false);
  const [confirmDeleteMovieId, setConfirmDeleteMovieId] = useState<number | null>(null);

  const [halls, setHalls] = useState<
    Array<{
      id: number;
      name: string;
      description: string;
      rowsCount: number;
      seatsPerRow: number;
      totalSeats: number;
      vipSeats: number;
    }>
  >([]);
  const [showtimesList, setShowtimesList] = useState<AdminShowtimeRow[]>([]);
  const [bookings, setBookings] = useState<
    Array<{
      id: number;
      receiptNumber: string;
      status: string;
      totalCents: number;
      currency: string;
      customerName: string;
      customerEmail: string;
      movieTitle: string;
      hallName: string;
      startsAt: string;
      ticketCode: string | null;
      ticketUsedAt: string | null;
    }>
  >([]);
  const [usersList, setUsersList] = useState<
    Array<{
      id: number;
      email: string;
      name: string;
      role: string;
      isBlocked: boolean;
      isDemoAccount: boolean;
    }>
  >([]);
  const [auditList, setAuditList] = useState<
    Array<{
      id: number;
      actorEmail: string;
      action: string;
      entity: string;
      details: string;
      createdAt: string;
    }>
  >([]);
  const [error, setError] = useState('');

  // Form states
  const [newHall, setNewHall] = useState({ name: '', description: '', rows: 5, seatsPerRow: 8 });
  const [newShowtime, setNewShowtime] = useState({
    movieId: movies[0]?.id ?? 1,
    hallId: 1,
    startsAt: new Date(Date.now() + 2 * 86_400_000).toISOString().slice(0, 16),
    priceCents: 1500,
    language: 'EN',
    format: '4K Laser',
  });
  const [scanToken, setScanToken] = useState('');
  const [scanResult, setScanResult] = useState<{
    valid?: boolean;
    ticketCode?: string;
    customerName?: string;
    movieTitle?: string;
    hallName?: string;
    error?: string;
  } | null>(null);
  const [notifForm, setNotifForm] = useState({ title: '', message: '', targetUserId: '' });
  const [bookingSearch, setBookingSearch] = useState('');

  const loadData = async (currentTab: AdminTab) => {
    setError('');
    try {
      if (currentTab === 'overview') {
        setLoadingOverview(true);
        const res = await authFetch('/api/admin/overview');
        if (res.ok) setOverview(await res.json());
        setLoadingOverview(false);
      } else if (currentTab === 'movies') {
        const res = await authFetch('/api/admin/movies');
        if (res.ok) setAdminMovies((await res.json()).movies ?? []);
      } else if (currentTab === 'halls') {
        const res = await authFetch('/api/admin/halls');
        if (res.ok) setHalls((await res.json()).halls ?? []);
      } else if (currentTab === 'showtimes') {
        const [hallsRes, stRes, mvRes] = await Promise.all([
          authFetch('/api/admin/halls'),
          authFetch('/api/admin/showtimes'),
          authFetch('/api/admin/movies'),
        ]);
        if (hallsRes.ok) {
          const data = await hallsRes.json();
          setHalls(data.halls ?? []);
          if (data.halls?.[0]) {
            setNewShowtime((prev) => ({ ...prev, hallId: prev.hallId || data.halls[0].id }));
          }
        }
        if (stRes.ok) setShowtimesList((await stRes.json()).showtimes ?? []);
        if (mvRes.ok) {
          const data = await mvRes.json();
          setAdminMovies(data.movies ?? []);
          if (data.movies?.[0]) {
            setNewShowtime((prev) => ({ ...prev, movieId: prev.movieId || data.movies[0].id }));
          }
        }
      } else if (currentTab === 'bookings') {
        const res = await authFetch('/api/admin/bookings');
        if (res.ok) setBookings((await res.json()).bookings ?? []);
      } else if (currentTab === 'users' || currentTab === 'alerts') {
        const res = await authFetch('/api/admin/users');
        if (res.ok) setUsersList((await res.json()).users ?? []);
      } else if (currentTab === 'audit') {
        const res = await authFetch('/api/admin/audit-logs');
        if (res.ok) setAuditList((await res.json()).logs ?? []);
      }
    } catch {
      setLoadingOverview(false);
      setError('Could not load admin data.');
    }
  };

  useEffect(() => {
    loadData(tab);
  }, [tab]);

  // ---------- Movie CRUD Handlers ----------
  const openCreateMovie = () => {
    setEditingMovieId(null);
    setMovieForm(EMPTY_MOVIE_FORM);
    setMovieFormOpen(true);
    setError('');
  };

  const openEditMovie = (m: AdminMovieRow) => {
    setEditingMovieId(m.id);
    setMovieForm({
      title: m.title,
      genre: m.genre,
      durationMinutes: m.durationMinutes,
      language: m.language,
      ageRating: m.ageRating,
      director: m.director ?? '',
      releaseYear: m.releaseYear ?? 2026,
      description: m.description,
      posterUrl: m.posterUrl || 'poster:sunlit-fracture',
      trailerUrl: m.trailerUrl ?? '',
      isFeatured: Boolean(m.isFeatured),
    });
    setMovieFormOpen(true);
    setError('');
  };

  const handlePosterUpload = async (file: File) => {
    setUploadingPoster(true);
    setError('');
    try {
      const fd = new FormData();
      fd.append('file', file);
      const res = await authFetch('/api/uploads/image?purpose=poster', {
        method: 'POST',
        body: fd,
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error ?? 'Poster upload failed');
      setMovieForm((p) => ({ ...p, posterUrl: data.url }));
      onNotify('Poster image uploaded.');
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Poster upload failed');
    } finally {
      setUploadingPoster(false);
    }
  };

  const handleSaveMovie = async (e: React.FormEvent) => {
    e.preventDefault();
    setError('');
    setSavingMovie(true);
    try {
      const url = editingMovieId ? `/api/admin/movies/${editingMovieId}` : '/api/admin/movies';
      const method = editingMovieId ? 'PATCH' : 'POST';
      const res = await authFetch(url, {
        method,
        body: JSON.stringify({
          ...movieForm,
          durationMinutes: Number(movieForm.durationMinutes),
          releaseYear: Number(movieForm.releaseYear),
        }),
      });
      const data = await res.json();
      if (!res.ok) {
        setError(data.error ?? 'Failed to save movie');
        return;
      }
      setMovieFormOpen(false);
      setEditingMovieId(null);
      setMovieForm(EMPTY_MOVIE_FORM);
      await loadData('movies');
      onMoviesChanged();
      onNotify(
        editingMovieId
          ? `Updated "${data.movie.title}".`
          : `Added "${data.movie.title}" — customers notified.`,
      );
    } catch {
      setError('Failed to save movie');
    } finally {
      setSavingMovie(false);
    }
  };

  const handleToggleFeatured = async (m: AdminMovieRow) => {
    const res = await authFetch(`/api/admin/movies/${m.id}`, {
      method: 'PATCH',
      body: JSON.stringify({ isFeatured: !m.isFeatured }),
    });
    if (res.ok) {
      await loadData('movies');
      onMoviesChanged();
      onNotify(!m.isFeatured ? `"${m.title}" featured on homepage.` : `"${m.title}" unfeatured.`);
    }
  };

  const handleDeleteMovie = async (id: number) => {
    const res = await authFetch(`/api/admin/movies/${id}`, { method: 'DELETE' });
    setConfirmDeleteMovieId(null);
    if (res.ok) {
      await loadData('movies');
      onMoviesChanged();
      onNotify('Movie deleted.');
    } else {
      const data = await res.json().catch(() => ({}));
      setError(data.error ?? 'Could not delete movie.');
    }
  };

  // ---------- Hall / Showtime / Other Handlers ----------
  const handleCreateHall = async (e: React.FormEvent) => {
    e.preventDefault();
    const res = await authFetch('/api/admin/halls', {
      method: 'POST',
      body: JSON.stringify({ ...newHall, vipRows: ['A'] }),
    });
    const data = await res.json();
    if (!res.ok) {
      setError(data.error ?? 'Failed to create hall');
      return;
    }
    setNewHall({ name: '', description: '', rows: 5, seatsPerRow: 8 });
    loadData('halls');
    onNotify(`Created hall "${data.hall.name}" (${data.seatCount} seats).`);
  };

  const handleCreateShowtime = async (e: React.FormEvent) => {
    e.preventDefault();
    setError('');
    const iso = new Date(newShowtime.startsAt).toISOString();
    const res = await authFetch('/api/admin/showtimes', {
      method: 'POST',
      body: JSON.stringify({
        ...newShowtime,
        movieId: Number(newShowtime.movieId),
        hallId: Number(newShowtime.hallId),
        priceCents: Number(newShowtime.priceCents),
        startsAt: iso,
      }),
    });
    const data = await res.json();
    if (!res.ok) {
      setError(data.error ?? 'Could not schedule showtime');
      return;
    }
    await loadData('showtimes');
    onMoviesChanged();
    onNotify('Showtime scheduled.');
  };

  const handleDeleteShowtime = async (id: number) => {
    const res = await authFetch(`/api/admin/showtimes/${id}`, { method: 'DELETE' });
    if (res.ok) {
      await loadData('showtimes');
      onMoviesChanged();
      onNotify('Showtime removed and affected guests notified.');
    } else {
      const data = await res.json().catch(() => ({}));
      setError(data.error ?? 'Failed to remove showtime');
    }
  };

  const handleRefund = async (bookingId: number) => {
    const res = await authFetch(`/api/admin/bookings/${bookingId}/refund`, { method: 'POST' });
    if (res.ok) {
      loadData('bookings');
      onNotify('Booking refunded and seats released.');
    }
  };

  const handleExportCsv = async () => {
    const res = await authFetch('/api/admin/bookings/export.csv');
    if (!res.ok) return;
    const blob = await res.blob();
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = 'lumiere-bookings.csv';
    a.click();
    URL.revokeObjectURL(url);
  };

  const handleToggleBlock = async (userId: number, nextBlocked: boolean) => {
    const res = await authFetch(`/api/admin/users/${userId}/block`, {
      method: 'PATCH',
      body: JSON.stringify({ isBlocked: nextBlocked }),
    });
    const data = await res.json();
    if (!res.ok) {
      setError(data.error ?? 'Action failed');
      return;
    }
    loadData('users');
    onNotify(nextBlocked ? 'User blocked.' : 'User unblocked.');
  };

  const handleScan = async (e: React.FormEvent) => {
    e.preventDefault();
    setScanResult(null);
    const res = await authFetch('/api/admin/scan', {
      method: 'POST',
      body: JSON.stringify({ token: scanToken }),
    });
    const data = await res.json();
    if (!res.ok) {
      setScanResult({ valid: false, error: data.error ?? 'Invalid ticket' });
      return;
    }
    setScanResult({ valid: true, ...data });
    setScanToken('');
    onNotify(`Validated ${data.ticketCode} — marked USED.`);
  };

  const handleSendNotification = async (e: React.FormEvent) => {
    e.preventDefault();
    const res = await authFetch('/api/admin/notifications', {
      method: 'POST',
      body: JSON.stringify({
        title: notifForm.title,
        message: notifForm.message,
        targetUserId: notifForm.targetUserId ? Number(notifForm.targetUserId) : null,
      }),
    });
    const data = await res.json();
    if (!res.ok) {
      setError(data.error ?? 'Failed to send');
      return;
    }
    setNotifForm({ title: '', message: '', targetUserId: '' });
    onNotify(`Sent to ${data.sentCount} recipient(s).`);
  };

  // ---------- Chart.js Configs (effective, dual-axis, actionable) ----------
  const revenueTicketsChartData = useMemo(() => {
    const days = overview?.revenueByDay ?? [];
    return {
      labels: days.map((d) => d.day),
      datasets: [
        {
          type: 'bar' as const,
          label: `Revenue (${currency})`,
          data: days.map((d) => d.revenue),
          backgroundColor: 'rgba(46, 94, 82, 0.82)',
          hoverBackgroundColor: '#244B41',
          borderRadius: 6,
          yAxisID: 'y',
          order: 2,
        },
        {
          type: 'line' as const,
          label: 'Tickets Sold',
          data: days.map((d) => d.tickets),
          borderColor: '#9A6B26',
          backgroundColor: 'rgba(154, 107, 38, 0.14)',
          pointBackgroundColor: '#9A6B26',
          pointRadius: 4,
          tension: 0.3,
          fill: true,
          yAxisID: 'y1',
          order: 1,
        },
      ],
    };
  }, [overview, currency]);

  const revenueTicketsOptions = useMemo<ChartOptions<'bar' | 'line'>>(
    () => ({
      responsive: true,
      maintainAspectRatio: false,
      interaction: { mode: 'index', intersect: false },
      plugins: {
        legend: { position: 'top', labels: { color: '#4A524D', boxWidth: 12, usePointStyle: true } },
        tooltip: {
          backgroundColor: '#1F2421',
          titleColor: '#FCFBF8',
          bodyColor: '#EAE6DC',
          padding: 10,
          cornerRadius: 8,
          callbacks: {
            label: (ctx) => {
              const v = Number(ctx.parsed.y ?? 0);
              return ctx.datasetIndex === 0
                ? ` Revenue: ${currency} ${v.toFixed(2)}`
                : ` Tickets Sold: ${v}`;
            },
          },
        },
      },
      scales: {
        x: { grid: { display: false }, ticks: { color: '#69716B' } },
        y: {
          position: 'left',
          beginAtZero: true,
          grid: { color: '#EAE5DB' },
          ticks: {
            color: '#69716B',
            callback: (val) => `$${val}`,
          },
        },
        y1: {
          position: 'right',
          beginAtZero: true,
          grid: { drawOnChartArea: false },
          ticks: { color: '#9A6B26', precision: 0 },
        },
      },
    }),
    [currency],
  );

  const statusDoughnutData = useMemo(() => {
    const items = overview?.bookingStatusBreakdown ?? [];
    return {
      labels: items.map((i) => i.status),
      datasets: [
        {
          data: items.map((i) => i.count),
          backgroundColor: ['#2E5E52', '#C28A32', '#C0392B', '#B8B2A6'],
          borderColor: '#FCFBF8',
          borderWidth: 2,
          hoverOffset: 6,
        },
      ],
    };
  }, [overview]);

  const statusDoughnutOptions: ChartOptions<'doughnut'> = {
    responsive: true,
    maintainAspectRatio: false,
    cutout: '64%',
    plugins: {
      legend: { position: 'bottom', labels: { color: '#4A524D', boxWidth: 12, padding: 12 } },
      tooltip: {
        backgroundColor: '#1F2421',
        titleColor: '#FCFBF8',
        bodyColor: '#EAE6DC',
        padding: 10,
        cornerRadius: 8,
      },
    },
  };

  const topMoviesChartData = useMemo(() => {
    const list = overview?.topMovies ?? [];
    return {
      labels: list.map((m) => (m.name.length > 22 ? `${m.name.slice(0, 20)}…` : m.name)),
      datasets: [
        {
          label: `Revenue (${currency})`,
          data: list.map((m) => m.revenue),
          backgroundColor: '#3C7063',
          hoverBackgroundColor: '#244B41',
          borderRadius: 6,
        },
      ],
    };
  }, [overview, currency]);

  const topMoviesOptions = useMemo<ChartOptions<'bar'>>(
    () => ({
      indexAxis: 'y',
      responsive: true,
      maintainAspectRatio: false,
      plugins: {
        legend: { display: false },
        tooltip: {
          backgroundColor: '#1F2421',
          titleColor: '#FCFBF8',
          bodyColor: '#EAE6DC',
          padding: 10,
          cornerRadius: 8,
          callbacks: {
            afterLabel: (ctx) => {
              const row = overview?.topMovies[ctx.dataIndex];
              if (!row) return '';
              return `${row.tickets} tickets · ${row.bookings} bookings`;
            },
          },
        },
      },
      scales: {
        x: {
          beginAtZero: true,
          grid: { color: '#EAE5DB' },
          ticks: { color: '#69716B', callback: (v) => `$${v}` },
        },
        y: { grid: { display: false }, ticks: { color: '#3A413D', font: { size: 11 } } },
      },
    }),
    [overview],
  );

  const hallOccupancyData = useMemo(() => {
    const list = overview?.occupancyByHall ?? [];
    return {
      labels: list.map((h) => h.hallName),
      datasets: [
        {
          label: 'Occupancy %',
          data: list.map((h) => h.occupancyPct),
          backgroundColor: list.map((h) =>
            h.occupancyPct >= 60 ? '#2E5E52' : h.occupancyPct >= 25 ? '#9A6B26' : '#C0392B',
          ),
          borderRadius: 6,
        },
      ],
    };
  }, [overview]);

  const hallOccupancyOptions = useMemo<ChartOptions<'bar'>>(
    () => ({
      responsive: true,
      maintainAspectRatio: false,
      plugins: {
        legend: { display: false },
        tooltip: {
          backgroundColor: '#1F2421',
          titleColor: '#FCFBF8',
          bodyColor: '#EAE6DC',
          padding: 10,
          cornerRadius: 8,
          callbacks: {
            label: (ctx) => {
              const h = overview?.occupancyByHall[ctx.dataIndex];
              if (!h) return `${ctx.parsed.y}%`;
              return `${h.occupancyPct}% (${h.soldSeats}/${h.totalCapacity} seats across ${h.upcomingCount} upcoming)`;
            },
          },
        },
      },
      scales: {
        y: {
          beginAtZero: true,
          max: 100,
          grid: { color: '#EAE5DB' },
          ticks: { color: '#69716B', callback: (v) => `${v}%` },
        },
        x: { grid: { display: false }, ticks: { color: '#3A413D' } },
      },
    }),
    [overview],
  );

  const navItems: Array<{ id: AdminTab; label: string; icon: typeof BarChart3 }> = [
    { id: 'overview', label: t(locale, 'tabOverview'), icon: BarChart3 },
    { id: 'movies', label: t(locale, 'tabMovies'), icon: Film },
    { id: 'halls', label: t(locale, 'tabHalls'), icon: Building2 },
    { id: 'showtimes', label: t(locale, 'tabShowtimes'), icon: CalendarClock },
    { id: 'bookings', label: t(locale, 'tabBookings'), icon: Receipt },
    { id: 'users', label: t(locale, 'tabUsers'), icon: Users },
    { id: 'scanner', label: t(locale, 'tabScanner'), icon: QrCode },
    { id: 'alerts', label: t(locale, 'tabNotifications'), icon: Bell },
    { id: 'audit', label: t(locale, 'tabAudit'), icon: ClipboardList },
  ];

  const filteredMovies = adminMovies.filter((m) => {
    const q = movieSearch.trim().toLowerCase();
    if (!q) return true;
    return (
      m.title.toLowerCase().includes(q) ||
      m.director.toLowerCase().includes(q) ||
      m.genre.toLowerCase().includes(q)
    );
  });

  const visibleBookings = bookings.filter((b) => {
    const q = bookingSearch.trim().toLowerCase();
    if (!q) return true;
    return (
      b.receiptNumber.toLowerCase().includes(q) ||
      b.customerName.toLowerCase().includes(q) ||
      b.movieTitle.toLowerCase().includes(q)
    );
  });

  return (
    <div className="mx-auto grid max-w-[1440px] gap-6 px-4 py-8 sm:px-6 lg:grid-cols-[240px_1fr] lg:px-8">
      {/* Sidebar Navigation (scrollable horizontal bar on mobile/tablet) */}
      <aside className="min-w-0">
        <p className="px-1 pb-2 font-display text-lg font-semibold text-[#1F2421] lg:px-3 lg:pb-3">
          {t(locale, 'adminTitle')}
        </p>
        <div className="flex gap-1.5 overflow-x-auto pb-2 lg:flex-col lg:gap-1 lg:overflow-visible lg:pb-0">
          {navItems.map((item) => {
            const Icon = item.icon;
            const active = tab === item.id;
            return (
              <button
                key={item.id}
                type="button"
                onClick={() => setTab(item.id)}
                className={`flex shrink-0 items-center gap-2 rounded-lg px-3 py-2 text-sm font-medium whitespace-nowrap transition-colors lg:w-full lg:gap-2.5 ${
                  active
                    ? 'bg-[#EAF1ED] text-[#244B41] font-semibold'
                    : 'text-[#5A625C] hover:bg-[#ECE8DF] hover:text-[#1F2421]'
                }`}
              >
                <Icon className="h-4 w-4 shrink-0" />
                <span className="truncate">{item.label}</span>
              </button>
            );
          })}
        </div>
      </aside>

      {/* Main Content */}
      <main className="min-w-0 space-y-6">
        {error && (
          <div className="rounded-xl border border-[#E7C5C2] bg-[#F8EAE8] px-4 py-3 text-sm text-[#8D3430]">
            {error}
          </div>
        )}

        {/* ================= OVERVIEW (Effective Chart.js Dashboard) ================= */}
        {tab === 'overview' && (
          <div className="space-y-6">
            {loadingOverview && !overview ? (
              <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
                {Array.from({ length: 4 }).map((_, i) => (
                  <div key={i} className="h-24 animate-pulse rounded-2xl bg-[#E8E3D9]" />
                ))}
              </div>
            ) : overview ? (
              <>
                <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
                  <div className="rounded-2xl border border-[#DDD8CD] bg-[#FCFBF8] p-5">
                    <p className="text-xs text-[#69716B]">{t(locale, 'todayRevenue')}</p>
                    <p className="mt-2 font-mono text-2xl font-semibold tabular-nums text-[#1F2421]">
                      {formatMoney(overview.kpis.todayRevenueCents, currency, locale)}
                    </p>
                    <p className="mt-1 font-mono text-xs text-[#2E5E52]">
                      Total: {formatMoney(overview.kpis.totalRevenueCents, currency, locale)}
                    </p>
                  </div>
                  <div className="rounded-2xl border border-[#DDD8CD] bg-[#FCFBF8] p-5">
                    <p className="text-xs text-[#69716B]">{t(locale, 'ticketsSold')}</p>
                    <p className="mt-2 font-mono text-2xl font-semibold tabular-nums text-[#1F2421]">
                      {overview.kpis.ticketsSold}
                    </p>
                    <p className="mt-1 font-mono text-xs text-[#69716B]">
                      Avg order: {formatMoney(overview.kpis.avgOrderCents, currency, locale)}
                    </p>
                  </div>
                  <div className="rounded-2xl border border-[#DDD8CD] bg-[#FCFBF8] p-5">
                    <p className="text-xs text-[#69716B]">{t(locale, 'occupancyRate')}</p>
                    <p className="mt-2 font-mono text-2xl font-semibold tabular-nums text-[#1F2421]">
                      {overview.kpis.occupancyRate}%
                    </p>
                    <p className="mt-1 font-mono text-xs text-[#69716B]">
                      {overview.kpis.activeHoldCount} active hold(s)
                    </p>
                  </div>
                  <div className="rounded-2xl border border-[#DDD8CD] bg-[#FCFBF8] p-5">
                    <p className="text-xs text-[#69716B]">{t(locale, 'upcomingShows')}</p>
                    <p className="mt-2 font-mono text-2xl font-semibold tabular-nums text-[#1F2421]">
                      {overview.kpis.upcomingShowsCount}
                    </p>
                    <p className="mt-1 font-mono text-xs text-[#69716B]">
                      {overview.kpis.refundedCount} refunded total
                    </p>
                  </div>
                </div>

                {/* Row 1: Dual-Axis Revenue + Tickets Trend & Booking Status Doughnut */}
                <div className="grid gap-6 lg:grid-cols-3">
                  <div className="rounded-2xl border border-[#DDD8CD] bg-[#FCFBF8] p-5 lg:col-span-2">
                    <div className="mb-4 flex items-baseline justify-between gap-2">
                      <h3 className="font-display text-base font-semibold text-[#1F2421]">
                        Daily Revenue & Ticket Volume
                      </h3>
                      <span className="text-xs text-[#69716B]">Confirmed bookings trend</span>
                    </div>
                    <div className="h-72">
                      {overview.revenueByDay.length === 0 ? (
                        <p className="flex h-full items-center justify-center text-sm text-[#69716B]">
                          No confirmed bookings yet.
                        </p>
                      ) : (
                        <Chart
                          type="bar"
                          data={revenueTicketsChartData}
                          options={revenueTicketsOptions}
                        />
                      )}
                    </div>
                  </div>

                  <div className="rounded-2xl border border-[#DDD8CD] bg-[#FCFBF8] p-5">
                    <div className="mb-4 flex items-baseline justify-between gap-2">
                      <h3 className="font-display text-base font-semibold text-[#1F2421]">
                        Booking Status Split
                      </h3>
                      <span className="text-xs text-[#69716B]">Live orders</span>
                    </div>
                    <div className="h-72">
                      <Doughnut data={statusDoughnutData} options={statusDoughnutOptions} />
                    </div>
                  </div>
                </div>

                {/* Row 2: Top Movies & Hall Occupancy % */}
                <div className="grid gap-6 lg:grid-cols-2">
                  <div className="rounded-2xl border border-[#DDD8CD] bg-[#FCFBF8] p-5">
                    <div className="mb-4 flex items-baseline justify-between gap-2">
                      <h3 className="font-display text-base font-semibold text-[#1F2421]">
                        Top Movies by Revenue ({currency})
                      </h3>
                      <span className="text-xs text-[#69716B]">Hover for ticket counts</span>
                    </div>
                    <div className="h-64">
                      {overview.topMovies.length === 0 ? (
                        <p className="flex h-full items-center justify-center text-sm text-[#69716B]">
                          No box office sales yet.
                        </p>
                      ) : (
                        <Bar data={topMoviesChartData} options={topMoviesOptions} />
                      )}
                    </div>
                  </div>

                  <div className="rounded-2xl border border-[#DDD8CD] bg-[#FCFBF8] p-5">
                    <div className="mb-4 flex items-baseline justify-between gap-2">
                      <h3 className="font-display text-base font-semibold text-[#1F2421]">
                        Occupancy by Hall (%)
                      </h3>
                      <span className="text-xs text-[#69716B]">
                        Red &lt;25% · Amber 25–59% · Sage ≥60%
                      </span>
                    </div>
                    <div className="h-64">
                      <Bar data={hallOccupancyData} options={hallOccupancyOptions} />
                    </div>
                  </div>
                </div>

                {/* Actionable Upcoming Showtimes Capacity Table */}
                <div className="overflow-x-auto rounded-2xl border border-[#DDD8CD] bg-[#FCFBF8]">
                  <div className="flex items-center justify-between border-b border-[#E1DCD1] px-5 py-4">
                    <div>
                      <h3 className="font-display text-base font-semibold text-[#1F2421]">
                        Upcoming Screenings & Fill Rate
                      </h3>
                      <p className="text-xs text-[#69716B]">
                        Monitor low-fill or high-demand showtimes
                      </p>
                    </div>
                    <button
                      type="button"
                      onClick={() => setTab('showtimes')}
                      className="text-xs font-semibold text-[#2E5E52] hover:underline"
                    >
                      Manage showtimes →
                    </button>
                  </div>
                  <table className="w-full text-left text-sm">
                    <thead className="border-b border-[#E1DCD1] text-xs text-[#69716B]">
                      <tr>
                        <th className="px-4 py-3">Movie</th>
                        <th className="px-4 py-3">Hall</th>
                        <th className="px-4 py-3">Date & Time</th>
                        <th className="px-4 py-3">Price</th>
                        <th className="px-4 py-3">Fill Rate</th>
                        <th className="px-4 py-3 text-right">Status</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-[#ECE8DF]">
                      {overview.upcomingShowtimes.length === 0 ? (
                        <tr>
                          <td colSpan={6} className="px-4 py-8 text-center text-sm text-[#69716B]">
                            No upcoming screenings scheduled.
                          </td>
                        </tr>
                      ) : (
                        overview.upcomingShowtimes.map((s) => {
                          const isLow = s.fillPct < 20;
                          const isHot = s.fillPct >= 75;
                          return (
                            <tr key={s.id} className="hover:bg-[#F3F0E9]">
                              <td className="px-4 py-3 font-medium text-[#1F2421]">
                                {s.movieTitle}
                              </td>
                              <td className="px-4 py-3 text-[#5A625C]">
                                {s.hallName} · {s.format}
                              </td>
                              <td className="px-4 py-3 font-mono text-xs text-[#4A524D]">
                                {new Date(s.startsAt).toLocaleString(
                                  locale === 'FR' ? 'fr-FR' : 'en-US',
                                  { dateStyle: 'medium', timeStyle: 'short' },
                                )}
                              </td>
                              <td className="px-4 py-3 font-mono text-xs tabular-nums text-[#4A524D]">
                                {formatMoney(s.priceCents, currency, locale)}
                              </td>
                              <td className="px-4 py-3">
                                <div className="flex items-center gap-2">
                                  <div className="h-2 w-24 overflow-hidden rounded-full bg-[#E5E0D6]">
                                    <div
                                      className={`h-full rounded-full ${
                                        isHot
                                          ? 'bg-[#2E5E52]'
                                          : isLow
                                            ? 'bg-[#C0392B]'
                                            : 'bg-[#9A6B26]'
                                      }`}
                                      style={{ width: `${Math.max(4, s.fillPct)}%` }}
                                    />
                                  </div>
                                  <span className="font-mono text-xs tabular-nums text-[#4A524D]">
                                    {s.soldSeats}/{s.totalSeats} ({s.fillPct}%)
                                  </span>
                                </div>
                              </td>
                              <td className="px-4 py-3 text-right text-xs font-semibold">
                                {isHot ? (
                                  <span className="text-[#2E5E52]">High demand</span>
                                ) : isLow ? (
                                  <span className="text-[#C0392B]">Low fill</span>
                                ) : (
                                  <span className="text-[#8E6324]">Filling</span>
                                )}
                              </td>
                            </tr>
                          );
                        })
                      )}
                    </tbody>
                  </table>
                </div>
              </>
            ) : null}
          </div>
        )}

        {/* ================= MOVIES FULL CRUD ================= */}
        {tab === 'movies' && (
          <div className="space-y-6">
            <div className="flex flex-wrap items-center justify-between gap-3">
              <div className="relative w-full max-w-xs">
                <Search className="pointer-events-none absolute left-3 top-2.5 h-4 w-4 text-[#7B827C]" />
                <input
                  value={movieSearch}
                  onChange={(e) => setMovieSearch(e.target.value)}
                  placeholder="Search title, director, genre..."
                  className="w-full rounded-lg border border-[#D8D3C8] bg-[#FCFBF8] py-2 pl-9 pr-3 text-sm text-[#1F2421]"
                />
              </div>
              <button
                type="button"
                onClick={openCreateMovie}
                className="inline-flex items-center gap-2 rounded-lg bg-[#2E5E52] px-4 py-2 text-sm font-semibold text-[#FCFBF8] transition-colors hover:bg-[#244B41]"
              >
                <Plus className="h-4 w-4" />
                Add New Film
              </button>
            </div>

            {movieFormOpen && (
              <form
                onSubmit={handleSaveMovie}
                className="rounded-2xl border border-[#DDD8CD] bg-[#FCFBF8] p-6 shadow-sm"
              >
                <div className="mb-5 flex items-center justify-between border-b border-[#E1DCD1] pb-3">
                  <h3 className="font-display text-lg font-semibold text-[#1F2421]">
                    {editingMovieId ? 'Edit Film' : 'Add New Film'}
                  </h3>
                  <button
                    type="button"
                    onClick={() => {
                      setMovieFormOpen(false);
                      setEditingMovieId(null);
                    }}
                    className="rounded-lg p-1.5 text-[#69716B] hover:bg-[#EFECE5]"
                    aria-label="Close form"
                  >
                    <X className="h-5 w-5" />
                  </button>
                </div>

                <div className="grid gap-6 lg:grid-cols-[180px_1fr]">
                  {/* Live Poster Preview + Upload */}
                  <div className="space-y-3">
                    <PosterArt
                      posterUrl={movieForm.posterUrl}
                      title={movieForm.title || 'New Film'}
                      director={movieForm.director}
                      genre={movieForm.genre}
                      year={movieForm.releaseYear}
                      className="aspect-[3/4] w-full rounded-xl border border-[#DDD8CD]"
                    />
                    <label className="flex w-full cursor-pointer items-center justify-center gap-1.5 rounded-lg border border-[#D8D3C8] bg-[#F3F0E9] px-3 py-2 text-xs font-medium text-[#1F2421] hover:border-[#2E5E52]/50 hover:bg-[#EAF1ED]">
                      <Upload className="h-3.5 w-3.5 text-[#2E5E52]" />
                      {uploadingPoster ? 'Uploading...' : 'Upload Poster'}
                      <input
                        type="file"
                        accept="image/jpeg,image/png,image/webp"
                        className="hidden"
                        disabled={uploadingPoster}
                        onChange={(e) => {
                          const file = e.target.files?.[0];
                          if (file) handlePosterUpload(file);
                          e.currentTarget.value = '';
                        }}
                      />
                    </label>
                    <select
                      value={
                        POSTER_PRESETS.some((p) => p.value === movieForm.posterUrl)
                          ? movieForm.posterUrl
                          : ''
                      }
                      onChange={(e) => {
                        if (e.target.value) setMovieForm((p) => ({ ...p, posterUrl: e.target.value }));
                      }}
                      className="w-full rounded-lg border border-[#D8D3C8] bg-white px-2.5 py-1.5 text-xs text-[#1F2421]"
                    >
                      <option value="">Or pick preset plate…</option>
                      {POSTER_PRESETS.map((p) => (
                        <option key={p.value} value={p.value}>
                          {p.label}
                        </option>
                      ))}
                    </select>
                  </div>

                  {/* Full Film Fields */}
                  <div className="grid gap-4 sm:grid-cols-2">
                    <label className="block text-xs">
                      <span className="font-medium text-[#4A524D]">Title *</span>
                      <input
                        required
                        value={movieForm.title}
                        onChange={(e) => setMovieForm((p) => ({ ...p, title: e.target.value }))}
                        className="mt-1 w-full rounded-lg border border-[#D8D3C8] bg-white px-3 py-2 text-sm text-[#1F2421]"
                      />
                    </label>
                    <label className="block text-xs">
                      <span className="font-medium text-[#4A524D]">Director</span>
                      <input
                        value={movieForm.director}
                        onChange={(e) => setMovieForm((p) => ({ ...p, director: e.target.value }))}
                        className="mt-1 w-full rounded-lg border border-[#D8D3C8] bg-white px-3 py-2 text-sm text-[#1F2421]"
                      />
                    </label>
                    <label className="block text-xs">
                      <span className="font-medium text-[#4A524D]">Genre *</span>
                      <select
                        value={movieForm.genre}
                        onChange={(e) => setMovieForm((p) => ({ ...p, genre: e.target.value }))}
                        className="mt-1 w-full rounded-lg border border-[#D8D3C8] bg-white px-3 py-2 text-sm text-[#1F2421]"
                      >
                        {['Drama', 'Sci-Fi', 'Thriller', 'Mystery', 'Documentary', 'Comedy', 'Animation', 'Romance'].map(
                          (g) => (
                            <option key={g} value={g}>
                              {g}
                            </option>
                          ),
                        )}
                      </select>
                    </label>
                    <div className="grid grid-cols-3 gap-2">
                      <label className="block text-xs">
                        <span className="font-medium text-[#4A524D]">Min *</span>
                        <input
                          type="number"
                          min={30}
                          max={360}
                          required
                          value={movieForm.durationMinutes}
                          onChange={(e) =>
                            setMovieForm((p) => ({ ...p, durationMinutes: Number(e.target.value) }))
                          }
                          className="mt-1 w-full rounded-lg border border-[#D8D3C8] bg-white px-2.5 py-2 text-sm text-[#1F2421]"
                        />
                      </label>
                      <label className="block text-xs">
                        <span className="font-medium text-[#4A524D]">Year</span>
                        <input
                          type="number"
                          min={1900}
                          max={2035}
                          value={movieForm.releaseYear}
                          onChange={(e) =>
                            setMovieForm((p) => ({ ...p, releaseYear: Number(e.target.value) }))
                          }
                          className="mt-1 w-full rounded-lg border border-[#D8D3C8] bg-white px-2.5 py-2 text-sm text-[#1F2421]"
                        />
                      </label>
                      <label className="block text-xs">
                        <span className="font-medium text-[#4A524D]">Lang</span>
                        <input
                          required
                          value={movieForm.language}
                          onChange={(e) => setMovieForm((p) => ({ ...p, language: e.target.value }))}
                          className="mt-1 w-full rounded-lg border border-[#D8D3C8] bg-white px-2.5 py-2 text-sm text-[#1F2421]"
                        />
                      </label>
                    </div>
                    <label className="block text-xs">
                      <span className="font-medium text-[#4A524D]">Age Rating</span>
                      <select
                        value={movieForm.ageRating}
                        onChange={(e) => setMovieForm((p) => ({ ...p, ageRating: e.target.value }))}
                        className="mt-1 w-full rounded-lg border border-[#D8D3C8] bg-white px-3 py-2 text-sm text-[#1F2421]"
                      >
                        {['G', 'PG', 'PG-13', 'R', 'NC-17', 'TP', '12+', '16+'].map((r) => (
                          <option key={r} value={r}>
                            {r}
                          </option>
                        ))}
                      </select>
                    </label>
                    <label className="block text-xs">
                      <span className="font-medium text-[#4A524D]">YouTube Trailer URL</span>
                      <input
                        type="url"
                        placeholder="https://www.youtube.com/watch?v=..."
                        value={movieForm.trailerUrl}
                        onChange={(e) => setMovieForm((p) => ({ ...p, trailerUrl: e.target.value }))}
                        className="mt-1 w-full rounded-lg border border-[#D8D3C8] bg-white px-3 py-2 text-sm text-[#1F2421]"
                      />
                    </label>
                    <label className="block text-xs sm:col-span-2">
                      <span className="font-medium text-[#4A524D]">Synopsis * (min 10 chars)</span>
                      <textarea
                        required
                        minLength={10}
                        rows={3}
                        value={movieForm.description}
                        onChange={(e) =>
                          setMovieForm((p) => ({ ...p, description: e.target.value }))
                        }
                        className="mt-1 w-full rounded-lg border border-[#D8D3C8] bg-white px-3 py-2 text-sm text-[#1F2421]"
                      />
                    </label>
                    <label className="flex items-center gap-2 text-xs font-medium text-[#1F2421] sm:col-span-2">
                      <input
                        type="checkbox"
                        checked={movieForm.isFeatured}
                        onChange={(e) =>
                          setMovieForm((p) => ({ ...p, isFeatured: e.target.checked }))
                        }
                        className="h-4 w-4 rounded border-[#D8D3C8] accent-[#2E5E52]"
                      />
                      Feature this film on the homepage hero
                    </label>
                    <div className="flex flex-wrap items-center gap-3 sm:col-span-2">
                      <button
                        type="submit"
                        disabled={savingMovie}
                        className="rounded-lg bg-[#2E5E52] px-5 py-2.5 text-sm font-semibold text-[#FCFBF8] hover:bg-[#244B41] disabled:opacity-60"
                      >
                        {savingMovie
                          ? 'Saving...'
                          : editingMovieId
                            ? 'Save Changes'
                            : 'Create Film'}
                      </button>
                      <button
                        type="button"
                        onClick={() => {
                          setMovieFormOpen(false);
                          setEditingMovieId(null);
                        }}
                        className="rounded-lg border border-[#D8D3C8] bg-[#F3F0E9] px-4 py-2.5 text-sm text-[#4A524D] hover:bg-[#E8E3D9]"
                      >
                        Cancel
                      </button>
                    </div>
                  </div>
                </div>
              </form>
            )}

            <div className="overflow-x-auto rounded-2xl border border-[#DDD8CD] bg-[#FCFBF8]">
              <table className="w-full text-left text-sm">
                <thead className="border-b border-[#E1DCD1] text-xs text-[#69716B]">
                  <tr>
                    <th className="px-4 py-3">Film</th>
                    <th className="px-4 py-3">Details</th>
                    <th className="px-4 py-3">Shows</th>
                    <th className="px-4 py-3">Revenue</th>
                    <th className="px-4 py-3 text-center">Featured</th>
                    <th className="px-4 py-3 text-right">Actions</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-[#ECE8DF]">
                  {filteredMovies.map((m) => (
                    <tr key={m.id} className="hover:bg-[#F3F0E9]">
                      <td className="px-4 py-3">
                        <div className="flex items-center gap-3">
                          <PosterArt
                            posterUrl={m.posterUrl}
                            title={m.title}
                            className="h-14 w-10 shrink-0 rounded border border-[#DDD8CD]"
                          />
                          <div>
                            <p className="font-semibold text-[#1F2421]">{m.title}</p>
                            <p className="text-xs text-[#69716B]">
                              {m.director || '—'} · {m.releaseYear}
                            </p>
                          </div>
                        </div>
                      </td>
                      <td className="px-4 py-3 text-xs text-[#5A625C]">
                        {m.genre} · {m.durationMinutes}m · {m.language} · {m.ageRating}
                      </td>
                      <td className="px-4 py-3 font-mono text-xs tabular-nums text-[#4A524D]">
                        {m.showtimesCount}
                      </td>
                      <td className="px-4 py-3 font-mono text-xs font-medium tabular-nums text-[#2E5E52]">
                        {formatMoney(m.revenueCents, currency, locale)}
                      </td>
                      <td className="px-4 py-3 text-center">
                        <button
                          type="button"
                          onClick={() => handleToggleFeatured(m)}
                          aria-label={m.isFeatured ? 'Unfeature film' : 'Feature film'}
                          className="rounded p-1.5 hover:bg-[#ECE8DF]"
                        >
                          <Star
                            className={`h-4 w-4 ${
                              m.isFeatured ? 'fill-[#B48135] text-[#B48135]' : 'text-[#B8B2A6]'
                            }`}
                          />
                        </button>
                      </td>
                      <td className="px-4 py-3 text-right">
                        <div className="inline-flex items-center gap-1.5">
                          <button
                            type="button"
                            onClick={() => openEditMovie(m)}
                            className="inline-flex items-center gap-1 rounded-md border border-[#D8D3C8] bg-white px-2.5 py-1.5 text-xs font-medium text-[#1F2421] hover:border-[#2E5E52]/50 hover:bg-[#EAF1ED]"
                          >
                            <Pencil className="h-3.5 w-3.5" />
                            Edit
                          </button>
                          {confirmDeleteMovieId === m.id ? (
                            <div className="inline-flex items-center gap-1">
                              <button
                                type="button"
                                onClick={() => handleDeleteMovie(m.id)}
                                className="rounded-md bg-[#C0392B] px-2.5 py-1.5 text-xs font-semibold text-white hover:bg-[#992D22]"
                              >
                                Confirm
                              </button>
                              <button
                                type="button"
                                onClick={() => setConfirmDeleteMovieId(null)}
                                className="rounded-md px-2 py-1.5 text-xs text-[#69716B] hover:bg-[#ECE8DF]"
                              >
                                No
                              </button>
                            </div>
                          ) : (
                            <button
                              type="button"
                              onClick={() => setConfirmDeleteMovieId(m.id)}
                              className="rounded p-1.5 text-[#69716B] hover:bg-[#F8EAE8] hover:text-[#992D22]"
                              aria-label={`Delete ${m.title}`}
                            >
                              <Trash2 className="h-4 w-4" />
                            </button>
                          )}
                        </div>
                      </td>
                    </tr>
                  ))}
                  {filteredMovies.length === 0 && (
                    <tr>
                      <td colSpan={6} className="px-4 py-8 text-center text-sm text-[#69716B]">
                        No films match your search.
                      </td>
                    </tr>
                  )}
                </tbody>
              </table>
            </div>
          </div>
        )}

        {/* ================= HALLS ================= */}
        {tab === 'halls' && (
          <div className="space-y-6">
            <form
              onSubmit={handleCreateHall}
              className="grid gap-4 rounded-2xl border border-[#DDD8CD] bg-[#FCFBF8] p-5 sm:grid-cols-2"
            >
              <h3 className="font-display text-base font-semibold text-[#1F2421] sm:col-span-2">
                Create Hall & Seat Layout
              </h3>
              <input
                required
                placeholder="Hall name"
                value={newHall.name}
                onChange={(e) => setNewHall((p) => ({ ...p, name: e.target.value }))}
                className="rounded-lg border border-[#D8D3C8] bg-white px-3 py-2 text-sm text-[#1F2421]"
              />
              <input
                placeholder="Description"
                value={newHall.description}
                onChange={(e) => setNewHall((p) => ({ ...p, description: e.target.value }))}
                className="rounded-lg border border-[#D8D3C8] bg-white px-3 py-2 text-sm text-[#1F2421]"
              />
              <input
                type="number"
                min={3}
                max={12}
                value={newHall.rows}
                onChange={(e) => setNewHall((p) => ({ ...p, rows: Number(e.target.value) }))}
                className="rounded-lg border border-[#D8D3C8] bg-white px-3 py-2 text-sm text-[#1F2421]"
              />
              <input
                type="number"
                min={4}
                max={16}
                value={newHall.seatsPerRow}
                onChange={(e) => setNewHall((p) => ({ ...p, seatsPerRow: Number(e.target.value) }))}
                className="rounded-lg border border-[#D8D3C8] bg-white px-3 py-2 text-sm text-[#1F2421]"
              />
              <button
                type="submit"
                className="rounded-lg bg-[#2E5E52] px-4 py-2 text-sm font-semibold text-[#FCFBF8] hover:bg-[#244B41] sm:w-fit"
              >
                Create Hall
              </button>
            </form>

            <div className="grid gap-4 md:grid-cols-3">
              {halls.map((h) => (
                <div key={h.id} className="rounded-2xl border border-[#DDD8CD] bg-[#FCFBF8] p-5">
                  <h4 className="font-display text-lg font-semibold text-[#1F2421]">{h.name}</h4>
                  <p className="mt-1 text-xs text-[#69716B]">{h.description}</p>
                  <p className="mt-4 font-mono text-xs font-medium tabular-nums text-[#2E5E52]">
                    {h.totalSeats} seats ({h.vipSeats} VIP) · {h.rowsCount}×{h.seatsPerRow}
                  </p>
                </div>
              ))}
            </div>
          </div>
        )}

        {/* ================= SHOWTIMES CRUD ================= */}
        {tab === 'showtimes' && (
          <div className="space-y-6">
            <form
              onSubmit={handleCreateShowtime}
              className="grid gap-4 rounded-2xl border border-[#DDD8CD] bg-[#FCFBF8] p-6 sm:grid-cols-3"
            >
              <h3 className="font-display text-base font-semibold text-[#1F2421] sm:col-span-3">
                Schedule Showtime (overlap-protected)
              </h3>
              <select
                value={newShowtime.movieId}
                onChange={(e) => setNewShowtime((p) => ({ ...p, movieId: Number(e.target.value) }))}
                className="rounded-lg border border-[#D8D3C8] bg-white px-3 py-2 text-sm text-[#1F2421]"
              >
                {(adminMovies.length > 0 ? adminMovies : movies).map((m) => (
                  <option key={m.id} value={m.id}>
                    {m.title}
                  </option>
                ))}
              </select>
              <select
                value={newShowtime.hallId}
                onChange={(e) => setNewShowtime((p) => ({ ...p, hallId: Number(e.target.value) }))}
                className="rounded-lg border border-[#D8D3C8] bg-white px-3 py-2 text-sm text-[#1F2421]"
              >
                {halls.map((h) => (
                  <option key={h.id} value={h.id}>
                    {h.name}
                  </option>
                ))}
              </select>
              <input
                type="datetime-local"
                value={newShowtime.startsAt}
                onChange={(e) => setNewShowtime((p) => ({ ...p, startsAt: e.target.value }))}
                className="rounded-lg border border-[#D8D3C8] bg-white px-3 py-2 text-sm text-[#1F2421]"
              />
              <input
                type="number"
                min={100}
                step={100}
                value={newShowtime.priceCents}
                onChange={(e) =>
                  setNewShowtime((p) => ({ ...p, priceCents: Number(e.target.value) }))
                }
                placeholder="Price in cents (1500 = $15)"
                className="rounded-lg border border-[#D8D3C8] bg-white px-3 py-2 text-sm text-[#1F2421]"
              />
              <select
                value={newShowtime.format}
                onChange={(e) => setNewShowtime((p) => ({ ...p, format: e.target.value }))}
                className="rounded-lg border border-[#D8D3C8] bg-white px-3 py-2 text-sm text-[#1F2421]"
              >
                {['4K Laser', '2D Laser', '35mm Print', 'Dolby Atmos'].map((f) => (
                  <option key={f} value={f}>
                    {f}
                  </option>
                ))}
              </select>
              <button
                type="submit"
                className="rounded-lg bg-[#2E5E52] px-4 py-2 text-sm font-semibold text-[#FCFBF8] hover:bg-[#244B41]"
              >
                Schedule Showtime
              </button>
            </form>

            <div className="overflow-x-auto rounded-2xl border border-[#DDD8CD] bg-[#FCFBF8]">
              <table className="w-full text-left text-sm">
                <thead className="border-b border-[#E1DCD1] text-xs text-[#69716B]">
                  <tr>
                    <th className="px-4 py-3">Film</th>
                    <th className="px-4 py-3">Hall</th>
                    <th className="px-4 py-3">Date & Time</th>
                    <th className="px-4 py-3">Price</th>
                    <th className="px-4 py-3">Sold</th>
                    <th className="px-4 py-3 text-right">Action</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-[#ECE8DF]">
                  {showtimesList.map((s) => (
                    <tr key={s.id} className="hover:bg-[#F3F0E9]">
                      <td className="px-4 py-3 font-medium text-[#1F2421]">{s.movieTitle}</td>
                      <td className="px-4 py-3 text-[#5A625C]">
                        {s.hallName} · {s.format}
                      </td>
                      <td className="px-4 py-3 font-mono text-xs text-[#4A524D]">
                        {new Date(s.startsAt).toLocaleString(
                          locale === 'FR' ? 'fr-FR' : 'en-US',
                          { dateStyle: 'medium', timeStyle: 'short' },
                        )}
                      </td>
                      <td className="px-4 py-3 font-mono text-xs tabular-nums text-[#4A524D]">
                        {formatMoney(s.priceCents, currency, locale)}
                      </td>
                      <td className="px-4 py-3 font-mono text-xs tabular-nums text-[#2E5E52]">
                        {s.soldSeats}
                      </td>
                      <td className="px-4 py-3 text-right">
                        <button
                          type="button"
                          onClick={() => handleDeleteShowtime(s.id)}
                          className="rounded p-1.5 text-[#69716B] hover:bg-[#F8EAE8] hover:text-[#992D22]"
                          aria-label={`Remove showtime for ${s.movieTitle}`}
                        >
                          <Trash2 className="h-4 w-4" />
                        </button>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>
        )}

        {/* ================= BOOKINGS ================= */}
        {tab === 'bookings' && (
          <div className="space-y-4">
            <div className="flex flex-wrap items-center justify-between gap-3">
              <input
                value={bookingSearch}
                onChange={(e) => setBookingSearch(e.target.value)}
                placeholder="Search receipt, guest, or movie..."
                className="w-full max-w-xs rounded-lg border border-[#D8D3C8] bg-[#FCFBF8] px-3 py-2 text-sm text-[#1F2421]"
              />
              <button
                type="button"
                onClick={handleExportCsv}
                className="inline-flex items-center gap-2 rounded-lg border border-[#D8D3C8] bg-[#FCFBF8] px-4 py-2 text-xs font-medium text-[#1F2421] hover:border-[#2E5E52]/50 hover:bg-[#EAF1ED]"
              >
                <Download className="h-3.5 w-3.5" />
                {t(locale, 'exportCsv')}
              </button>
            </div>

            <div className="overflow-x-auto rounded-2xl border border-[#DDD8CD] bg-[#FCFBF8]">
              <table className="w-full text-left text-sm">
                <thead className="border-b border-[#E1DCD1] text-xs text-[#69716B]">
                  <tr>
                    <th className="px-4 py-3">Receipt</th>
                    <th className="px-4 py-3">Guest</th>
                    <th className="px-4 py-3">Movie</th>
                    <th className="px-4 py-3">Status</th>
                    <th className="px-4 py-3 text-right">Total</th>
                    <th className="px-4 py-3 text-right">Action</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-[#ECE8DF]">
                  {visibleBookings.map((b) => (
                    <tr key={b.id} className="hover:bg-[#F3F0E9]">
                      <td className="px-4 py-3 font-mono text-xs text-[#1F2421]">
                        {b.receiptNumber}
                      </td>
                      <td className="px-4 py-3 text-[#4A524D]">{b.customerName}</td>
                      <td className="px-4 py-3 text-[#4A524D]">{b.movieTitle}</td>
                      <td className="px-4 py-3 font-mono text-xs text-[#69716B]">
                        {b.status}
                        {b.ticketUsedAt ? ' · USED' : ''}
                      </td>
                      <td className="px-4 py-3 text-right font-mono text-xs font-medium tabular-nums text-[#2E5E52]">
                        {formatMoney(b.totalCents, b.currency || currency, locale)}
                      </td>
                      <td className="px-4 py-3 text-right">
                        {b.status === 'CONFIRMED' && (
                          <button
                            type="button"
                            onClick={() => handleRefund(b.id)}
                            className="text-xs font-medium text-[#993E3A] hover:underline"
                          >
                            Refund
                          </button>
                        )}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>
        )}

        {/* ================= USERS ================= */}
        {tab === 'users' && (
          <div className="overflow-x-auto rounded-2xl border border-[#DDD8CD] bg-[#FCFBF8]">
            <table className="w-full text-left text-sm">
              <thead className="border-b border-[#E1DCD1] text-xs text-[#69716B]">
                <tr>
                  <th className="px-4 py-3">Name</th>
                  <th className="px-4 py-3">Email</th>
                  <th className="px-4 py-3">Role</th>
                  <th className="px-4 py-3">State</th>
                  <th className="px-4 py-3 text-right">Action</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-[#ECE8DF]">
                {usersList.map((u) => (
                  <tr key={u.id} className="hover:bg-[#F3F0E9]">
                    <td className="px-4 py-3 font-medium text-[#1F2421]">{u.name}</td>
                    <td className="px-4 py-3 text-[#5A625C]">{u.email}</td>
                    <td className="px-4 py-3 font-mono text-xs text-[#4A524D]">{u.role}</td>
                    <td className="px-4 py-3 text-xs text-[#69716B]">
                      {u.isBlocked ? 'Blocked' : 'Active'}
                    </td>
                    <td className="px-4 py-3 text-right">
                      <button
                        type="button"
                        onClick={() => handleToggleBlock(u.id, !u.isBlocked)}
                        className="text-xs font-medium text-[#2E5E52] hover:underline"
                      >
                        {u.isBlocked ? 'Unblock' : 'Block'}
                      </button>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}

        {/* ================= QR SCANNER ================= */}
        {tab === 'scanner' && (
          <div className="max-w-xl rounded-2xl border border-[#DDD8CD] bg-[#FCFBF8] p-6">
            <h3 className="font-display text-xl font-semibold text-[#1F2421]">
              Single-Use QR Ticket Scanner
            </h3>
            <p className="mt-1 text-sm text-[#69716B]">
              Paste a signed QR token (copy one from My Tickets) to verify its HMAC signature and
              mark entry as USED atomically. Scanning it a second time is rejected.
            </p>
            <form onSubmit={handleScan} className="mt-5 space-y-3">
              <textarea
                required
                rows={3}
                value={scanToken}
                onChange={(e) => setScanToken(e.target.value)}
                placeholder={t(locale, 'scanPlaceholder')}
                className="w-full rounded-lg border border-[#D8D3C8] bg-white px-3 py-2 font-mono text-xs text-[#1F2421]"
              />
              <button
                type="submit"
                className="rounded-lg bg-[#2E5E52] px-5 py-2.5 text-sm font-semibold text-[#FCFBF8] hover:bg-[#244B41]"
              >
                {t(locale, 'validateTicket')}
              </button>
            </form>

            {scanResult && (
              <div
                className={`mt-5 rounded-xl border p-4 text-sm ${
                  scanResult.valid
                    ? 'border-[#B9D5C6] bg-[#E7F2EC] text-[#1F4B37]'
                    : 'border-[#E7C5C2] bg-[#F8EAE8] text-[#8D3430]'
                }`}
              >
                {scanResult.valid ? (
                  <div className="space-y-1">
                    <p className="font-semibold">VALID — Marked as USED</p>
                    <p className="font-mono text-xs">
                      {scanResult.ticketCode} · {scanResult.movieTitle} · {scanResult.customerName}
                    </p>
                  </div>
                ) : (
                  <p className="font-medium">REJECTED: {scanResult.error}</p>
                )}
              </div>
            )}
          </div>
        )}

        {/* ================= SEND NOTIFICATION ================= */}
        {tab === 'alerts' && (
          <form
            onSubmit={handleSendNotification}
            className="max-w-xl space-y-4 rounded-2xl border border-[#DDD8CD] bg-[#FCFBF8] p-6"
          >
            <h3 className="font-display text-xl font-semibold text-[#1F2421]">
              Send In-App Notification
            </h3>
            <select
              value={notifForm.targetUserId}
              onChange={(e) => setNotifForm((p) => ({ ...p, targetUserId: e.target.value }))}
              className="w-full rounded-lg border border-[#D8D3C8] bg-white px-3 py-2 text-sm text-[#1F2421]"
            >
              <option value="">All users (broadcast)</option>
              {usersList.map((u) => (
                <option key={u.id} value={u.id}>
                  {u.name} ({u.email})
                </option>
              ))}
            </select>
            <input
              required
              placeholder="Title"
              value={notifForm.title}
              onChange={(e) => setNotifForm((p) => ({ ...p, title: e.target.value }))}
              className="w-full rounded-lg border border-[#D8D3C8] bg-white px-3 py-2 text-sm text-[#1F2421]"
            />
            <textarea
              required
              rows={3}
              placeholder="Message stored in PostgreSQL (no email/SMS)"
              value={notifForm.message}
              onChange={(e) => setNotifForm((p) => ({ ...p, message: e.target.value }))}
              className="w-full rounded-lg border border-[#D8D3C8] bg-white px-3 py-2 text-sm text-[#1F2421]"
            />
            <button
              type="submit"
              className="rounded-lg bg-[#2E5E52] px-5 py-2.5 text-sm font-semibold text-[#FCFBF8] hover:bg-[#244B41]"
            >
              Send Notification
            </button>
          </form>
        )}

        {/* ================= AUDIT LOG ================= */}
        {tab === 'audit' && (
          <div className="overflow-x-auto rounded-2xl border border-[#DDD8CD] bg-[#FCFBF8]">
            <table className="w-full text-left text-sm">
              <thead className="border-b border-[#E1DCD1] text-xs text-[#69716B]">
                <tr>
                  <th className="px-4 py-3">Time</th>
                  <th className="px-4 py-3">Actor</th>
                  <th className="px-4 py-3">Action</th>
                  <th className="px-4 py-3">Details</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-[#ECE8DF]">
                {auditList.map((log) => (
                  <tr key={log.id} className="hover:bg-[#F3F0E9]">
                    <td className="px-4 py-3 font-mono text-xs text-[#69716B]">
                      {new Date(log.createdAt).toLocaleString()}
                    </td>
                    <td className="px-4 py-3 text-[#4A524D]">{log.actorEmail}</td>
                    <td className="px-4 py-3 font-mono text-xs font-medium text-[#2E5E52]">
                      {log.action}
                    </td>
                    <td className="px-4 py-3 text-[#5A625C]">{log.details}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </main>
    </div>
  );
}
