// Tactics added with the slower guns: Watch, the "in the open" condition, reversing Retreat, and
// "gun ready" meaning "can fire within half a second".
import { describe, expect, it } from 'vitest';
import { BLASTER, SIM_VERSION, TEMPLATES, compileGraph, duelist, idle, parseMap, runMatch, spawnAt, type Brain, type GameMap, type Sensors } from '../src/index';

const run = (map: GameMap, a: Brain, b: Brain, tickLimit: number, aStats = {}) =>
  runMatch({ simVersion: SIM_VERSION, seed: 1, map, builds: [{ name: 'A', brain: a, stats: aStats }, { name: 'B', brain: b }], tickLimit, shrink: false });

const CORRIDOR = parseMap(['#######', '#.....#', '#######'], [spawnAt(1, 1, 0), spawnAt(4, 1, 180)]);
// A corridor with a side pocket at the west end: cover from anything to the east.
const POCKET = parseMap(['#######', '#.....#', '#.#####', '#######'], [spawnAt(3, 1, 0), spawnAt(5, 1, 180)]);

describe('Watch', () => {
  it('turns back to face where the enemy was last seen', () => {
    // Become Aware, turn away (sweep) until sight is lost, then Watch.
    const brain: Brain = (s) =>
      s.tick < 20 ? { action: 'hold', branch: 'a' } : s.tick < 40 ? { action: 'sweep', branch: 'b' } : { action: 'watch', branch: 'c' };
    const out = run(CORRIDOR, brain, idle, 120);
    expect(out.frames[39].robots[0].heading).not.toBe(0);
    expect(out.frames[119].robots[0].heading).toBe(0); // B is due east
  });
});

describe('"in the open"', () => {
  it('is true with a clear line to where the enemy was seen, false once behind a wall', () => {
    const seen: boolean[] = [];
    const brain: Brain = (s: Sensors) => {
      seen[s.tick] = s.exposed;
      if (s.tick < 20) return { action: 'hold', branch: 'look' };
      return { action: 'retreat', branch: 'hide' };
    };
    const out = run(POCKET, brain, idle, 200, { fov: 360 }); // all-round view, so it knows the pocket
    expect(seen[0]).toBe(false); // has not seen the enemy yet
    expect(seen[19]).toBe(true);
    expect(seen[199]).toBe(false); // retreated into the pocket
    expect(out.finalState.robots[0].y).toBeGreaterThan(1500);
  });
});

describe('Retreat', () => {
  it('backs away at half speed, keeping its front toward the enemy', () => {
    const brain: Brain = (s) => (s.tick < 20 ? { action: 'hold', branch: 'look' } : { action: 'retreat', branch: 'hide' });
    const out = run(POCKET, brain, idle, 200, { fov: 360 }); // all-round view, so it knows the pocket
    const backing = out.frames.filter((f, t) => t > 0 && f.robots[0].heading === 0 && f.robots[0].x < out.frames[t - 1].robots[0].x);
    expect(backing.length).toBeGreaterThan(5);
    // Half of the 100 units per tick a robot drives forward.
    const t = out.frames.indexOf(backing[0]);
    expect(out.frames[t - 1].robots[0].x - backing[0].robots[0].x).toBe(50);
  });
});

describe('gun ready', () => {
  it('turns on half a second before the Blaster can fire again', () => {
    const ready: boolean[] = [];
    const brain: Brain = (s) => {
      ready[s.tick] = s.gunReady;
      return duelist(s);
    };
    const out = run(CORRIDOR, brain, idle, 120);
    const shot = out.events.find((e) => e.robot === 0 && e.type === 'shot')!.tick;
    // Cooldown of 36 ticks starts on the shot tick; ready again with 10 left.
    expect(ready[shot + 1]).toBe(false);
    expect(ready[shot + BLASTER.cooldown - 11]).toBe(false);
    expect(ready[shot + BLASTER.cooldown - 9]).toBe(true);
  });
});

describe('Skirmisher template', () => {
  it('is a valid 12-node brain that fits a level 5 Processor', () => {
    const g = TEMPLATES.find((t) => t.key === 'skirmisher')!.make();
    expect(() => compileGraph(g, 14)).not.toThrow();
    expect(() => compileGraph(g, 11)).toThrow();
  });
});

describe('water', () => {
  // A and B face each other across a two-tile river with no bridge.
  const RIVER = parseMap(['#########', '#..~~...#', '#########'], [spawnAt(1, 1, 0), spawnAt(6, 1, 180)]);

  it('can be seen and shot across', () => {
    const out = run(RIVER, duelist, idle, 120);
    expect(out.events.some((e) => e.robot === 1 && e.type === 'damage')).toBe(true);
  });

  it('cannot be driven through', () => {
    const charge: Brain = (s) => ({ action: s.aware || s.hasLastKnown ? 'charge' : 'hold', branch: 'go' });
    const out = run(RIVER, charge, idle, 300);
    expect(out.frames.every((f) => f.robots[0].x < 3000)).toBe(true); // never onto the water at x = 3, 4
  });
});
