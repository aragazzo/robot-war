// The match simulation (spec section 12). One deterministic function: runMatch.
import {
  BASE_STATS,
  BLASTER,
  DEFAULT_TICK_LIMIT,
  HIT_MEMORY_TICKS,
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
  NEIGHBORS,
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
  phase: 'ready' | 'windup' | 'cooldown';
  remaining: number;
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
  revealed: number[]; // tile indices learned this tick
  knownVersion: number; // bumps whenever `known` changes (invalidates cached paths)
  pathCache: { key: string; path: TilePos[] | null } | null;
  enemyPos: { x: number; y: number } | null; // where the enemy is, while Aware
  lastKnown: TilePos | null; // unvisited last known enemy tile
  lastSeenPos: { x: number; y: number } | null; // where the enemy was last seen (kept after arriving)
  knownMap: { version: number; map: GameMap } | null; // walls as this robot knows them, for retreat
  hitUntil: number; // "took damage" sensor is on through this tick
  hitBearing: number;
  damageDealt: number;
  decision: Decision;
  lastDecisionKey: string;
}

function makeRobot(input: MatchInput, i: 0 | 1): Robot {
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
    gunState: { phase: 'ready', remaining: 0 },
    known: new Int8Array(input.map.width * input.map.height),
    seen: new Uint8Array(input.map.width * input.map.height),
    revealed: [],
    knownVersion: 0,
    pathCache: null,
    enemyPos: null,
    lastKnown: null,
    lastSeenPos: null,
    knownMap: null,
    hitUntil: -1,
    hitBearing: 0,
    damageDealt: 0,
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
  r.known[idx] = isWall(map, tx, ty) ? KNOWN_WALL : KNOWN_FLOOR;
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
  if (!isWall(map, tx, ty)) for (const n of NEIGHBORS) markKnown(map, r, tx + n.x, ty + n.y);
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
  for (let y = minY; y <= maxY; y++) {
    for (let x = minX; x <= maxX; x++) {
      if (r.seen[y * map.width + x]) continue;
      const dx = centerOf(x) - r.x;
      const dy = centerOf(y) - r.y;
      if (dx * dx + dy * dy > range * range) continue;
      if (!inCone(r.heading, half, dx, dy)) continue;
      if (losClear(map, r.x, r.y, centerOf(x), centerOf(y), true)) markSeen(map, r, x, y);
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
  const key = `${here.x},${here.y}|${r.knownVersion}|${goalKey}`;
  if (r.pathCache && r.pathCache.key === key) return r.pathCache.path;
  const path = bfsPath(r.known, map.width, map.height, here, isGoal);
  r.pathCache = { key, path };
  return path;
}

/** The map as this robot knows it: known walls are walls, everything else counts as open. */
function knownMapOf(map: GameMap, r: Robot): GameMap {
  if (r.knownMap && r.knownMap.version === r.knownVersion) return r.knownMap.map;
  const tiles = Array.from(r.known, (k) => (k === KNOWN_WALL ? 1 : 0));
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
      return stay;
    case 'sweep':
      return { ...stay, heading: norm(r.heading + r.stats.turnSpeed) };
    case 'turnToHit':
      return { ...stay, heading: turnToward(r.heading, r.hitBearing, r.stats.turnSpeed) };
    case 'fire': {
      if (!r.enemyPos) return stay;
      const b = bearing(r.enemyPos.x - r.x, r.enemyPos.y - r.y);
      return { ...stay, heading: turnToward(r.heading, b, r.stats.turnSpeed) };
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
      const path = findPathTo(map, r, here, `hide:${tileOf(threat.x)},${tileOf(threat.y)}`, (x, y) =>
        !losClear(km, centerOf(x), centerOf(y), threat.x, threat.y),
      );
      if (path) return drive(r, here, path);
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
      const path = findPath(map, r, here, null);
      if (path) return drive(r, here, path);
      return planMove(map, r, 'sweep'); // whole reachable map is known
    }
  }
}

/** Tank-style driving along a tile path: face the direction of travel, then advance. */
function drive(r: Robot, here: TilePos, path: TilePos[]): { x: number; y: number; heading: number } {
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
  const want = px > r.x ? 0 : px < r.x ? 180 : py > r.y ? 90 : 270;
  if (r.heading !== want) {
    return { x: r.x, y: r.y, heading: turnToward(r.heading, want, r.stats.turnSpeed) };
  }
  const dist = Math.abs(px - r.x) + Math.abs(py - r.y);
  const step = Math.min(r.stats.moveSpeed, dist);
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
  const robots: [Robot, Robot] = [makeRobot(input, 0), makeRobot(input, 1)];
  const rng = new Rng(input.seed); // reserved: M1 has no random effects
  void rng;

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
        gunReady: me.gunState.phase !== 'cooldown', // ready or winding up: the shot is still coming
        hp: me.hp,
        maxHp: me.stats.hull,
        heading: me.heading,
        enemyDistSq: aware ? ex * ex + ey * ey : -1,
        enemyHp: aware ? enemy.hp : -1,
        enemyMaxHp: aware ? enemy.stats.hull : -1,
        ticksSinceLost: !aware && me.perception.lostTick !== null ? tick - me.perception.lostTick : -1,
      });
      const key = `${me.decision.action}/${me.decision.branch}`;
      if (key !== me.lastDecisionKey) {
        me.lastDecisionKey = key;
        emit(tick, i, 'action', { action: me.decision.action, branch: me.decision.branch });
      }
    }

    // Phase 3: Move. Both plans come from the same snapshot, then apply together.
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

    // Phase 4: Shoot. Resolve all shots against post-move positions, then apply damage at once.
    const hits: { from: number; to: number; amount: number }[] = [];
    for (let i = 0; i < 2; i++) {
      const me = robots[i];
      const enemy = robots[1 - i];
      const g = me.gunState;
      const dx = enemy.x - me.x;
      const dy = enemy.y - me.y;
      const aimed = () => Math.abs(angleDiff(me.heading, bearing(dx, dy))) <= me.gun.aimTolerance;

      if (g.phase === 'windup') {
        if (me.decision.action !== 'fire') {
          g.phase = 'ready';
          g.remaining = 0;
          emit(tick, i, 'cancel');
        } else if (--g.remaining <= 0) {
          const hit =
            dx * dx + dy * dy <= me.gun.range * me.gun.range && aimed() && losClear(map, me.x, me.y, enemy.x, enemy.y);
          emit(tick, i, 'shot', { hit, target: { x: enemy.x, y: enemy.y } });
          if (hit) hits.push({ from: i, to: 1 - i, amount: me.gun.damage });
          g.phase = 'cooldown';
          g.remaining = me.gun.cooldown;
          if (g.remaining <= 0) g.phase = 'ready';
        }
      } else if (g.phase === 'cooldown') {
        if (--g.remaining <= 0) g.phase = 'ready';
      }

      if (g.phase === 'ready' && me.decision.action === 'fire' && me.perception.state === 'aware' && aimed()) {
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

    // Frame and hash for this tick.
    const frameRobot = (r: Robot) => {
      const f = { x: r.x, y: r.y, heading: r.heading, hp: r.hp, perception: r.perception.state, revealed: r.revealed };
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
