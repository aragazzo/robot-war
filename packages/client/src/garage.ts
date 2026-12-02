// The Garage (spec 5 to 7): level, XP, credits and power; stat, gun and module upgrades;
// and the challenge ladder that pays XP and credits until ranked matches arrive in M4.
import {
  CHALLENGES,
  GUNS,
  GUN_INFO,
  GUN_TRACKS,
  MAX_LEVEL,
  MODULE_INFO,
  STAT_KEYS,
  STAT_TRACKS,
  buyGun,
  buyModule,
  equipGun,
  loadoutOf,
  moduleSlots,
  powerBudget,
  powerUsed,
  refundGun,
  refundStat,
  rewardFor,
  tierCredits,
  tierPower,
  toggleModule,
  unlocksAt,
  upgradeGun,
  upgradeStat,
  xpToNext,
  type Challenge,
  type GunKey,
  type Module,
  type Profile,
  type Result,
  type StatKey,
  type Track,
} from '@rbm/sim';

const esc = (s: string) => s.replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);
const fmt = (n: number) => n.toLocaleString('en-US');

export type GarageOp =
  | { type: 'upgradeStat' | 'refundStat'; key: StatKey }
  | { type: 'upgradeGun' | 'refundGun'; gun: GunKey; key: string }
  | { type: 'buyGun' | 'equipGun'; gun: GunKey }
  | { type: 'buyModule' | 'toggleModule'; module: Module };

export interface GarageHooks {
  /** Send a Garage operation to the server; resolves with the server's profile. */
  onOp(op: GarageOp): Promise<Profile>;
  onChallenge(c: Challenge): void;
  canFight(): string | null; // why the current build cannot fight, or null
}

/** A one-line summary of a loadout, for challenge cards and the Build screen. */
export function loadoutSummary(p: Profile): string {
  const l = loadoutOf(p);
  const mods = l.modules.map((m) => MODULE_INFO[m].label).join(' + ');
  return `${GUN_INFO[p.gun].label}${mods ? ` · ${mods}` : ''} · ${l.stats.hull} HP${l.stats.armor ? ` · armor ${l.stats.armor}` : ''} · reaction ${l.stats.reaction * 50} ms`;
}

export class Garage {
  private profile: Profile;
  private flash = '';

  constructor(private readonly el: HTMLElement, profile: Profile, private readonly hooks: GarageHooks) {
    this.profile = profile;
    el.addEventListener('click', (ev) => this.onClick(ev));
    this.render();
  }

  set(p: Profile): void {
    this.profile = p;
    this.render();
  }

  private busy = false;

  /** Check locally first for an instant answer, then let the server, which decides, apply it. */
  private async apply(op: GarageOp, local: Result): Promise<void> {
    if (!local.ok) {
      this.flash = local.reason;
      this.render();
      return;
    }
    if (this.busy) return;
    this.busy = true;
    try {
      this.profile = await this.hooks.onOp(op);
      this.flash = '';
    } catch (e) {
      this.flash = e instanceof Error ? e.message : String(e);
    } finally {
      this.busy = false;
      this.render();
    }
  }

  private onClick(ev: MouseEvent): void {
    const b = (ev.target as HTMLElement).closest<HTMLButtonElement>('button');
    if (!b || b.disabled) return;
    const p = this.profile;
    const d = b.dataset;
    const gun = d.gun as GunKey;
    if (d.up) void this.apply({ type: 'upgradeStat', key: d.up as StatKey }, upgradeStat(p, d.up as StatKey));
    else if (d.down) void this.apply({ type: 'refundStat', key: d.down as StatKey }, refundStat(p, d.down as StatKey));
    else if (d.gunUp) void this.apply({ type: 'upgradeGun', gun, key: d.gunUp }, upgradeGun(p, gun, d.gunUp));
    else if (d.gunDown) void this.apply({ type: 'refundGun', gun, key: d.gunDown }, refundGun(p, gun, d.gunDown));
    else if (d.buyGun) void this.apply({ type: 'buyGun', gun: d.buyGun as GunKey }, buyGun(p, d.buyGun as GunKey));
    else if (d.equipGun) void this.apply({ type: 'equipGun', gun: d.equipGun as GunKey }, equipGun(p, d.equipGun as GunKey));
    else if (d.buyModule) void this.apply({ type: 'buyModule', module: d.buyModule as Module }, buyModule(p, d.buyModule as Module));
    else if (d.toggleModule) void this.apply({ type: 'toggleModule', module: d.toggleModule as Module }, toggleModule(p, d.toggleModule as Module));
    else if (d.challenge) {
      const c = CHALLENGES.find((x) => x.key === d.challenge);
      if (c) this.hooks.onChallenge(c);
    }
  }

