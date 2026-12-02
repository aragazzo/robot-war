import { TILE, type GameMap, type Pose } from './types';

/** Tile-center pose helper. */
export function spawnAt(tx: number, ty: number, heading: number): Pose {
  return { x: tx * TILE + TILE / 2, y: ty * TILE + TILE / 2, heading };
}

/** Build a map from text rows: '#' is wall, '~' is water, anything else is floor. */
export function parseMap(rows: string[], spawns: [Pose, Pose]): GameMap {
  const width = rows[0].length;
  const tiles: number[] = [];
  for (const row of rows) {
    if (row.length !== width) throw new Error('Map rows must all be the same length');
    for (const ch of row) tiles.push(ch === '#' ? 1 : ch === '~' ? 2 : 0);
  }
  return { width, height: rows.length, tiles, spawns };
}

// The M1 map: 21 x 21, rotationally symmetric (first generated with a maze script, seed 7; centre opened in M5).
export const M1_MAP_ROWS: string[] = [
  '#####################',
  '#.........#.#.......#',
  '#####.#.#.#.#.#.###.#',
  '#.....#.#.#...#.....#',
  '#.#####.#.#.#.#.#.###',
  '#.....#.....#.#.....#',
  '#####.#.###.#######.#',
  '#.#.......#.....#...#',
  '#.#.###.#.#####.#.#.#',
  '#.#...#.#.......#.#.#',
  '#.###.#.#...#.#.###.#',
  '#.#.#.......#.#...#.#',
  '#.#.#.#####.#.###.#.#',
  '#...#.....#.......#.#',
  '#.#######.###.#.#####',
  '#.....#.#.....#.....#',
  '###.#.#.#.#.#.#####.#',
  '#.....#...#.#.#.....#',
  '#.###.#.#.#.#.#.#####',
  '#.......#.#.........#',
  '#####################',
];

/** Opposite corners, facing away from each other. */
export const M1_MAP: GameMap = parseMap(M1_MAP_ROWS, [spawnAt(1, 1, 270), spawnAt(19, 19, 90)]);

// ---------- Map pool (spec 3) ----------

export interface MapInfo {
  key: string;
  name: string;
  about: string;
  map: GameMap;
}

/** Both spawns: opposite corners, facing away from each other. */
/** Spawns for a map of this size: opposite corners, facing away from each other. */
export function spawnsFor(width: number, height: number): [Pose, Pose] {
  return [spawnAt(1, 1, 270), spawnAt(width - 2, height - 2, 90)];
}

// Battle maps (made after M5: "less like a maze, more like a map"). 25 x 25, built from features
// with scripts/battlemaps.ts: buildings with doorways, solid blocks, walls, crates, a river.
// Depot (scripts/battlemaps.ts)
export const DEPOT_ROWS: string[] = [
  '#########################',
  '#.......................#',
  '#.............#####.....#',
  '#..........#..#####.....#',
  '#..#######..............#',
  '#..#.....#..............#',
  '#..#........#...........#',
  '#........#..#..#####....#',
  '#..#.....#..#...........#',
  '#..###.###..#...###.....#',
  '#.............#.....##..#',
  '#........##......#......#',
  '#.#..#..#.......#..#..#.#',
  '#......#......##........#',
  '#..##.....#.............#',
  '#.....###...#..###.###..#',
  '#...........#..#.....#..#',
  '#....#####..#..#........#',
  '#...........#........#..#',
  '#..............#.....#..#',
  '#..............#######..#',
  '#.....#####..#..........#',
  '#.....#####.............#',
  '#.......................#',
  '#########################',
];

