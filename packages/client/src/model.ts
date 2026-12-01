// Pure edit operations on a BrainGraph. Every operation returns a new graph; the input is untouched.
import {
  childLists,
  sensorDef,
  walk,
  type Action,
  type BrainGraph,
  type GraphNode,
  type SensorKind,
} from '@rbm/sim';

/** Where a node lives: a child list of some parent (slot 0 = children / Yes, slot 1 = No). */
export interface Slot {
  parentId: string;
  slot: number;
}

export type NewNode =
  | { type: 'action'; action: Action }
  | { type: 'sensor' | 'not' | 'branch'; sensor: SensorKind }
  | { type: 'priority' };

export const clone = (g: BrainGraph): BrainGraph => structuredClone(g);

export function findNode(g: BrainGraph, id: string): GraphNode | null {
  let found: GraphNode | null = null;
  walk(g.root, (n) => {
    if (n.id === id) found = n;
  });
  return found;
}

/** The list that holds a node, and its index there. Null for the root. */
export function locate(g: BrainGraph, id: string): { list: GraphNode[]; index: number; parent: GraphNode; slot: number } | null {
  let out: { list: GraphNode[]; index: number; parent: GraphNode; slot: number } | null = null;
  walk(g.root, (n) => {
    childLists(n).forEach((list, slot) => {
      const index = list.findIndex((c) => c.id === id);
      if (index >= 0) out = { list, index, parent: n, slot };
    });
  });
  return out;
}

export function listAt(g: BrainGraph, s: Slot): GraphNode[] | null {
  const p = findNode(g, s.parentId);
  return p ? (childLists(p)[s.slot] ?? null) : null;
}

/** Is `id` the node `ancestorId` or somewhere inside it? */
export function isInside(g: BrainGraph, id: string, ancestorId: string): boolean {
  const a = findNode(g, ancestorId);
  if (!a) return false;
  let inside = false;
  walk(a, (n) => {
    if (n.id === id) inside = true;
  });
  return inside;
}

function maxId(g: BrainGraph): number {
  let max = 0;
  walk(g.root, (n) => {
    const m = /(\d+)$/.exec(n.id);
    if (m) max = Math.max(max, Number(m[1]));
  });
  return max;
}

export function makeNode(spec: NewNode, id: string): GraphNode {
  switch (spec.type) {
    case 'action':
      return { id, type: 'action', action: spec.action };
    case 'priority':
      return { id, type: 'priority', children: [] };
    case 'branch': {
      const d = sensorDef(spec.sensor);
      return d?.param
        ? { id, type: 'branch', sensor: spec.sensor, param: d.param.default, yes: [], no: [] }
        : { id, type: 'branch', sensor: spec.sensor, yes: [], no: [] };
    }
    default: {
      const d = sensorDef(spec.sensor);
      return d?.param
        ? { id, type: spec.type, sensor: spec.sensor, param: d.param.default, children: [] }
        : { id, type: spec.type, sensor: spec.sensor, children: [] };
    }
  }
}

export function insert(g0: BrainGraph, at: Slot, index: number, spec: NewNode): { graph: BrainGraph; id: string } {
  const g = clone(g0);
  const id = `n${maxId(g) + 1}`;
  const list = listAt(g, at);
  if (!list) return { graph: g0, id: '' };
  list.splice(Math.max(0, Math.min(index, list.length)), 0, makeNode(spec, id));
  return { graph: g, id };
}

export function remove(g0: BrainGraph, id: string): BrainGraph {
  const g = clone(g0);
  const loc = locate(g, id);
  if (!loc) return g0;
  loc.list.splice(loc.index, 1);
  return g;
}

export function duplicate(g0: BrainGraph, id: string): { graph: BrainGraph; id: string } {
  const g = clone(g0);
  const loc = locate(g, id);
  if (!loc) return { graph: g0, id: '' };
  let next = maxId(g);
  const copy = structuredClone(loc.list[loc.index]);
  walk(copy, (n) => {
    n.id = `n${++next}`;
  });
  loc.list.splice(loc.index + 1, 0, copy);
  return { graph: g, id: copy.id };
}

export function shift(g0: BrainGraph, id: string, by: -1 | 1): BrainGraph {
  const g = clone(g0);
  const loc = locate(g, id);
  if (!loc) return g0;
  const to = loc.index + by;
  if (to < 0 || to >= loc.list.length) return g0;
  const [n] = loc.list.splice(loc.index, 1);
  loc.list.splice(to, 0, n);
  return g;
}

/** Move a node (with everything inside it) to another list. Refuses to move a node into itself. */
export function move(g0: BrainGraph, id: string, to: Slot, index: number): BrainGraph {
  if (id === g0.root.id || isInside(g0, to.parentId, id)) return g0;
  const g = clone(g0);
  const loc = locate(g, id);
  const target = listAt(g, to);
  if (!loc || !target) return g0;
  const [n] = loc.list.splice(loc.index, 1);
  // Removing from the same list shifts later indexes down by one.
  const adjusted = loc.list === target && loc.index < index ? index - 1 : index;
  target.splice(Math.max(0, Math.min(adjusted, target.length)), 0, n);
  return g;
}

/** Replace a node's own settings, keeping its children where that makes sense. */
export function update(g0: BrainGraph, id: string, change: (n: GraphNode) => GraphNode): BrainGraph {
  const g = clone(g0);
  if (g.root.id === id) {
    g.root = change(g.root);
    return g;
  }
  const loc = locate(g, id);
  if (!loc) return g0;
  loc.list[loc.index] = change(loc.list[loc.index]);
  return g;
}

/** Switch a condition between If, If not and If / else. */
export function setConditionType(n: GraphNode, type: 'sensor' | 'not' | 'branch'): GraphNode {
  if (n.type === 'action' || n.type === 'priority' || n.type === type) return n;
  const base = { id: n.id, sensor: n.sensor, ...(n.param !== undefined ? { param: n.param } : {}) };
  const kids = n.type === 'branch' ? n.yes : n.children;
  const no = n.type === 'branch' ? n.no : [];
  if (type === 'branch') return { ...base, type, yes: kids, no };
  // Going from If / else to a plain If keeps both lists, Yes first then No, so nothing is lost.
  return { ...base, type, children: [...kids, ...no] };
}

export function subtreeSize(n: GraphNode): number {
  let c = 0;
  walk(n, () => c++);
  return c;
}
