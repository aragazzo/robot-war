// HTTP API. JSON in and out; the session is an HttpOnly cookie.
// Mutating requests must be JSON, which a cross-site HTML form cannot send, and the cookie is
// SameSite=Lax, which together keep other sites from acting as a logged-in player.
import { Hono, type Context } from 'hono';
import { bodyLimit } from 'hono/body-limit';
import { deleteCookie, getCookie, setCookie } from 'hono/cookie';
import { getConnInfo } from '@hono/node-server/conninfo';
import { SIM_VERSION } from '@rbm/sim';
import type { Db } from './db';
import {
  AuthError,
  RateLimiter,
  SESSION_DAYS,
  checkCredentials,
  createSession,
  endSession,
  login,
  register,
  userForSession,
  type User,
} from './auth';
import {
  GameError,
  deleteBuild,
  getMatch,
  getProfile,
  leaderboard,
  listBuilds,
  listMatches,
  playChallenge,
  playRanked,
  profileOp,
  saveBuild,
} from './game';

export const COOKIE = 'rbm_session';

export interface AppOptions {
  secureCookies?: boolean; // set the Secure flag (behind HTTPS)
  trustProxy?: boolean; // take the client IP from X-Forwarded-For
}

type Env = { Variables: { user: User } };

export function createApp(db: Db, opts: AppOptions = {}): Hono<Env> {
  const app = new Hono<Env>();
  const authLimit = new RateLimiter(20, 10 * 60 * 1000); // per IP
  const fightLimit = new RateLimiter(20, 60 * 1000); // per player

  const ip = (c: Context) => {
    if (opts.trustProxy) {
      const fwd = c.req.header('x-forwarded-for')?.split(',')[0]?.trim();
      if (fwd) return fwd;
    }
    try {
      return getConnInfo(c).remote.address ?? 'unknown';
    } catch {
      return 'unknown'; // not running on Node (tests)
    }
  };

  const json = async (c: Context): Promise<Record<string, unknown>> => {
    if (!c.req.header('content-type')?.startsWith('application/json')) throw new GameError('Send JSON.', 415);
    try {
      const body = await c.req.json();
      return body && typeof body === 'object' ? body : {};
    } catch {
      throw new GameError('Bad JSON.');
    }
  };

  const startSession = async (c: Context, user: User) => {
    const token = await createSession(db, user.id);
    setCookie(c, COOKIE, token, {
      httpOnly: true,
      sameSite: 'Lax',
      secure: opts.secureCookies ?? false,
      path: '/',
      maxAge: SESSION_DAYS * 24 * 3600,
    });
  };

  const me = async (user: User) => ({
    user: { username: user.username, rating: user.rating, games: user.games },
    profile: await getProfile(db, user.id),
    builds: await listBuilds(db, user.id),
    simVersion: SIM_VERSION,
  });

  app.use('/api/*', bodyLimit({ maxSize: 64 * 1024, onError: (c) => c.json({ error: 'Request too large.' }, 413) }));
  app.use('/api/*', async (c, next) => {
    await next();
    c.header('Cache-Control', 'no-store');
  });

  app.onError((err, c) => {
    if (err instanceof AuthError || err instanceof GameError) return c.json({ error: err.message }, err.status as 400);
    console.error(err);
    return c.json({ error: 'Something went wrong on the server.' }, 500);
  });

  // ---------- Public ----------

  app.get('/api/health', (c) => c.json({ ok: true, simVersion: SIM_VERSION }));

  app.post('/api/register', async (c) => {
    if (!authLimit.allow(ip(c))) return c.json({ error: 'Too many attempts. Try again in a few minutes.' }, 429);
    const body = await json(c);
    const { username, password } = checkCredentials(body.username, body.password);
    const user = await register(db, username, password);
    await startSession(c, user);
    return c.json(await me(user), 201);
  });

  app.post('/api/login', async (c) => {
    if (!authLimit.allow(ip(c))) return c.json({ error: 'Too many attempts. Try again in a few minutes.' }, 429);
    const body = await json(c);
    if (typeof body.username !== 'string' || typeof body.password !== 'string') throw new AuthError('Enter a username and password.');
    const user = await login(db, body.username, body.password);
    await startSession(c, user);
    return c.json(await me(user));
  });

  app.post('/api/logout', async (c) => {
    await endSession(db, getCookie(c, COOKIE));
    deleteCookie(c, COOKIE, { path: '/' });
    return c.json({ ok: true });
  });

  app.get('/api/leaderboard', async (c) => c.json({ players: await leaderboard(db) }));

  // Replays are public by their unguessable id, so a match can be shared as a link.
  app.get('/api/matches/:id', async (c) => {
    const m = await getMatch(db, c.req.param('id'));
    return m ? c.json(m) : c.json({ error: 'No such match.' }, 404);
  });

  // ---------- Signed in ----------

  const authed = new Hono<Env>();
  authed.use('*', async (c, next) => {
    const user = await userForSession(db, getCookie(c, COOKIE));
    if (!user) return c.json({ error: 'Sign in first.' }, 401);
    c.set('user', user);
    await next();
  });

  authed.get('/me', async (c) => c.json(await me(c.get('user'))));

  authed.post('/robot', async (c) => {
    const body = await json(c);
    return c.json({ profile: await profileOp(db, c.get('user').id, body.op) });
  });

  authed.post('/builds', async (c) => c.json({ build: await saveBuild(db, c.get('user').id, await json(c)) }));
  authed.delete('/builds/:id', async (c) => {
    await deleteBuild(db, c.get('user').id, c.req.param('id'));
    return c.json({ ok: true });
  });

  authed.post('/challenge', async (c) => {
    const user = c.get('user');
    if (!fightLimit.allow(user.id)) return c.json({ error: 'Slow down: too many fights in a minute.' }, 429);
    return c.json(await playChallenge(db, user.id, await json(c)));
  });

  authed.post('/ranked', async (c) => {
    const user = c.get('user');
    if (!fightLimit.allow(user.id)) return c.json({ error: 'Slow down: too many fights in a minute.' }, 429);
    return c.json(await playRanked(db, user.id, await json(c)));
  });

  authed.get('/matches', async (c) => c.json({ matches: await listMatches(db, c.get('user').id) }));

  app.route('/api', authed);
  return app;
}
