// The match simulation (spec section 12). One deterministic function: runMatch.
import {
  BASE_STATS,
  BLASTER,
  DEFAULT_TICK_LIMIT,
  GUN_READY_SOON,
  HIT_MEMORY_TICKS,
  REPAIR_PERCENT,
  REPAIR_TICKS,
  SHIELD_COOLDOWN,
  SHIELD_HALF_ARC,
  SHIELD_TICKS,
  TILE,
  ROBOT_RADIUS,
  SIM_VERSION,
  type Action,
  type Decision,
  type Frame,
  type GameMap,
  type Gun,
  type MatchEvent,
  type MatchInput,
  type MatchOutput,
  type Brain,
  type Stats,
  type Winner,
} from './types';
import { angleDiff, bearing, inCone, norm, turnToward } from './trig';
import {
  KNOWN_FLOOR,
  KNOWN_WALL,
  KNOWN_WATER,
  WATER,
  NEIGHBORS,
  NEIGHBOR_ORDERS,
  rotateOrder,
  UNKNOWN,
  bfsPath,
  centerOf,
  isWall,
  losClear,
  tileOf,
  type TilePos,
} from './grid';
import { INITIAL_PERCEPTION, updatePerception, type Perception } from './perception';
import { Hasher } from './hash';
import { Rng } from './rng';

interface GunState {
  phase: 'ready' | 'windup' | 'cooldown' | 'overheated';
  remaining: number;
  heat: number;
}

// ---------- Shrinking maze (spec 3) ----------

export const HAZARD_START = 2400; // 2 minutes: the outer ring starts burning
export const HAZARD_LAST = 3400; // 2:50: the last ring starts burning
export const HAZARD_EVERY = 10; // burning ground takes 1 HP every 10 ticks (2 HP per second)

/**
 * The shrinking plan for a map: rings burn one after another from 2:00 to 2:50, leaving a 7 x 7
 * safe core whatever the map size. On a 21 x 21 map that is 6 rings, one every 10 seconds.
 */
export function hazardPlan(map: Pick<GameMap, 'width' | 'height'>): { maxRing: number; step: number } {
  const maxRing = Math.max(1, Math.floor(Math.min(map.width, map.height) / 2) - 4);
  return { maxRing, step: maxRing > 1 ? Math.floor((HAZARD_LAST - HAZARD_START) / (maxRing - 1)) : HAZARD_LAST - HAZARD_START };
}

/** How many rings are burning at this tick (0 = none). Ring 1 is the outermost floor ring. */
export function hazardRing(tick: number, map: Pick<GameMap, 'width' | 'height'>): number {
  if (tick < HAZARD_START) return 0;
  const { maxRing, step } = hazardPlan(map);
  return Math.min(maxRing, 1 + Math.floor((tick - HAZARD_START) / step));
}

/** A tile's ring: its distance from the map edge (the border wall is ring 0). */
export function ringOf(map: GameMap, x: number, y: number): number {
  return Math.min(x, y, map.width - 1 - x, map.height - 1 - y);
}

/** Armor takes a flat amount off each hit, but never more than half of it (and never below 1). */
export function armored(damage: number, armor: number): number {
  return Math.max(1, damage - armor, Math.ceil(damage / 2));
}

/** Integer square root (floor), so no floating-point math enters the simulation. */
function isqrt(n: number): number {
  if (n <= 0) return 0;
  let x = n;
  let y = Math.floor((x + 1) / 2);
  while (y < x) {
    x = y;
    y = Math.floor((x + Math.floor(n / x)) / 2);
  }
  return x;
}