// Crossing (scripts/battlemaps.ts)
export const CROSSING_ROWS: string[] = [
  '#########################',
  '#.......................#',
  '#.......................#',
  '#....#####..............#',
  '#....#...#.....##.......#',
  '#....#..........#...#...#',
  '#....#...#......#.......#',
  '#....##.##..............#',
  '#................##.....#',
  '#...#......#.#..........#',
  '#.....#...#...#.........#',
  '#~..~~~~~~~~.~~~~~~~~..~#',
  '#~..~~~~~~~~.~~~~~~~~..~#',
  '#~..~~~~~~~~.~~~~~~~~..~#',
  '#.........#...#...#.....#',
  '#..........#.#......#...#',
  '#.....##................#',
  '#..............##.##....#',
  '#.......#......#...#....#',
  '#...#...#..........#....#',
  '#.......##.....#...#....#',
  '#..............#####....#',
  '#.......................#',
  '#.......................#',
  '#########################',
];

// Ruins (scripts/battlemaps.ts)
export const RUINS_ROWS: string[] = [
  '#########################',
  '#.......................#',
  '#............####.##....#',
  '#..##.###....#..........#',
  '#..#....#..........#....#',
  '#..#.........#.....#....#',
  '#..#.......#.###.###....#',
  '#.......#...............#',
  '#..###.##............#..#',
  '#.........#....##.......#',
  '#.........#.........#...#',
  '#......#..#.............#',
  '#.####.............####.#',
  '#.............#..#......#',
  '#...#.........#.........#',
  '#.......##....#.........#',
  '#..#............##.###..#',
  '#...............#.......#',
  '#....###.###.#.......#..#',
  '#....#.....#.........#..#',
  '#....#..........#....#..#',
  '#..........#....###.##..#',
  '#....##.####............#',
  '#.......................#',
  '#########################',
];

// Plaza (scripts/battlemaps.ts)
export const PLAZA_ROWS: string[] = [
  '#########################',
  '#.......................#',
  '#........#####..........#',
  '#..####..#####..#####...#',
  '#..####..#####..#####...#',
  '#..####..#####..#####...#',
  '#..####.........#####...#',
  '#...............#####...#',
  '#.......#.......#.......#',
  '#.####..................#',
  '#.####..................#',
  '#.####.....#.#.....####.#',
  '#.####.............####.#',
  '#.####.....#.#.....####.#',
  '#..................####.#',
  '#..................####.#',
  '#.......#.......#.......#',
  '#...#####...............#',
  '#...#####.........####..#',
  '#...#####..#####..####..#',
  '#...#####..#####..####..#',
  '#...#####..#####..####..#',
  '#..........#####........#',
  '#.......................#',
  '#########################',
];

// Outskirts (scripts/battlemaps.ts)
export const OUTSKIRTS_ROWS: string[] = [
  '#########################',
  '#.......................#',
  '#.......................#',
  '#..........#####....##..#',
  '#...#####...........##..#',
  '#...#...................#',
  '#...#...#........#......#',
  '#...##.##....##..#......#',
  '#............##..#......#',
  '#................#....#.#',
  '#........##.............#',
  '#..#####................#',
  '#....#.............#....#',
  '#................#####..#',
  '#.............##........#',
  '#.#....#................#',
  '#......#..##............#',
  '#......#..##....##.##...#',
  '#......#........#...#...#',
  '#...................#...#',
  '#..##...........#####...#',
  '#..##....#####..........#',
  '#.......................#',
  '#.......................#',
  '#########################',
];

const battle = (rows: string[]) => parseMap(rows, spawnsFor(rows[0].length, rows.length));

export const MAP_POOL: MapInfo[] = [
  { key: 'depot', name: 'Depot', about: 'Two warehouses, container rows and a crate-strewn yard in the middle.', map: battle(DEPOT_ROWS) },
  { key: 'crossing', name: 'Crossing', about: 'A river splits the map: you can shoot across it, but only cross by three bridges.', map: battle(CROSSING_ROWS) },
  { key: 'ruins', name: 'Ruins', about: 'Broken buildings with walls missing. Lots of half-cover, few long sight lines.', map: battle(RUINS_ROWS) },
  { key: 'plaza', name: 'Plaza', about: 'An open square ringed by buildings, with alleys round the back.', map: battle(PLAZA_ROWS) },
  { key: 'outskirts', name: 'Outskirts', about: 'Fields with fences, clumps of trees and a farmhouse. Long views, scattered cover.', map: battle(OUTSKIRTS_ROWS) },
];

