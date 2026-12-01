// Builds kept in this browser (local practice only; accounts and server storage come in M4).
// Every storage access is wrapped: private windows and blocked storage must not break the page.
import {
  BASE_NODE_BUDGET,
  GUN_TRACKS,
  MAX_LEVEL,
  MAX_NODE_BUDGET,
  START_CREDITS,
  STAT_KEYS,
  STAT_TRACKS,
  TEMPLATES,
  newProfile,
  validateGraph,
  type BrainGraph,
  type GunKey,
  type Module,
  type Profile,
} from '@rbm/sim';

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

// ---------- Robot profile (level, credits, upgrades) ----------

const PROFILE_KEY = 'rbm.profile.v1';

/** Load the profile, filling in anything missing from a fresh one, so old or damaged data cannot crash the Garage. */
export function loadProfile(): Profile {
  const fresh = newProfile();
  const p = read<Partial<Profile>>(PROFILE_KEY);
  if (!p || p.version !== 1) return fresh;
  const num = (v: unknown, d: number, max = Number.MAX_SAFE_INTEGER) =>
    typeof v === 'number' && Number.isFinite(v) ? Math.min(max, Math.max(0, Math.floor(v))) : d;
  const out = fresh;
  out.level = Math.max(1, num(p.level, 1, MAX_LEVEL));
  out.xp = num(p.xp, 0);
  out.credits = num(p.credits, START_CREDITS);
  for (const k of STAT_KEYS) out.stats[k] = num(p.stats?.[k], 0, STAT_TRACKS[k].values.length - 1);
  for (const g of Object.keys(out.guns) as GunKey[]) {
    out.guns[g].owned = g === 'blaster' || p.guns?.[g]?.owned === true;
    for (const t of GUN_TRACKS[g]) out.guns[g].tiers[t.key] = num(p.guns?.[g]?.tiers?.[t.key], 0, t.values.length - 1);
  }
  out.gun = p.gun && out.guns[p.gun]?.owned ? p.gun : 'blaster';
  const mods = (x: unknown) => (Array.isArray(x) ? x.filter((m): m is Module => m === 'shield' || m === 'repair') : []);
  out.modulesOwned = [...new Set(mods(p.modulesOwned))];
  out.modules = [...new Set(mods(p.modules))].filter((m) => out.modulesOwned.includes(m));
  out.record = { wins: num(p.record?.wins, 0), losses: num(p.record?.losses, 0), draws: num(p.record?.draws, 0) };
  out.beaten = Array.isArray(p.beaten) ? p.beaten.filter((b) => typeof b === 'string') : [];
  return out;
}

export function saveProfile(p: Profile): void {
  write(PROFILE_KEY, p);
}

const SEED_KEY = 'rbm.matches.v1';

/** A fresh seed for each challenge fight, so repeat fights play out differently. */
export function nextSeed(): number {
  const n = (read<number>(SEED_KEY) ?? 0) + 1;
  write(SEED_KEY, n);
  return (n * 2654435761) >>> 0;
}
