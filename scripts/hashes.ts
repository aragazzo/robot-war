// Prints stateHash values for a fixed set of matchups. Used to check that a sim change
// leaves existing results untouched: run before and after, and compare.
import { M1_MAP, SIM_VERSION, camper, duelist, hunter, idle, runMatch, type Brain } from '../packages/sim/src/index';

const brains: Record<string, Brain> = { hunter, camper, duelist, idle };
for (const a of Object.keys(brains)) {
  for (const b of Object.keys(brains)) {
    for (const reaction of [12, 4]) {
      const out = runMatch({
        simVersion: SIM_VERSION,
        seed: 1,
        map: M1_MAP,
        builds: [
          { name: a, brain: brains[a] },
          { name: b, brain: brains[b], stats: { reaction } },
        ],
      });
      console.log(`${a} vs ${b} r${reaction}: ${out.stateHash} ${out.winner} ${out.endTick}`);
    }
  }
}