interface Robot {
  x: number;
  y: number;
  heading: number;
  hp: number;
  stats: Stats;
  gun: Gun;
  brain: Brain;
  perception: Perception;
  gunState: GunState;
  known: Int8Array;
  seen: Uint8Array; // tiles whose center has been in direct view
  blocked: Uint8Array; // tiles known to be out of sight from blockedAt
  blockedAt: number; // the position (x * 65536 + y) blocked was worked out for
  revealed: number[]; // tile indices learned this tick
  knownVersion: number; // bumps whenever `known` changes (invalidates cached paths)
  order: readonly TilePos[]; // path tie-break order, turned 180 degrees for the far spawn
  danger: number; // rings that are burning, or will be within 5 s (Explore avoids them)
  // Cached routes, one per kind of goal (Explore can try several goals in one tick), each valid
  // while the robot stays on the same tile and learns nothing new.
  pathCache: Map<string, { key: string; path: TilePos[] | null }>;
  enemyPos: { x: number; y: number } | null; // where the enemy is, while Aware
  lastKnown: TilePos | null; // unvisited last known enemy tile
  lastSeenPos: { x: number; y: number } | null; // where the enemy was last seen (kept after arriving)
  knownMap: { version: number; map: GameMap } | null; // walls as this robot knows them, for retreat
  hitUntil: number; // "took damage" sensor is on through this tick
  hitBearing: number;
  damageDealt: number;
  hasShield: boolean;
  hasRepair: boolean;
  shieldUntil: number; // shield is up through this tick
  shieldReadyAt: number; // first tick the shield can be raised again
  repairStart: number; // tick the repair kit was used, -1 if unused
  decision: Decision;
  lastDecisionKey: string;
}

/** Is this spawn in the far half of the map (below the centre, or on the centre row to its right)? */
function farHalf(map: GameMap, p: { x: number; y: number }): boolean {
  const cx = (map.width * TILE) / 2;
  const cy = (map.height * TILE) / 2;
  return p.y > cy || (p.y === cy && p.x > cx);
}

function makeRobot(input: MatchInput, i: 0 | 1, orderIndex: number): Robot {
  const build = input.builds[i];
  const stats: Stats = { ...BASE_STATS, ...build.stats };
  const gun: Gun = { ...BLASTER, ...build.gun };
  const spawn = input.map.spawns[i];
  return {
    x: spawn.x,
    y: spawn.y,
    heading: norm(spawn.heading),
    hp: stats.hull,
    stats,
    gun,
    brain: build.brain,
    perception: INITIAL_PERCEPTION,
    gunState: { phase: 'ready', remaining: 0, heat: 0 },
    known: new Int8Array(input.map.width * input.map.height),
    seen: new Uint8Array(input.map.width * input.map.height),
    blocked: new Uint8Array(input.map.width * input.map.height),
    blockedAt: -1,
    revealed: [],
    knownVersion: 0,
    // Path ties break in an order drawn from the match seed, turned 180 degrees for the far spawn:
    // fair on average, and two robots almost never take exactly mirrored routes.
    order: farHalf(input.map, spawn) ? rotateOrder(NEIGHBOR_ORDERS[orderIndex]) : NEIGHBOR_ORDERS[orderIndex],
    danger: 0,
    pathCache: new Map(),
    enemyPos: null,
    lastKnown: null,
    lastSeenPos: null,
    knownMap: null,
    hitUntil: -1,
    hitBearing: 0,
    damageDealt: 0,
    hasShield: build.modules?.includes('shield') ?? false,
    hasRepair: build.modules?.includes('repair') ?? false,
    shieldUntil: -1,
    shieldReadyAt: 0,
    repairStart: -1,
    decision: { action: 'hold', branch: 'init' },
    lastDecisionKey: '',
  };
}

/** Can `a` see `b` right now? Range, cone, then clear ray (spec 12.5). */
function sees(map: GameMap, a: Robot, b: Robot): boolean {
  const dx = b.x - a.x;
  const dy = b.y - a.y;
  if (dx * dx + dy * dy > a.stats.sensorRange * a.stats.sensorRange) return false;
  if (!inCone(a.heading, Math.floor(a.stats.fov / 2), dx, dy)) return false;
  return losClear(map, a.x, a.y, b.x, b.y);
}

function markKnown(map: GameMap, r: Robot, tx: number, ty: number): void {
  if (tx < 0 || ty < 0 || tx >= map.width || ty >= map.height) return;
  const idx = ty * map.width + tx;
  if (r.known[idx] !== UNKNOWN) return;
  r.known[idx] = isWall(map, tx, ty) ? KNOWN_WALL : map.tiles[idx] === WATER ? KNOWN_WATER : KNOWN_FLOOR;
  r.revealed.push(idx);
  r.knownVersion++;
}

