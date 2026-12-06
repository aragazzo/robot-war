// Behavior graphs (spec section 4): the player-built brain.
//
// A graph is a tree evaluated from the root every tick; the first action reached is what the
// robot does. Node kinds:
//   - Priority: tries its children top to bottom.
//   - Sensor ("If"): when its condition holds, tries its children top to bottom; otherwise it fails
//     and evaluation moves on to the next sibling.
//   - Not ("If not"): the same, but runs its children when the condition does NOT hold.
//   - Branch ("If / else"): runs its Yes children when the condition holds, its No children otherwise.
//   - Action: a leaf, ends the path.
// Being a tree, a graph has no loops, so evaluation always ends. Every node, the root included,
// counts toward the Processor node budget.
import { TICKS_PER_SECOND, TILE, type Action, type Brain, type Module, type Sensors } from './types';

export type SensorKind =
  | 'enemyVisible'
  | 'enemyWithin'
  | 'myHpBelow'
  | 'enemyHpBelow'
  | 'gunReady'
  | 'tookDamage'
  | 'lostSightWithin'
  | 'timeOver'
  | 'shieldReady'
  | 'repairReady'
  | 'exposed';

export type GraphNode =
  | { id: string; type: 'priority'; children: GraphNode[] }
  | { id: string; type: 'sensor'; sensor: SensorKind; param?: number; children: GraphNode[] }
  | { id: string; type: 'not'; sensor: SensorKind; param?: number; children: GraphNode[] }
  | { id: string; type: 'branch'; sensor: SensorKind; param?: number; yes: GraphNode[]; no: GraphNode[] }
  | { id: string; type: 'action'; action: Action };

export type ConditionNode = Extract<GraphNode, { sensor: SensorKind }>;

export interface BrainGraph {
  version: 1;
  root: GraphNode;
}

export interface ParamDef {
  unit: string;
  min: number;
  max: number;
  step: number;
  default: number;
}

export interface SensorDef {
  kind: SensorKind;
  label: string; // reads after "If": "If enemy visible"
  help: string;
  param?: ParamDef;
  module?: Module; // only usable with this module equipped
  test(s: Sensors, param: number): boolean;
}

export interface ActionDef {
  kind: Action;
  label: string;
  help: string;
  module?: Module;
}

export const BASE_NODE_BUDGET = 8;
export const MAX_NODE_BUDGET = 40;
export const MAX_DEPTH = 16;

export const SENSORS: readonly SensorDef[] = [
  {
    kind: 'enemyVisible',
    label: 'enemy visible',
    help: 'True once the robot is Aware of the enemy, after its reaction time.',
    test: (s) => s.aware,
  },
  {
    kind: 'enemyWithin',
    label: 'enemy within',
    help: 'Enemy visible and no farther than this many tiles.',
    param: { unit: 'tiles', min: 1, max: 10, step: 1, default: 3 },
    test: (s, p) => s.enemyDistSq >= 0 && s.enemyDistSq <= p * TILE * (p * TILE),
  },
  {
    kind: 'myHpBelow',
    label: 'my HP below',
    help: 'My hull is under this share of its maximum.',
    param: { unit: '%', min: 5, max: 95, step: 5, default: 30 },
    test: (s, p) => s.hp * 100 < p * s.maxHp,
  },
  {
    kind: 'enemyHpBelow',
    label: 'enemy HP below',
    help: "Enemy visible and its hull is under this share of its maximum.",
    param: { unit: '%', min: 5, max: 95, step: 5, default: 50 },
    test: (s, p) => s.enemyHp >= 0 && s.enemyHp * 100 < p * s.enemyMaxHp,
  },
  {
    kind: 'gunReady',
    label: 'gun ready',
    help: 'The gun can fire within half a second: not overheated and not early in its cooldown. When it is not, that is the time to take cover.',
    test: (s) => s.gunReady,
  },
  {
    kind: 'tookDamage',
    label: 'took damage',
    help: 'Hit within the last second. Works even before the robot sees the shooter.',
    test: (s) => s.tookDamage,
  },
  {
    kind: 'lostSightWithin',
    label: 'lost sight within',
    help: 'The enemy was visible and went out of sight no more than this many seconds ago.',
    param: { unit: 's', min: 1, max: 30, step: 1, default: 5 },
    test: (s, p) => s.ticksSinceLost >= 0 && s.ticksSinceLost <= p * TICKS_PER_SECOND,
  },
  {
    kind: 'timeOver',
    label: 'match time over',
    help: 'At least this many seconds of the match have passed.',
    param: { unit: 's', min: 0, max: 180, step: 5, default: 60 },
    test: (s, p) => s.tick >= p * TICKS_PER_SECOND,
  },
  {
    kind: 'exposed',
    label: 'in the open',
    help: 'Nothing I know of blocks the line between me and where the enemy is or was last seen. Use it to stay in cover while the gun cools down.',
    test: (s) => s.exposed,
  },
  {
    kind: 'shieldReady',
    label: 'shield ready',
    help: 'The Shield module can be raised now (not up, not cooling down).',
    module: 'shield',
    test: (s) => s.shieldReady,
  },
  {
    kind: 'repairReady',
    label: 'repair kit ready',
    help: 'The repair kit has not been used yet.',
    module: 'repair',
    test: (s) => s.repairReady,
  },
];

