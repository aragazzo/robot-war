// Balance check: for each challenge bot, how often each of several typical player builds of the
// same level wins (4 fights: 2 seeds x both spawn sides). Usage: npm run balance
import { CHALLENGES, M1_MAP, SIM_VERSION, TEMPLATES, compileGraph, loadoutOf, newProfile, runMatch, botPower, powerUsed, STAT_TRACKS, GUN_TRACKS, moduleSlots, type StatKey, type Profile, type GunKey, type Module } from '../packages/sim/src/index';
const brain = (k: string) => compileGraph(TEMPLATES.find((t) => t.key === k)!.make());
function player(level: number, gun: GunKey, mods: Module[], pri: StatKey[]): Profile {
  const p = newProfile(); p.level = level; p.gun = gun; p.guns[gun].owned = true; p.modulesOwned = mods; p.modules = mods.slice(0, moduleSlots(level));
  const gt = GUN_TRACKS[gun].map((t) => t.key);
  for (let prog = true; prog;) { prog = false;
    for (const k of pri) { const t = p.stats[k] + 1; if (t < STAT_TRACKS[k].values.length && powerUsed(p) + t <= botPower(level)) { p.stats[k] = t; prog = true; } }
    for (const k of gt.slice(0, 2)) { const t = p.guns[gun].tiers[k] + 1; if (t < GUN_TRACKS[gun].find((x) => x.key === k)!.values.length && powerUsed(p) + t <= botPower(level)) { p.guns[gun].tiers[k] = t; prog = true; } }
  }
  return p;
}
const builds: [string, GunKey, Module[], StatKey[], string][] = [
  ['hunter blaster', 'blaster', [], ['reaction', 'hull', 'sensorRange'], 'hunter'],
  ['guardian blaster', 'blaster', ['shield', 'repair'], ['reaction', 'hull', 'armor'], 'guardian'],
  ['medic blaster', 'blaster', ['repair', 'shield'], ['reaction', 'hull', 'sensorRange'], 'medic'],
  ['hunter pulse', 'pulse', [], ['reaction', 'hull', 'turnSpeed'], 'hunter'],
  ['guardian pulse', 'pulse', ['shield', 'repair'], ['reaction', 'hull', 'armor'], 'guardian'],
  ['hunter scatter', 'scatter', [], ['moveSpeed', 'hull', 'armor'], 'hunter'],
  ['camper blaster', 'blaster', [], ['reaction', 'sensorRange', 'turnSpeed'], 'camper'],
];
for (const c of CHALLENGES) {
  const res: string[] = [];
  for (const [name, gun, mods, pri, br] of builds) {
    if (c.level < 3 && (gun !== 'blaster' || mods.length)) { res.push(`${name}:-`); continue; }
    let w = 0;
    for (let seed = 1; seed <= 4; seed++) { const map = seed % 2 ? M1_MAP : { ...M1_MAP, spawns: [M1_MAP.spawns[1], M1_MAP.spawns[0]] as typeof M1_MAP.spawns };
      const out = runMatch({ simVersion: SIM_VERSION, seed, map, builds: [
        { name: 'me', ...loadoutOf(player(c.level, gun, mods, pri)), brain: brain(br) }, { name: c.name, ...loadoutOf(c.profile), brain: brain(c.brain) }] });
      if (out.winner === 0) w++;
    }
    res.push(`${name}:${w}`);
  }
  console.log(`L${c.level} ${c.name.padEnd(12)} ${res.join(' | ')}`);
}
