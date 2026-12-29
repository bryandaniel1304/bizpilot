// Password hashing (scrypt), cookie sessions and role definitions.
import { randomBytes, scryptSync, timingSafeEqual } from 'node:crypto';
import { get, run } from './db.js';
import { HttpError, now, parseCookies, stamp } from './util.js';

export const ROLES = {
  ALL: ['admin', 'manager', 'staff'],
  MANAGERS: ['admin', 'manager'],
  ADMIN: ['admin'],
};

const SESSION_DAYS = 14;

export function hashPassword(password) {
  const salt = randomBytes(16);
  return `${salt.toString('hex')}:${scryptSync(String(password), salt, 64).toString('hex')}`;
}

export function verifyPassword(password, stored) {
  const [salt, hash] = String(stored || '').split(':');
  if (!salt || !hash) return false;
  const expected = Buffer.from(hash, 'hex');
  if (!expected.length) return false;
  const actual = scryptSync(String(password ?? ''), Buffer.from(salt, 'hex'), expected.length);
  return timingSafeEqual(actual, expected);
}

export function validatePassword(password) {
  if (typeof password !== 'string' || password.length < 8) {
    throw new HttpError(400, 'Password must be at least 8 characters');
  }
}

export function createSession(userId) {
  const token = randomBytes(32).toString('hex');
  const expires = now();
  expires.setDate(expires.getDate() + SESSION_DAYS);
  run('INSERT INTO sessions (token, user_id, expires_at) VALUES (?, ?, ?)', token, userId, stamp(expires));
  run('UPDATE users SET last_login_at = ? WHERE id = ?', stamp(), userId);
  return token;
}

export const sessionToken = req => parseCookies(req.headers.cookie).sid;

export function userFromRequest(req) {
  const token = sessionToken(req);
  if (!token || !/^[a-f0-9]{64}$/.test(token)) return null;
  const user = get(
    `SELECT u.id, u.name, u.email, u.role FROM sessions s JOIN users u ON u.id = s.user_id
     WHERE s.token = ? AND s.expires_at > ? AND u.active = 1`,
    token, stamp(),
  );
  return user ? { ...user } : null;
}

export function sessionCookie(token) {
  const maxAge = token ? SESSION_DAYS * 86_400 : 0;
  const secure = process.env.COOKIE_SECURE === '1' ? '; Secure' : '';
  return `sid=${token || ''}; HttpOnly; SameSite=Lax; Path=/; Max-Age=${maxAge}${secure}`;
}

export const publicUser = u => (u ? { id: u.id, name: u.name, email: u.email, role: u.role } : null);

// Simple in-memory throttle for failed sign-ins: 10 failures per 15 minutes per email+IP.
const failures = new Map();
const WINDOW_MS = 15 * 60 * 1000;

export function checkThrottle(key) {
  const entry = failures.get(key);
  if (entry && entry.count >= 10 && Date.now() - entry.first < WINDOW_MS) {
    throw new HttpError(429, 'Too many failed sign-in attempts. Try again in a few minutes.');
  }
}

export function recordFailure(key) {
  const entry = failures.get(key);
  if (!entry || Date.now() - entry.first > WINDOW_MS) failures.set(key, { count: 1, first: Date.now() });
  else entry.count++;
}

export const clearFailures = key => failures.delete(key);