export const ACTIONS: readonly ActionDef[] = [
  { kind: 'fire', label: 'Fire', help: 'Turn toward the enemy and shoot when aimed and in range. If it is out of range, close in first.' },
  { kind: 'charge', label: 'Charge', help: 'Drive toward the enemy, or to where it was last seen.' },
  { kind: 'chase', label: 'Chase', help: 'Go to where the enemy was last seen, then explore.' },
  { kind: 'retreat', label: 'Retreat', help: "Get to the nearest known tile out of the enemy's line of sight. Backs away at half speed when that keeps the front toward the enemy." },
  { kind: 'explore', label: 'Explore', help: 'Go to the nearest unexplored part of the maze.' },
  { kind: 'watch', label: 'Watch', help: 'Stop and face where the enemy was last seen, ready for it to reappear.' },
  { kind: 'turnToHit', label: 'Turn to hit', help: 'Stop and turn toward where the last hit came from.' },
  { kind: 'sweep', label: 'Sweep', help: 'Stop and turn clockwise to scan.' },
  { kind: 'hold', label: 'Hold', help: 'Do nothing this tick.' },
  { kind: 'shield', label: 'Raise shield', help: 'Block shots from the front for 2 s, but the gun cannot fire while it is up. Ready again 15 s after it drops.', module: 'shield' },
  { kind: 'repair', label: 'Use repair kit', help: 'Restore 20% of max hull over 8 s. Once per match.', module: 'repair' },
];

export const MODULE_LABELS: Record<Module, string> = { shield: 'Shield', repair: 'Repair kit' };

export const LOGIC = [
  { type: 'priority', label: 'Priority', help: 'Tries its steps top to bottom and does the first one that applies.' },
  { type: 'not', label: 'If not', help: 'Runs its steps when a condition is false.' },
  { type: 'branch', label: 'If / else', help: 'One set of steps when a condition is true, another when it is false.' },
] as const;

const SENSOR_BY_KIND = new Map(SENSORS.map((s) => [s.kind, s]));
const ACTION_BY_KIND = new Map(ACTIONS.map((a) => [a.kind, a]));

export function sensorDef(kind: SensorKind): SensorDef | undefined {
  return SENSOR_BY_KIND.get(kind);
}

export function actionDef(kind: Action): ActionDef | undefined {
  return ACTION_BY_KIND.get(kind);
}

