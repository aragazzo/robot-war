// M3 mechanics: armor, Scatter pellets and accuracy, Pulse overheating, Shield and Repair modules.
import { describe, expect, it } from 'vitest';
import {
  M1_MAP,
  PULSE,
  SCATTER,
  SIM_VERSION,
  duelist,
  hunter,
  idle,
  parseMap,
  runMatch,
  spawnAt,
  type Brain,
  type Build,
  type GameMap,
} from '../src/index';

const run = (map: GameMap, builds: [Build, Build], tickLimit = 400, seed = 1) =>
  runMatch({ simVersion: SIM_VERSION, seed, map, builds, tickLimit });

// Two robots facing each other `gap` tiles apart in a corridor.
const corridor = (gap: number) =>
  parseMap(['#'.repeat(gap + 3), '#' + '.'.repeat(gap + 1) + '#', '#'.repeat(gap + 3)], [spawnAt(1, 1, 0), spawnAt(1 + gap, 1, 180)]);

const damages = (out: ReturnType<typeof run>, robot: number) =>
  out.events.filter((e) => e.robot === robot && e.type === 'damage').map((e) => (e.data as { amount: number }).amount);

describe('armor', () => {
  it('reduces each hit by a flat amount', () => {
    const out = run(corridor(3), [{ name: 'A', brain: duelist }, { name: 'B', brain: idle, stats: { armor: 4 } }], 60);
    expect(damages(out, 1).every((d) => d === 16)).toBe(true); // 20 - 4
  });

  it('never takes off more than half a hit', () => {
    const out = run(corridor(1), [{ name: 'A', brain: duelist, gun: SCATTER }, { name: 'B', brain: idle, stats: { armor: 6 } }], 60);
    expect(damages(out, 1)[0]).toBe(20); // 5 pellets of 8, each at least 4
  });
});

describe('Scatter', () => {
  it('lands all 5 pellets at point blank', () => {
    const out = run(corridor(1), [{ name: 'A', brain: duelist, gun: SCATTER }, { name: 'B', brain: idle }], 60);
    expect(damages(out, 1)[0]).toBe(40);
  });

  it('loses pellets at range, the same way every run of a seed', () => {
    const builds: [Build, Build] = [{ name: 'A', brain: duelist, gun: SCATTER }, { name: 'B', brain: idle, stats: { hull: 500 } }];
    const a = run(corridor(3), builds, 1200);
    const b = run(corridor(3), builds, 1200);
    expect(a.stateHash).toBe(b.stateHash);
    const pellets = a.events.filter((e) => e.type === 'shot').map((e) => (e.data as { pellets: number }).pellets);
    expect(pellets.length).toBeGreaterThan(5);
    expect(pellets.some((p) => p < 5)).toBe(true); // 60% chance per pellet at 3 tiles
    expect(pellets.every((p) => p >= 0 && p <= 5)).toBe(true);
  });

  it('cannot hit beyond its short range, and does not waste shots trying', () => {
    // Five tiles apart across water, so A cannot close in.
    const map = parseMap(['########', '#.~~~~.#', '########'], [spawnAt(1, 1, 0), spawnAt(6, 1, 180)]);
    const out = run(map, [{ name: 'A', brain: duelist, gun: SCATTER }, { name: 'B', brain: idle }], 200);
    expect(out.events.some((e) => e.robot === 0 && e.type === 'aware')).toBe(true);
    expect(out.events.filter((e) => e.robot === 0 && (e.type === 'windup' || e.type === 'shot'))).toEqual([]);
  });

  it('Fire closes in when the target is out of range', () => {
    const out = run(corridor(6), [{ name: 'A', brain: duelist, gun: SCATTER }, { name: 'B', brain: idle }], 200);
    expect(damages(out, 1).length).toBeGreaterThan(0);
  });
});

