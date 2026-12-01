// API tests: the real routes over an in-memory PGlite database.
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { TEMPLATES, playRecord, type BrainGraph, type MatchRecord, type Profile } from '@rbm/sim';
import { createApp } from '../src/app';
import { migrate, openPglite, type Db } from '../src/db';
import { eloDelta, seedBots } from '../src/game';

let db: Db;
let app: ReturnType<typeof createApp>;

beforeAll(async () => {
  db = await openPglite();
  await migrate(db);
  await seedBots(db);
  app = createApp(db);
}, 30_000);
afterAll(async () => db.close());

const graph = (key: string): BrainGraph => TEMPLATES.find((t) => t.key === key)!.make();

/** A tiny client that keeps the session cookie. */
class Client {
  cookie = '';
  async call(method: string, path: string, body?: unknown, contentType = 'application/json') {
    const res = await app.request(path, {
      method,
      headers: { ...(body !== undefined ? { 'content-type': contentType } : {}), ...(this.cookie ? { cookie: this.cookie } : {}) },
      body: body === undefined ? undefined : typeof body === 'string' ? body : JSON.stringify(body),
    });
    const set = res.headers.get('set-cookie');
    if (set) this.cookie = set.split(';')[0];
    return { status: res.status, body: (await res.json()) as any };
  }
  post = (path: string, body: unknown) => this.call('POST', path, body);
  get = (path: string) => this.call('GET', path);
}

async function newPlayer(name: string): Promise<Client> {
  const c = new Client();
  const r = await c.post('/api/register', { username: name, password: 'correct horse' });
  expect(r.status).toBe(201);
  return c;
}

describe('accounts', () => {
  it('registers, signs in and out', async () => {
    const c = await newPlayer('alice');
    expect((await c.get('/api/me')).body.user.username).toBe('alice');
    expect((await c.post('/api/logout', {})).status).toBe(200);
    expect((await c.get('/api/me')).status).toBe(401);
    const bad = await c.post('/api/login', { username: 'alice', password: 'wrong password' });
    expect(bad.status).toBe(401);
    const ok = await c.post('/api/login', { username: 'ALICE', password: 'correct horse' });
    expect(ok.status).toBe(200);
    expect((await c.get('/api/me')).body.profile.level).toBe(1);
  });

  it('rejects bad and taken usernames, and short passwords', async () => {
    const c = new Client();
    expect((await c.post('/api/register', { username: 'a b', password: 'correct horse' })).status).toBe(400);
    expect((await c.post('/api/register', { username: 'bob', password: 'short' })).status).toBe(400);
    expect((await c.post('/api/register', { username: 'Alice', password: 'correct horse' })).status).toBe(409);
  });

  it('does not let bots log in, and stores no plain passwords', async () => {
    const c = new Client();
    expect((await c.post('/api/login', { username: 'Rookie Camper (bot)', password: 'anything at all' })).status).toBe(401);
    const rows = await db.query<{ pass_hash: string }>("select pass_hash from users where username = 'alice'");
    expect(rows[0].pass_hash.startsWith('scrypt$')).toBe(true);
    expect(rows[0].pass_hash).not.toContain('correct horse');
  });

  it('only accepts JSON on mutating requests', async () => {
    const c = new Client();
    const r = await c.call('POST', '/api/login', 'username=alice&password=correct+horse', 'application/x-www-form-urlencoded');
    expect(r.status).toBe(415);
  });
});

describe('garage', () => {
  it('applies upgrades on the server with the shared rules', async () => {
    const c = await newPlayer('carol');
    const r = await c.post('/api/robot', { op: { type: 'upgradeStat', key: 'reaction' } });
    expect(r.status).toBe(200);
    expect((r.body.profile as Profile).credits).toBe(150);
    expect((await c.post('/api/robot', { op: { type: 'upgradeStat', key: 'nope' } })).status).toBe(400);
    expect((await c.post('/api/robot', { op: { type: 'buyGun', gun: 'scatter' } })).body.error).toBe('Unlocks at level 3');
  });

  it('saves, lists and deletes builds, and rejects damaged graphs', async () => {
    const c = await newPlayer('dave');
    const saved = await c.post('/api/builds', { name: 'My Hunter', graph: graph('hunter') });
    expect(saved.status).toBe(200);
    expect((await c.get('/api/me')).body.builds).toHaveLength(1);
    expect((await c.post('/api/builds', { name: 'x', graph: { root: { id: 'r', type: 'evil' } } })).status).toBe(400);
    const other = await newPlayer('eve');
    expect((await other.post('/api/builds', { id: saved.body.build.id, name: 'mine now', graph: graph('camper') })).status).toBe(403);
    await c.call('DELETE', `/api/builds/${saved.body.build.id}`);
    expect((await c.get('/api/me')).body.builds).toHaveLength(0);
  });
});

