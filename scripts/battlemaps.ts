// Battle map builder: maps made of features (buildings with doorways, solid blocks, walls,
// crates, a river with bridges) instead of maze corridors. Every feature is placed together
// with its 180-degree twin, so both spawns see the same map. Usage:
//   npx tsx scripts/battlemaps.ts          print every design with its checks and metrics
//   npx tsx scripts/battlemaps.ts rows     print the designs as row arrays for maps.ts
import { mapMetrics, mapProblems, parseMap, spawnAt } from '../packages/sim/src/index';

const N = 25;
type Grid = number[][];

class Builder {
  g: Grid = Array.from({ length: N }, (_, y) => Array.from({ length: N }, (_, x) => (x === 0 || y === 0 || x === N - 1 || y === N - 1 ? 1 : 0)));
  private set(x: number, y: number, v: number) {
    this.g[y][x] = v;
    this.g[N - 1 - y][N - 1 - x] = v;
  }
  /** A building: walls round the edge, open inside, with doorways. */
  building(x0: number, y0: number, x1: number, y1: number, doors: [number, number][]) {
    for (let x = x0; x <= x1; x++) for (let y = y0; y <= y1; y++) if (x === x0 || x === x1 || y === y0 || y === y1) this.set(x, y, 1);
    for (const [x, y] of doors) this.set(x, y, 0);
    return this;
  }
  /** A solid block: a building you cannot enter, a rock, a stack of containers. */
  block(x0: number, y0: number, x1: number, y1: number) {
    for (let x = x0; x <= x1; x++) for (let y = y0; y <= y1; y++) this.set(x, y, 1);
    return this;
  }
  /** A straight wall, horizontal or vertical. */
  wall(x0: number, y0: number, x1: number, y1: number) {
    return this.block(Math.min(x0, x1), Math.min(y0, y1), Math.max(x0, x1), Math.max(y0, y1));
  }
  /** Water: robots cannot drive through it, but can see and shoot across it. */
  water(x0: number, y0: number, x1: number, y1: number) {
    for (let x = Math.min(x0, x1); x <= Math.max(x0, x1); x++) for (let y = Math.min(y0, y1); y <= Math.max(y0, y1); y++) this.set(x, y, 2);
    return this;
  }
  crates(...at: [number, number][]) {
    for (const [x, y] of at) this.set(x, y, 1);
    return this;
  }
  open(...at: [number, number][]) {
    for (const [x, y] of at) this.set(x, y, 0);
    return this;
  }
  rows(): string[] {
    return this.g.map((r) => r.map((c) => (c === 1 ? '#' : c === 2 ? '~' : '.')).join(''));
  }
}

