// Runs a Hunter vs Camper match on the M1 map and prints what happened.
// Usage: npm run demo
import { M1_MAP, SIM_VERSION, camper, hunter, runMatch } from '../packages/sim/src/index';

const started = performance.now();
const out = runMatch({
  simVersion: SIM_VERSION,
  seed: 1,
  map: M1_MAP,
  builds: [
    { name: 'Hunter', brain: hunter },
    { name: 'Camper', brain: camper },
  ],
});
const ms = (performance.now() - started).toFixed(1);

const names = ['Hunter', 'Camper'];
for (const e of out.events) {
  if (e.type === 'action' && e.tick > 0 && (e.data?.action === 'sweep' || e.data?.action === 'explore')) continue;
  const who = e.robot >= 0 ? names[e.robot].padEnd(7) : 'match  ';
  console.log(`t=${String(e.tick).padStart(4)}  ${who} ${e.type.padEnd(9)} ${e.data ? JSON.stringify(e.data) : ''}`);
}
const w = out.winner === 'draw' ? 'Draw' : `${names[out.winner]} wins`;
console.log(`\n${w} (${out.reason}) at tick ${out.endTick} = ${(out.endTick / 20).toFixed(1)}s`);
console.log(`HP: Hunter ${out.finalState.robots[0].hp}, Camper ${out.finalState.robots[1].hp}`);
console.log(`stateHash ${out.stateHash}, simulated in ${ms} ms`);
