// The authoritative game service (spec 8): the server runs every match that pays rewards or
// changes ratings, so nothing the client sends can decide a result. Clients send builds, not inputs.
import { randomBytes, randomUUID } from 'node:crypto';
import {
  ACTIONS,
  CHALLENGES,
  GUN_TRACKS,
  MAX_NODE_BUDGET,
  MODULE_INFO,
  SENSORS,
  SIM_VERSION,
  STAT_KEYS,
  TEMPLATES,
  applyResult,
  buyGun,
  buyModule,
  equipGun,
  lockedNodes,
  loadoutOf,
  newProfile,
  playRecord,
  refundGun,
  refundStat,
  toggleModule,
  upgradeGun,
  upgradeStat,
  validateGraph,
  type BrainGraph,
  type GraphNode,
  type GunKey,
  type MatchRecord,
  type Module,
  type Outcome,
  type Profile,
  type Result,
  type Snapshot,
  type StatKey,
} from '@rbm/sim';
import type { Db, Queryable } from './db';
import { getUser, type User } from './auth';

export class GameError extends Error {
  constructor(
    message: string,
    readonly status = 400,
  ) {
    super(message);
  }
}

// ---------- Input checks ----------

const SENSOR_KINDS = new Set(SENSORS.map((s) => s.kind));
const ACTION_KINDS = new Set(ACTIONS.map((a) => a.kind));

/**
 * Rebuild a graph from untrusted JSON, keeping only known fields of known shapes. Anything odd
 * is rejected outright rather than repaired, so a stored graph is always one the editor made.
 */
export function cleanGraph(input: unknown): BrainGraph {
  let count = 0;
  const node = (n: unknown, depth: number): GraphNode => {
    if (++count > MAX_NODE_BUDGET || depth > 20) throw new GameError('Graph is too big.');
    if (!n || typeof n !== 'object') throw new GameError('Graph is damaged.');
    const x = n as Record<string, unknown>;
    const id = x.id;
    if (typeof id !== 'string' || !/^[A-Za-z0-9_-]{1,24}$/.test(id)) throw new GameError('Graph has a bad node id.');
    const list = (v: unknown) => {
      if (!Array.isArray(v)) throw new GameError('Graph is damaged.');
      return v.map((c) => node(c, depth + 1));
    };
    switch (x.type) {
      case 'action':
        if (!ACTION_KINDS.has(x.action as never)) throw new GameError('Graph has an unknown action.');
        return { id, type: 'action', action: x.action as never };
      case 'priority':
        return { id, type: 'priority', children: list(x.children) };
      case 'sensor':
      case 'not':
      case 'branch': {
        if (!SENSOR_KINDS.has(x.sensor as never)) throw new GameError('Graph has an unknown condition.');
        const param = x.param === undefined ? {} : Number.isInteger(x.param) ? { param: x.param as number } : null;
        if (!param) throw new GameError('Graph has a bad value.');
        const base = { id, sensor: x.sensor as never, ...param };
        return x.type === 'branch' ? { ...base, type: 'branch', yes: list(x.yes), no: list(x.no) } : { ...base, type: x.type, children: list(x.children) };
      }
      default:
        throw new GameError('Graph has an unknown node type.');
    }
  };
  if (!input || typeof input !== 'object') throw new GameError('Missing graph.');
  return { version: 1, root: node((input as { root?: unknown }).root, 0) };
}

export function cleanName(v: unknown): string {
  const s = typeof v === 'string' ? v.replace(/[\u0000-\u001f\u007f]/g, '').trim().slice(0, 40) : '';
  return s || 'Unnamed build';
}

// ---------- Profiles ----------

export async function getProfile(q: Queryable, userId: string, forUpdate = false): Promise<Profile> {
  const rows = await q.query<{ data: Profile }>(`select data from profiles where user_id = $1${forUpdate ? ' for update' : ''}`, [userId]);
  if (!rows[0]) throw new GameError('No robot for this account.', 404);
  // Fill anything missing from a fresh profile, so older stored shapes keep working.
  return { ...newProfile(), ...rows[0].data };
}