/**
 * A tile whose center is in direct view is "seen". Seeing a floor tile also
 * shows which of its four sides are walls and which are openings, so a dead-end
 * corridor viewed from its mouth does not need to be walked.
 */
function markSeen(map: GameMap, r: Robot, tx: number, ty: number): void {
  if (tx < 0 || ty < 0 || tx >= map.width || ty >= map.height) return;
  const idx = ty * map.width + tx;
  if (r.seen[idx]) return;
  r.seen[idx] = 1;
  markKnown(map, r, tx, ty);
  if (map.tiles[idx] === 0) for (const n of NEIGHBORS) markKnown(map, r, tx + n.x, ty + n.y);
}

/** Mark every tile the robot can currently see. */
function updateKnowledge(map: GameMap, r: Robot): void {
  markSeen(map, r, tileOf(r.x), tileOf(r.y)); // the robot's own tile is always seen

  const range = r.stats.sensorRange;
  const half = Math.floor(r.stats.fov / 2);
  const minX = Math.max(0, tileOf(r.x - range));
  const maxX = Math.min(map.width - 1, tileOf(r.x + range));
  const minY = Math.max(0, tileOf(r.y - range));
  const maxY = Math.min(map.height - 1, tileOf(r.y + range));
  // Line of sight depends only on position, so tiles found hidden stay hidden until the robot
  // moves: remember them rather than retracing the same rays every tick (a sweeping robot).
  if (r.blockedAt !== r.x * 65536 + r.y) {
    r.blocked.fill(0);
    r.blockedAt = r.x * 65536 + r.y;
  }
  for (let y = minY; y <= maxY; y++) {
    for (let x = minX; x <= maxX; x++) {
      const i = y * map.width + x;
      if (r.seen[i] || r.blocked[i]) continue;
      const dx = centerOf(x) - r.x;
      const dy = centerOf(y) - r.y;
      if (dx * dx + dy * dy > range * range) continue;
      if (!inCone(r.heading, half, dx, dy)) continue;
      if (losClear(map, r.x, r.y, centerOf(x), centerOf(y), true)) markSeen(map, r, x, y);
      else r.blocked[i] = 1;
    }
  }
}

/** Path search, cached until the robot changes tile or learns something new. */
function findPath(map: GameMap, r: Robot, here: TilePos, goal: TilePos | null): TilePos[] | null {
  return goal
    ? findPathTo(map, r, here, `${goal.x},${goal.y}`, (x, y) => x === goal.x && y === goal.y)
    : findPathTo(map, r, here, 'frontier', (x, y) => isFrontier(map, r.known, x, y));
}

function findPathTo(
  map: GameMap,
  r: Robot,
  here: TilePos,
  goalKey: string,
  isGoal: (x: number, y: number) => boolean,
): TilePos[] | null {
  const key = `${here.x},${here.y}|${r.knownVersion}`;
  const hit = r.pathCache.get(goalKey);
  if (hit && hit.key === key) return hit.path;
  const path = bfsPath(r.known, map.width, map.height, here, isGoal, r.order);
  if (r.pathCache.size > 32) r.pathCache.clear(); // goals keyed by enemy tiles can pile up
  r.pathCache.set(goalKey, { key, path });
  return path;
}

/** The map as this robot knows it: known walls are walls, everything else counts as open. */
function knownMapOf(map: GameMap, r: Robot): GameMap {
  if (r.knownMap && r.knownMap.version === r.knownVersion) return r.knownMap.map;
  const tiles = Array.from(r.known, (k) => (k === KNOWN_WALL ? 1 : k === KNOWN_WATER ? WATER : 0));
  const m: GameMap = { width: map.width, height: map.height, tiles, spawns: map.spawns };
  r.knownMap = { version: r.knownVersion, map: m };
  return m;
}

function isFrontier(map: GameMap, known: Int8Array, x: number, y: number): boolean {
  for (const n of NEIGHBORS) {
    const nx = x + n.x;
    const ny = y + n.y;
    if (nx < 0 || ny < 0 || nx >= map.width || ny >= map.height) continue;
    if (known[ny * map.width + nx] === UNKNOWN) return true;
  }
  return false;
}

