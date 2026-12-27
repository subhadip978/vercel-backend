import crypto from 'crypto';
import { NextFunction, Request, Response, Router } from 'express';
import { PrismaClient } from '@prisma/client';
import { z } from 'zod';

const prisma = new PrismaClient();
const JWT_SECRET = process.env.JWT_SECRET || 'dev_jwt_secret_change_in_prod';
const TOKEN_TTL_SEC = 60 * 60 * 24 * 7; // 7 days

export interface AuthUser {
  userId: string;
  email: string;
  name?: string | null;
}

declare global {
  namespace Express {
    interface Request {
      user?: AuthUser;
    }
  }
}

function hashPassword(password: string): string {
  const salt = crypto.randomBytes(16).toString('hex');
  const derived = crypto.scryptSync(password, salt, 64).toString('hex');
  return `${salt}:${derived}`;
}

function verifyPassword(password: string, stored: string): boolean {
  const [salt, hash] = stored.split(':');
  if (!salt || !hash) return false;
  const derived = crypto.scryptSync(password, salt, 64).toString('hex');
  return crypto.timingSafeEqual(Buffer.from(hash, 'hex'), Buffer.from(derived, 'hex'));
}

function base64url(input: Buffer | string): string {
  return Buffer.from(input).toString('base64url');
}

export function signJwt(payload: AuthUser): string {
  const header = base64url(JSON.stringify({ alg: 'HS256', typ: 'JWT' }));
  const exp = Math.floor(Date.now() / 1000) + TOKEN_TTL_SEC;
  const body = base64url(JSON.stringify({ ...payload, exp }));
  const sig = crypto.createHmac('sha256', JWT_SECRET).update(`${header}.${body}`).digest('base64url');
  return `${header}.${body}.${sig}`;
}

const revokedTokens = new Map<string, number>();

function revokeToken(token: string): void {
  // Store until token's natural TTL expires
  revokedTokens.set(token, Date.now() + TOKEN_TTL_SEC * 1000);
  // Opportunistic cleanup of expired entries
  const now = Date.now();
  for (const [t, exp] of revokedTokens.entries()) {
    if (exp < now) revokedTokens.delete(t);
  }
}

export function verifyJwt(token: string): AuthUser | null {
  try {
    if (revokedTokens.has(token)) return null;
    const parts = token.split('.');
    if (parts.length !== 3) return null;
    const [header, body, sig] = parts;
    const expected = crypto.createHmac('sha256', JWT_SECRET).update(`${header}.${body}`).digest('base64url');
    if (!crypto.timingSafeEqual(Buffer.from(sig), Buffer.from(expected))) return null;
    const decoded = JSON.parse(Buffer.from(body, 'base64url').toString('utf-8')) as AuthUser & { exp?: number };
    if (decoded.exp && decoded.exp < Math.floor(Date.now() / 1000)) return null;
    return { userId: decoded.userId, email: decoded.email, name: decoded.name };
  } catch {
    return null;
  }
}

function extractToken(req: Request): string | null {
  const authHeader = req.headers.authorization;
  if (authHeader?.startsWith('Bearer ')) {
    return authHeader.slice(7).trim();
  }
  const cookieHeader = req.headers.cookie;
  if (cookieHeader) {
    const match = cookieHeader.match(/(?:^|;\s*)auth_token=([^;]+)/);
    if (match) return decodeURIComponent(match[1]);
  }
  return null;
}

export function requireAuth(req: Request, res: Response, next: NextFunction): void {
  const token = extractToken(req);
  if (!token) {
    res.status(401).json({ error: 'Authentication required' });
    return;
  }
  const user = verifyJwt(token);
  if (!user) {
    res.status(401).json({ error: 'Invalid or expired token' });
    return;
  }
  req.user = user;
  next();
}

export function optionalAuth(req: Request, _res: Response, next: NextFunction): void {
  const token = extractToken(req);
  if (token) {
    const user = verifyJwt(token);
    if (user) req.user = user;
  }
  next();
}

// Per-user sliding-window rate limiter for /ai/generate
const rateWindowMap = new Map<string, number[]>();

export function aiRateLimiter(maxRequests = 10, windowMs = 60_000) {
  return (req: Request, res: Response, next: NextFunction): void => {
    const key = req.user?.userId || req.ip || 'anonymous';
    const now = Date.now();
    const timestamps = (rateWindowMap.get(key) || []).filter((t) => now - t < windowMs);
    if (timestamps.length >= maxRequests) {
      const retryAfterSec = Math.ceil((windowMs - (now - timestamps[0])) / 1000);
      res.setHeader('Retry-After', String(retryAfterSec));
      res.status(429).json({ error: `Rate limit exceeded. Try again in ${retryAfterSec}s.` });
      return;
    }
    timestamps.push(now);
    rateWindowMap.set(key, timestamps);
    next();
  };
}

export const authRouter = Router();

authRouter.post('/register', async (req: Request, res: Response) => {
  const parsed = z
    .object({ email: z.string().email(), password: z.string().min(6), name: z.string().optional() })
    .safeParse(req.body);
  if (!parsed.success) {
    return res.status(400).json({ error: parsed.error.issues[0]?.message || 'Invalid input' });
  }
  const { email, password, name } = parsed.data;
  const existing = await prisma.user.findUnique({ where: { email: email.toLowerCase() } });
  if (existing) {
    return res.status(409).json({ error: 'Email already registered' });
  }
  const user = await prisma.user.create({
    data: { email: email.toLowerCase(), name: name || null, passwordHash: hashPassword(password) },
  });
  const token = signJwt({ userId: user.id, email: user.email, name: user.name });
  res.cookie('auth_token', token, { httpOnly: true, sameSite: 'lax', maxAge: TOKEN_TTL_SEC * 1000 });
  return res.status(201).json({ token, user: { id: user.id, email: user.email, name: user.name } });
});

authRouter.post('/login', async (req: Request, res: Response) => {
  const parsed = z.object({ email: z.string().email(), password: z.string().min(1) }).safeParse(req.body);
  if (!parsed.success) {
    return res.status(400).json({ error: 'Valid email and password are required' });
  }
  const user = await prisma.user.findUnique({ where: { email: parsed.data.email.toLowerCase() } });
  if (!user || !verifyPassword(parsed.data.password, user.passwordHash)) {
    return res.status(401).json({ error: 'Invalid email or password' });
  }
  const token = signJwt({ userId: user.id, email: user.email, name: user.name });
  res.cookie('auth_token', token, { httpOnly: true, sameSite: 'lax', maxAge: TOKEN_TTL_SEC * 1000 });
  return res.json({ token, user: { id: user.id, email: user.email, name: user.name } });
});

authRouter.post('/logout', (req: Request, res: Response) => {
  const token = extractToken(req);
  if (token) {
    revokeToken(token);
  }
  res.clearCookie('auth_token', { httpOnly: true, sameSite: 'lax' });
  return res.json({ ok: true });
});

authRouter.get('/me', requireAuth, (req: Request, res: Response) => {
  return res.json({ user: req.user });
});