async function saveProfile(q: Queryable, userId: string, p: Profile): Promise<void> {
  await q.query('update profiles set data = $2, updated_at = now() where user_id = $1', [userId, JSON.stringify(p)]);
}

export type ProfileOp =
  | { type: 'upgradeStat' | 'refundStat'; key: StatKey }
  | { type: 'upgradeGun' | 'refundGun'; gun: GunKey; key: string }
  | { type: 'buyGun' | 'equipGun'; gun: GunKey }
  | { type: 'buyModule' | 'toggleModule'; module: Module };

/** Apply one Garage operation with the shared progression rules. */
export function applyOp(p: Profile, op: unknown): Result {
  if (!op || typeof op !== 'object') throw new GameError('Bad request.');
  const o = op as Record<string, unknown>;
  const stat = () => {
    if (!STAT_KEYS.includes(o.key as StatKey)) throw new GameError('Unknown stat.');
    return o.key as StatKey;
  };
  const gun = () => {
    if (!(typeof o.gun === 'string' && o.gun in GUN_TRACKS)) throw new GameError('Unknown gun.');
    return o.gun as GunKey;
  };
  const mod = () => {
    if (!(typeof o.module === 'string' && o.module in MODULE_INFO)) throw new GameError('Unknown module.');
    return o.module as Module;
  };
  const gunKey = (g: GunKey) => {
    if (!GUN_TRACKS[g].some((t) => t.key === o.key)) throw new GameError('Unknown upgrade.');
    return o.key as string;
  };
  switch (o.type) {
    case 'upgradeStat':
      return upgradeStat(p, stat());
    case 'refundStat':
      return refundStat(p, stat());
    case 'upgradeGun': {
      const g = gun();
      return upgradeGun(p, g, gunKey(g));
    }
    case 'refundGun': {
      const g = gun();
      return refundGun(p, g, gunKey(g));
    }
    case 'buyGun':
      return buyGun(p, gun());
    case 'equipGun':
      return equipGun(p, gun());
    case 'buyModule':
      return buyModule(p, mod());
    case 'toggleModule':
      return toggleModule(p, mod());
    default:
      throw new GameError('Unknown operation.');
  }
}

export async function profileOp(db: Db, userId: string, op: unknown): Promise<Profile> {
  return db.tx(async (q) => {
    const p = await getProfile(q, userId, true);
    const r = applyOp(p, op);
    if (!r.ok) throw new GameError(r.reason, 409);
    await saveProfile(q, userId, r.profile);
    return r.profile;
  });
}

// ---------- Builds ----------

export interface BuildRow {
  id: string;
  name: string;
  graph: BrainGraph;
  updated_at: string;
}

export async function listBuilds(db: Db, userId: string): Promise<BuildRow[]> {
  return db.query<BuildRow>('select id, name, graph, updated_at from builds where user_id = $1 order by updated_at desc', [userId]);
}

export async function saveBuild(db: Db, userId: string, body: { id?: unknown; name?: unknown; graph?: unknown }): Promise<BuildRow> {
  const graph = cleanGraph(body.graph);
  const name = cleanName(body.name);
  const id = typeof body.id === 'string' && /^[0-9a-f-]{36}$/.test(body.id) ? body.id : randomUUID();
  return db.tx(async (q) => {
    const count = await q.query<{ n: number }>('select count(*)::int as n from builds where user_id = $1 and id <> $2', [userId, id]);
    if (count[0].n >= 50) throw new GameError('You can keep up to 50 builds. Delete one first.', 409);
    const owner = await q.query<{ user_id: string }>('select user_id from builds where id = $1', [id]);
    if (owner[0] && owner[0].user_id !== userId) throw new GameError('Not your build.', 403);
    await q.query(
      `insert into builds (id, user_id, name, graph) values ($1, $2, $3, $4)
       on conflict (id) do update set name = excluded.name, graph = excluded.graph, updated_at = now()`,
      [id, userId, name, JSON.stringify(graph)],
    );
    return (await q.query<BuildRow>('select id, name, graph, updated_at from builds where id = $1', [id]))[0];
  });
}

export async function deleteBuild(db: Db, userId: string, id: string): Promise<void> {
  await db.query('delete from builds where id = $1 and user_id = $2', [id, userId]);
}