/** Proposed pose after one tick of an action. Does not mutate the robot. */
function planMove(map: GameMap, r: Robot, action: Action): { x: number; y: number; heading: number } {
  const stay = { x: r.x, y: r.y, heading: r.heading };
  const here: TilePos = { x: tileOf(r.x), y: tileOf(r.y) };

  switch (action) {
    case 'hold':
    case 'shield':
    case 'repair':
      return stay;
    case 'sweep':
      return { ...stay, heading: norm(r.heading + r.stats.turnSpeed) };
    case 'turnToHit':
      return { ...stay, heading: turnToward(r.heading, r.hitBearing, r.stats.turnSpeed) };
    case 'watch': {
      // Hold position facing where the enemy is or was last seen (else where the last hit came
      // from), so a robot waiting in cover is already aimed when the enemy comes around the corner.
      const at = r.enemyPos ?? r.lastSeenPos;
      if (at) return { ...stay, heading: turnToward(r.heading, bearing(at.x - r.x, at.y - r.y), r.stats.turnSpeed) };
      if (r.hitUntil >= 0) return { ...stay, heading: turnToward(r.heading, r.hitBearing, r.stats.turnSpeed) };
      return stay;
    }
    case 'fire': {
      if (!r.enemyPos) return stay;
      // Out of gun range (sight reaches further than most guns): close in first.
      const ex = r.enemyPos.x - r.x;
      const ey = r.enemyPos.y - r.y;
      if (ex * ex + ey * ey > r.gun.range * r.gun.range) return planMove(map, r, 'charge');
      return { ...stay, heading: turnToward(r.heading, bearing(ex, ey), r.stats.turnSpeed) };
    }
    case 'charge': {
      // Close in on the enemy: its current tile while Aware, else where it was last seen.
      const target = r.enemyPos ?? r.lastSeenPos;
      if (!target) return planMove(map, r, 'explore');
      const goal = { x: tileOf(target.x), y: tileOf(target.y) };
      const path = findPath(map, r, here, goal);
      if (path) return drive(r, here, path.length > 0 ? path : [goal]);
      return stay;
    }
    case 'retreat': {
      // Get out of the enemy's line of sight: the nearest known floor tile hidden from it.
      const threat = r.enemyPos ?? r.lastSeenPos;
      if (!threat) return stay;
      const km = knownMapOf(map, r);
      if (!losClear(km, r.x, r.y, threat.x, threat.y)) return stay; // already hidden
      const hidden = (x: number, y: number) => !losClear(km, centerOf(x), centerOf(y), threat.x, threat.y);
      // Prefer cover that is not burning (or about to); any cover if there is none.
      const path =
        (r.danger && findPathTo(map, r, here, `hide:${tileOf(threat.x)},${tileOf(threat.y)}:${r.danger}`, (x, y) => ringOf(map, x, y) > r.danger && hidden(x, y))) ||
        findPathTo(map, r, here, `hide:${tileOf(threat.x)},${tileOf(threat.y)}`, hidden);
      if (path) return drive(r, here, path, true);
      return stay;
    }
    case 'chase': {
      const goal = r.lastKnown;
      if (goal) {
        const path = findPath(map, r, here, goal);
        if (path) return drive(r, here, path);
      }
      return planMove(map, r, 'explore');
    }
    case 'explore': {
      // Explore never heads for ground that is burning, or about to (the shrinking maze).
      const safe = (x: number, y: number) => ringOf(map, x, y) > r.danger;
      const path = r.danger
        ? findPathTo(map, r, here, `frontier:${r.danger}`, (x, y) => safe(x, y) && isFrontier(map, r.known, x, y))
        : findPath(map, r, here, null);
      if (path) return drive(r, here, path);
      // Everything is known, but tiles known only from a neighbor's sides may never have been
      // looked at, and an enemy can sit there unseen. Go and look.
      // The cached route stays good while its target is still unseen, so the search reruns only
      // when the robot reaches a new tile or the target gets seen on the way.
      const cached = r.pathCache.get(`unseen:${r.danger}`);
      const last = cached?.path?.[cached.path.length - 1];
      if (last && r.seen[last.y * map.width + last.x]) r.pathCache.delete(`unseen:${r.danger}`);
      const unseen = findPathTo(map, r, here, `unseen:${r.danger}`, (x, y) => {
        const i = y * map.width + x;
        return r.known[i] === KNOWN_FLOOR && !r.seen[i] && safe(x, y);
      });
      if (unseen) return drive(r, here, unseen);
      // Nothing left to see: go to the centre of the maze (always floor, always the last place to
      // burn), where an enemy that has also finished exploring will come too. Sweep once there.
      const cx = Math.floor(map.width / 2);
      const cy = Math.floor(map.height / 2);
      if (here.x !== cx || here.y !== cy) {
        const toCentre = findPath(map, r, here, { x: cx, y: cy });
        if (toCentre) return drive(r, here, toCentre);
      }
      return planMove(map, r, 'sweep'); // every reachable tile has been seen
    }
  }
}

