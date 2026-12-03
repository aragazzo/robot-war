// Progression (spec sections 5 to 7): stat tiers, gun upgrades, modules, levels, XP, credits and
// the power budget. Plain data and pure functions, shared by the client and, from M4, the server.
// Nothing here runs inside a match: a profile is turned into a loadout (Stats, Gun, modules)
// before the match starts.
import { ACTIONS, SENSORS } from './graph';
import { BASE_STATS, GUNS, type Gun, type GunKey, type Module, type Stats } from './types';

export const MAX_LEVEL = 10; // M3 covers levels 1 to 10
export const START_CREDITS = 200;
export const REFUND_PERCENT = 90; // refunds keep a 10% fee

export type StatKey = keyof Stats | 'processor';

export interface Track {
  key: string;
  label: string;
  values: number[]; // index = tier; tier 0 is the base value
  fmt(v: number): string; // player-facing units
  better: 'higher' | 'lower';
  weight?: number; // power per tier is tier x weight (default 1): heavier for stats worth more
}

const ms = (ticks: number) => `${ticks * 50} ms`;
const tiles = (u: number) => `${(u / 1000).toFixed(1)} tiles`;

/** Stat tracks (spec 5). Values are in sim units; gains shrink tier by tier. */
export const STAT_TRACKS: Record<StatKey, Track> = {
  reaction: { key: 'reaction', label: 'Reaction time', values: [12, 10, 9, 8, 7, 6, 5, 4, 3], fmt: ms, better: 'lower' },
  sensorRange: {
    key: 'sensorRange',
    label: 'Sensor range',
    values: [7000, 7500, 8000, 8400, 8800, 9100, 9400, 9600, 9800, 9900, 10000],
    fmt: tiles,
    better: 'higher',
  },
  fov: { key: 'fov', label: 'Field of view', values: [90, 102, 113, 123, 132, 140, 146, 151, 155, 158, 160], fmt: (v) => `${v}°`, better: 'higher' },
  moveSpeed: {
    key: 'moveSpeed',
    label: 'Move speed',
    values: [100, 112, 123, 133, 142, 150, 157, 163, 168, 172, 175],
    fmt: (v) => `${(v / 50).toFixed(2)} tiles/s`,
    better: 'higher',
  },
  turnSpeed: { key: 'turnSpeed', label: 'Turn speed', values: [9, 10, 11, 12, 13, 14, 15, 16, 17, 18], fmt: (v) => `${v * 20}°/s`, better: 'higher' },
  hull: { key: 'hull', label: 'Hull', values: [100, 104, 108, 112, 115, 118, 121, 124, 126, 128, 130], fmt: (v) => `${v} HP`, better: 'higher', weight: 3 },
  armor: { key: 'armor', label: 'Armor', values: [0, 1, 2, 3], fmt: (v) => `${v} per hit`, better: 'higher', weight: 8 },
  processor: { key: 'processor', label: 'Processor', values: [8, 10, 12, 14, 17, 20, 23, 27, 31, 35, 40], fmt: (v) => `${v} nodes`, better: 'higher' },
};
export const STAT_KEYS = Object.keys(STAT_TRACKS) as StatKey[];

/** Gun upgrade tracks (spec 6, up to 5 tiers each). `key` is the Gun field it sets. */
export const GUN_TRACKS: Record<GunKey, (Track & { key: keyof Gun })[]> = {
  blaster: [
    { key: 'damage', label: 'Damage', values: [20, 21, 22, 23, 24, 25], fmt: (v) => `${v}`, better: 'higher' },
    { key: 'cooldown', label: 'Cooldown', values: [36, 33, 30, 27], fmt: ms, better: 'lower' },
    { key: 'windup', label: 'Wind-up', values: [4, 3, 2], fmt: ms, better: 'lower' },
    { key: 'range', label: 'Range', values: [5000, 5500, 6000, 6500, 7000, 7500], fmt: tiles, better: 'higher' },
  ],
  scatter: [
    { key: 'damage', label: 'Damage per pellet', values: [8, 9, 10, 11, 12], fmt: (v) => `${v} x 5`, better: 'higher' },
    { key: 'cooldown', label: 'Cooldown', values: [66, 60, 54, 48, 42], fmt: ms, better: 'lower' },
    { key: 'windup', label: 'Wind-up', values: [6, 5, 4], fmt: ms, better: 'lower' },
    { key: 'falloff', label: 'Spread', values: [12, 10, 8, 6, 4, 2], fmt: (v) => `-${v}% per tile`, better: 'lower' },
  ],
  pulse: [
    { key: 'damage', label: 'Damage', values: [6, 7, 8], fmt: (v) => `${v}`, better: 'higher' },
    { key: 'cooling', label: 'Cooling', values: [1, 2, 3], fmt: (v) => `${v * 20} heat/s`, better: 'higher' },
    { key: 'heatPerShot', label: 'Heat per shot', values: [13, 12, 11, 10, 9, 8], fmt: (v) => `${v}%`, better: 'lower' },
    { key: 'accuracy', label: 'Accuracy', values: [85, 88, 91, 94, 97, 100], fmt: (v) => `${v}%`, better: 'higher' },
  ],
};