// ---------- Matches ----------

/** Freeze a player's robot and brain, after checking the brain is legal for that robot. */
function playerSnapshot(user: User, p: Profile, name: string, graph: BrainGraph): Snapshot {
  const loadout = loadoutOf(p);
  const issues = validateGraph(graph, loadout.processor, { modules: loadout.modules, locked: lockedNodes(p.level) });
  const err = issues.find((i) => i.level === 'error');
  if (err) throw new GameError(`Your build can't fight yet: ${err.message}`);
  return { name, owner: user.username, level: p.level, graph, loadout, budget: loadout.processor };
}

function botSnapshot(key: string): Snapshot {
  const c = CHALLENGES.find((x) => x.key === key);
  if (!c) throw new GameError('Unknown challenge.', 404);
  const t = TEMPLATES.find((x) => x.key === c.brain)!;
  return { name: `${t.name} brain`, owner: `${c.name} (bot)`, level: c.level, graph: t.make(), loadout: loadoutOf(c.profile), budget: MAX_NODE_BUDGET };
}

const randomSeed = () => randomBytes(4).readUInt32LE(0);

function outcomeFor(winner: 0 | 1 | 'draw', side: 0 | 1): Outcome {
  return winner === 'draw' ? 'draw' : winner === side ? 'win' : 'loss';
}

export interface MatchSummary {
  id: string;
  kind: 'ranked' | 'challenge';
  createdAt: string;
  side: 0 | 1; // which robot was yours
  opponent: string;
  outcome: Outcome;
  ratingDelta: number | null;
  reward: { xp: number; credits: number; levelsGained: number; daily: number } | null;
}

interface MatchRow {
  id: string;
  kind: 'ranked' | 'challenge';
  created_at: string;
  record: MatchRecord;
  a_user: string | null;
  b_user: string | null;
  winner: number;
  reason: string;
  end_tick: number;
  state_hash: string;
  a_rating: number | null;
  a_delta: number | null;
  b_rating: number | null;
  b_delta: number | null;
  reward: MatchSummary['reward'];
}

function summarize(m: MatchRow, userId: string): MatchSummary {
  const side: 0 | 1 = m.a_user === userId ? 0 : 1;
  const winner = m.winner === -1 ? 'draw' : (m.winner as 0 | 1);
  return {
    id: m.id,
    kind: m.kind,
    createdAt: m.created_at,
    side,
    opponent: side === 0 ? m.record.b.owner : m.record.a.owner,
    outcome: outcomeFor(winner, side),
    ratingDelta: side === 0 ? m.a_delta : m.b_delta,
    reward: side === 0 ? m.reward : null,
  };
}

export interface FightResult {
  match: MatchSummary;
  record: MatchRecord;
  stateHash: string;
  profile: Profile;
  rating: number;
}

async function insertMatch(
  q: Queryable,
  kind: 'ranked' | 'challenge',
  record: MatchRecord,
  aUser: string,
  bUser: string | null,
  out: ReturnType<typeof playRecord>,
  ratings: { a: number; aDelta: number; b: number; bDelta: number } | null,
  reward: MatchSummary['reward'],
): Promise<MatchRow> {
  const id = randomUUID();
  await q.query(
    `insert into matches (id, kind, record, a_user, b_user, winner, reason, end_tick, state_hash, a_rating, a_delta, b_rating, b_delta, reward)
     values ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14)`,
    [
      id,
      kind,
      JSON.stringify(record),
      aUser,
      bUser,
      out.winner === 'draw' ? -1 : out.winner,
      out.reason,
      out.endTick,
      out.stateHash,
      ratings?.a ?? null,
      ratings?.aDelta ?? null,
      ratings?.b ?? null,
      ratings?.bDelta ?? null,
      reward ? JSON.stringify(reward) : null,
    ],
  );
  return (await q.query<MatchRow>('select * from matches where id = $1', [id]))[0];
}

