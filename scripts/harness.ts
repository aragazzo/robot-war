// Balance harness (spec 9): runs thousands of build-vs-build matches offline to find
// overpowered combinations. Usage:
//   npx tsx scripts/harness.ts [level=6] [opponentsPerBuild=24] [--json out.json]
// Every build has the same power to spend, so differences come from choices, not budget.
// Each pairing is played on every maze from both spawn sides.
import { writeFileSync } from 'node:fs';
import {
  GUN_TRACKS,
  MAP_POOL,
  SIM_VERSION,
  STAT_TRACKS,
  TEMPLATES,
  botPower,
  compileGraph,
  loadoutOf,
  lockedNodes,
  moduleSlots,
  newProfile,
  powerUsed,
  runMatch,
  tierPower,
  validateGraph,
  type Brain,
  type GunKey,
  type Loadout,
  type Module,
  type StatKey,
} from '../packages/sim/src/index';

const level = Number(process.argv[2] ?? 6);
const perBuild = Number(process.argv[3] ?? 24);
const jsonOut = process.argv.includes('--json') ? process.argv[process.argv.indexOf('--json') + 1] : null;

const FOCUS: Record<string, StatKey[]> = {
  offense: ['reaction', 'sensorRange', 'fov'],
  defense: ['hull', 'armor', 'reaction'],
  mobility: ['moveSpeed', 'turnSpeed', 'reaction'],
};

interface Entry {
  id: string;
  brain: string;
  gun: GunKey;
  mods: string;
  focus: string;
  loadout: Loadout;
  compiled: Brain;
}

function makeBuild(brain: string, gun: GunKey, mods: Module[], focus: string): Entry | null {
  const p = newProfile();
  p.level = level;
  p.gun = gun;
  p.guns[gun].owned = true;
  p.modulesOwned = mods;
  p.modules = mods;
  if (mods.length > moduleSlots(level)) return null;
  if (gun !== 'blaster' && level < 3) return null;
  const budget = botPower(level);
  const stats = FOCUS[focus];
  const gunKeys = GUN_TRACKS[gun].map((t) => t.key).slice(0, 2);
  for (let progressed = true; progressed; ) {
    progressed = false;
    for (const k of stats) {
      const t = p.stats[k] + 1;
      if (t < STAT_TRACKS[k].values.length && powerUsed(p) + tierPower(STAT_TRACKS[k], t) <= budget) (p.stats[k] = t), (progressed = true);
    }
    for (const k of gunKeys) {
      const t = p.guns[gun].tiers[k] + 1;
      if (t < GUN_TRACKS[gun].find((x) => x.key === k)!.values.length && powerUsed(p) + t <= budget) (p.guns[gun].tiers[k] = t), (progressed = true);
    }
  }
  const graph = TEMPLATES.find((t) => t.key === brain)!.make();
  const loadout = loadoutOf(p);
  // Only builds a player could actually run: brain fits the robot's modules and unlocked nodes.
  const issues = validateGraph(graph, 40, { modules: loadout.modules, locked: lockedNodes(level) });
  if (issues.some((i) => i.level === 'error')) return null;
  return { id: `${brain}/${gun}/${mods.join('+') || 'none'}/${focus}`, brain, gun, mods: mods.join('+') || 'none', focus, loadout, compiled: compileGraph(graph, 40) };
}

const builds: Entry[] = [];
for (const brain of ['hunter', 'camper', 'survivor', 'skirmisher', 'guardian', 'medic'])
  for (const gun of ['blaster', 'scatter', 'pulse'] as GunKey[])
    for (const mods of [[], ['shield'], ['repair'], ['shield', 'repair']] as Module[][])
      for (const focus of Object.keys(FOCUS)) {
        const b = makeBuild(brain, gun, mods, focus);
        if (b) builds.push(b);
      }

let r = 987654321;
const rnd = (n: number) => {
  r = (Math.imul(r, 1103515245) + 12345) >>> 0;
  return r % n;
};

interface Tally {
  w: number;
  l: number;
  d: number;
}
const tally = () => ({ w: 0, l: 0, d: 0 });
const perEntry = new Map<string, Tally>(builds.map((b) => [b.id, tally()]));
const perMap = new Map<string, { a: number; b: number; d: number; ticks: number; n: number }>(MAP_POOL.map((m) => [m.key, { a: 0, b: 0, d: 0, ticks: 0, n: 0 }]));
// Matchup tables: how dimension X of robot A does against dimension Y of robot B.
const matchups = new Map<string, Tally>();
const bump = (key: string, result: 'w' | 'l' | 'd') => {
  const t = matchups.get(key) ?? tally();
  t[result]++;
  matchups.set(key, t);
};
const drawsByPair = new Map<string, number>();
const t0 = Date.now();
let matches = 0;