export function mapByKey(key: string): MapInfo | undefined {
  return MAP_POOL.find((m) => m.key === key);
}

export interface MapMetrics {
  floor: number;
  deadEnds: number;
  loops: number; // independent cycles: edges - floor tiles + 1
  spawnPath: number; // shortest walk between spawns, in tiles
  longestSight: number; // longest straight run of floor, in tiles
}

/** Problems that make a map unfit for the pool; empty when it is fine. */
export function mapProblems(m: GameMap): string[] {
  const out: string[] = [];
  const { width: w, height: h, tiles } = m;
  const at = (x: number, y: number) => tiles[y * w + x];
  for (let x = 0; x < w; x++) if (at(x, 0) !== 1 || at(x, h - 1) !== 1) out.push('border has a gap');
  for (let y = 0; y < h; y++) if (at(0, y) !== 1 || at(w - 1, y) !== 1) out.push('border has a gap');
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) if (at(x, y) !== at(w - 1 - x, h - 1 - y)) out.push('not rotationally symmetric');
  const [a, b] = m.spawns;
  const ta = { x: Math.floor(a.x / TILE), y: Math.floor(a.y / TILE) };
  const tb = { x: Math.floor(b.x / TILE), y: Math.floor(b.y / TILE) };
  if (at(ta.x, ta.y) !== 0 || at(tb.x, tb.y) !== 0) out.push('a spawn is in a wall');
  if (ta.x !== w - 1 - tb.x || ta.y !== h - 1 - tb.y || (a.heading + 180) % 360 !== b.heading) out.push('spawns are not mirrored');
  const dist = bfs(m, ta.x, ta.y);
  if (tiles.some((t, i) => t === 0 && dist[i] < 0)) out.push('some floor is unreachable');
  // Robots in mirrored positions always have the centre point between them: if it were a wall,
  // two robots following mirrored routes could never see each other.
  if (at(Math.floor(w / 2), Math.floor(h / 2)) !== 0) out.push('centre tile is a wall');
  return [...new Set(out)];
}

function bfs(m: GameMap, sx: number, sy: number): Int32Array {
  const { width: w, height: h, tiles } = m;
  const dist = new Int32Array(w * h).fill(-1);
  dist[sy * w + sx] = 0;
  const q = [sy * w + sx];
  for (let i = 0; i < q.length; i++) {
    const c = q[i];
    const x = c % w, y = (c - x) / w;
    for (const [dx, dy] of [[0, -1], [1, 0], [0, 1], [-1, 0]]) {
      const nx = x + dx, ny = y + dy;
      if (nx < 0 || ny < 0 || nx >= w || ny >= h) continue;
      const n = ny * w + nx;
      if (tiles[n] === 0 && dist[n] < 0) {
        dist[n] = dist[c] + 1;
        q.push(n);
      }
    }
  }
  return dist;
}

export function mapMetrics(m: GameMap): MapMetrics {
  const { width: w, height: h, tiles } = m;
  const open = (x: number, y: number) => x >= 0 && y >= 0 && x < w && y < h && tiles[y * w + x] === 0;
  let floor = 0, deadEnds = 0, edges = 0, longestSight = 0;
  for (let y = 0; y < h; y++)
    for (let x = 0; x < w; x++) {
      if (!open(x, y)) continue;
      floor++;
      const n = [open(x, y - 1), open(x + 1, y), open(x, y + 1), open(x - 1, y)].filter(Boolean).length;
      if (n === 1) deadEnds++;
      if (open(x + 1, y)) edges++;
      if (open(x, y + 1)) edges++;
      let run = 1;
      while (open(x + run, y)) run++;
      let col = 1;
      while (open(x, y + col)) col++;
      longestSight = Math.max(longestSight, run, col);
    }
  const [a, b] = m.spawns;
  const dist = bfs(m, Math.floor(a.x / TILE), Math.floor(a.y / TILE));
  return { floor, deadEnds, loops: edges - floor + 1, spawnPath: dist[Math.floor(b.y / TILE) * w + Math.floor(b.x / TILE)], longestSight };
}