/** Pay the attacker. A first win of the UTC day adds a bonus (spec 7). */
async function payReward(q: Queryable, user: User, p: Profile, outcome: Outcome, oppLevel: number, challengeKey?: string) {
  const r = applyResult(p, outcome, oppLevel, challengeKey);
  let daily = 0;
  const today = new Date().toISOString().slice(0, 10);
  if (outcome === 'win' && user.last_daily_win !== today) {
    daily = DAILY_BONUS;
    r.profile.credits += daily;
    await q.query('update users set last_daily_win = $2 where id = $1', [user.id, today]);
  }
  await saveProfile(q, user.id, r.profile);
  return { profile: r.profile, reward: { xp: r.xp, credits: r.credits + daily, levelsGained: r.levelsGained, daily } };
}

export const DAILY_BONUS = 100;

export async function playChallenge(db: Db, userId: string, body: { key?: unknown; name?: unknown; graph?: unknown }): Promise<FightResult> {
  const graph = cleanGraph(body.graph);
  const name = cleanName(body.name);
  return db.tx(async (q) => {
    const user = (await getUser(q, userId))!;
    const p = await getProfile(q, userId, true);
    const c = CHALLENGES.find((x) => x.key === body.key);
    if (!c) throw new GameError('Unknown challenge.', 404);
    if (c.level > p.level + 1) throw new GameError(`Reach level ${c.level - 1} first.`, 409);
    const seed = randomSeed();
    const record: MatchRecord = { simVersion: SIM_VERSION, seed, map: 'm1', swap: (seed & 1) === 1, a: playerSnapshot(user, p, name, graph), b: botSnapshot(c.key) };
    const out = playRecord(record);
    const paid = await payReward(q, user, p, outcomeFor(out.winner, 0), c.level, c.key);
    const row = await insertMatch(q, 'challenge', record, userId, null, out, null, paid.reward);
    return { match: summarize(row, userId), record, stateHash: out.stateHash, profile: paid.profile, rating: user.rating };
  });
}

// ---------- Ranked ----------

export const ELO_K = 32;
export const START_RATING = 1000;
export const LEVEL_GAP = 3; // matched robots are at most 3 levels apart (spec 8)
export const BOT_LEVEL_GAP = 1; // house bots fill the pool at your level, they do not ambush newcomers
const RATING_BANDS = [100, 200, 400, 800, 100000]; // widened until someone is found

export function eloDelta(mine: number, theirs: number, score: 0 | 0.5 | 1): number {
  const expected = 1 / (1 + 10 ** ((theirs - mine) / 400));
  return Math.round(ELO_K * (score - expected));
}

interface Candidate {
  user_id: string;
  rating: number;
  is_bot: boolean;
  level: number;
  snapshot: Snapshot;
}

/**
 * Ranked (async): your build, locked now, fights the latest locked build of another player near
 * your rating and level. Your snapshot becomes your defense for others to fight.
 */
