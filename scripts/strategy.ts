// Does a fight leave room for decisions? Usage: npx tsx scripts/strategy.ts
// For each gun, on every maze from both spawn sides:
//   - Fight length: seconds from the first hit to the kill, Hunter vs Hunter.
//   - Comebacks: how often the robot that was clearly behind on HP (15+ points) still won.
//   - Skirmisher edge: how often a hit-and-run brain beats a plain Hunter with the same robot.
//     If a smarter brain cannot beat "find it and shoot", fights have no room for strategy.
import {
  GUNS,
  MAP_POOL,
  SIM_VERSION,
  TEMPLATES,
  compileGraph,
  runMatch,
  type BrainGraph,
  type GraphNode,
  type GunKey,
  type MatchOutput,
} from '../packages/sim/src/index';

let n = 0;
const id = () => `s${++n}`;
const act = (action: string): GraphNode => ({ id: id(), type: 'action', action: action as never });
const when = (sensor: string, children: GraphNode[], param?: number): GraphNode =>
  ({ id: id(), type: 'sensor', sensor: sensor as never, ...(param !== undefined ? { param } : {}), children });
const unless = (sensor: string, children: GraphNode[]): GraphNode => ({ id: id(), type: 'not', sensor: sensor as never, children });

/** Shoot when the gun is ready; while it cools down, get out of sight and watch; peek again when it is ready. */
export const SKIRMISHER: BrainGraph = {
  version: 1,
  root: {
    id: id(),
    type: 'priority',
    children: [
      when('enemyVisible', [when('gunReady', [act('fire')])]),
      when('exposed', [unless('gunReady', [act('retreat')])]),
      when('lostSightWithin', [when('gunReady', [act('chase')]), act('watch')], 5),
      when('tookDamage', [act('turnToHit')]),
      act('explore'),
    ],
  },
};

const hunter = compileGraph(TEMPLATES.find((t) => t.key === 'hunter')!.make(), 40);
const skirmisher = compileGraph(SKIRMISHER, 40);
const SEEDS = [1, 2, 3, 4];

function fightStats(out: MatchOutput) {
  const first = out.events.find((e) => e.type === 'damage');
  const length = first && out.reason === 'destroyed' ? (out.endTick - first.tick) / 20 : null;
  // Comeback: the winner was 15+ HP-percent points behind at some moment after the first hit.
  let comeback = false;
  if (first && out.winner !== 'draw') {
    const w = out.winner;
    for (let t = first.tick; t < out.frames.length; t++) {
      const f = out.frames[t];
      if (f.robots[1 - w].hp - f.robots[w].hp >= 15) comeback = true; // equal hulls in this test
    }
  }
  return { length, comeback, decided: out.winner !== 'draw' };
}

for (const gun of Object.keys(GUNS) as GunKey[]) {
  const g = GUNS[gun];
  let lengths: number[] = [];
  let comebacks = 0;
  let decided = 0;
  let skirmWins = 0;
  let skirmGames = 0;
  let mixedComebacks = 0;
  let mixedDecided = 0;
  const mixedLengths: number[] = [];
  for (const m of MAP_POOL)
    for (const swap of [false, true])
      for (const seed of SEEDS) {
        const map = swap ? { ...m.map, spawns: [m.map.spawns[1], m.map.spawns[0]] as typeof m.map.spawns } : m.map;
        const hh = runMatch({ simVersion: SIM_VERSION, seed, map, builds: [{ name: 'A', brain: hunter, gun: g }, { name: 'B', brain: hunter, gun: g }] });
        const s = fightStats(hh);
        if (s.length !== null) lengths.push(s.length);
        if (s.decided) decided++;
        if (s.comeback) comebacks++;
        for (const side of [0, 1] as const) {
          const builds: [any, any] = [{ name: 'H', brain: hunter, gun: g }, { name: 'H', brain: hunter, gun: g }];
          builds[side] = { name: 'S', brain: skirmisher, gun: g };
          const o = runMatch({ simVersion: SIM_VERSION, seed, map, builds });
          const ms = fightStats(o);
          if (ms.length !== null) mixedLengths.push(ms.length);
          if (ms.decided) mixedDecided++;
          if (ms.comeback) mixedComebacks++;
          skirmGames++;
          if (o.winner === side) skirmWins++;
          else if (o.winner === 'draw') skirmWins += 0.5;
        }
      }
  lengths = lengths.sort((a, b) => a - b);
  const median = lengths.length ? lengths[Math.floor(lengths.length / 2)] : NaN;
  const mixedMedian = mixedLengths.sort((a, b) => a - b)[Math.floor(mixedLengths.length / 2)] ?? NaN;
  console.log(
    `${g.name.padEnd(8)} Hunter vs Hunter: fight ${median.toFixed(1)} s, comebacks ${((100 * comebacks) / Math.max(1, decided)).toFixed(0)}% | ` +
      `Skirmisher vs Hunter: fight ${mixedMedian.toFixed(1)} s, comebacks ${((100 * mixedComebacks) / Math.max(1, mixedDecided)).toFixed(0)}%, Skirmisher wins ${((100 * skirmWins) / skirmGames).toFixed(0)}%`,
  );
}