export const GUN_INFO: Record<GunKey, { label: string; price: number; level: number; plays: string }> = {
  blaster: { label: 'Blaster', price: 0, level: 1, plays: 'Balanced starter. A heavy shot every 2 seconds, 5 tiles, a little less accurate with distance: time to duck between shots.' },
  scatter: { label: 'Scatter', price: 300, level: 3, plays: 'Corner ambusher. A 5-pellet volley every 3.6 seconds, deadly up close, reaches 4 tiles, hurt most by armor.' },
  pulse: { label: 'Pulse', price: 300, level: 3, plays: 'Sustained pressure. Steady armor-piercing shots, 2 a second, that overheat after about 16 seconds and lock for 5.' },
};

export const MODULE_INFO: Record<Module, { label: string; price: number; about: string }> = {
  shield: { label: 'Shield', price: 250, about: 'Raise to block frontal shots for 2 s; your gun cannot fire while it is up. 15 s cooldown. Adds the Raise shield action and Shield ready condition.' },
  repair: { label: 'Repair kit', price: 250, about: 'Once per match, restore 20% hull over 8 s. Adds the Use repair kit action and Repair kit ready condition.' },
};

// ---------- Costs, budgets, levels ----------

/** Credits for one tier: each tier costs more than the last. */
export const tierCredits = (tier: number) => 25 * tier * (tier + 1);
/** Power a track uses at a tier: tier 1 uses 1, tier 2 uses 1 + 2, and so on. */
export const trackPower = (tier: number, weight = 1) => (weight * tier * (tier + 1)) / 2;
/** Power the next tier of a track adds. */
export const tierPower = (t: Pick<Track, 'weight'>, tier: number) => tier * (t.weight ?? 1);
/** Power budget grows with level; at level 20 it maxes about three stats (spec 5). */
export const powerBudget = (level: number) => 9 * level;
export const xpToNext = (level: number) => 100 * level;
export const moduleSlots = (level: number) => (level >= 8 ? 2 : level >= 3 ? 1 : 0);
/** Processor tiers are capped by level (spec 7 unlock schedule). */
export const nodeCap = (level: number) => (level >= 30 ? 40 : level >= 20 ? 30 : level >= 12 ? 22 : level >= 5 ? 14 : 8);

/** Graph nodes that unlock with level (spec 7). Anything not listed is available from level 1. */
export const NODE_UNLOCK_LEVEL: Record<string, number> = { myHpBelow: 5, enemyHpBelow: 5 };

// ---------- Profile ----------

export interface Profile {
  version: 1;
  level: number;
  xp: number; // toward the next level
  credits: number;
  stats: Record<StatKey, number>; // tiers
  guns: Record<GunKey, { owned: boolean; tiers: Record<string, number> }>;
  gun: GunKey; // equipped
  modulesOwned: Module[];
  modules: Module[]; // equipped
  record: { wins: number; losses: number; draws: number };
  beaten: string[]; // challenge keys won at least once
}

export function newProfile(): Profile {
  const stats = Object.fromEntries(STAT_KEYS.map((k) => [k, 0])) as Record<StatKey, number>;
  const guns = Object.fromEntries(
    (Object.keys(GUNS) as GunKey[]).map((g) => [g, { owned: g === 'blaster', tiers: Object.fromEntries(GUN_TRACKS[g].map((t) => [t.key, 0])) }]),
  ) as Profile['guns'];
  return {
    version: 1,
    level: 1,
    xp: 0,
    credits: START_CREDITS,
    stats,
    guns,
    gun: 'blaster',
    modulesOwned: [],
    modules: [],
    record: { wins: 0, losses: 0, draws: 0 },
    beaten: [],
  };
}

