// Accounts and sessions. Passwords are hashed with scrypt; session tokens are random and only
// their SHA-256 hash is stored, so a database leak does not leak usable sessions.
import { createHash, randomBytes, randomUUID, scrypt, timingSafeEqual } from 'node:crypto';
import { promisify } from 'node:util';
import { newProfile } from '@rbm/sim';
import type { Db, Queryable } from './db';

const scryptAsync = promisify(scrypt) as (pw: string, salt: Buffer, len: number, opts: object) => Promise<Buffer>;
const SCRYPT = { N: 16384, r: 8, p: 1, maxmem: 64 * 1024 * 1024 };
export const SESSION_DAYS = 30;
export const USERNAME_RE = /^[A-Za-z0-9_]{3,20}$/;

export async function hashPassword(password: string): Promise<string> {
  const salt = randomBytes(16);
  const key = await scryptAsync(password, salt, 32, SCRYPT);
  return `scrypt$${salt.toString('base64')}$${key.toString('base64')}`;
}

export async function verifyPassword(password: string, stored: string | null): Promise<boolean> {
  if (!stored) return false;
  const [kind, saltB64, keyB64] = stored.split('$');
  if (kind !== 'scrypt' || !saltB64 || !keyB64) return false;
  const expected = Buffer.from(keyB64, 'base64');
  const key = await scryptAsync(password, Buffer.from(saltB64, 'base64'), expected.length, SCRYPT);
  return timingSafeEqual(key, expected);
}

const sha256 = (s: string) => createHash('sha256').update(s).digest('hex');

export interface User {
  id: string;
  username: string;
  rating: number;
  games: number;
  is_bot: boolean;
  last_daily_win: string | null;
}

export class AuthError extends Error {
  constructor(
    message: string,
    readonly status = 400,
  ) {
    super(message);
  }
}

export function checkCredentials(username: unknown, password: unknown): { username: string; password: string } {
  if (typeof username !== 'string' || !USERNAME_RE.test(username)) {
    throw new AuthError('Username must be 3 to 20 letters, digits or underscores.');
  }
  if (typeof password !== 'string' || password.length < 8 || password.length > 200) {
    throw new AuthError('Password must be 8 to 200 characters.');
  }
  return { username, password };
}

export async function register(db: Db, username: string, password: string): Promise<User> {
  const passHash = await hashPassword(password);
  return db.tx(async (q) => {
    const taken = await q.query('select 1 from users where username_lower = $1', [username.toLowerCase()]);
    if (taken.length) throw new AuthError('That username is taken.', 409);
    const id = randomUUID();
    await q.query('insert into users (id, username, username_lower, pass_hash) values ($1, $2, $3, $4)', [
      id,
      username,
      username.toLowerCase(),
      passHash,
    ]);
    await q.query('insert into profiles (user_id, data) values ($1, $2)', [id, JSON.stringify(newProfile())]);
    return (await getUser(q, id))!;
  });
}

export async function login(db: Db, username: string, password: string): Promise<User> {
  const rows = await db.query<{ id: string; pass_hash: string | null }>('select id, pass_hash from users where username_lower = $1 and not is_bot', [
    username.toLowerCase(),
  ]);
  // Hash even when the user does not exist, so timing does not reveal which usernames exist.
  const ok = await verifyPassword(password, rows[0]?.pass_hash ?? 'scrypt$AAAAAAAAAAAAAAAAAAAAAA==$AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA=');
  if (!rows[0] || !ok) throw new AuthError('Wrong username or password.', 401);
  return (await getUser(db, rows[0].id))!;
}

export async function getUser(q: Queryable, id: string): Promise<User | null> {
  const rows = await q.query<User>('select id, username, rating, games, is_bot, last_daily_win from users where id = $1', [id]);
  return rows[0] ?? null;
}

export async function createSession(db: Db, userId: string): Promise<string> {
  const token = randomBytes(32).toString('base64url');
  await db.query(`insert into sessions (token_hash, user_id, expires_at) values ($1, $2, now() + interval '${SESSION_DAYS} days')`, [
    sha256(token),
    userId,
  ]);
  return token;
}

export async function userForSession(db: Db, token: string | undefined): Promise<User | null> {
  if (!token || token.length > 100) return null;
  const rows = await db.query<{ user_id: string }>('select user_id from sessions where token_hash = $1 and expires_at > now()', [sha256(token)]);
  return rows[0] ? getUser(db, rows[0].user_id) : null;
}

export async function endSession(db: Db, token: string | undefined): Promise<void> {
  if (token) await db.query('delete from sessions where token_hash = $1', [sha256(token)]);
}

/** Simple fixed-window rate limiter, kept in memory (one server process). */
export class RateLimiter {
  private hits = new Map<string, { n: number; until: number }>();
  constructor(
    private readonly max: number,
    private readonly windowMs: number,
  ) {}

  allow(key: string, now = Date.now()): boolean {
    const h = this.hits.get(key);
    if (!h || h.until <= now) {
      this.hits.set(key, { n: 1, until: now + this.windowMs });
      if (this.hits.size > 10000) for (const [k, v] of this.hits) if (v.until <= now) this.hits.delete(k);
      return true;
    }
    h.n++;
    return h.n <= this.max;
  }
}