for (const a of builds) {
  for (let k = 0; k < perBuild; k++) {
    const b = builds[rnd(builds.length)];
    if (b === a) continue;
    for (const m of MAP_POOL) {
      for (const swap of [false, true]) {
        const map = swap ? { ...m.map, spawns: [m.map.spawns[1], m.map.spawns[0]] as typeof m.map.spawns } : m.map;
        const out = runMatch({
          simVersion: SIM_VERSION,
          seed: matches + 1,
          map,
          builds: [
            { name: a.id, ...a.loadout, brain: a.compiled },
            { name: b.id, ...b.loadout, brain: b.compiled },
          ],
        });
        matches++;
        const ta = perEntry.get(a.id)!;
        const tb = perEntry.get(b.id)!;
        if (out.winner === 'draw') (ta.d++, tb.d++);
        else if (out.winner === 0) (ta.w++, tb.l++);
        else (ta.l++, tb.w++);
        const ra = out.winner === 'draw' ? 'd' : out.winner === 0 ? 'w' : 'l';
        const rb = ra === 'w' ? 'l' : ra === 'l' ? 'w' : 'd';
        for (const [x, y, res] of [[a, b, ra], [b, a, rb]] as const) {
          bump(`gun:${x.gun}|gun:${y.gun}`, res);
          bump(`gun:${x.gun}|focus:${y.focus}`, res);
          bump(`focus:${x.focus}|focus:${y.focus}`, res);
          bump(`brain:${x.brain}|brain:${y.brain}`, res);
        }
        if (out.winner === 'draw') {
          const k = `${m.key} ${[a.brain, b.brain].sort().join('-')} ${out.reason}`;
          drawsByPair.set(k, (drawsByPair.get(k) ?? 0) + 1);
        }
        // Spawn advantage: did the robot at the map's first spawn win?
        const pm = perMap.get(m.key)!;
        const firstSpawnWon = out.winner === 'draw' ? null : (out.winner === 0) !== swap;
        if (firstSpawnWon === null) pm.d++;
        else if (firstSpawnWon) pm.a++;
        else pm.b++;
        pm.ticks += out.endTick;
        pm.n++;
      }
    }
  }
}

const rate = (t: Tally) => (t.w + t.d / 2) / Math.max(1, t.w + t.l + t.d);
const pct = (x: number) => `${(x * 100).toFixed(1)}%`;

function byDim(dim: keyof Entry) {
  const groups = new Map<string, Tally>();
  for (const b of builds) {
    const g = groups.get(String(b[dim])) ?? tally();
    const t = perEntry.get(b.id)!;
    g.w += t.w;
    g.l += t.l;
    g.d += t.d;
    groups.set(String(b[dim]), g);
  }
  return [...groups.entries()].map(([k, t]) => ({ key: k, rate: rate(t), games: t.w + t.l + t.d })).sort((x, y) => y.rate - x.rate);
}

const ranked = builds.map((b) => ({ id: b.id, rate: rate(perEntry.get(b.id)!), games: Object.values(perEntry.get(b.id)!).reduce((a, c) => a + c, 0) })).sort((x, y) => y.rate - x.rate);
const report = {
  level,
  builds: builds.length,
  matches,
  seconds: (Date.now() - t0) / 1000,
  dims: Object.fromEntries((['gun', 'brain', 'mods', 'focus'] as const).map((d) => [d, byDim(d)])),
  maps: [...perMap.entries()].map(([k, v]) => ({
    map: k,
    firstSpawnWins: pct(v.a / Math.max(1, v.a + v.b)),
    draws: pct(v.d / Math.max(1, v.n)),
    avgSeconds: (v.ticks / Math.max(1, v.n) / 20).toFixed(0),
  })),
  matchups: Object.fromEntries([...matchups.entries()].map(([k, t]) => [k, { rate: rate(t), games: t.w + t.l + t.d }])),
  topDraws: [...drawsByPair.entries()].sort((x, y) => y[1] - x[1]).slice(0, 12),
  top: ranked.slice(0, 8),
  bottom: ranked.slice(-5),
};

console.log(`Level ${level}: ${builds.length} builds, ${matches} matches in ${report.seconds.toFixed(0)} s`);
for (const [d, rows] of Object.entries(report.dims)) console.log(`${d.padEnd(6)} ${rows.map((x) => `${x.key} ${pct(x.rate)}`).join(' | ')}`);
console.log('maps   ' + report.maps.map((m) => `${m.map}: first spawn ${m.firstSpawnWins}, draws ${m.draws}, ~${m.avgSeconds}s`).join(' | '));
const table = (rowDim: string, colDim: string) => {
  const rows = [...new Set([...matchups.keys()].filter((k) => k.startsWith(`${rowDim}:`) && k.includes(`|${colDim}:`)).map((k) => k.split('|')[0].split(':')[1]))];
  const cols = [...new Set([...matchups.keys()].filter((k) => k.startsWith(`${rowDim}:`) && k.includes(`|${colDim}:`)).map((k) => k.split('|')[1].split(':')[1]))];
  console.log(`${rowDim} vs ${colDim}`.padEnd(18) + cols.map((c) => c.padStart(10)).join(''));
  for (const r of rows) console.log(`  ${r}`.padEnd(18) + cols.map((c) => pct(rate(matchups.get(`${rowDim}:${r}|${colDim}:${c}`) ?? tally())).padStart(10)).join(''));
};
table('gun', 'gun');
table('gun', 'focus');
table('focus', 'focus');
console.log('draws  ' + report.topDraws.map(([k, n]) => `${k}: ${n}`).join(' | '));
console.log('top    ' + report.top.map((x) => `${x.id} ${pct(x.rate)}`).join('\n       '));
console.log('bottom ' + report.bottom.map((x) => `${x.id} ${pct(x.rate)}`).join('\n       '));
// Brains are what players design, so template brains may differ in strength. What should not
// happen is one loadout (gun, modules, stats) towering over the others on the same brain.
const outliers: string[] = [];
for (const brain of new Set(builds.map((b) => b.brain))) {
  const mine = ranked.filter((x) => x.id.startsWith(`${brain}/`));
  const avg = mine.reduce((a, x) => a + x.rate, 0) / mine.length;
  for (const x of mine) if (x.rate - avg > 0.2) outliers.push(`${x.id} ${pct(x.rate)} (brain average ${pct(avg)})`);
}
console.log(outliers.length ? `FLAG: loadouts 20+ points above their brain's average:\n       ${outliers.join('\n       ')}` : 'No loadout is 20+ points above its brain average.');
if (jsonOut) writeFileSync(jsonOut, JSON.stringify(report, null, 2));
