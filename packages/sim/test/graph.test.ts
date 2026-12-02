// Tests for behavior graphs (spec section 4) and the M2 actions.
import { describe, expect, it } from 'vitest';
import {
  M1_MAP,
  SIM_VERSION,
  TEMPLATES,
  camper,
  compileGraph,
  countNodes,
  describeNode,
  hunter,
  idle,
  losClear,
  parseMap,
  runMatch,
  spawnAt,
  validateGraph,
  type BrainGraph,
  type Build,
  type GameMap,
  type GraphNode,
  type Sensors,
} from '../src/index';

const g = (children: GraphNode[]): BrainGraph => ({ version: 1, root: { id: 'r', type: 'priority', children } });
const sensors = (over: Partial<Sensors> = {}): Sensors => ({
  tick: 0,
  aware: false,
  tookDamage: false,
  hasLastKnown: false,
  gunReady: true,
  hp: 100,
  maxHp: 100,
  heading: 0,
  enemyDistSq: -1,
  enemyHp: -1,
  enemyMaxHp: -1,
  ticksSinceLost: -1,
  shieldReady: false,
  shieldUp: false,
  repairReady: false,
  exposed: false,
  ...over,
});
const run = (map: GameMap, builds: [Build, Build], tickLimit?: number) =>
  runMatch({ simVersion: SIM_VERSION, seed: 1, map, builds, tickLimit });

describe('templates', () => {
  it('the starter templates fit the base 8-node budget, the rest are valid with a bigger Processor (level 5 allows 14)', () => {
    for (const t of TEMPLATES) {
      const graph = t.make();
      const starter = ['hunter', 'camper', 'empty'].includes(t.key);
      expect(validateGraph(graph, starter ? 8 : 14).filter((i) => i.level === 'error'), t.name).toEqual([]);
      if (starter) expect(countNodes(graph)).toBeLessThanOrEqual(8);
    }
  });

  it('flags equipment nodes without the module, and locked nodes', () => {
    const guardian = TEMPLATES.find((t) => t.key === 'guardian')!.make();
    const errs = (opts: Parameters<typeof validateGraph>[2]) =>
      validateGraph(guardian, 40, opts).filter((i) => i.level === 'error').map((i) => i.message);
    expect(errs({ modules: ['shield'] })).toEqual([]);
    expect(errs({ modules: [] })).toContain('Needs the Shield module equipped.');
    expect(errs({ locked: new Map([['lostSightWithin', 'Unlocks at level 3']]) })).toContain('Unlocks at level 3.');
  });

  it('the Camper graph plays exactly like the built-in Camper brain until it leaves at 1:50', () => {
    const graphCamper = compileGraph(TEMPLATES.find((t) => t.key === 'camper')!.make());
    const a = run(M1_MAP, [{ name: 'H', brain: hunter }, { name: 'C', brain: camper }], 2200);
    const b = run(M1_MAP, [{ name: 'H', brain: hunter }, { name: 'C', brain: graphCamper }], 2200);
    expect(b.stateHash).toBe(a.stateHash);
    expect(b.endTick).toBe(a.endTick);
  });

  it('graph brains are deterministic', () => {
    const builds: [Build, Build] = [
      { name: 'Survivor', brain: compileGraph(TEMPLATES[2].make()) },
      { name: 'Hunter', brain: compileGraph(TEMPLATES[0].make()), stats: { reaction: 8 } },
    ];
    expect(run(M1_MAP, builds).stateHash).toBe(run(M1_MAP, builds).stateHash);
  });
});