export function powerUsed(p: Profile): number {
  let used = 0;
  for (const k of STAT_KEYS) used += trackPower(p.stats[k], STAT_TRACKS[k].weight);
  for (const t of GUN_TRACKS[p.gun]) used += trackPower(p.guns[p.gun].tiers[t.key] ?? 0);
  return used;
}

export interface Loadout {
  stats: Stats;
  gun: Gun;
  modules: Module[];
  processor: number;
}

export function loadoutOf(p: Profile): Loadout {
  const stats = { ...BASE_STATS };
  for (const k of STAT_KEYS) if (k !== 'processor') stats[k] = STAT_TRACKS[k].values[p.stats[k]];
  const gun: Gun = { ...GUNS[p.gun] };
  for (const t of GUN_TRACKS[p.gun]) (gun as unknown as Record<string, number>)[t.key] = t.values[p.guns[p.gun].tiers[t.key] ?? 0];
  return { stats, gun, modules: [...p.modules], processor: STAT_TRACKS.processor.values[p.stats.processor] };
}

/** Nodes this profile cannot use yet, with the reason, for the editor and validation. */
export function lockedNodes(level: number): Map<string, string> {
  const m = new Map<string, string>();
  for (const [kind, lvl] of Object.entries(NODE_UNLOCK_LEVEL)) if (level < lvl) m.set(kind, `Unlocks at level ${lvl}`);
  return m;
}

// ---------- Upgrades (each returns a new profile, or a reason it cannot happen) ----------

export type Result = { ok: true; profile: Profile } | { ok: false; reason: string };
const fail = (reason: string): Result => ({ ok: false, reason });
const clone = (p: Profile): Profile => structuredClone(p);

function checkSpend(p: Profile, credits: number, extraPower: number): string | null {
  if (p.credits < credits) return `Needs ${credits} credits`;
  if (powerUsed(p) + extraPower > powerBudget(p.level)) return `Needs ${extraPower} power (${powerBudget(p.level) - powerUsed(p)} free)`;
  return null;
}

export function upgradeStat(p: Profile, key: StatKey): Result {
  const track = STAT_TRACKS[key];
  const tier = p.stats[key] + 1;
  if (tier >= track.values.length) return fail('Maxed');
  if (key === 'processor' && track.values[tier] > nodeCap(p.level)) {
    const next = [5, 12, 20, 30].find((l) => nodeCap(l) >= track.values[tier]);
    return fail(`Unlocks at level ${next}`);
  }
  const why = checkSpend(p, tierCredits(tier), tierPower(track, tier));
  if (why) return fail(why);
  const q = clone(p);
  q.credits -= tierCredits(tier);
  q.stats[key] = tier;
  return { ok: true, profile: q };
}

export function refundStat(p: Profile, key: StatKey): Result {
  const tier = p.stats[key];
  if (tier <= 0) return fail('Nothing to refund');
  const q = clone(p);
  q.credits += Math.floor((tierCredits(tier) * REFUND_PERCENT) / 100);
  q.stats[key] = tier - 1;
  return { ok: true, profile: q };
}

export function buyGun(p: Profile, gun: GunKey): Result {
  const info = GUN_INFO[gun];
  if (p.guns[gun].owned) return fail('Owned');
  if (p.level < info.level) return fail(`Unlocks at level ${info.level}`);
  if (p.credits < info.price) return fail(`Needs ${info.price} credits`);
  const q = clone(p);
  q.credits -= info.price;
  q.guns[gun].owned = true;
  return { ok: true, profile: q };
}

export function equipGun(p: Profile, gun: GunKey): Result {
  if (!p.guns[gun].owned) return fail('Not owned');
  const q = clone(p);
  q.gun = gun;
  // Gun tiers use power only while the gun is equipped.
  if (powerUsed(q) > powerBudget(q.level)) return fail('Not enough power for its upgrades');
  return { ok: true, profile: q };
}

export function upgradeGun(p: Profile, gun: GunKey, key: string): Result {
  const track = GUN_TRACKS[gun].find((t) => t.key === key);
  if (!track) return fail('Unknown upgrade');
  if (!p.guns[gun].owned) return fail('Not owned');
  const tier = (p.guns[gun].tiers[key] ?? 0) + 1;
  if (tier >= track.values.length) return fail('Maxed');
  const why = checkSpend(p, tierCredits(tier), gun === p.gun ? tier : 0);
  if (why) return fail(why);
  const q = clone(p);
  q.credits -= tierCredits(tier);
  q.guns[gun].tiers[key] = tier;
  return { ok: true, profile: q };
}