/** The child lists of a node, in evaluation order. */
export function childLists(n: GraphNode): GraphNode[][] {
  switch (n.type) {
    case 'action':
      return [];
    case 'branch':
      return [n.yes, n.no];
    default:
      return [n.children];
  }
}

export function walk(n: GraphNode, visit: (n: GraphNode, depth: number) => void, depth = 0): void {
  visit(n, depth);
  for (const list of childLists(n)) for (const c of list) walk(c, visit, depth + 1);
}

export function countNodes(g: BrainGraph): number {
  let n = 0;
  walk(g.root, () => n++);
  return n;
}

/** Human-readable label, e.g. "If my HP below 30%". */
export function describeNode(n: GraphNode): string {
  switch (n.type) {
    case 'priority':
      return 'Priority';
    case 'action':
      return actionDef(n.action)?.label ?? n.action;
    default: {
      const d = sensorDef(n.sensor);
      const cond = d ? d.label + (d.param ? ` ${paramOf(n)}${d.param.unit === '%' ? '%' : ' ' + d.param.unit}` : '') : n.sensor;
      return (n.type === 'not' ? 'If not ' : 'If ') + cond;
    }
  }
}

export function paramOf(n: ConditionNode): number {
  return n.param ?? sensorDef(n.sensor)?.param?.default ?? 0;
}

// ---------- Validation ----------

export interface Issue {
  nodeId: string;
  level: 'error' | 'warning';
  message: string;
}

/** Does this node always produce an action, whatever the sensors say? */
function alwaysDecides(n: GraphNode): boolean {
  switch (n.type) {
    case 'action':
      return true;
    case 'priority':
      return listAlwaysDecides(n.children);
    case 'branch':
      return listAlwaysDecides(n.yes) && listAlwaysDecides(n.no);
    default:
      return false; // a failed condition falls through
  }
}

function listAlwaysDecides(list: GraphNode[]): boolean {
  return list.some(alwaysDecides);
}

/**
 * Check a graph before it can be saved or run (spec 4, graph rules). Errors make the graph
 * unusable; warnings point at likely mistakes.
 */
export interface ValidateOptions {
  /** Equipped modules. When given, nodes that need a missing module are errors. */
  modules?: readonly Module[];
  /** Nodes the robot has not unlocked yet, with the reason (for example "Unlocks at level 5"). */
  locked?: ReadonlyMap<string, string>;
}