describe('evaluation', () => {
  it('picks the first action reached and reports the node path', () => {
    const brain = compileGraph(
      g([
        { id: 'v', type: 'sensor', sensor: 'enemyVisible', children: [{ id: 'f', type: 'action', action: 'fire' }] },
        { id: 'e', type: 'action', action: 'explore' },
      ]),
    );
    expect(brain(sensors({ aware: true }))).toEqual({ action: 'fire', branch: 'r>v>f' });
    expect(brain(sensors())).toEqual({ action: 'explore', branch: 'r>e' });
  });

  it('If not runs its steps when the condition is false', () => {
    const brain = compileGraph(
      g([
        { id: 'n', type: 'not', sensor: 'gunReady', children: [{ id: 'h', type: 'action', action: 'retreat' }] },
        { id: 'f', type: 'action', action: 'fire' },
      ]),
    );
    expect(brain(sensors({ gunReady: false })).action).toBe('retreat');
    expect(brain(sensors({ gunReady: true })).action).toBe('fire');
  });

  it('If / else picks Yes or No, and an empty No falls through', () => {
    const brain = compileGraph(
      g([
        {
          id: 'b',
          type: 'branch',
          sensor: 'myHpBelow',
          param: 30,
          yes: [{ id: 'y', type: 'action', action: 'retreat' }],
          no: [],
        },
        { id: 'x', type: 'action', action: 'sweep' },
      ]),
    );
    expect(brain(sensors({ hp: 29 })).action).toBe('retreat');
    expect(brain(sensors({ hp: 30 })).action).toBe('sweep');
  });

  it('sensor thresholds use whole units', () => {
    const within = compileGraph(
      g([
        { id: 's', type: 'sensor', sensor: 'enemyWithin', param: 3, children: [{ id: 'a', type: 'action', action: 'fire' }] },
        { id: 'h', type: 'action', action: 'hold' },
      ]),
    );
    expect(within(sensors({ enemyDistSq: 3000 * 3000 })).action).toBe('fire');
    expect(within(sensors({ enemyDistSq: 3000 * 3000 + 1 })).action).toBe('hold');
    expect(within(sensors({ enemyDistSq: -1 })).action).toBe('hold');

    const lost = compileGraph(
      g([
        { id: 's', type: 'sensor', sensor: 'lostSightWithin', param: 2, children: [{ id: 'a', type: 'action', action: 'chase' }] },
        { id: 'h', type: 'action', action: 'hold' },
      ]),
    );
    expect(lost(sensors({ ticksSinceLost: 40 })).action).toBe('chase');
    expect(lost(sensors({ ticksSinceLost: 41 })).action).toBe('hold');
    expect(lost(sensors({ ticksSinceLost: -1 })).action).toBe('hold');
  });

  it('holds when nothing matches', () => {
    const brain = compileGraph(g([{ id: 's', type: 'sensor', sensor: 'tookDamage', children: [{ id: 'a', type: 'action', action: 'turnToHit' }] }]));
    expect(brain(sensors())).toEqual({ action: 'hold', branch: 'none' });
  });
});

describe('validation', () => {
  const messages = (graph: BrainGraph, budget = 8) => validateGraph(graph, budget).map((i) => `${i.level}:${i.nodeId}`);

  it('every condition needs a step inside', () => {
    expect(messages(g([{ id: 's', type: 'sensor', sensor: 'enemyVisible', children: [] }, { id: 'a', type: 'action', action: 'hold' }]))).toContain('error:s');
  });

  it('enforces the node budget, root included', () => {
    const many = g(Array.from({ length: 8 }, (_, i) => ({ id: `a${i}`, type: 'action' as const, action: 'hold' as const })));
    expect(countNodes(many)).toBe(9);
    expect(messages(many, 8)).toContain('error:r');
    expect(messages(many, 9)).not.toContain('error:r');
  });

  it('warns about steps that can never run and about a missing fallback', () => {
    expect(messages(g([{ id: 'a', type: 'action', action: 'explore' }, { id: 'b', type: 'action', action: 'sweep' }]))).toContain('warning:b');
    expect(messages(g([{ id: 's', type: 'sensor', sensor: 'tookDamage', children: [{ id: 'a', type: 'action', action: 'hold' }] }]))).toContain('warning:r');
  });

  it('rejects bad values, unknown kinds and duplicate ids', () => {
    expect(messages(g([{ id: 's', type: 'sensor', sensor: 'myHpBelow', param: 200, children: [{ id: 'a', type: 'action', action: 'hold' }] }]))).toContain('error:s');
    expect(messages(g([{ id: 'a', type: 'action', action: 'dance' as never }]))).toContain('error:a');
    expect(messages(g([{ id: 'r', type: 'action', action: 'hold' }]))).toContain('error:r');
    expect(() => compileGraph(g([{ id: 's', type: 'sensor', sensor: 'enemyVisible', children: [] }]))).toThrow();
  });

  it('describes nodes in plain words', () => {
    expect(describeNode({ id: 'x', type: 'sensor', sensor: 'myHpBelow', param: 30, children: [] })).toBe('If my HP below 30%');
    expect(describeNode({ id: 'x', type: 'not', sensor: 'enemyWithin', children: [] })).toBe('If not enemy within 3 tiles');
    expect(describeNode({ id: 'x', type: 'action', action: 'turnToHit' })).toBe('Turn to hit');
  });
});