  // ---------- Rendering ----------

  render(): void {
    const p = this.profile;
    const used = powerUsed(p);
    const budget = powerBudget(p.level);
    const atMax = p.level >= MAX_LEVEL;
    const next = atMax ? [] : unlocksAt(p.level + 1);
    const fightBlock = this.hooks.canFight();
    const scroll = window.scrollY;

    this.el.innerHTML = `
      <section class="card g-head">
        <div class="g-level"><span class="lvl">Level <b>${p.level}</b></span>
          <span class="xp">${atMax ? 'Max level for now' : `${fmt(p.xp)} / ${fmt(xpToNext(p.level))} XP`}</span></div>
        <div class="bar"><span style="width:${atMax ? 100 : Math.min(100, (p.xp / xpToNext(p.level)) * 100)}%"></span></div>
        <div class="g-stats">
          <span><b>${fmt(p.credits)}</b> credits</span>
          <span class="${used > budget ? 'bad' : ''}">Power <b>${used}</b> / ${budget}</span>
          <span>${p.record.wins}W ${p.record.losses}L ${p.record.draws}D</span>
        </div>
        ${next.length ? `<p class="muted small">Level ${p.level + 1} unlocks: ${esc(next.join(' · '))}</p>` : ''}
        <p class="muted small">Upgrades cost credits, and each tier uses power. Power grows with level, so no robot can max everything.</p>
        ${this.flash ? `<p class="msg error" role="alert">${esc(this.flash)}</p>` : ''}
      </section>

      <section class="card">
        <h2>Challenges</h2>
        <p class="muted small">Your current build and this robot fight a bot. Win or lose you earn XP and credits; wins pay more.
          ${fightBlock ? `<br><span class="bad">${esc(fightBlock)}</span>` : ''}</p>
        <ul class="ch-list">${CHALLENGES.map((c) => this.challengeRow(c, !!fightBlock)).join('')}</ul>
      </section>

      <section class="card">
        <h2>Stats</h2>
        <div class="up-list">${STAT_KEYS.map((k) => this.trackRow(STAT_TRACKS[k], p.stats[k], `data-up="${k}"`, `data-down="${k}"`, k === 'processor' ? this.processorNote() : '')).join('')}</div>
      </section>

      <section class="card">
        <h2>Gun</h2>
        <div class="gun-list">${(Object.keys(GUNS) as GunKey[]).map((g) => this.gunCard(g)).join('')}</div>
      </section>

      <section class="card">
        <h2>Equipment <span class="muted small">${p.modules.length} / ${moduleSlots(p.level)} slots</span></h2>
        ${moduleSlots(p.level) === 0 ? '<p class="muted small">The first slot unlocks at level 3, the second at level 8.</p>' : ''}
        <div class="gun-list">${(Object.keys(MODULE_INFO) as Module[]).map((m) => this.moduleCard(m)).join('')}</div>
      </section>`;
    window.scrollTo({ top: scroll });
  }

  private processorNote(): string {
    return 'Node budget for the behavior graph. Its top tiers unlock with level.';
  }

  private pips(tier: number, max: number): string {
    return `<span class="pips" aria-label="Tier ${tier} of ${max}">${Array.from({ length: max }, (_, i) => `<i class="${i < tier ? 'on' : ''}"></i>`).join('')}</span>`;
  }

