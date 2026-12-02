// Maze generator and checker for the map pool (spec 3: mirrored mazes, a hand-checked pool).
// Every map is built as one half plus its 180-degree rotation, so neither spawn has an advantage
// in layout. Usage:
//   npx tsx scripts/maps.ts <style> <seed>   print one map and its metrics
//   npx tsx scripts/maps.ts check            metrics for every map in the pool
// Styles: maze, rooms, arena, corridors.
import { MAP_POOL, mapMetrics } from '../packages/sim/src/index';

const N = 21;
type Grid = number[][]; // 1 = wall

function rng(seed: number) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const walls = (): Grid => Array.from({ length: N }, () => Array(N).fill(1));

/** Recursive-backtracker maze on odd cells. `straight` biases it to keep going the same way. */
function maze(r: () => number, straight = 0): Grid {
  const g = walls();
  const stack: [number, number, number][] = [[1, 1, -1]];
  g[1][1] = 0;
  const dirs = [[0, -2], [2, 0], [0, 2], [-2, 0]];
  while (stack.length) {
    const [x, y, last] = stack[stack.length - 1];
    const opts = dirs
      .map((d, i) => [d[0], d[1], i])
      .filter(([dx, dy]) => {
        const nx = x + dx, ny = y + dy;
        return nx > 0 && ny > 0 && nx < N - 1 && ny < N - 1 && g[ny][nx] === 1;
      });
    if (!opts.length) {
      stack.pop();
      continue;
    }
    const keep = opts.find((o) => o[2] === last);
    const [dx, dy, i] = keep && r() < straight ? keep : opts[Math.floor(r() * opts.length)];
    g[y + dy / 2][x + dx / 2] = 0;
    g[y + dy][x + dx] = 0;
    stack.push([x + dx, y + dy, i]);
  }
  return g;
}

/** Keep the top half (and the left half of the middle row), mirror it into the bottom half. */
function mirror(g: Grid): Grid {
  const f = walls();
  for (let y = 0; y < N; y++)
    for (let x = 0; x < N; x++) {
      const top = y < 10 || (y === 10 && x <= 10);
      f[y][x] = top ? g[y][x] : g[N - 1 - y][N - 1 - x];
    }
  return f;
}

/** Set a tile and its rotated twin. */
const set2 = (f: Grid, x: number, y: number, v: number) => {
  f[y][x] = v;
  f[N - 1 - y][N - 1 - x] = v;
};

function openLoops(f: Grid, r: () => number, count: number): void {
  let opened = 0;
  for (let guard = 0; opened < count && guard < 5000; guard++) {
    const x = 1 + Math.floor(r() * (N - 2)), y = 1 + Math.floor(r() * (N - 2));
    if ((x + y) % 2 === 0 || f[y][x] === 0) continue;
    set2(f, x, y, 0);
    opened++;
  }
}

function connected(f: Grid): boolean {
  const seen = new Set(['1,1']);
  const q = [[1, 1]];
  while (q.length) {
    const [x, y] = q.shift()!;
    for (const [dx, dy] of [[0, -1], [1, 0], [0, 1], [-1, 0]]) {
      const nx = x + dx, ny = y + dy, k = `${nx},${ny}`;
      if (f[ny][nx] === 0 && !seen.has(k)) {
        seen.add(k);
        q.push([nx, ny]);
      }
    }
  }
  let floor = 0;
  for (const row of f) for (const c of row) if (c === 0) floor++;
  return seen.size === floor;
}

function generate(style: string, seed: number): Grid {
  const r = rng(seed);
  let f: Grid;
  switch (style) {
    case 'maze':
      f = mirror(maze(r));
      openLoops(f, r, 14);
      break;
    case 'corridors':
      f = mirror(maze(r, 0.85));
      openLoops(f, r, 6);
      break;
    case 'rooms': {
      f = mirror(maze(r));
      openLoops(f, r, 6);
      // Carve 3x3 rooms (and their twins), away from the spawn corners.
      for (let k = 0; k < 3; k++) {
        const cx = 3 + 2 * Math.floor(r() * 7), cy = 3 + 2 * Math.floor(r() * 3);
        if (cx < 6 && cy < 6) continue;
        for (let y = cy - 1; y <= cy + 1; y++) for (let x = cx - 1; x <= cx + 1; x++) set2(f, x, y, 0);
      }
      break;
    }
    case 'arena': {
      // Open floor with pillars and short wall segments for cover.
      f = walls();
      for (let y = 1; y < N - 1; y++) for (let x = 1; x < N - 1; x++) f[y][x] = 0;
      for (let k = 0; k < 26; k++) {
        const x = 2 + 2 * Math.floor(r() * 8), y = 2 + 2 * Math.floor(r() * 5);
        const len = 1 + Math.floor(r() * 3);
        const horizontal = r() < 0.5;
        for (let i = 0; i < len; i++) {
          const wx = horizontal ? x + i : x, wy = horizontal ? y : y + i;
          if (wx < N - 1 && wy < N - 1 && !(wx <= 3 && wy <= 3)) set2(f, wx, wy, 1);
        }
      }
      break;
    }
    default:
      throw new Error(`Unknown style ${style}`);
  }
  // Spawn corners stay open.
  set2(f, 1, 1, 0);
  // So does the centre (see mapProblems).
  f[10][10] = 0;
  return f;
}

const arg = process.argv[2];
if (arg === 'check' || !arg) {
  for (const m of MAP_POOL) console.log(`${m.key.padEnd(10)} ${m.name.padEnd(14)} ${JSON.stringify(mapMetrics(m.map))}`);
} else {
  for (let seed = Number(process.argv[3] ?? 1); ; seed++) {
    const f = generate(arg, seed);
    if (!connected(f)) continue;
    const rows = f.map((row) => row.map((c) => (c ? '#' : '.')).join(''));
    console.log(`// ${arg}, seed ${seed}`);
    console.log(rows.map((r) => `  '${r}',`).join('\n'));
    break;
  }
}
