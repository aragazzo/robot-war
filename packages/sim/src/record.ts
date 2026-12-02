// Match records: everything needed to run, store and replay a match (spec 9: "a replay is just
// builds + maze + seed"). The server runs a record to decide a ranked or challenge match; the
// client runs the same record again to watch it, and checks it got the same stateHash.
import { MAX_NODE_BUDGET, compileGraph, type BrainGraph } from './graph';
import { MAP_POOL, mapByKey } from './maps';
import type { Loadout } from './progression';
import { runMatch } from './sim';
import { SIM_VERSION, type GameMap, type MatchOutput } from './types';

/** A robot as it was when the match was made: brain, loadout and level are frozen. */
export interface Snapshot {
  name: string; // build name
  owner: string; // username, or a bot's name
  level: number;
  graph: BrainGraph;
  loadout: Loadout;
  budget: number; // node budget the graph was checked against
}

export interface MatchRecord {
  simVersion: string;
  seed: number;
  map: string; // a key in MAP_POOL
  swap: boolean; // robot A starts at the second spawn
  a: Snapshot;
  b: Snapshot;
}

/** The map for a seed: bit 0 of the seed picks the spawn side, the rest picks the map. */
export function mapForSeed(seed: number): { map: string; swap: boolean } {
  return { map: MAP_POOL[(seed >>> 1) % MAP_POOL.length].key, swap: (seed & 1) === 1 };
}

export function recordMap(r: MatchRecord): GameMap {
  const info = mapByKey(r.map);
  if (!info) throw new Error(`Unknown map ${r.map}`);
  const map = info.map;
  return r.swap ? { ...map, spawns: [map.spawns[1], map.spawns[0]] } : map;
}

export function playRecord(r: MatchRecord): MatchOutput {
  const build = (s: Snapshot) => ({
    name: s.name,
    stats: s.loadout.stats,
    gun: s.loadout.gun,
    modules: s.loadout.modules,
    brain: compileGraph(s.graph, Math.min(MAX_NODE_BUDGET, Math.max(s.budget, 1))),
  });
  return runMatch({ simVersion: r.simVersion, seed: r.seed, map: recordMap(r), builds: [build(r.a), build(r.b)] });
}

export function canReplay(r: MatchRecord): boolean {
  return r.simVersion === SIM_VERSION && mapByKey(r.map) !== undefined;
}
