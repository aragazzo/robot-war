// What this browser keeps: the build being edited (a draft), and builds saved before accounts existed.
// Saved builds, the robot and the rating live on the server.
// Every storage access is wrapped: private windows and blocked storage must not break the page.
import { BASE_NODE_BUDGET, MAX_NODE_BUDGET, TEMPLATES, validateGraph, type BrainGraph } from '@rbm/sim';

export interface SavedBuild {
  id: string;
  name: string;
  graph: BrainGraph;
  processor: number; // node budget
  updated: number;
}

const DRAFT_KEY = 'rbm.draft.v1';
const BUILDS_KEY = 'rbm.builds.v1';

function read<T>(key: string): T | null {
  try {
    const raw = localStorage.getItem(key);
    return raw ? (JSON.parse(raw) as T) : null;
  } catch {
    return null;
  }
}

function write(key: string, value: unknown): void {
  try {
    localStorage.setItem(key, JSON.stringify(value));
  } catch {
    // Storage full or blocked: the build still works for this session.
  }
}

function isBuild(b: unknown): b is SavedBuild {
  if (!b || typeof b !== 'object') return false;
  const x = b as SavedBuild;
  if (typeof x.id !== 'string' || typeof x.name !== 'string' || !x.graph) return false;
  // A damaged graph is dropped rather than crashing the editor.
  return !validateGraph(x.graph, MAX_NODE_BUDGET).some((i) => i.message.includes('damaged') || i.message.includes('Unknown node'));
}

export function clampProcessor(n: number): number {
  return Math.min(MAX_NODE_BUDGET, Math.max(BASE_NODE_BUDGET, Math.round(n) || BASE_NODE_BUDGET));
}

export function newBuild(templateKey = 'hunter'): SavedBuild {
  const t = TEMPLATES.find((x) => x.key === templateKey) ?? TEMPLATES[0];
  return { id: `b${Date.now().toString(36)}`, name: `My ${t.name}`, graph: t.make(), processor: BASE_NODE_BUDGET, updated: Date.now() };
}

export function loadDraft(): SavedBuild {
  const d = read<SavedBuild>(DRAFT_KEY);
  return d && isBuild(d) ? { ...d, processor: clampProcessor(d.processor) } : newBuild();
}

export function saveDraft(b: SavedBuild): void {
  write(DRAFT_KEY, b);
}

export function loadBuilds(): SavedBuild[] {
  const list = read<unknown[]>(BUILDS_KEY);
  return Array.isArray(list) ? list.filter(isBuild).map((b) => ({ ...b, processor: clampProcessor(b.processor) })) : [];
}

export function saveBuilds(list: SavedBuild[]): void {
  write(BUILDS_KEY, list);
}

// ---------- Moving local builds to an account ----------

const IMPORTED_KEY = 'rbm.imported.v1';

/** Builds saved in this browser before accounts existed, to upload once per account. */
export function localBuildsToImport(username: string): SavedBuild[] {
  const done = read<string[]>(IMPORTED_KEY) ?? [];
  return done.includes(username.toLowerCase()) ? [] : loadBuilds();
}

export function markImported(username: string): void {
  const done = read<string[]>(IMPORTED_KEY) ?? [];
  write(IMPORTED_KEY, [...new Set([...done, username.toLowerCase()])]);
}