/** Tank-style driving along a tile path: face the direction of travel, then advance. */
/**
 * Tank-style driving along a tile path: face the direction of travel, then advance. With `reverse`
 * (Retreat only) the robot may instead back along the path at half speed, keeping its front, and
 * its gun, toward where it came from: it picks whichever of the two takes less turning.
 */
function drive(r: Robot, here: TilePos, path: TilePos[], reverse = false): { x: number; y: number; heading: number } {
  const cx = centerOf(here.x);
  const cy = centerOf(here.y);
  const offX = r.x - cx;
  const offY = r.y - cy;
  const centered = offX === 0 && offY === 0;

  // Default target: the center of the current tile.
  let px = cx;
  let py = cy;
  if (path.length > 0) {
    const next = path[0];
    const dirX = next.x - here.x;
    const dirY = next.y - here.y;
    // Head for the next tile if centered, or if already off-center toward it.
    const towardNext =
      (dirX !== 0 && offY === 0 && Math.sign(offX) === dirX) ||
      (dirY !== 0 && offX === 0 && Math.sign(offY) === dirY);
    if (centered || towardNext) {
      px = centerOf(next.x);
      py = centerOf(next.y);
    }
  }

  if (px === r.x && py === r.y) return { x: r.x, y: r.y, heading: r.heading };
  const travel = px > r.x ? 0 : px < r.x ? 180 : py > r.y ? 90 : 270;
  const back = (travel + 180) % 360;
  const backing = reverse && Math.abs(angleDiff(r.heading, back)) < Math.abs(angleDiff(r.heading, travel));
  const want = backing ? back : travel;
  if (r.heading !== want) {
    return { x: r.x, y: r.y, heading: turnToward(r.heading, want, r.stats.turnSpeed) };
  }
  const dist = Math.abs(px - r.x) + Math.abs(py - r.y);
  const speed = backing ? Math.max(1, Math.floor(r.stats.moveSpeed / 2)) : r.stats.moveSpeed;
  const step = Math.min(speed, dist);
  return {
    x: r.x + Math.sign(px - r.x) * step,
    y: r.y + Math.sign(py - r.y) * step,
    heading: r.heading,
  };
}

