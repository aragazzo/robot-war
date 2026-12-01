// Generates a 21x21 rotationally symmetric maze. Usage: node scripts/gen-map.mjs [seed]
const N = 21;
function rng(seed) { let a = seed >>> 0; return () => { a = (a + 0x6d2b79f5) >>> 0; let t = a; t = Math.imul(t ^ (t >>> 15), t | 1); t ^= t + Math.imul(t ^ (t >>> 7), t | 61); return ((t ^ (t >>> 14)) >>> 0) / 4294967296; }; }
function gen(seed) {
  const r = rng(seed);
  const g = Array.from({ length: N }, () => Array(N).fill(1));
  const stack = [[1, 1]]; g[1][1] = 0;
  while (stack.length) {
    const [x, y] = stack[stack.length - 1];
    const opts = [[0, -2], [2, 0], [0, 2], [-2, 0]].filter(([dx, dy]) => { const nx = x + dx, ny = y + dy; return nx > 0 && ny > 0 && nx < N - 1 && ny < N - 1 && g[ny][nx] === 1; });
    if (!opts.length) { stack.pop(); continue; }
    const [dx, dy] = opts[Math.floor(r() * opts.length)];
    g[y + dy / 2][x + dx / 2] = 0; g[y + dy][x + dx] = 0; stack.push([x + dx, y + dy]);
  }
  const f = Array.from({ length: N }, () => Array(N).fill(1));
  for (let y = 0; y < N; y++) for (let x = 0; x < N; x++) { const top = y < 10 || (y === 10 && x <= 10); f[y][x] = top ? g[y][x] : g[N - 1 - y][N - 1 - x]; }
  // extra symmetric openings for loops
  let opened = 0, guard = 0;
  while (opened < 8 && guard++ < 1000) {
    const x = 1 + Math.floor(r() * (N - 2)), y = 1 + Math.floor(r() * (N - 2));
    if ((x + y) % 2 === 0 || f[y][x] === 0) continue;
    f[y][x] = 0; f[N - 1 - y][N - 1 - x] = 0; opened++;
  }
  return f;
}
function connected(f) {
  const seen = new Set(['1,1']); const q = [[1, 1]];
  while (q.length) { const [x, y] = q.shift(); for (const [dx, dy] of [[0, -1], [1, 0], [0, 1], [-1, 0]]) { const nx = x + dx, ny = y + dy, k = nx + ',' + ny; if (f[ny][nx] === 0 && !seen.has(k)) { seen.add(k); q.push([nx, ny]); } } }
  let floor = 0; for (const row of f) for (const c of row) if (c === 0) floor++;
  return seen.size === floor;
}
let seed = Number(process.argv[2] ?? 1);
for (; ; seed++) { const f = gen(seed); if (connected(f)) { console.error('seed', seed); console.log(f.map(r => r.map(c => (c ? '#' : '.')).join('')).join('\n')); break; } }
