import type { Request, Response, NextFunction } from 'express';
import { eq } from 'drizzle-orm';
import { adminAuth } from '../lib/firebase-admin.ts';
import { db } from '../db/index.ts';
import { users } from '../db/schema.ts';
import { verifyDemoToken, verifyUserToken } from './crypto.ts';

export interface AuthUserRecord {
  id: number;
  uid: string;
  email: string;
  name: string;
  phone: string;
  avatarUrl: string;
  role: 'USER' | 'ADMIN';
  isBlocked: boolean;
  isDemoAccount: boolean;
}

export interface AuthRequest extends Request {
  authUser?: AuthUserRecord;
}

export function isDemoModeEnabled(): boolean {
  return (process.env['DEMO_MODE'] ?? 'true').toLowerCase() !== 'false';
}

const DEFAULT_ADMIN_EMAIL = (process.env['ADMIN_EMAIL'] ?? 'adilouajaa@gmail.com')
  .trim()
  .toLowerCase();

async function resolveOrUpsertUser(params: {
  uid: string;
  email: string;
  name: string;
  avatarUrl?: string;
  forceRole?: 'USER' | 'ADMIN';
  isDemoAccount?: boolean;
}): Promise<AuthUserRecord> {
  const emailLower = params.email.trim().toLowerCase();
  const isOwnerAdmin = emailLower === DEFAULT_ADMIN_EMAIL;

  const existing = await db.select().from(users).where(eq(users.uid, params.uid)).limit(1);
  if (existing.length > 0) {
    const row = existing[0]!;
    const shouldPromote = isOwnerAdmin && row.role !== 'ADMIN';
    if (shouldPromote) {
      const updated = await db
        .update(users)
        .set({ role: 'ADMIN', email: params.email })
        .where(eq(users.id, row.id))
        .returning();
      const u = updated[0]!;
      return {
        id: u.id,
        uid: u.uid,
        email: u.email,
        name: u.name,
        phone: u.phone,
        avatarUrl: u.avatarUrl,
        role: u.role === 'ADMIN' ? 'ADMIN' : 'USER',
        isBlocked: u.isBlocked,
        isDemoAccount: u.isDemoAccount,
      };
    }
    return {
      id: row.id,
      uid: row.uid,
      email: row.email,
      name: row.name,
      phone: row.phone,
      avatarUrl: row.avatarUrl,
      role: row.role === 'ADMIN' ? 'ADMIN' : 'USER',
      isBlocked: row.isBlocked,
      isDemoAccount: row.isDemoAccount,
    };
  }

  const assignedRole = params.forceRole ?? (isOwnerAdmin ? 'ADMIN' : 'USER');
  const inserted = await db
    .insert(users)
    .values({
      uid: params.uid,
      email: params.email,
      name: params.name || params.email.split('@')[0] || 'Cinema Guest',
      avatarUrl: params.avatarUrl ?? '',
      role: assignedRole,
      isDemoAccount: Boolean(params.isDemoAccount),
    })
    .onConflictDoUpdate({
      target: users.uid,
      set: { email: params.email },
    })
    .returning();

  const u = inserted[0]!;
  return {
    id: u.id,
    uid: u.uid,
    email: u.email,
    name: u.name,
    phone: u.phone,
    avatarUrl: u.avatarUrl,
    role: u.role === 'ADMIN' ? 'ADMIN' : 'USER',
    isBlocked: u.isBlocked,
    isDemoAccount: u.isDemoAccount,
  };
}

export async function requireAuth(
  req: AuthRequest,
  res: Response,
  next: NextFunction,
): Promise<void> {
  const header = req.headers.authorization;
  if (!header || !header.startsWith('Bearer ')) {
    res.status(401).json({ error: 'Authentication required' });
    return;
  }

  const token = header.slice('Bearer '.length).trim();
  if (!token) {
    res.status(401).json({ error: 'Missing bearer token' });
    return;
  }

  try {
    let resolved: AuthUserRecord | null = null;

    if (token.startsWith('USR.')) {
      const session = verifyUserToken(token);
      if (!session) {
        res.status(401).json({ error: 'Invalid or expired session. Please sign in again.' });
        return;
      }
      const rows = await db.select().from(users).where(eq(users.uid, session.uid)).limit(1);
      const u = rows[0];
      if (!u) {
        res.status(401).json({ error: 'Account not found. Please sign in again.' });
        return;
      }
      resolved = {
        id: u.id,
        uid: u.uid,
        email: u.email,
        name: u.name,
        phone: u.phone,
        avatarUrl: u.avatarUrl,
        role: u.role === 'ADMIN' ? 'ADMIN' : 'USER',
        isBlocked: u.isBlocked,
        isDemoAccount: u.isDemoAccount,
      };
    } else if (token.startsWith('DEMO.')) {
      if (!isDemoModeEnabled()) {
        res.status(403).json({ error: 'Demo login is disabled' });
        return;
      }
      const demo = verifyDemoToken(token);
      if (!demo) {
        res.status(401).json({ error: 'Invalid or expired demo session' });
        return;
      }
      resolved = await resolveOrUpsertUser({
        uid: demo.uid,
        email: demo.email,
        name: demo.name,
        forceRole: demo.role,
        isDemoAccount: true,
      });
    } else {
      const decoded = await adminAuth.verifyIdToken(token);
      resolved = await resolveOrUpsertUser({
        uid: decoded.uid,
        email: decoded.email ?? `${decoded.uid}@cinema.local`,
        name: decoded.name ?? decoded.email?.split('@')[0] ?? 'Cinema Guest',
        avatarUrl: decoded.picture ?? '',
      });
    }

    if (resolved.isBlocked) {
      res.status(403).json({ error: 'Account is blocked. Please contact the cinema.' });
      return;
    }

    req.authUser = resolved;
    next();
  } catch (err) {
    console.error('Auth verification error:', err);
    res.status(401).json({ error: 'Invalid or expired authentication token' });
  }
}

export function requireAdmin(req: AuthRequest, res: Response, next: NextFunction): void {
  if (!req.authUser) {
    res.status(401).json({ error: 'Authentication required' });
    return;
  }
  if (req.authUser.role !== 'ADMIN') {
    res.status(403).json({ error: 'Admin access required' });
    return;
  }
  next();
}