export const DESIGNS: { key: string; name: string; about: string; build: () => Builder }[] = [
  {
    key: 'depot',
    name: 'Depot',
    about: 'Two warehouses, container rows and a crate-strewn yard in the middle.',
    build: () =>
      new Builder()
        .building(3, 4, 9, 9, [[6, 9], [9, 6], [3, 7]]) // warehouse with three doors
        .block(14, 2, 18, 3) // office
        .wall(12, 6, 12, 9) // container row
        .wall(15, 7, 19, 7)
        .crates([2, 12], [5, 12], [8, 12], [10, 11], [11, 3], [20, 10], [21, 10], [17, 11])
        .wall(6, 15, 8, 15) // containers by the yard (and their twins)
        .crates([10, 14], [15, 13])
        .open([12, 12]),
  },
  {
    key: 'crossing',
    name: 'Crossing',
    about: 'A river splits the map: you can shoot across it, but only cross by three bridges.',
    build: () =>
      new Builder()
        .water(1, 11, 23, 13) // the river, three tiles wide: see and shoot across, cross only by bridge
        .open([2, 11], [3, 11], [2, 12], [3, 12], [2, 13], [3, 13]) // west bridge (its twin is the east bridge)
        .open([12, 11], [12, 12], [12, 13]) // centre bridge
        .building(5, 3, 9, 7, [[7, 7], [9, 5]]) // a house on each bank
        .crates([4, 9], [11, 9], [13, 9], [17, 8], [18, 8], [20, 5], [15, 4])
        .crates([10, 10], [14, 10], [6, 10]) // cover at the bridge heads
        .wall(16, 4, 16, 6),
  },
  {
    key: 'ruins',
    name: 'Ruins',
    about: 'Broken buildings with walls missing. Lots of half-cover, few long sight lines.',
    build: () =>
      new Builder()
        .building(3, 3, 8, 8, [[5, 3], [8, 5], [8, 6], [3, 7], [6, 8]])
        .building(13, 2, 19, 6, [[16, 6], [13, 4], [19, 3], [17, 2]])
        .wall(10, 9, 10, 11)
        .wall(2, 12, 5, 12)
        .crates([11, 6], [15, 9], [16, 9], [7, 11], [20, 10], [21, 8])
        .open([12, 12]),
  },
  {
    key: 'plaza',
    name: 'Plaza',
    about: 'An open square ringed by buildings, with alleys round the back.',
    build: () =>
      new Builder()
        .block(3, 3, 6, 6) // town blocks round the square
        .block(9, 2, 13, 5)
        .block(16, 3, 20, 7)
        .block(2, 9, 5, 13)
        .crates([11, 11], [13, 11]) // fountain corners round the centre
        .crates([8, 8], [16, 8]),
  },
  {
    key: 'outskirts',
    name: 'Outskirts',
    about: 'Fields with fences, clumps of trees and a farmhouse. Long views, scattered cover.',
    build: () =>
      new Builder()
        .building(4, 4, 8, 7, [[6, 7], [8, 5]]) // farmhouse
        .wall(11, 3, 15, 3) // fences with gaps
        .wall(17, 6, 17, 9)
        .wall(3, 11, 7, 11)
        .block(13, 7, 14, 8) // tree clumps
        .block(20, 3, 21, 4)
        .block(9, 10, 10, 10)
        .crates([2, 15], [19, 12])
        .open([12, 12]),
  },
];

/** Share of floor tiles within 2 tiles (any direction) of a wall that is not the outer border. */
export function coverShare(map: ReturnType<typeof parseMap>): number {
  const { width: w, height: h, tiles } = map;
  const inner = (x: number, y: number) => x > 0 && y > 0 && x < w - 1 && y < h - 1 && tiles[y * w + x] === 1;
  let floor = 0, near = 0;
  for (let y = 1; y < h - 1; y++)
    for (let x = 1; x < w - 1; x++) {
      if (tiles[y * w + x] !== 0) continue;
      floor++;
      let hit = false;
      for (let dy = -2; dy <= 2 && !hit; dy++) for (let dx = -2; dx <= 2 && !hit; dx++) if (inner(x + dx, y + dy)) hit = true;
      if (hit) near++;
    }
  return near / floor;
}

export const SPAWNS = [spawnAt(1, 1, 270), spawnAt(N - 2, N - 2, 90)] as const;

if (process.argv[1]?.endsWith('battlemaps.ts')) {
  for (const d of DESIGNS) {
    const rows = d.build().rows();
    const map = parseMap(rows, [SPAWNS[0], SPAWNS[1]]);
    if (process.argv[2] === 'rows') {
      console.log(`// ${d.name} (scripts/battlemaps.ts)\nexport const ${d.key.toUpperCase()}_ROWS: string[] = [\n${rows.map((r) => `  '${r}',`).join('\n')}\n];\n`);
    } else {
      console.log(`== ${d.name}: problems ${JSON.stringify(mapProblems(map))} metrics ${JSON.stringify(mapMetrics(map))} cover ${(coverShare(map) * 100).toFixed(0)}%`);
      console.log(rows.map((r, y) => `${String(y).padStart(2)} ${r}`).join('\n'));
    }
  }
}