export function runMatch(input: MatchInput): MatchOutput {
  if (input.simVersion !== SIM_VERSION) {
    throw new Error(`Match needs sim ${input.simVersion}, this is ${SIM_VERSION}`);
  }
  const map = input.map;
  const tickLimit = input.tickLimit ?? DEFAULT_TICK_LIMIT;
  // A separate stream for tie-break orders, so gun accuracy rolls stay independent of it.
  const orderRng = new Rng((input.seed ^ 0x5bd1e995) >>> 0);
  const robots: [Robot, Robot] = [makeRobot(input, 0, orderRng.below(24)), makeRobot(input, 1, orderRng.below(24))];
  const rng = new Rng(input.seed); // used only by guns below 100% accuracy

  const frames: Frame[] = [];
  const events: MatchEvent[] = [];
  const hasher = new Hasher();
  const emit = (tick: number, robot: number, type: MatchEvent['type'], data?: Record<string, unknown>) => {
    events.push(data ? { tick, robot, type, data } : { tick, robot, type });
  };

  let winner: Winner = 'draw';
  let reason: MatchOutput['reason'] = 'timeout-draw';
  let endTick = tickLimit;
  let over = false;

  for (let tick = 0; tick < tickLimit && !over; tick++) {
    // Phase 1: Sense. Positions do not change here, so both robots read the same snapshot.
    for (let i = 0; i < 2; i++) {
      const me = robots[i];
      const enemy = robots[1 - i];
      const visible = sees(map, me, enemy);
      const wasAware = me.perception.state === 'aware';
      const { next, events: pe } = updatePerception(me.perception, visible, tick, me.stats.reaction);
      me.perception = next;
      for (const e of pe) {
        if (e === 'sighted') emit(tick, i, 'sighted', { countdown: next.state === 'aware' ? 0 : next.countdown });
        else if (e === 'aware') emit(tick, i, 'aware');
        else {
          if (wasAware && me.enemyPos) {
            me.lastKnown = { x: tileOf(me.enemyPos.x), y: tileOf(me.enemyPos.y) };
          }
          emit(tick, i, 'lost', me.lastKnown ? { lastKnown: { ...me.lastKnown } } : undefined);
        }
      }
      if (me.perception.state === 'aware') {
        me.enemyPos = { x: enemy.x, y: enemy.y };
        me.lastSeenPos = { x: enemy.x, y: enemy.y };
        me.lastKnown = null;
        markKnown(map, me, tileOf(enemy.x), tileOf(enemy.y));
      } else {
        me.enemyPos = null;
      }
      updateKnowledge(map, me);
      if (me.lastKnown && me.lastKnown.x === tileOf(me.x) && me.lastKnown.y === tileOf(me.y)) {
        me.lastKnown = null; // arrived, nothing here
      }
    }

    // Phase 2: Decide.
    for (let i = 0; i < 2; i++) {
      const me = robots[i];
      const enemy = robots[1 - i];
      const aware = me.perception.state === 'aware';
      const ex = enemy.x - me.x;
      const ey = enemy.y - me.y;
      me.decision = me.brain({
        tick,
        aware: me.perception.state === 'aware',
        tookDamage: tick <= me.hitUntil,
        hasLastKnown: me.lastKnown !== null,
        // Ready = can fire within half a second: not overheated, and not in the long part of a cooldown.
        gunReady: me.gunState.phase === 'ready' || me.gunState.phase === 'windup' || (me.gunState.phase === 'cooldown' && me.gunState.remaining <= GUN_READY_SOON),
        hp: me.hp,
        maxHp: me.stats.hull,
        heading: me.heading,
        enemyDistSq: aware ? ex * ex + ey * ey : -1,
        enemyHp: aware ? enemy.hp : -1,
        enemyMaxHp: aware ? enemy.stats.hull : -1,
        ticksSinceLost: !aware && me.perception.lostTick !== null ? tick - me.perception.lostTick : -1,
        shieldReady: me.hasShield && tick >= me.shieldReadyAt,
        shieldUp: tick <= me.shieldUntil,
        repairReady: me.hasRepair && me.repairStart < 0,
        exposed: (() => {
          const at = me.enemyPos ?? me.lastSeenPos;
          return at !== null && losClear(knownMapOf(map, me), me.x, me.y, at.x, at.y);
        })(),
      });
      const key = `${me.decision.action}/${me.decision.branch}`;
      if (key !== me.lastDecisionKey) {
        me.lastDecisionKey = key;
        emit(tick, i, 'action', { action: me.decision.action, branch: me.decision.branch });
      }
    }

    // Phase 3: Move. Both plans come from the same snapshot, then apply together.
    // Explore steers clear of rings that burn now or within 5 seconds.
    const danger = input.shrink === false ? 0 : hazardRing(tick + Math.floor(hazardPlan(map).step / 2), map);
    for (const r of robots) r.danger = danger;
    const plans = [planMove(map, robots[0], robots[0].decision.action), planMove(map, robots[1], robots[1].decision.action)];
    const sepX = plans[0].x - plans[1].x;
    const sepY = plans[0].y - plans[1].y;
    const minSep = ROBOT_RADIUS * 2;
    const blocked = sepX * sepX + sepY * sepY < minSep * minSep;
    for (let i = 0; i < 2; i++) {
      const me = robots[i];
      me.heading = plans[i].heading;
      if (!blocked) {
        me.x = plans[i].x;
        me.y = plans[i].y;
      }
    }

    // Phase 4a: Equipment. Both robots' modules activate before any shot resolves.
    for (let i = 0; i < 2; i++) {
      const me = robots[i];
      const a = me.decision.action;
      if (a === 'shield' && me.hasShield && tick >= me.shieldReadyAt) {
        me.shieldUntil = tick + SHIELD_TICKS - 1;
        me.shieldReadyAt = tick + SHIELD_TICKS + SHIELD_COOLDOWN;
        emit(tick, i, 'shield');
      } else if (a === 'repair' && me.hasRepair && me.repairStart < 0) {
        me.repairStart = tick;
        emit(tick, i, 'repair');
      }
    }

    // Phase 4b: Shoot. Resolve all shots against post-move positions, then apply damage at once.
    const hits: { from: number; to: number; amount: number }[] = [];
    for (let i = 0; i < 2; i++) {
      const me = robots[i];
      const enemy = robots[1 - i];
      const g = me.gunState;
      const gun = me.gun;
      const dx = enemy.x - me.x;
      const dy = enemy.y - me.y;
      const aimed = () => Math.abs(angleDiff(me.heading, bearing(dx, dy))) <= gun.aimTolerance;

      if (gun.maxHeat > 0 && g.heat > 0) {
        g.heat = Math.max(0, g.heat - gun.cooling);
        if (g.phase === 'overheated' && g.heat === 0) g.phase = 'ready';
      }

      if (g.phase === 'windup') {
        if (me.decision.action !== 'fire') {
          g.phase = 'ready';
          g.remaining = 0;
          emit(tick, i, 'cancel');
        } else if (--g.remaining <= 0) {
          const distSq = dx * dx + dy * dy;
          const valid = distSq <= gun.range * gun.range && aimed() && losClear(map, me.x, me.y, enemy.x, enemy.y);
          // A raised shield blocks the whole shot when it arrives from the front.
          const blocked =
            valid && tick <= enemy.shieldUntil && Math.abs(angleDiff(enemy.heading, bearing(-dx, -dy))) <= SHIELD_HALF_ARC;
          let landed = 0;
          if (valid && !blocked) {
            const beyond = Math.max(0, isqrt(distSq) - TILE);
            const chance = gun.accuracy - Math.floor((gun.falloff * beyond) / TILE);
            for (let p = 0; p < gun.pellets; p++) {
              if (chance >= 100 || (chance > 0 && rng.below(100) < chance)) landed++;
            }
          }
          const data: Record<string, unknown> = { hit: landed > 0, target: { x: enemy.x, y: enemy.y } };
          if (gun.pellets > 1) data.pellets = landed;
          emit(tick, i, 'shot', data);
          if (blocked) emit(tick, 1 - i, 'blocked');
          if (landed > 0) hits.push({ from: i, to: 1 - i, amount: landed * armored(gun.damage, Math.max(0, enemy.stats.armor - (gun.pierce ?? 0))) });
          g.phase = 'cooldown';
          g.remaining = gun.cooldown;
          if (gun.maxHeat > 0) {
            g.heat += gun.heatPerShot;
            if (g.heat >= gun.maxHeat) {
              g.phase = 'overheated';
              emit(tick, i, 'overheat');
            }
          }
          if (g.phase === 'cooldown' && g.remaining <= 0) g.phase = 'ready';
        }
      } else if (g.phase === 'cooldown') {
        if (--g.remaining <= 0) g.phase = 'ready';
      }

      // A raised shield covers the gun too: no new shots until it drops.
      const shielded = tick <= me.shieldUntil;
      const inRange = dx * dx + dy * dy <= gun.range * gun.range;
      if (g.phase === 'ready' && !shielded && inRange && me.decision.action === 'fire' && me.perception.state === 'aware' && aimed()) {
        // A cooldown that ended this tick may fire this tick; a shot resolved this tick is in cooldown.
        g.phase = 'windup';
        g.remaining = me.gun.windup;
        emit(tick, i, 'windup');
      }
    }
    for (const h of hits) {
      const target = robots[h.to];
      const shooter = robots[h.from];
      target.hp = Math.max(0, target.hp - h.amount);
      shooter.damageDealt += h.amount;
      target.hitUntil = tick + HIT_MEMORY_TICKS;
      target.hitBearing = bearing(shooter.x - target.x, shooter.y - target.y);
      emit(tick, h.to, 'damage', { amount: h.amount, hp: target.hp });
    }

    // Phase 4c: The shrinking maze (spec 3). Burning ground costs HP; armor and shields do not help.
    const ring = input.shrink === false ? 0 : hazardRing(tick, map);
    if (ring > 0 && tick === HAZARD_START + (ring - 1) * hazardPlan(map).step) emit(tick, -1, 'hazard', { ring });
    if (ring > 0 && tick % HAZARD_EVERY === 0) {
      for (const r of robots) {
        if (r.hp > 0 && ringOf(map, tileOf(r.x), tileOf(r.y)) <= ring) r.hp = Math.max(0, r.hp - 1);
      }
    }

    // Phase 4d: Repair. The kit heals a fixed total, spread evenly over its duration.
    for (const r of robots) {
      if (r.repairStart < 0 || r.hp <= 0) continue;
      const k = tick - r.repairStart;
      if (k < 1 || k > REPAIR_TICKS) continue;
      const total = Math.floor((r.stats.hull * REPAIR_PERCENT) / 100);
      const heal = Math.floor((total * k) / REPAIR_TICKS) - Math.floor((total * (k - 1)) / REPAIR_TICKS);
      r.hp = Math.min(r.stats.hull, r.hp + heal);
    }

    // Frame and hash for this tick.
    const frameRobot = (r: Robot) => {
      const f = {
        x: r.x,
        y: r.y,
        heading: r.heading,
        hp: r.hp,
        perception: r.perception.state,
        revealed: r.revealed,
        shield: tick <= r.shieldUntil,
        heat: r.gun.maxHeat > 0 ? Math.floor((r.gunState.heat * 100) / r.gun.maxHeat) : 0,
      };
      r.revealed = [];
      return f;
    };
    frames.push({ tick, robots: [frameRobot(robots[0]), frameRobot(robots[1])] });
    hasher.add(tick);
    for (const r of robots) {
      hasher.add(r.x);
      hasher.add(r.y);
      hasher.add(r.heading);
      hasher.add(r.hp);
      // Gun heat and module state only exist for some loadouts; hashing them only when present
      // keeps every M1 and M2 match hash unchanged.
      if (r.gun.maxHeat > 0) hasher.add(r.gunState.heat);
      if (r.hasShield) hasher.add(r.shieldUntil);
    }

    // Phase 5: End check.
    const dead0 = robots[0].hp <= 0;
    const dead1 = robots[1].hp <= 0;
    if (dead0) emit(tick, 0, 'destroyed');
    if (dead1) emit(tick, 1, 'destroyed');
    if (dead0 || dead1) {
      over = true;
      endTick = tick;
      if (dead0 && dead1) {
        winner = 'draw';
        reason = 'both-destroyed';
      } else {
        winner = dead0 ? 1 : 0;
        reason = 'destroyed';
      }
    }
  }

  if (!over) {
    // Timeout: higher HP %, then more damage dealt, then draw.
    const [a, b] = robots;
    const pa = a.hp * b.stats.hull;
    const pb = b.hp * a.stats.hull;
    if (pa !== pb) {
      winner = pa > pb ? 0 : 1;
      reason = 'timeout-hp';
    } else if (a.damageDealt !== b.damageDealt) {
      winner = a.damageDealt > b.damageDealt ? 0 : 1;
      reason = 'timeout-damage';
    } else {
      winner = 'draw';
      reason = 'timeout-draw';
    }
  }
  emit(endTick, -1, 'end', { winner, reason });

  const final = (r: Robot) => ({
    x: r.x,
    y: r.y,
    heading: r.heading,
    hp: r.hp,
    damageDealt: r.damageDealt,
    known: Array.from(r.known),
  });
  return {
    simVersion: SIM_VERSION,
    winner,
    reason,
    endTick,
    frames,
    events,
    stateHash: hasher.hex(),
    finalState: { robots: [final(robots[0]), final(robots[1])] },
  };
}