export function validateGraph(g: BrainGraph, budget: number = BASE_NODE_BUDGET, opts: ValidateOptions = {}): Issue[] {
  const issues: Issue[] = [];
  if (!g || typeof g !== 'object' || !g.root || typeof g.root !== 'object') {
    return [{ nodeId: '', level: 'error', message: 'The graph is empty or damaged.' }];
  }
  const rootId = String(g.root.id ?? '');
  if (g.root.type !== 'priority') issues.push({ nodeId: rootId, level: 'error', message: 'The root must be a Priority node.' });

  const seen = new Set<string>();
  let count = 0;
  const gate = (nodeId: string, kind: string, module?: Module) => {
    const lock = opts.locked?.get(kind);
    if (lock) issues.push({ nodeId, level: 'error', message: `${lock}.` });
    if (module && opts.modules && !opts.modules.includes(module)) {
      issues.push({ nodeId, level: 'error', message: `Needs the ${MODULE_LABELS[module]} module equipped.` });
    }
  };
  const check = (n: GraphNode, depth: number): void => {
    count++;
    if (typeof n.id !== 'string' || n.id === '' || seen.has(n.id)) {
      issues.push({ nodeId: String(n.id ?? ''), level: 'error', message: 'Node ids must be unique.' });
    }
    seen.add(n.id);
    if (depth >= MAX_DEPTH) {
      issues.push({ nodeId: n.id, level: 'error', message: `Nested too deep (more than ${MAX_DEPTH} levels).` });
      return;
    }
    switch (n.type) {
      case 'action': {
        const ad = actionDef(n.action);
        if (!ad) issues.push({ nodeId: n.id, level: 'error', message: `Unknown action "${n.action}".` });
        else gate(n.id, ad.kind, ad.module);
        return;
      }
      case 'priority':
      case 'sensor':
      case 'not':
      case 'branch':
        break;
      default:
        issues.push({ nodeId: String((n as GraphNode).id), level: 'error', message: 'Unknown node type.' });
        return;
    }
    if (n.type !== 'priority') {
      const d = sensorDef(n.sensor);
      if (!d) issues.push({ nodeId: n.id, level: 'error', message: `Unknown condition "${n.sensor}".` });
      else gate(n.id, d.kind, d.module);
      if (d?.param) {
        const p = paramOf(n);
        if (!Number.isInteger(p) || p < d.param.min || p > d.param.max) {
          issues.push({ nodeId: n.id, level: 'error', message: `Value must be a whole number from ${d.param.min} to ${d.param.max}.` });
        }
      }
    }
    const lists = childLists(n);
    if (lists.some((l) => !Array.isArray(l))) {
      issues.push({ nodeId: n.id, level: 'error', message: 'Node is damaged (missing child list).' });
      return;
    }
    const main = lists[0];
    if (main.length === 0) {
      const what = n.type === 'branch' ? 'Add at least one step under Yes.' : 'Add at least one step inside. Every path must end in an action.';
      issues.push({ nodeId: n.id, level: 'error', message: what });
    }
    for (const list of lists) {
      let decided = false;
      for (const c of list) {
        if (decided) issues.push({ nodeId: c.id, level: 'warning', message: 'Never reached: a step above it always acts first.' });
        check(c, depth + 1);
        if (!decided && alwaysDecides(c)) decided = true;
      }
    }
  };
  check(g.root, 0);

  if (count > budget) {
    issues.push({ nodeId: rootId, level: 'error', message: `Uses ${count} nodes, over the Processor budget of ${budget}.` });
  }
  if (g.root.type === 'priority' && Array.isArray(g.root.children) && !alwaysDecides(g.root)) {
    issues.push({
      nodeId: rootId,
      level: 'warning',
      message: 'When nothing matches, the robot holds still. End the root with an action as a fallback.',
    });
  }
  return issues;
}

export function hasErrors(issues: Issue[]): boolean {
  return issues.some((i) => i.level === 'error');
}

// ---------- Compile ----------

/**
 * Turn a graph into a Brain. The Decision's branch is the path of node ids from the root to the
 * action, joined by ">", which is the seed of the replay trace (spec 12.9).
 * Throws if the graph has errors.
 */
export function compileGraph(g: BrainGraph, budget: number = MAX_NODE_BUDGET): Brain {
  const issues = validateGraph(g, budget);
  const firstError = issues.find((i) => i.level === 'error');
  if (firstError) throw new Error(`Invalid graph: ${firstError.message}`);

  const evalList = (list: GraphNode[], s: Sensors, path: string): { action: Action; branch: string } | null => {
    for (const c of list) {
      const r = evalNode(c, s, path);
      if (r) return r;
    }
    return null;
  };
  const evalNode = (n: GraphNode, s: Sensors, path: string): { action: Action; branch: string } | null => {
    const here = path ? `${path}>${n.id}` : n.id;
    switch (n.type) {
      case 'action':
        return { action: n.action, branch: here };
      case 'priority':
        return evalList(n.children, s, here);
      case 'sensor':
      case 'not': {
        const holds = sensorDef(n.sensor)!.test(s, paramOf(n));
        return holds === (n.type === 'sensor') ? evalList(n.children, s, here) : null;
      }
      case 'branch':
        return sensorDef(n.sensor)!.test(s, paramOf(n)) ? evalList(n.yes, s, here) : evalList(n.no, s, here);
    }
  };
  return (s) => evalNode(g.root, s, '') ?? { action: 'hold', branch: 'none' };
}

// ---------- Starter templates ----------