  private trackRow(t: Track, tier: number, upAttr: string, downAttr: string, note = '', powerFree = true): string {
    const max = t.values.length - 1;
    const maxed = tier >= max;
    const nextTier = tier + 1;
    return `<div class="up-row">
      <div class="up-name"><b>${esc(t.label)}</b> ${this.pips(tier, max)}${note ? `<span class="muted small">${esc(note)}</span>` : ''}</div>
      <div class="up-val">${esc(t.fmt(t.values[tier]))}${maxed ? ' <span class="muted">(max)</span>' : ` → <b>${esc(t.fmt(t.values[nextTier]))}</b>`}</div>
      <div class="up-cost muted small">${maxed ? '' : `${fmt(tierCredits(nextTier))} cr${powerFree ? ` · ${tierPower(t, nextTier)} power` : ''}`}</div>
      <div class="up-btns">
        <button type="button" class="btn small" ${downAttr} ${tier === 0 ? 'disabled' : ''} aria-label="Refund one tier of ${esc(t.label)}" title="Refund (keeps a 10% fee)">−</button>
        <button type="button" class="btn small primary" ${upAttr} ${maxed ? 'disabled' : ''} aria-label="Upgrade ${esc(t.label)}">+</button>
      </div>
    </div>`;
  }

  private gunCard(g: GunKey): string {
    const p = this.profile;
    const info = GUN_INFO[g];
    const own = p.guns[g].owned;
    const equipped = p.gun === g;
    let action = '';
    if (equipped) action = '<span class="tag on">Equipped</span>';
    else if (own) action = `<button type="button" class="btn small" data-equip-gun="${g}">Equip</button>`;
    else if (p.level < info.level) action = `<span class="tag">Level ${info.level}</span>`;
    else action = `<button type="button" class="btn small primary" data-buy-gun="${g}">Buy · ${fmt(info.price)} cr</button>`;
    const tracks = own && equipped
      ? `<div class="up-list">${GUN_TRACKS[g]
          .map((t) => this.trackRow(t, p.guns[g].tiers[t.key] ?? 0, `data-gun="${g}" data-gun-up="${t.key}"`, `data-gun="${g}" data-gun-down="${t.key}"`, '', equipped))
          .join('')}</div>`
      : own
        ? '<p class="muted small">Equip to see and buy its upgrades. Gun upgrades use power only while the gun is equipped, and are kept when you switch.</p>'
        : '';
    return `<div class="gun ${equipped ? 'equipped' : ''}">
      <div class="gun-head"><div><b>${info.label}</b><div class="muted small">${esc(info.plays)}</div></div>${action}</div>
      ${tracks}
    </div>`;
  }

  private moduleCard(m: Module): string {
    const p = this.profile;
    const info = MODULE_INFO[m];
    const own = p.modulesOwned.includes(m);
    const on = p.modules.includes(m);
    let action = '';
    if (!own) {
      action = moduleSlots(p.level) === 0 ? '<span class="tag">Level 3</span>' : `<button type="button" class="btn small primary" data-buy-module="${m}">Buy · ${fmt(info.price)} cr</button>`;
    } else {
      action = `<button type="button" class="btn small ${on ? 'active' : ''}" data-toggle-module="${m}" aria-pressed="${on}">${on ? 'Equipped' : 'Equip'}</button>`;
    }
    return `<div class="gun ${on ? 'equipped' : ''}"><div class="gun-head"><div><b>${info.label}</b><div class="muted small">${esc(info.about)}</div></div>${action}</div></div>`;
  }

  private challengeRow(c: Challenge, blocked: boolean): string {
    const p = this.profile;
    const open = c.level <= p.level + 1;
    const beaten = p.beaten.includes(c.key);
    const { xp: winXp, credits: winCr, halved: half } = rewardFor(p.level, 'win', c.level);
    return `<li class="ch ${open ? '' : 'locked'}">
      <div class="ch-lvl">L${c.level}</div>
      <div class="ch-body">
        <b>${esc(c.name)}</b>${beaten ? ' <span class="tag on">Beaten</span>' : ''}
        <div class="muted small">${esc(c.about)} ${esc(loadoutSummary(c.profile))}</div>
        <div class="small">Win: +${winXp} XP, +${winCr} cr${half ? ' (half: much lower level)' : ''}</div>
      </div>
      ${open ? `<button type="button" class="btn primary" data-challenge="${c.key}" ${blocked ? 'disabled' : ''}>Fight</button>` : `<span class="tag">Level ${c.level - 1}</span>`}
    </li>`;
  }
}
