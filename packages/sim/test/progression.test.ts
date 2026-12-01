// Progression rules (spec 5 to 7) and the challenge bots.
import { describe, expect, it } from 'vitest';
import {
  BASE_STATS,
  BLASTER,
  CHALLENGES,
  M1_MAP,
  SIM_VERSION,
  TEMPLATES,
  applyResult,
  buyGun,
  buyModule,
  compileGraph,
  equipGun,
  loadoutOf,
  lockedNodes,
  newProfile,
  powerBudget,
  powerUsed,
  refundStat,
  runMatch,
  STAT_TRACKS,
  toggleModule,
  upgradeGun,
  upgradeStat,
  validateGraph,
  type Profile,
} from '../src/index';

const ok = (r: ReturnType<typeof upgradeStat>): Profile => {
  if (!r.ok) throw new Error(r.reason);
  return r.profile;
};

describe('profile', () => {
  it('a new robot has base stats, the Blaster and an 8-node Processor', () => {
    const l = loadoutOf(newProfile());
    expect(l.stats).toEqual(BASE_STATS);
    expect(l.gun).toEqual(BLASTER);
    expect(l.processor).toBe(8);
    expect(l.modules).toEqual([]);
  });

  it('every stat track improves at every tier, by a gain that never grows', () => {
    for (const t of Object.values(STAT_TRACKS)) {
      const gains = t.values.slice(1).map((v, i) => Math.abs(v - t.values[i]));
      expect(gains.every((g) => g > 0), t.label).toBe(true);
      for (let i = 1; i < gains.length; i++) {
        if (t.key !== 'processor') expect(gains[i], t.label).toBeLessThanOrEqual(gains[i - 1]);
      }
    }
  });
});

describe('upgrades', () => {
  it('cost credits and power, and stop when either runs out', () => {
    let p = newProfile(); // 200 credits, 9 power at level 1
    p = ok(upgradeStat(p, 'reaction')); // tier 1: 50 credits, 1 power
    p = ok(upgradeStat(p, 'reaction')); // tier 2: 150 credits, 2 more power
    expect(p.credits).toBe(0);
    expect(powerUsed(p)).toBe(3);
    expect(loadoutOf(p).stats.reaction).toBe(10);
    const r = upgradeStat(p, 'hull');
    expect(r.ok).toBe(false);
    p = { ...p, credits: 100000 };
    p = ok(upgradeStat(p, 'reaction')); // power 6
    expect(upgradeStat(p, 'reaction').ok).toBe(false); // tier 4 would need 4 more: 10 > 9
    expect(powerBudget(1)).toBe(9);
  });

  it('refunds keep a 10% fee', () => {
    let p = ok(upgradeStat(newProfile(), 'hull'));
    p = ok(refundStat(p, 'hull'));
    expect(p.credits).toBe(200 - 50 + 45);
    expect(p.stats.hull).toBe(0);
  });

  it('the Processor is capped by level', () => {
    let p = { ...newProfile(), credits: 100000 };
    const r = upgradeStat(p, 'processor');
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.reason).toBe('Unlocks at level 5');
    p = { ...p, level: 5 };
    p = ok(upgradeStat(p, 'processor'));
    p = ok(upgradeStat(p, 'processor'));
    p = ok(upgradeStat(p, 'processor'));
    expect(loadoutOf(p).processor).toBe(14);
    expect(upgradeStat(p, 'processor').ok).toBe(false);
  });

  it('guns and modules unlock at level 3, and module slots are limited', () => {
    let p = { ...newProfile(), credits: 5000 };
    expect(buyGun(p, 'scatter').ok).toBe(false);
    expect(buyModule(p, 'shield').ok).toBe(false);
    p = { ...p, level: 3 };
    p = ok(buyGun(p, 'scatter'));
    p = ok(equipGun(p, 'scatter'));
    p = ok(upgradeGun(p, 'scatter', 'damage'));
    expect(loadoutOf(p).gun.damage).toBe(7);
    expect(loadoutOf(p).gun.pellets).toBe(5);
    p = ok(buyModule(p, 'shield'));
    p = ok(buyModule(p, 'repair'));
    p = ok(toggleModule(p, 'shield'));
    expect(toggleModule(p, 'repair').ok).toBe(false); // one slot until level 8
    p = { ...p, level: 8 };
    p = ok(toggleModule(p, 'repair'));
    expect(loadoutOf(p).modules).toEqual(['shield', 'repair']);
  });

  it('HP-threshold nodes unlock at level 5', () => {
    expect(lockedNodes(4).get('myHpBelow')).toBe('Unlocks at level 5');
    expect(lockedNodes(5).size).toBe(0);
  });
});

describe('rewards', () => {
  it('wins pay more than losses, and XP levels the robot up', () => {
    const p = newProfile();
    const win = applyResult(p, 'win', 1);
    const loss = applyResult(p, 'loss', 1);
    expect(win.credits).toBeGreaterThan(loss.credits);
    expect(win.xp).toBe(110);
    expect(win.levelsGained).toBe(1);
    expect(win.profile.level).toBe(2);
    expect(win.profile.xp).toBe(10);
    expect(loss.profile.level).toBe(1);
  });

  it('stops at level 10', () => {
    let p = { ...newProfile(), level: 9, xp: 890 };
    p = applyResult(p, 'win', 10).profile;
    expect(p.level).toBe(10);
    expect(applyResult(p, 'win', 10).profile.level).toBe(10);
  });

  it('beating a much weaker opponent pays half', () => {
    const p = { ...newProfile(), level: 6 };
    expect(applyResult(p, 'win', 3).credits).toBe(Math.floor((150 + 60) / 2));
  });
});

describe('challenges', () => {
  it('ten bots, one per level, within their power budget and with valid brains', () => {
    expect(CHALLENGES.map((c) => c.level)).toEqual([1, 2, 3, 4, 5, 6, 7, 8, 9, 10]);
    for (const c of CHALLENGES) {
      expect(powerUsed(c.profile), c.name).toBeLessThanOrEqual(powerBudget(c.level));
      const t = TEMPLATES.find((x) => x.key === c.brain)!;
      const issues = validateGraph(t.make(), 40, { modules: c.profile.modules });
      expect(issues.filter((i) => i.level === 'error'), c.name).toEqual([]);
    }
  });

  it('upgrades matter: the level 10 bot beats the level 1 bot most of the time', () => {
    const champ = CHALLENGES[9];
    const rookieProfile = CHALLENGES[1].profile; // Scout, a Hunter like the champion's opponents
    let wins = 0;
    for (let seed = 1; seed <= 6; seed++) {
      const a = loadoutOf(champ.profile);
      const b = loadoutOf(rookieProfile);
      const out = runMatch({
        simVersion: SIM_VERSION,
        seed,
        map: M1_MAP,
        builds: [
          { name: 'Champion', ...a, brain: compileGraph(TEMPLATES.find((t) => t.key === champ.brain)!.make()) },
          { name: 'Scout', ...b, brain: compileGraph(TEMPLATES.find((t) => t.key === 'hunter')!.make()) },
        ],
      });
      if (out.winner === 0) wins++;
    }
    expect(wins).toBeGreaterThanOrEqual(4);
  });
});