describe('Pulse', () => {
  it('pierces armor', () => {
    const out = run(corridor(2), [{ name: 'A', brain: duelist, gun: PULSE }, { name: 'B', brain: idle, stats: { armor: 3, hull: 500 } }], 120);
    const hits = damages(out, 1);
    expect(hits.length).toBeGreaterThan(5);
    expect(hits.every((d) => d === 6)).toBe(true);
  });

  it('overheats under sustained fire and locks until fully cooled', () => {
    const out = run(corridor(3), [{ name: 'A', brain: duelist, gun: PULSE }, { name: 'B', brain: idle, stats: { hull: 2000 } }], 800);
    const over = out.events.find((e) => e.robot === 0 && e.type === 'overheat');
    expect(over).toBeDefined();
    const nextWindup = out.events.find((e) => e.robot === 0 && e.type === 'windup' && e.tick > over!.tick)!;
    // Heat 100 cools at 2 per tick: 50 ticks locked.
    expect(nextWindup.tick - over!.tick).toBeGreaterThanOrEqual(50);
  });
});

describe('Shield', () => {
  const shieldBrain: Brain = (s) => {
    if (s.aware && s.shieldReady) return { action: 'shield', branch: 'raise' };
    return { action: 'hold', branch: 'default' };
  };

  it('blocks shots from the front while raised, then goes on cooldown', () => {
    const out = run(corridor(3), [{ name: 'A', brain: duelist }, { name: 'B', brain: shieldBrain, modules: ['shield'] }], 120);
    const raised = out.events.filter((e) => e.robot === 1 && e.type === 'shield');
    expect(raised.length).toBe(1); // 15 s cooldown
    const blocked = out.events.filter((e) => e.robot === 1 && e.type === 'blocked');
    expect(blocked.length).toBeGreaterThan(0);
    for (const b of blocked) expect(b.tick).toBeLessThan(raised[0].tick + 40);
    expect(out.frames[raised[0].tick].robots[1].shield).toBe(true);
    expect(out.frames[raised[0].tick + 40].robots[1].shield).toBe(false);
  });

  it('does nothing without the module', () => {
    const out = run(corridor(3), [{ name: 'A', brain: duelist }, { name: 'B', brain: shieldBrain }], 60);
    expect(out.events.some((e) => e.type === 'shield' || e.type === 'blocked')).toBe(false);
  });
});

describe('Repair kit', () => {
  it('heals 20% of max hull over 8 seconds, once', () => {
    const shootEarly: Brain = (s) => (s.aware && s.tick < 100 ? { action: 'fire', branch: 'a' } : { action: 'hold', branch: 'b' });
    const medic: Brain = (s) => (s.repairReady && s.hp < 90 ? { action: 'repair', branch: 'r' } : { action: 'hold', branch: 'h' });
    const out = run(corridor(3), [{ name: 'A', brain: shootEarly }, { name: 'B', brain: medic, modules: ['repair'] }], 300);
    expect(out.events.filter((e) => e.type === 'repair').length).toBe(1);
    const dealt = damages(out, 1).reduce((a, b) => a + b, 0);
    expect(dealt).toBe(60); // three Blaster hits of 20, at ticks 16, 56 and 96
    expect(out.finalState.robots[1].hp).toBe(100 - 60 + 20);
  });
});

describe('determinism with random guns', () => {
  it('a full match with Scatter and Pulse is repeatable and depends on the seed', () => {
    const builds: [Build, Build] = [
      { name: 'S', brain: hunter, gun: SCATTER, modules: ['shield'] },
      { name: 'P', brain: hunter, gun: PULSE, modules: ['repair'] },
    ];
    const a = run(M1_MAP, builds, 3600, 1);
    expect(run(M1_MAP, builds, 3600, 1).stateHash).toBe(a.stateHash);
    const hashes = new Set([1, 2, 3, 4, 5].map((seed) => run(M1_MAP, builds, 3600, seed).stateHash));
    expect(hashes.size).toBeGreaterThan(1);
  });
});
