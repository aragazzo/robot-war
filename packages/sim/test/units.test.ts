// Unit tests for the building blocks.
import { describe, expect, it } from 'vitest';
import { M1_MAP, SIM_VERSION, angleDiff, bearing, camper, duelist, hunter, inCone, losClear, parseMap, runMatch, spawnAt, turnToward } from '../src/index';

describe('trig', () => {
  it('bearing returns exact compass directions', () => {
    expect(bearing(3000, 0)).toBe(0);
    expect(bearing(0, 3000)).toBe(90); // y points down, so south is 90
    expect(bearing(-3000, 0)).toBe(180);
    expect(bearing(0, -3000)).toBe(270);
    expect(bearing(1000, 1000)).toBe(45);
  });

  it('angleDiff is the signed shortest turn', () => {
    expect(angleDiff(350, 10)).toBe(20);
    expect(angleDiff(10, 350)).toBe(-20);
    expect(angleDiff(0, 180)).toBe(-180);
  });

  it('turnToward takes the shorter way and never overshoots', () => {
    expect(turnToward(350, 10, 9)).toBe(359);
    expect(turnToward(5, 0, 9)).toBe(0);
    expect(turnToward(0, 270, 9)).toBe(351);
  });

  it('inCone respects the half angle', () => {
    expect(inCone(0, 45, 1000, 0)).toBe(true);
    expect(inCone(0, 45, 1000, 900)).toBe(true);
    expect(inCone(0, 45, 1000, 1100)).toBe(false);
    expect(inCone(0, 45, -1000, 0)).toBe(false);
  });
});

describe('line of sight', () => {
  const map = parseMap(['#####', '#...#', '#.#.#', '#...#', '#####'], [spawnAt(1, 1, 0), spawnAt(3, 3, 180)]);
  const c = (t: number) => t * 1000 + 500;

  it('is clear along an open corridor and blocked by a wall tile', () => {
    expect(losClear(map, c(1), c(1), c(3), c(1))).toBe(true);
    expect(losClear(map, c(1), c(2), c(3), c(2))).toBe(false);
  });

  it('is blocked on a diagonal that passes through a wall', () => {
    expect(losClear(map, c(1), c(1), c(3), c(3))).toBe(false);
  });

  it('a ray through a tile corner is blocked if either touching tile is a wall', () => {
    const open = parseMap(['####', '#..#', '#..#', '####'], [spawnAt(1, 1, 0), spawnAt(2, 2, 0)]);
    expect(losClear(open, c(1), c(1), c(2), c(2))).toBe(true);
    const pinched = parseMap(['####', '#.##', '#..#', '####'], [spawnAt(1, 1, 0), spawnAt(2, 2, 0)]);
    expect(losClear(pinched, c(1), c(1), c(2), c(2))).toBe(false);
  });

  it('gives the same answer in both directions between floor tiles', () => {
    const floor: [number, number][] = [];
    for (let y = 0; y < M1_MAP.height; y++)
      for (let x = 0; x < M1_MAP.width; x++) if (M1_MAP.tiles[y * M1_MAP.width + x] === 0) floor.push([x, y]);
    let clear = 0;
    for (const [ax, ay] of floor)
      for (const [bx, by] of floor) {
        const ab = losClear(M1_MAP, c(ax), c(ay), c(bx), c(by));
        if (ab !== losClear(M1_MAP, c(bx), c(by), c(ax), c(ay))) throw new Error(`asymmetric: ${ax},${ay} -> ${bx},${by}`);
        if (ab) clear++;
      }
    expect(clear).toBeGreaterThan(floor.length);
  });

  it('can see a wall tile when asked to ignore the target', () => {
    expect(losClear(map, c(1), c(2), c(2), c(2), true)).toBe(true);
  });
});

describe('M1 map', () => {
  it('is 21 x 21 and rotationally symmetric', () => {
    expect(M1_MAP.width).toBe(21);
    expect(M1_MAP.height).toBe(21);
    const n = M1_MAP.tiles.length;
    for (let i = 0; i < n; i++) expect(M1_MAP.tiles[i]).toBe(M1_MAP.tiles[n - 1 - i]);
  });

  it('has every floor tile reachable from the first spawn', () => {
    const w = M1_MAP.width;
    const seen = new Set<number>([w + 1]);
    const queue = [w + 1];
    while (queue.length) {
      const idx = queue.pop()!;
      for (const d of [-w, 1, w, -1]) {
        const nIdx = idx + d;
        if (M1_MAP.tiles[nIdx] === 0 && !seen.has(nIdx)) {
          seen.add(nIdx);
          queue.push(nIdx);
        }
      }
    }
    expect(seen.size).toBe(M1_MAP.tiles.filter((t) => t === 0).length);
    expect(seen.has(19 * w + 19)).toBe(true);
  });
});

describe('viewer frame data', () => {
  it('frames carry each robot\'s perception state', () => {
    const map = parseMap(['#######', '#.....#', '#######'], [spawnAt(1, 1, 0), spawnAt(4, 1, 180)]);
    const out = runMatch({
      simVersion: SIM_VERSION,
      seed: 1,
      map,
      builds: [
        { name: 'A', brain: duelist },
        { name: 'B', brain: duelist, stats: { reaction: 6 } },
      ],
    });
    expect(out.frames[0].robots.map((r) => r.perception)).toEqual(['reacting', 'reacting']);
    expect(out.frames[6].robots.map((r) => r.perception)).toEqual(['reacting', 'aware']);
    expect(out.frames[12].robots.map((r) => r.perception)).toEqual(['aware', 'aware']);
  });

  it('revealed tiles across all frames add up to what each robot knows at the end', () => {
    const out = runMatch({
      simVersion: SIM_VERSION,
      seed: 1,
      map: M1_MAP,
      builds: [
        { name: 'Hunter', brain: hunter },
        { name: 'Camper', brain: camper },
      ],
    });
    for (let r = 0; r < 2; r++) {
      const revealed = new Set<number>();
      for (const f of out.frames) for (const idx of f.robots[r].revealed) {
        expect(revealed.has(idx)).toBe(false); // each tile is revealed once
        revealed.add(idx);
      }
      const known = out.finalState.robots[r].known.flatMap((k, idx) => (k !== 0 ? [idx] : []));
      expect([...revealed].sort((a, b) => a - b)).toEqual(known);
    }
  });
});