describe('challenges', () => {
  it('runs on the server, pays rewards and stores a replayable record', async () => {
    const c = await newPlayer('frank');
    const r = await c.post('/api/challenge', { key: 'rookie', name: 'Hunter', graph: graph('hunter') });
    expect(r.status).toBe(200);
    const { record, stateHash, profile, match } = r.body as { record: MatchRecord; stateHash: string; profile: Profile; match: any };
    // The client replays the record and must get the same result.
    expect(playRecord(record).stateHash).toBe(stateHash);
    expect(profile.credits).toBeGreaterThan(200);
    expect(match.reward.credits).toBeGreaterThan(0);
    const fetched = await c.get(`/api/matches/${match.id}`);
    expect(fetched.body.stateHash).toBe(stateHash);
  });

  it('refuses brains the robot cannot run yet', async () => {
    const c = await newPlayer('gina');
    // Survivor uses "my HP below", which unlocks at level 5.
    const r = await c.post('/api/challenge', { key: 'rookie', name: 'S', graph: graph('survivor') });
    expect(r.status).toBe(400);
    expect(r.body.error).toContain('Unlocks at level 5');
    expect((await c.post('/api/challenge', { key: 'champion', name: 'H', graph: graph('hunter') })).status).toBe(409);
  });
});

describe('ranked', () => {
  it('matches against house bots on an empty server and moves both ratings', async () => {
    const c = await newPlayer('henry');
    const r = await c.post('/api/ranked', { name: 'Hunter', graph: graph('hunter') });
    expect(r.status).toBe(200);
    const { match, record, stateHash } = r.body;
    expect(match.kind).toBe('ranked');
    expect(record.b.owner).toContain('(bot)');
    expect(Math.abs(record.b.level - record.a.level)).toBeLessThanOrEqual(1); // house bots stay within 1 level
    expect(playRecord(record).stateHash).toBe(stateHash);
    const m = await db.query<{ a_delta: number; b_delta: number }>('select a_delta, b_delta from matches where id = $1', [match.id]);
    expect(Math.abs(m[0].a_delta + m[0].b_delta)).toBeLessThanOrEqual(1);
    expect((await c.get('/api/me')).body.user.rating).toBe(1000 + m[0].a_delta);
  });

  it('a queued build becomes a defense that other players fight, and both see the match', async () => {
    const a = await newPlayer('ivy');
    await a.post('/api/ranked', { name: 'Ivy Camper', graph: graph('camper') });
    // Put Ivy and Jack at the same rating, far from every bot, so they are each other's closest match.
    await db.query("update users set rating = 2000 where username in ('ivy', 'jack')");
    const b = await newPlayer('jack');
    await db.query("update users set rating = 2000 where username = 'jack'");
    const r = await b.post('/api/ranked', { name: 'Jack Hunter', graph: graph('hunter') });
    expect(r.body.record.b.owner).toBe('ivy');
    expect(r.body.record.b.name).toBe('Ivy Camper');
    const ivyMatches = (await a.get('/api/matches')).body.matches;
    expect(ivyMatches[0].side).toBe(1); // Ivy defended
    expect(ivyMatches[0].opponent).toBe('jack');
    expect(ivyMatches[0].reward).toBeNull(); // defenders get the result, not rewards
  });

  it('pays a daily first-win bonus once', async () => {
    const c = await newPlayer('kate');
    let dailies = 0;
    for (let i = 0; i < 6; i++) {
      const r = await c.post('/api/challenge', { key: 'rookie', name: 'Hunter', graph: graph('hunter') });
      dailies += r.body.match.reward.daily;
    }
    expect(dailies).toBe(100);
  });

  it('Elo moves 16 points between equals', () => {
    expect(eloDelta(1000, 1000, 1)).toBe(16);
    expect(eloDelta(1000, 1000, 0)).toBe(-16);
    expect(eloDelta(1000, 1400, 1)).toBeGreaterThan(16);
  });

  it('lists a leaderboard with the house bots', async () => {
    const r = await new Client().get('/api/leaderboard');
    expect(r.body.players.some((p: { isBot: boolean }) => p.isBot)).toBe(true);
  });
});