describe('M2 actions', () => {
  it('Retreat drives out of the enemy line of sight', () => {
    // A sees B along the top corridor, then backs around the corner at the left.
    const map = parseMap(
      ['#######', '#.....#', '#.#####', '#.#####', '#######'],
      [spawnAt(3, 1, 270), spawnAt(5, 1, 180)],
    );
    const brain = compileGraph(
      g([
        { id: 'v', type: 'sensor', sensor: 'enemyVisible', children: [{ id: 'r1', type: 'action', action: 'retreat' }] },
        { id: 'l', type: 'sensor', sensor: 'lostSightWithin', param: 30, children: [{ id: 'r2', type: 'action', action: 'retreat' }] },
        { id: 's', type: 'action', action: 'sweep' },
      ]),
    );
    const out = run(map, [{ name: 'A', brain, stats: { fov: 180 } }, { name: 'B', brain: idle }], 200);
    expect(out.events.some((e) => e.robot === 0 && e.type === 'aware')).toBe(true);
    expect(out.events.some((e) => e.robot === 0 && e.type === 'lost')).toBe(true);
    const [a, b] = out.finalState.robots;
    expect(losClear(map, a.x, a.y, b.x, b.y)).toBe(false);
  });

  it('Retreat prefers cover that is not burning', () => {
    // A on the outer ring, which burns from 2:00; the cover off that ring is the inner pocket.
    const map = parseMap(
      [
        '#########',
        '#.......#',
        '#.#####.#',
        '#.#...#.#',
        '#.#.#.#.#',
        '#.#...#.#',
        '#.##.##.#',
        '#.......#',
        '#########',
      ],
      [spawnAt(1, 7, 0), spawnAt(5, 7, 180)],
    );
    // It waits until 1:55, when the outer ring is about to burn, then looks for cover.
    const brain = compileGraph(
      g([
        {
          id: 't',
          type: 'sensor',
          sensor: 'timeOver',
          param: 115,
          children: [
            { id: 'v', type: 'sensor', sensor: 'enemyVisible', children: [{ id: 'r1', type: 'action', action: 'retreat' }] },
            { id: 'h1', type: 'action', action: 'hold' },
          ],
        },
        { id: 's', type: 'action', action: 'hold' },
      ]),
    );
    const out = runMatch({
      simVersion: SIM_VERSION,
      seed: 1,
      map,
      builds: [{ name: 'A', brain, stats: { hull: 1000, fov: 180 } }, { name: 'B', brain: idle, stats: { hull: 1000 } }],
      tickLimit: 2700,
    });
    // The nearest cover is one step up the burning west wall, at (1,6). Instead A drives east toward
    // the pocket at (4,6), which is not burning, and stops as soon as it is out of sight.
    const a = out.finalState.robots[0];
    expect(a.x).toBeGreaterThan(3000);
    expect(out.events.some((e) => e.robot === 0 && e.type === 'lost')).toBe(true);
  });

  it('Charge closes the distance and stops at the collision limit', () => {
    const map = parseMap(['#########', '#.......#', '#########'], [spawnAt(1, 1, 0), spawnAt(5, 1, 180)]);
    const brain = compileGraph(
      g([
        { id: 'v', type: 'sensor', sensor: 'enemyVisible', children: [{ id: 'c', type: 'action', action: 'charge' }] },
        { id: 'h', type: 'action', action: 'hold' },
      ]),
    );
    const out = run(map, [{ name: 'A', brain }, { name: 'B', brain: idle }], 200);
    const [a, b] = out.finalState.robots;
    const dist = Math.abs(a.x - b.x) + Math.abs(a.y - b.y);
    expect(dist).toBeLessThan(1000);
    expect(dist).toBeGreaterThanOrEqual(600);
  });
});
