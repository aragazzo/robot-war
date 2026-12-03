// Acceptance tests from spec section 12.11.
import { describe, expect, it } from 'vitest';
import {
  BLASTER,
  INITIAL_PERCEPTION,
  KNOWN_FLOOR,
  M1_MAP,
  M1_MAP_ROWS,
  SIM_VERSION,
  camper,
  duelist,
  hunter,
  idle,
  parseMap,
  runMatch,
  spawnAt,
  updatePerception,
  type Brain,
  type Build,
  type GameMap,
  type MatchInput,
} from '../src/index';

function match(map: GameMap, builds: [Build, Build], tickLimit?: number, shrink?: boolean): MatchInput {
  return { simVersion: SIM_VERSION, seed: 1, map, builds, tickLimit, shrink };
}

// The spec 12.7 Blaster that the M1 scenarios are written for (12 damage, 2 shots a second).
// The game's Blaster is slower since the M5 "slower guns" change; these tests keep the spec's numbers.
const M1_BLASTER = { ...BLASTER, damage: 12, windup: 2, cooldown: 8, range: 6000, falloff: 0 };

// Two robots facing each other 3 tiles apart in a corridor.
const DUEL_MAP = parseMap(['#######', '#.....#', '#######'], [spawnAt(1, 1, 0), spawnAt(4, 1, 180)]);

describe('determinism', () => {
  it('gives an identical stateHash for the same input run 1,000 times', () => {
    const input = match(M1_MAP, [
      { name: 'Hunter', brain: hunter },
      { name: 'Hunter 2', brain: hunter, stats: { reaction: 8 } },
    ]);
    const first = runMatch(input);
    for (let i = 0; i < 999; i++) {
      const again = runMatch(input);
      if (again.stateHash !== first.stateHash) throw new Error(`run ${i + 2} diverged`);
    }
    expect(first.stateHash).toMatch(/^[0-9a-f]{8}$/);
    // Full outputs match too, not only the hash.
    expect(runMatch(input)).toEqual(first);
  }, 120_000);
});

describe('worked duel (spec 12.8)', () => {
  const out = runMatch(
    match(DUEL_MAP, [
      { name: 'A', brain: duelist, gun: M1_BLASTER },
      { name: 'B', brain: duelist, stats: { reaction: 6 }, gun: M1_BLASTER },
    ]),
  );
  const ticks = (robot: number, type: string) => out.events.filter((e) => e.robot === robot && e.type === type).map((e) => e.tick);

  it('B wins at tick 88 with 4 HP', () => {
    expect(out.winner).toBe(1);
    expect(out.reason).toBe('destroyed');
    expect(out.endTick).toBe(88);
    expect(out.finalState.robots[1].hp).toBe(4);
    expect(out.finalState.robots[0].hp).toBe(0);
  });

  it('follows the timeline in the spec table', () => {
    expect(ticks(0, 'aware')).toEqual([12]);
    expect(ticks(1, 'aware')).toEqual([6]);
    expect(ticks(0, 'shot')).toEqual([14, 24, 34, 44, 54, 64, 74, 84]);
    expect(ticks(1, 'shot')).toEqual([8, 18, 28, 38, 48, 58, 68, 78, 88]);
  });
});

describe('line of sight', () => {
  it('two robots facing each other through a wall never leave Unaware', () => {
    const map = parseMap(['#######', '#..#..#', '#######'], [spawnAt(1, 1, 0), spawnAt(5, 1, 180)]);
    const out = runMatch(match(map, [{ name: 'A', brain: duelist }, { name: 'B', brain: duelist }], 400));
    expect(out.events.filter((e) => e.type === 'sighted' || e.type === 'aware')).toEqual([]);
    expect(out.winner).toBe('draw');
  });
});

describe('reaction time', () => {
  // A looks at B (who faces away and never acts). A's script turns it away at a chosen moment.
  const map = parseMap(['#######', '#.....#', '#######'], [spawnAt(1, 1, 0), spawnAt(4, 1, 0)]);
  const run = (brain: Brain) =>
    runMatch(match(map, [{ name: 'A', brain, stats: { turnSpeed: 10 } }, { name: 'B', brain: idle }], 40));

  it('without interruption, A becomes aware on tick 12', () => {
    const out = run(idle);
    expect(out.events.filter((e) => e.robot === 0 && e.type === 'aware').map((e) => e.tick)).toEqual([12]);
  });

  it('sight broken one tick before the countdown ends produces no aware event', () => {
    // Sweeping on ticks 6-10 puts the heading at 40 degrees for tick 10 (B still in the
    // 45 degree half-cone) and 50 degrees for tick 11 (B outside it).
    const turnAway: Brain = (s) =>
      s.tick >= 6 && s.tick <= 10 ? { action: 'sweep', branch: 'script' } : { action: 'hold', branch: 'script' };
    const out = run(turnAway);
    const a = out.events.filter((e) => e.robot === 0 && e.type !== 'action');
    expect(a.map((e) => [e.tick, e.type])).toEqual([
      [0, 'sighted'],
      [11, 'lost'],
    ]);
  });

  it('quick re-acquire: halved countdown within 40 ticks of losing sight, full after', () => {
    const lostAt100 = { ...INITIAL_PERCEPTION, lostTick: 100 };
    expect(updatePerception(lostAt100, true, 139, 12).next.countdown).toBe(6);
    expect(updatePerception(lostAt100, true, 140, 12).next.countdown).toBe(6);
    expect(updatePerception(lostAt100, true, 141, 12).next.countdown).toBe(12);
    // Odd reaction times round up.
    expect(updatePerception(lostAt100, true, 120, 7).next.countdown).toBe(4);
    // Losing sight while only Reacting does not earn the bonus.
    const reacting = updatePerception(INITIAL_PERCEPTION, true, 0, 12).next;
    const dropped = updatePerception(reacting, false, 5, 12).next;
    expect(dropped.lostTick).toBeNull();
    expect(updatePerception(dropped, true, 6, 12).next.countdown).toBe(12);
  });
});