export async function playRanked(db: Db, userId: string, body: { name?: unknown; graph?: unknown }): Promise<FightResult> {
  const graph = cleanGraph(body.graph);
  const name = cleanName(body.name);
  return db.tx(async (q) => {
    const user = (await getUser(q, userId))!;
    const p = await getProfile(q, userId, true);
    const mine = playerSnapshot(user, p, name, graph);
    await q.query(
      `insert into defenses (user_id, level, snapshot) values ($1, $2, $3)
       on conflict (user_id) do update set level = excluded.level, snapshot = excluded.snapshot, updated_at = now()`,
      [userId, p.level, JSON.stringify(mine)],
    );

    // Avoid the same opponent twice in a row when there is anyone else.
    const recent = (
      await q.query<{ b_user: string }>(
        `select b_user from matches where a_user = $1 and kind = 'ranked' and b_user is not null order by created_at desc limit 3`,
        [userId],
      )
    ).map((r) => r.b_user);
    let pick: Candidate | null = null;
    for (const band of RATING_BANDS) {
      const found = await q.query<Candidate>(
        `select d.user_id, u.rating, u.is_bot, d.level, d.snapshot from defenses d join users u on u.id = d.user_id
         where d.user_id <> $1 and abs(d.level - $2) <= (case when u.is_bot then $6::int else $3::int end) and abs(u.rating - $4) <= $5
         order by abs(u.rating - $4), d.updated_at desc limit 10`,
        [userId, p.level, LEVEL_GAP, user.rating, band, BOT_LEVEL_GAP],
      );
      const fresh = found.filter((f) => !recent.includes(f.user_id));
      pick = fresh[0] ?? null;
      if (!pick && found.length && band === RATING_BANDS[RATING_BANDS.length - 1]) pick = found[0];
      if (pick) break;
    }
    if (!pick) throw new GameError('No opponent within 3 levels yet. Try again later.', 409);

    const seed = randomSeed();
    const record: MatchRecord = { simVersion: SIM_VERSION, seed, map: 'm1', swap: (seed & 1) === 1, a: mine, b: pick.snapshot };
    const out = playRecord(record);
    const outcome = outcomeFor(out.winner, 0);
    const score = outcome === 'win' ? 1 : outcome === 'draw' ? 0.5 : 0;
    const aDelta = eloDelta(user.rating, pick.rating, score);
    const bDelta = eloDelta(pick.rating, user.rating, (1 - score) as 0 | 0.5 | 1);
    await q.query('update users set rating = rating + $2, games = games + 1 where id = $1', [userId, aDelta]);
    await q.query('update users set rating = rating + $2, games = games + 1 where id = $1', [pick.user_id, bDelta]);
    const paid = await payReward(q, user, p, outcome, pick.level);
    const row = await insertMatch(q, 'ranked', record, userId, pick.user_id, out, { a: user.rating, aDelta, b: pick.rating, bDelta }, paid.reward);
    return { match: summarize(row, userId), record, stateHash: out.stateHash, profile: paid.profile, rating: user.rating + aDelta };
  });
}

export async function listMatches(db: Db, userId: string): Promise<MatchSummary[]> {
  const rows = await db.query<MatchRow>(
    `select * from matches where a_user = $1 or b_user = $1 order by created_at desc limit 30`,
    [userId],
  );
  return rows.map((r) => summarize(r, userId));
}

export async function getMatch(db: Db, id: string): Promise<{ record: MatchRecord; stateHash: string; kind: string; createdAt: string; winner: number; ratings: (number | null)[] } | null> {
  if (!/^[0-9a-f-]{36}$/.test(id)) return null;
  const rows = await db.query<MatchRow>('select * from matches where id = $1', [id]);
  const m = rows[0];
  if (!m) return null;
  return { record: m.record, stateHash: m.state_hash, kind: m.kind, createdAt: m.created_at, winner: m.winner, ratings: [m.a_delta, m.b_delta] };
}

export async function leaderboard(db: Db): Promise<{ username: string; rating: number; games: number; isBot: boolean; level: number | null }[]> {
  const rows = await db.query<{ username: string; rating: number; games: number; is_bot: boolean; level: number | null }>(
    `select u.username, u.rating, u.games, u.is_bot, d.level from users u left join defenses d on d.user_id = u.id
     where u.games > 0 or u.is_bot order by u.rating desc, u.username limit 50`,
  );
  return rows.map((r) => ({ username: r.username, rating: r.rating, games: r.games, isBot: r.is_bot, level: r.level }));
}

// ---------- House bots ----------

/**
 * One house bot per challenge, defending in ranked, so a new server is never empty. They start
 * at a rating that rises with level, and their ratings move like anyone's.
 */
export async function seedBots(db: Db): Promise<void> {
  for (const c of CHALLENGES) {
    const username = `${c.name} (bot)`;
    const lower = username.toLowerCase();
    const existing = await db.query<{ id: string }>('select id from users where username_lower = $1', [lower]);
    const id = existing[0]?.id ?? randomUUID();
    if (!existing[0]) {
      await db.query('insert into users (id, username, username_lower, is_bot, rating) values ($1, $2, $3, true, $4)', [
        id,
        username,
        lower,
        700 + 60 * c.level,
      ]);
    }
    // Refresh the snapshot every start, so bots follow balance changes.
    await db.query(
      `insert into defenses (user_id, level, snapshot) values ($1, $2, $3)
       on conflict (user_id) do update set level = excluded.level, snapshot = excluded.snapshot, updated_at = now()`,
      [id, c.level, JSON.stringify(botSnapshot(c.key))],
    );
  }
}