export function refundGun(p: Profile, gun: GunKey, key: string): Result {
  const tier = p.guns[gun].tiers[key] ?? 0;
  if (tier <= 0) return fail('Nothing to refund');
  const q = clone(p);
  q.credits += Math.floor((tierCredits(tier) * REFUND_PERCENT) / 100);
  q.guns[gun].tiers[key] = tier - 1;
  return { ok: true, profile: q };
}

export function buyModule(p: Profile, m: Module): Result {
  if (p.modulesOwned.includes(m)) return fail('Owned');
  if (moduleSlots(p.level) === 0) return fail('Unlocks at level 3');
  if (p.credits < MODULE_INFO[m].price) return fail(`Needs ${MODULE_INFO[m].price} credits`);
  const q = clone(p);
  q.credits -= MODULE_INFO[m].price;
  q.modulesOwned.push(m);
  return { ok: true, profile: q };
}

export function toggleModule(p: Profile, m: Module): Result {
  if (!p.modulesOwned.includes(m)) return fail('Not owned');
  const q = clone(p);
  if (q.modules.includes(m)) q.modules = q.modules.filter((x) => x !== m);
  else if (q.modules.length >= moduleSlots(q.level)) return fail(moduleSlots(q.level) === 1 ? 'One slot until level 8' : 'No free slot');
  else q.modules.push(m);
  return { ok: true, profile: q };
}

// ---------- Rewards ----------

export type Outcome = 'win' | 'loss' | 'draw';

export interface Reward {
  xp: number;
  credits: number;
  levelsGained: number;
  profile: Profile;
}

/** Win or lose the robot gains XP and the player credits; wins pay more (spec 2). */
/** XP and credits for a result, before level caps. Results against much weaker opponents pay half. */
export function rewardFor(level: number, outcome: Outcome, opponentLevel: number): { xp: number; credits: number; halved: boolean } {
  const xp = outcome === 'win' ? 100 + 10 * opponentLevel : outcome === 'draw' ? 60 : 40;
  const credits = outcome === 'win' ? 150 + 20 * opponentLevel : outcome === 'draw' ? 80 : 50;
  const halved = opponentLevel < level - 2;
  return halved ? { xp: Math.floor(xp / 2), credits: Math.floor(credits / 2), halved } : { xp, credits, halved };
}

export function applyResult(p: Profile, outcome: Outcome, opponentLevel: number, challengeKey?: string): Reward {
  let { xp, credits } = rewardFor(p.level, outcome, opponentLevel);
  const q = clone(p);
  q.credits += credits;
  q.record[outcome === 'win' ? 'wins' : outcome === 'loss' ? 'losses' : 'draws']++;
  if (outcome === 'win' && challengeKey && !q.beaten.includes(challengeKey)) q.beaten.push(challengeKey);
  let levelsGained = 0;
  if (q.level < MAX_LEVEL) {
    q.xp += xp;
    while (q.level < MAX_LEVEL && q.xp >= xpToNext(q.level)) {
      q.xp -= xpToNext(q.level);
      q.level++;
      levelsGained++;
    }
    if (q.level >= MAX_LEVEL) q.xp = 0;
  } else {
    xp = 0;
  }
  return { xp, credits, levelsGained, profile: q };
}

/** What a level brings, for the level-up message and the Garage. */
export function unlocksAt(level: number): string[] {
  const out: string[] = [];
  for (const info of Object.values(GUN_INFO)) if (info.level === level && info.price > 0) out.push(`${info.label} gun`);
  if (moduleSlots(level) > moduleSlots(level - 1)) out.push(moduleSlots(level) === 1 ? 'First equipment slot' : 'Second equipment slot');
  if (nodeCap(level) > nodeCap(level - 1)) out.push(`Processor up to ${nodeCap(level)} nodes`);
  const nodes = [...SENSORS, ...ACTIONS].filter((n) => NODE_UNLOCK_LEVEL[n.kind] === level).map((n) => n.label);
  if (nodes.length) out.push(`Nodes: ${nodes.join(', ')}`);
  return out;
}

// ---------- Challenge opponents ----------

export interface Challenge {
  key: string;
  name: string;
  level: number;
  brain: string; // graph template key
  about: string;
  profile: Profile;
}

/**
 * Power a bot of this level spends: roughly what a player can afford by then, since credits, not
 * power, are what hold a new player back. Level 1 bots have no upgrades.
 */
export const botPower = (level: number) => Math.floor((powerBudget(level) * level) / 20);

