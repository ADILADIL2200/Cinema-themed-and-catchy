import { useState } from 'react';
import { Film } from 'lucide-react';

interface PosterArtProps {
  posterUrl: string;
  title: string;
  director?: string;
  genre?: string;
  year?: number;
  className?: string;
}

const CUSTOM_POSTER_THEMES: Record<
  string,
  { bg: string; accent: string; secondary: string; motif: 'arcs' | 'grid' | 'waves' | 'bars' | 'sun' }
> = {
  'poster:sunlit-fracture': {
    bg: 'from-[#6B5443] via-[#513F33] to-[#3B2E26]',
    accent: '#E8D5B5',
    secondary: '#C9A882',
    motif: 'sun',
  },
  'poster:cartographer': {
    bg: 'from-[#455B6E] via-[#344656] to-[#263440]',
    accent: '#E3DFD3',
    secondary: '#8DA5B8',
    motif: 'grid',
  },
  'poster:night-ferry': {
    bg: 'from-[#3B595E] via-[#2D454A] to-[#213337]',
    accent: '#E4DFD3',
    secondary: '#84A8AD',
    motif: 'waves',
  },
  'poster:static-silk': {
    bg: 'from-[#5A5468] via-[#454051] to-[#322E3B]',
    accent: '#E8E2D8',
    secondary: '#A59EB6',
    motif: 'bars',
  },
  'poster:after-monsoon': {
    bg: 'from-[#3F6358] via-[#304D44] to-[#233932]',
    accent: '#E5DFD0',
    secondary: '#8CB3A5',
    motif: 'arcs',
  },
};

export function PosterArt({
  posterUrl,
  title,
  director,
  genre,
  year,
  className = '',
}: PosterArtProps) {
  const [imgError, setImgError] = useState(false);

  const isCustom = posterUrl.startsWith('poster:') || !posterUrl || imgError;

  if (!isCustom) {
    return (
      <div className={`relative overflow-hidden bg-[#EAE6DC] ${className}`}>
        <img
          src={posterUrl}
          alt={title}
          referrerPolicy="no-referrer"
          onError={() => setImgError(true)}
          className="h-full w-full object-cover transition-transform duration-500 ease-out group-hover:scale-[1.03]"
        />
        <div className="pointer-events-none absolute inset-0 bg-gradient-to-t from-black/25 via-transparent to-transparent" />
      </div>
    );
  }

  const theme =
    CUSTOM_POSTER_THEMES[posterUrl] ?? {
      bg: 'from-[#4E5A55] via-[#3B4541] to-[#2C3431]',
      accent: '#E6E1D5',
      secondary: '#96A69E',
      motif: 'arcs' as const,
    };

  return (
    <div
      className={`relative flex flex-col justify-between overflow-hidden bg-gradient-to-b ${theme.bg} p-5 ${className}`}
    >
      {/* Bespoke geometric festival-style vector artwork (zero copyrighted assets) */}
      <svg
        viewBox="0 0 300 400"
        preserveAspectRatio="xMidYMid slice"
        className="pointer-events-none absolute inset-0 h-full w-full opacity-60"
        aria-hidden="true"
      >
        {theme.motif === 'sun' && (
          <>
            <circle cx="150" cy="175" r="76" fill={theme.secondary} fillOpacity="0.32" />
            <circle cx="150" cy="175" r="50" fill={theme.accent} fillOpacity="0.22" />
            <line x1="25" y1="215" x2="275" y2="120" stroke={theme.accent} strokeWidth="1" strokeOpacity="0.45" />
            <line x1="40" y1="260" x2="260" y2="260" stroke={theme.secondary} strokeWidth="0.75" strokeOpacity="0.4" />
          </>
        )}
        {theme.motif === 'grid' && (
          <>
            {[60, 120, 180, 240].map((x) => (
              <line key={x} x1={x} y1="20" x2={x} y2="380" stroke={theme.secondary} strokeWidth="0.6" strokeOpacity="0.3" />
            ))}
            {[80, 140, 200, 260, 320].map((y) => (
              <line key={y} x1="20" y1={y} x2="280" y2={y} stroke={theme.secondary} strokeWidth="0.6" strokeOpacity="0.3" />
            ))}
            <circle cx="150" cy="170" r="68" fill="none" stroke={theme.accent} strokeWidth="1.2" strokeOpacity="0.55" />
            <circle cx="150" cy="170" r="6" fill={theme.accent} fillOpacity="0.85" />
            <path d="M60 220 Q150 90 240 200" fill="none" stroke={theme.accent} strokeWidth="1" strokeDasharray="4 5" strokeOpacity="0.5" />
          </>
        )}
        {theme.motif === 'waves' && (
          <>
            {[120, 155, 190, 225, 260].map((y, idx) => (
              <path
                key={y}
                d={`M-20 ${y} Q75 ${y - 26 + idx * 3} 150 ${y} T320 ${y}`}
                fill="none"
                stroke={idx === 2 ? theme.accent : theme.secondary}
                strokeWidth={idx === 2 ? 1.4 : 0.8}
                strokeOpacity={idx === 2 ? 0.65 : 0.35}
              />
            ))}
          </>
        )}
        {theme.motif === 'bars' && (
          <>
            {[45, 72, 99, 126, 153, 180, 207, 234, 261].map((x, idx) => (
              <rect
                key={x}
                x={x}
                y={75 + (idx % 3) * 28}
                width="8"
                height={180 - (idx % 4) * 24}
                rx="4"
                fill={idx === 4 ? theme.accent : theme.secondary}
                fillOpacity={idx === 4 ? 0.55 : 0.25}
              />
            ))}
          </>
        )}
        {theme.motif === 'arcs' && (
          <>
            <circle cx="150" cy="190" r="95" fill="none" stroke={theme.secondary} strokeWidth="0.9" strokeOpacity="0.4" />
            <circle cx="150" cy="190" r="65" fill="none" stroke={theme.accent} strokeWidth="1.2" strokeOpacity="0.55" />
            <circle cx="150" cy="190" r="35" fill="none" stroke={theme.secondary} strokeWidth="0.9" strokeOpacity="0.5" />
            <circle cx="150" cy="190" r="10" fill={theme.accent} fillOpacity="0.7" />
          </>
        )}
      </svg>

      <div className="relative z-10 flex items-center justify-between text-[11px] font-mono tracking-wider text-[#F4F1EA]/85">
        <span>{genre ?? 'Cinema'}</span>
        <span>{year ?? 2026}</span>
      </div>

      <div className="relative z-10 space-y-2">
        {imgError && <Film className="h-5 w-5 text-[#F4F1EA]/85" />}
        <h4 className="font-display text-2xl font-semibold leading-[1.08] tracking-tight text-[#FCFBF8]">
          {title}
        </h4>
        {director && (
          <p className="text-xs font-medium tracking-wide text-[#EAE5DA]/85">
            Directed by {director}
          </p>
        )}
      </div>
    </div>
  );
}