describe('match endings', () => {
  it('simultaneous kill is a draw', () => {
    const out = runMatch(match(DUEL_MAP, [{ name: 'A', brain: duelist, gun: M1_BLASTER }, { name: 'B', brain: duelist, gun: M1_BLASTER }]));
    expect(out.winner).toBe('draw');
    expect(out.reason).toBe('both-destroyed');
    expect(out.endTick).toBe(94);
    expect(out.finalState.robots.map((r) => r.hp)).toEqual([0, 0]);
  });

  it('two Campers out of sight end at tick 3,600 as a draw (M1 rules, no shrinking maze)', () => {
    const out = runMatch(match(M1_MAP, [{ name: 'A', brain: camper }, { name: 'B', brain: camper }], undefined, false));
    expect(out.endTick).toBe(3600);
    expect(out.winner).toBe('draw');
    expect(out.reason).toBe('timeout-draw');
    expect(out.frames.length).toBe(3600);
    expect(out.events.some((e) => e.type === 'sighted')).toBe(false);
  });

  it('with the shrinking maze, two Campers in their corners burn out together: still a draw', () => {
    const out = runMatch(match(M1_MAP, [{ name: 'A', brain: camper }, { name: 'B', brain: camper }]));
    expect(out.winner).toBe('draw');
    expect(out.reason).toBe('both-destroyed');
    expect(out.endTick).toBeLessThan(3600);
    expect(out.events.filter((e) => e.type === 'hazard').map((e) => e.tick)[0]).toBe(2400);
    // 2 HP per second from 2:00 on: a 100 HP robot lasts 50 s.
    expect(out.endTick).toBe(2400 + 50 * 20 - 10);
  });

  it('the shrinking maze breaks a stalemate when one robot holds the centre', () => {
    // A sits in the safe core of Switchback (tile 10,9 is floor), B camps in its corner.
    const map = { ...M1_MAP, spawns: [spawnAt(10, 9, 0), M1_MAP.spawns[1]] as typeof M1_MAP.spawns };
    const out = runMatch(match(map, [{ name: 'A', brain: idle, stats: { sensorRange: 1000 } }, { name: 'B', brain: idle, stats: { sensorRange: 1000 } }]));
    expect(out.winner).toBe(0);
  });

  it('timeout tiebreak prefers higher HP %', () => {
    // A lands hits, then the limit arrives before B is destroyed.
    const out = runMatch(match(DUEL_MAP, [{ name: 'A', brain: duelist, gun: M1_BLASTER }, { name: 'B', brain: idle }], 40));
    expect(out.winner).toBe(0);
    expect(out.reason).toBe('timeout-hp');
  });
});

describe('exploration', () => {
  it('a lone Hunter eventually knows every reachable floor tile', () => {
    // Seal the far corner so the dummy enemy can never be found.
    const rows = M1_MAP_ROWS.map((r, y) => (y === 19 ? r.slice(0, 18) + '#' + r.slice(19) : r));
    const map = parseMap(rows, [spawnAt(1, 1, 270), spawnAt(19, 19, 90)]);
    const out = runMatch(match(map, [{ name: 'Hunter', brain: hunter }, { name: 'Dummy', brain: idle }], 20000, false));
    expect(out.winner).toBe('draw');

    const known = out.finalState.robots[0].known;
    const seen = new Set<number>([1 * map.width + 1]);
    const queue = [1 * map.width + 1];
    while (queue.length) {
      const idx = queue.pop()!;
      for (const d of [-map.width, 1, map.width, -1]) {
        const n = idx + d;
        if (map.tiles[n] === 0 && !seen.has(n)) {
          seen.add(n);
          queue.push(n);
        }
      }
    }
    expect(seen.size).toBeGreaterThan(150);
    const missing = [...seen].filter((idx) => known[idx] !== KNOWN_FLOOR);
    expect(missing).toEqual([]);
  });
});

describe('speed', () => {
  it('a full 3,600-tick match simulates in under 50 ms', () => {
    const input = match(M1_MAP, [{ name: 'A', brain: camper }, { name: 'B', brain: camper }]);
    for (let i = 0; i < 5; i++) runMatch(input); // warm up
    const runs = 20;
    const start = performance.now();
    for (let i = 0; i < runs; i++) runMatch(input);
    const avg = (performance.now() - start) / runs;
    expect(avg).toBeLessThan(50);
  });
});
