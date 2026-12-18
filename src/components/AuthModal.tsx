import { useState } from 'react';
import { ShieldCheck, Ticket, X } from 'lucide-react';
import { loginSchema, registerSchema, type AppLocale } from '../shared/schemas.ts';
import { t } from '../shared/i18n.ts';
import { setSessionToken, signInWithGoogle } from '../lib/firebase.ts';
import type { AppUser } from '../types/app.ts';

interface AuthModalProps {
  open: boolean;
  locale: AppLocale;
  reasonMessage?: string;
  onClose: () => void;
  onAuthenticated: (user: AppUser) => void;
}

export function AuthModal({
  open,
  locale,
  reasonMessage,
  onClose,
  onAuthenticated,
}: AuthModalProps) {
  const [mode, setMode] = useState<'login' | 'register'>('login');
  const [name, setName] = useState('');
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [phone, setPhone] = useState('');
  const [loading, setLoading] = useState<'EMAIL' | 'USER' | 'ADMIN' | 'GOOGLE' | null>(null);
  const [error, setError] = useState('');

  if (!open) return null;

  const handleEmailSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError('');

    if (mode === 'register') {
      const parsed = registerSchema.safeParse({ name, email, password, phone });
      if (!parsed.success) {
        setError(parsed.error.issues[0]?.message ?? 'Check your details');
        return;
      }
      setLoading('EMAIL');
      try {
        const res = await fetch('/api/auth/register', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(parsed.data),
        });
        const data = await res.json();
        if (!res.ok) throw new Error(data.error ?? 'Could not create account');
        setSessionToken(data.token);
        onAuthenticated(data.user);
        setPassword('');
        onClose();
      } catch (err) {
        setError(err instanceof Error ? err.message : 'Registration failed');
      } finally {
        setLoading(null);
      }
      return;
    }

    const parsed = loginSchema.safeParse({ email, password });
    if (!parsed.success) {
      setError(parsed.error.issues[0]?.message ?? 'Check your email and password');
      return;
    }
    setLoading('EMAIL');
    try {
      const res = await fetch('/api/auth/login', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(parsed.data),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error ?? 'Invalid email or password');
      setSessionToken(data.token);
      onAuthenticated(data.user);
      setPassword('');
      onClose();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Sign-in failed');
    } finally {
      setLoading(null);
    }
  };

  const handleDemo = async (role: 'USER' | 'ADMIN') => {
    setError('');
    setLoading(role);
    try {
      const res = await fetch('/api/auth/demo', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ role }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error ?? 'Demo login failed');
      setSessionToken(data.token);
      onAuthenticated(data.user);
      onClose();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to start demo session');
    } finally {
      setLoading(null);
    }
  };

  const handleGoogle = async () => {
    setError('');
    setLoading('GOOGLE');
    try {
      const cred = await signInWithGoogle();
      const token = await cred.user.getIdToken();
      const res = await fetch('/api/auth/me', {
        headers: { Authorization: `Bearer ${token}` },
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error ?? 'Sign-in verification failed');
      onAuthenticated(data.user);
      onClose();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Google sign-in was cancelled');
    } finally {
      setLoading(null);
    }
  };

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-[#1F2421]/35 p-3 backdrop-blur-sm sm:p-4"
      role="dialog"
      aria-modal="true"
      aria-label={mode === 'register' ? t(locale, 'createAccount') : t(locale, 'signIn')}
    >
      <div className="max-h-[92vh] w-full max-w-md overflow-y-auto rounded-2xl border border-[#DDD8CD] bg-[#FCFBF8] p-4 shadow-xl sm:p-6">
        <div className="flex items-start justify-between gap-4">
          <div>
            <h2 className="font-display text-2xl font-semibold text-[#1F2421]">
              {mode === 'register' ? t(locale, 'createAccount') : t(locale, 'signIn')}
            </h2>
            {reasonMessage ? (
              <p className="mt-2 rounded-lg border border-[#C6D5CD] bg-[#EAF1ED] px-3 py-2 text-xs font-medium text-[#244B41]">
                {reasonMessage}
              </p>
            ) : (
              <p className="mt-1 text-xs text-[#69716B]">{t(locale, 'demoBanner')}</p>
            )}
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close sign in dialog"
            className="rounded-lg p-1.5 text-[#69716B] transition-colors hover:bg-[#EFECE5] hover:text-[#1F2421]"
          >
            <X className="h-5 w-5" />
          </button>
        </div>

        {/* Sign In / Create Account tabs */}
        <div className="mt-5 grid grid-cols-2 gap-1 rounded-lg bg-[#EFECE5] p-1">
          <button
            type="button"
            onClick={() => {
              setMode('login');
              setError('');
            }}
            className={`rounded-md py-2 text-xs font-semibold transition-colors ${
              mode === 'login'
                ? 'bg-[#FCFBF8] text-[#2E5E52] shadow-sm'
                : 'text-[#5A625C] hover:text-[#1F2421]'
            }`}
          >
            {t(locale, 'signIn')}
          </button>
          <button
            type="button"
            onClick={() => {
              setMode('register');
              setError('');
            }}
            className={`rounded-md py-2 text-xs font-semibold transition-colors ${
              mode === 'register'
                ? 'bg-[#FCFBF8] text-[#2E5E52] shadow-sm'
                : 'text-[#5A625C] hover:text-[#1F2421]'
            }`}
          >
            {t(locale, 'createAccount')}
          </button>
        </div>

        {/* Email & Password Form */}
        <form onSubmit={handleEmailSubmit} className="mt-5 space-y-3">
          {mode === 'register' && (
            <label className="block text-xs">
              <span className="font-medium text-[#4A524D]">Full Name</span>
              <input
                type="text"
                required
                autoComplete="name"
                value={name}
                onChange={(e) => setName(e.target.value)}
                placeholder="Jane Doe"
                className="mt-1 w-full rounded-lg border border-[#D8D3C8] bg-white px-3 py-2 text-base text-[#1F2421] placeholder:text-[#969C97] sm:text-sm"
              />
            </label>
          )}
          <label className="block text-xs">
            <span className="font-medium text-[#4A524D]">{t(locale, 'emailLabel')}</span>
            <input
              type="email"
              required
              autoComplete="email"
              value={email}
              onChange={(e) => setEmail(e.target.value)}
              placeholder="you@example.com"
              className="mt-1 w-full rounded-lg border border-[#D8D3C8] bg-white px-3 py-2 text-base text-[#1F2421] placeholder:text-[#969C97] sm:text-sm"
            />
          </label>
          <label className="block text-xs">
            <span className="font-medium text-[#4A524D]">{t(locale, 'passwordLabel')}</span>
            <input
              type="password"
              required
              autoComplete={mode === 'register' ? 'new-password' : 'current-password'}
              value={password}
              onChange={(e) => setPassword(e.target.value)}
              placeholder={mode === 'register' ? 'At least 8 characters' : '••••••••'}
              className="mt-1 w-full rounded-lg border border-[#D8D3C8] bg-white px-3 py-2 text-base text-[#1F2421] placeholder:text-[#969C97] sm:text-sm"
            />
          </label>
          {mode === 'register' && (
            <label className="block text-xs">
              <span className="font-medium text-[#4A524D]">Phone (optional)</span>
              <input
                type="tel"
                value={phone}
                onChange={(e) => setPhone(e.target.value)}
                placeholder="+1 555 010 0000"
                className="mt-1 w-full rounded-lg border border-[#D8D3C8] bg-white px-3 py-2 text-base text-[#1F2421] placeholder:text-[#969C97] sm:text-sm"
              />
            </label>
          )}
          <button
            type="submit"
            disabled={loading !== null}
            className="w-full rounded-lg bg-[#2E5E52] px-4 py-2.5 text-sm font-semibold text-[#FCFBF8] transition-colors hover:bg-[#244B41] disabled:opacity-60"
          >
            {loading === 'EMAIL'
              ? mode === 'register'
                ? 'Creating account...'
                : 'Signing in...'
              : mode === 'register'
                ? t(locale, 'createAccount')
                : t(locale, 'signIn')}
          </button>
        </form>

        {error && (
          <p className="mt-3 rounded-lg border border-[#E7C5C2] bg-[#F8EAE8] px-3 py-2 text-xs text-[#8D3430]">
            {error}
          </p>
        )}

        <div className="flex items-center gap-3 py-4 text-xs text-[#7B827C]">
          <div className="h-px flex-1 bg-[#E1DCD1]" />
          <span>or explore with</span>
          <div className="h-px flex-1 bg-[#E1DCD1]" />
        </div>

        <div className="space-y-2.5">
          <button
            type="button"
            disabled={loading !== null}
            onClick={handleGoogle}
            className="w-full rounded-lg border border-[#D8D3C8] bg-white px-4 py-2 text-xs font-medium text-[#2F3631] transition-colors hover:bg-[#F3F0E9] disabled:opacity-60"
          >
            {loading === 'GOOGLE' ? 'Connecting...' : t(locale, 'continueGoogle')}
          </button>
          <div className="grid grid-cols-1 gap-2 min-[380px]:grid-cols-2">
            <button
              type="button"
              disabled={loading !== null}
              onClick={() => handleDemo('USER')}
              className="inline-flex items-center justify-center gap-1.5 rounded-lg border border-[#D8D3C8] bg-[#F3F0E9] px-3 py-2.5 text-xs font-medium text-[#2F3631] whitespace-nowrap transition-colors hover:border-[#2E5E52]/50 hover:bg-[#EAF1ED] disabled:opacity-60 sm:py-2"
            >
              <Ticket className="h-3.5 w-3.5 shrink-0 text-[#2E5E52]" />
              {loading === 'USER' ? '...' : t(locale, 'tryCustomer')}
            </button>
            <button
              type="button"
              disabled={loading !== null}
              onClick={() => handleDemo('ADMIN')}
              className="inline-flex items-center justify-center gap-1.5 rounded-lg border border-[#D8D3C8] bg-[#F3F0E9] px-3 py-2.5 text-xs font-medium text-[#2F3631] whitespace-nowrap transition-colors hover:border-[#2E5E52]/50 hover:bg-[#EAF1ED] disabled:opacity-60 sm:py-2"
            >
              <ShieldCheck className="h-3.5 w-3.5 shrink-0 text-[#2E5E52]" />
              {loading === 'ADMIN' ? '...' : t(locale, 'tryAdmin')}
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}