let nextId = 0;
const id = () => `t${++nextId}`;
const act = (action: Action): GraphNode => ({ id: id(), type: 'action', action });
const when = (sensor: SensorKind, children: GraphNode[], param?: number): GraphNode =>
  param === undefined ? { id: id(), type: 'sensor', sensor, children } : { id: id(), type: 'sensor', sensor, param, children };
const unless = (sensor: SensorKind, children: GraphNode[], param?: number): GraphNode =>
  param === undefined ? { id: id(), type: 'not', sensor, children } : { id: id(), type: 'not', sensor, param, children };
const root = (children: GraphNode[]): BrainGraph => ({ version: 1, root: { id: id(), type: 'priority', children } });

function template(make: () => BrainGraph): () => BrainGraph {
  // Fresh ids on every call so two copies never share node objects.
  return () => {
    nextId = 0;
    return make();
  };
}

export const TEMPLATES: { key: string; name: string; description: string; make: () => BrainGraph }[] = [
  {
    key: 'hunter',
    name: 'Hunter',
    description: 'Explores to find the enemy, fires on sight, chases when it loses sight.',
    make: template(() =>
      root([
        when('enemyVisible', [act('fire')]),
        when('tookDamage', [act('turnToHit')]),
        when('lostSightWithin', [act('chase')], 10),
        act('explore'),
      ]),
    ),
  },
  {
    key: 'camper',
    name: 'Camper',
    description: 'Stays at spawn, sweeps and fires on sight. Leaves before the maze starts burning.',
    make: template(() =>
      root([
        when('enemyVisible', [act('fire')]),
        when('tookDamage', [act('turnToHit')]),
        when('timeOver', [act('explore')], 110),
        act('sweep'),
      ]),
    ),
  },
  {
    key: 'survivor',
    name: 'Survivor',
    description: 'Like Hunter, but retreats out of sight when badly hurt and losing. Needs level 5 and 9 nodes.',
    make: template(() =>
      root([
        // Retreat only when it is losing: turning away from an even fight hands it over.
        when('enemyVisible', [when('myHpBelow', [unless('enemyHpBelow', [act('retreat')], 40)], 30), act('fire')]),
        when('tookDamage', [act('turnToHit')]),
        act('explore'),
      ]),
    ),
  },
  {
    key: 'skirmisher',
    name: 'Skirmisher',
    description: 'Hit and run: shoots when the gun is ready, backs into cover while it cools down, watches the corner, peeks again. Needs 12 nodes.',
    make: template(() =>
      root([
        when('enemyVisible', [when('gunReady', [act('fire')])]),
        when('exposed', [unless('gunReady', [act('retreat')])]),
        when('lostSightWithin', [when('gunReady', [act('chase')]), act('watch')], 5),
        act('explore'),
      ]),
    ),
  },
  {
    key: 'guardian',
    name: 'Guardian',
    description: 'Hunter that raises its shield when it sees the enemy or takes a hit. Needs Shield and 12 nodes.',
    make: template(() =>
      root([
        when('enemyVisible', [when('shieldReady', [act('shield')]), act('fire')]),
        when('tookDamage', [when('shieldReady', [act('shield')]), act('turnToHit')]),
        when('lostSightWithin', [act('chase')], 10),
        act('explore'),
      ]),
    ),
  },
  {
    key: 'medic',
    name: 'Medic',
    description: 'Hunter that uses its repair kit below half hull. Needs Repair kit and 12 nodes.',
    make: template(() =>
      root([
        when('repairReady', [when('myHpBelow', [act('repair')], 50)]),
        when('enemyVisible', [act('fire')]),
        when('tookDamage', [act('turnToHit')]),
        when('lostSightWithin', [act('chase')], 10),
        act('explore'),
      ]),
    ),
  },
  {
    key: 'empty',
    name: 'Empty',
    description: 'Just a root and Explore. Build from scratch.',
    make: template(() => root([act('explore')])),
  },
];
