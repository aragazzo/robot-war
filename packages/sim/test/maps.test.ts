// The map pool (spec 3 and 10, M5): every map is fair, connected and fully explorable.
import { describe, expect, it } from 'vitest';
import { KNOWN_FLOOR, MAP_POOL, SIM_VERSION, camper, hunter, idle, mapForSeed, mapProblems, runMatch } from '../src/index';

describe('map pool', () => {
  it('has five maps with unique keys', () => {
    expect(MAP_POOL).toHaveLength(5);
    expect(new Set(MAP_POOL.map((m) => m.key)).size).toBe(5);
  });

  for (const m of MAP_POOL) {
    describe(m.name, () => {
      it('is walled in, rotationally symmetric, connected, with mirrored spawns', () => {
        expect(mapProblems(m.map)).toEqual([]);
      });

      it('a lone Hunter comes to know every floor tile', () => {
        // The dummy sits inside the outer wall, where it can never be seen or reached.
        const map = { ...m.map, spawns: [m.map.spawns[0], { x: 500, y: 500, heading: 0 }] as typeof m.map.spawns };
        const out = runMatch({
          simVersion: SIM_VERSION,
          seed: 1,
          map,
          builds: [{ name: 'H', brain: hunter }, { name: 'I', brain: idle }],
          tickLimit: 8000,
          shrink: false, // this checks exploring, not burning
        });
        expect(out.winner).toBe('draw');
        const known = out.finalState.robots[0].known;
        const floor = m.map.tiles.map((t, i) => (t === 0 ? i : -1)).filter((i) => i >= 0);
        const missing = floor.filter((i) => known[i] !== KNOWN_FLOOR);
        expect(missing).toEqual([]);
      });

      it('simulates a full match quickly', () => {
        const t0 = performance.now();
        runMatch({ simVersion: SIM_VERSION, seed: 1, map: m.map, builds: [{ name: 'H', brain: hunter }, { name: 'C', brain: camper }] });
        // Under the test runner's TypeScript loader this is about twice as slow as a bundled
        // build, where these matches take 20 to 35 ms (spec target: under 50 ms).
        expect(performance.now() - t0).toBeLessThan(150);
      });
    });
  }

  it('two Hunters with equal stats always come to blows (M5 balance pass 2)', () => {
    for (const m of MAP_POOL) {
      for (const seed of [1, 2, 3]) {
        const out = runMatch({ simVersion: SIM_VERSION, seed, map: m.map, builds: [{ name: 'A', brain: hunter }, { name: 'B', brain: hunter }] });
        expect(out.events.some((e) => e.type === 'damage'), `${m.name} seed ${seed}`).toBe(true);
      }
    }
  });

  it('path tie-breaks are drawn from the seed, so identical builds do not always play out the same', () => {
    const hashes = new Set(
      [1, 2, 3, 4, 5, 6].map(
        (seed) => runMatch({ simVersion: SIM_VERSION, seed, map: MAP_POOL[1].map, builds: [{ name: 'A', brain: hunter }, { name: 'B', brain: hunter }] }).stateHash,
      ),
    );
    expect(hashes.size).toBeGreaterThan(1);
  });

  it('seeds spread matches over every map and both sides', () => {
    const seen = new Set<string>();
    for (let s = 0; s < 40; s++) {
      const { map, swap } = mapForSeed(s);
      seen.add(`${map}:${swap}`);
    }
    expect(seen.size).toBe(10);
  });
});