/** A bot profile: spend botPower on tiers, round-robin over the priorities. */
function botProfile(level: number, gun: GunKey, modules: Module[], priorities: StatKey[], gunPriorities: string[]): Profile {
  const p = newProfile();
  p.level = level;
  p.guns[gun].owned = true;
  p.gun = gun;
  p.modulesOwned = [...modules];
  p.modules = modules.slice(0, Math.max(moduleSlots(level), 0));
  const budget = botPower(level);
  const tracks: { stat?: StatKey; gun?: string }[] = [];
  const n = Math.max(priorities.length, gunPriorities.length);
  for (let i = 0; i < n; i++) {
    if (priorities[i]) tracks.push({ stat: priorities[i] });
    if (gunPriorities[i]) tracks.push({ gun: gunPriorities[i] });
  }
  for (let progressed = true; progressed; ) {
    progressed = false;
    for (const t of tracks) {
      if (t.stat) {
        const tier = p.stats[t.stat] + 1;
        const track = STAT_TRACKS[t.stat];
        if (tier >= track.values.length || powerUsed(p) + tierPower(track, tier) > budget) continue;
        if (t.stat === 'processor' && track.values[tier] > nodeCap(level)) continue;
        p.stats[t.stat] = tier;
        progressed = true;
      } else if (t.gun) {
        const track = GUN_TRACKS[gun].find((x) => x.key === t.gun)!;
        const tier = (p.guns[gun].tiers[t.gun] ?? 0) + 1;
        if (tier >= track.values.length || powerUsed(p) + tier > budget) continue;
        p.guns[gun].tiers[t.gun] = tier;
        progressed = true;
      }
    }
  }
  return p;
}

export const CHALLENGES: Challenge[] = [
  { key: 'rookie', name: 'Rookie Camper', level: 1, brain: 'camper', about: 'Sits at spawn and sweeps.', profile: botProfile(1, 'blaster', [], ['hull', 'turnSpeed'], ['damage']) },
  { key: 'scout', name: 'Scout', level: 2, brain: 'hunter', about: 'Fast explorer with long sight.', profile: botProfile(2, 'blaster', [], ['fov', 'moveSpeed'], ['damage']) },
  { key: 'brawler', name: 'Brawler', level: 3, brain: 'hunter', about: 'Scatter gun, closes in fast.', profile: botProfile(3, 'scatter', [], ['moveSpeed'], []) },
  { key: 'sentinel', name: 'Sentinel', level: 4, brain: 'camper', about: 'Pulse turret with quick reactions.', profile: botProfile(4, 'pulse', ['shield'], ['reaction', 'turnSpeed', 'fov'], ['damage', 'accuracy']) },
  { key: 'guardian', name: 'Guardian', level: 5, brain: 'guardian', about: 'Raises a shield when it sees you.', profile: botProfile(5, 'blaster', ['shield'], ['hull', 'reaction', 'armor'], ['damage', 'cooldown']) },
  { key: 'survivor', name: 'Survivor', level: 6, brain: 'survivor', about: 'Retreats out of sight when hurt.', profile: botProfile(6, 'pulse', ['repair'], ['reaction', 'hull', 'moveSpeed'], ['accuracy']) },
  { key: 'ambusher', name: 'Ambusher', level: 7, brain: 'skirmisher', about: 'Armored Scatter that fires a volley, ducks out of sight, and waits at the corner.', profile: botProfile(7, 'scatter', ['shield'], ['armor', 'hull', 'reaction', 'turnSpeed'], ['damage', 'falloff']) },
  { key: 'medic', name: 'Field Medic', level: 8, brain: 'medic', about: 'Hunts, then patches itself up mid-fight.', profile: botProfile(8, 'blaster', ['repair', 'shield'], ['reaction', 'sensorRange', 'hull', 'moveSpeed'], ['damage', 'cooldown', 'range']) },
  { key: 'juggernaut', name: 'Juggernaut', level: 9, brain: 'guardian', about: 'Heavy armor, shield and a Scatter.', profile: botProfile(9, 'scatter', ['shield', 'repair'], ['armor', 'hull', 'moveSpeed', 'reaction'], ['damage', 'cooldown', 'windup']) },
  { key: 'champion', name: 'Champion', level: 10, brain: 'guardian', about: 'Fast reactions, long sight, upgraded Pulse.', profile: botProfile(10, 'pulse', ['shield', 'repair'], ['reaction', 'sensorRange', 'fov', 'turnSpeed', 'hull'], ['cooling', 'heatPerShot', 'damage', 'accuracy']) },
];
