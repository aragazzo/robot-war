// The Ranked screen (spec 8): your rating, a button to fight a snapshot of another player's build,
// your recent matches (attacks and defenses) with replays, and the leaderboard.
import { api, ApiError, type Leader, type MatchSummary } from './api';

const esc = (s: string) => s.replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);

export interface RankedHooks {
  me(): { username: string; rating: number; games: number };
  canFight(): string | null;
  draftName(): string;
  onFind(): Promise<void>;
  onWatch(id: string): void;
}

export class RankedScreen {
  private matches: MatchSummary[] = [];
  private leaders: Leader[] = [];
  private busy = false;
  private error = '';

  constructor(private readonly el: HTMLElement, private readonly hooks: RankedHooks) {
    el.addEventListener('click', (ev) => this.onClick(ev));
  }

  async refresh(): Promise<void> {
    try {
      const [m, l] = await Promise.all([api.matches(), api.leaderboard()]);
      this.matches = m.matches;
      this.leaders = l.players;
      this.error = '';
    } catch (e) {
      this.error = e instanceof ApiError ? e.message : String(e);
    }
    this.render();
  }

  private async onClick(ev: MouseEvent): Promise<void> {
    const b = (ev.target as HTMLElement).closest<HTMLButtonElement>('button');
    if (!b || b.disabled) return;
    if (b.dataset.find !== undefined) {
      this.busy = true;
      this.error = '';
      this.render();
      try {
        await this.hooks.onFind();
      } catch (e) {
        this.error = e instanceof ApiError ? e.message : String(e);
      } finally {
        this.busy = false;
        this.render();
      }
    } else if (b.dataset.watch) {
      this.hooks.onWatch(b.dataset.watch);
    }
  }

  render(): void {
    const me = this.hooks.me();
    const block = this.hooks.canFight();
    const outcome = (m: MatchSummary) =>
      m.outcome === 'win' ? '<span class="hit">Win</span>' : m.outcome === 'loss' ? '<span class="dmg">Loss</span>' : '<span class="muted">Draw</span>';
    const delta = (d: number | null) => (d === null ? '' : `<span class="${d >= 0 ? 'hit' : 'dmg'}">${d >= 0 ? '+' : ''}${d}</span>`);
    this.el.innerHTML = `
      <section class="card g-head">
        <div class="g-level"><span class="lvl">Rating <b>${me.rating}</b></span><span class="xp">${me.games} ranked games</span></div>
        <p class="muted small">Your current build is locked and fights the latest locked build of a player near your rating,
          at most 3 levels apart. It also becomes your defense: other players fight it while you are away, and you see those results here.</p>
        ${block ? `<p class="bad small">${esc(block)}</p>` : ''}
        ${this.error ? `<p class="msg error" role="alert">${esc(this.error)}</p>` : ''}
        <button type="button" class="btn primary big" data-find ${block || this.busy ? 'disabled' : ''}>${this.busy ? 'Finding a match…' : `Find a match with “${esc(this.hooks.draftName())}”`}</button>
      </section>

      <section class="card">
        <h2>Your matches</h2>
        ${
          this.matches.length
            ? `<ul class="ch-list">${this.matches
                .map(
                  (m) => `<li class="ch match">
                    <div class="ch-lvl">${outcome(m)}</div>
                    <div class="ch-body">
                      <b>${m.side === 0 ? 'You attacked' : 'You defended against'} ${esc(m.opponent)}</b>
                      <div class="muted small">${m.kind === 'ranked' ? 'Ranked' : 'Challenge'} · ${new Date(m.createdAt).toLocaleString()}
                        ${m.ratingDelta !== null ? ` · rating ${delta(m.ratingDelta)}` : ''}
                        ${m.reward ? ` · +${m.reward.xp} XP, +${m.reward.credits} cr${m.reward.daily ? ' (incl. daily bonus)' : ''}` : ''}</div>
                    </div>
                    <button type="button" class="btn small" data-watch="${m.id}">Replay</button>
                  </li>`,
                )
                .join('')}</ul>`
            : '<p class="muted">No matches yet.</p>'
        }
      </section>

      <section class="card">
        <h2>Leaderboard</h2>
        <ol class="board">${this.leaders
          .map(
            (p) => `<li class="${p.username === me.username ? 'me' : ''}">
              <span class="name">${esc(p.username)}${p.isBot ? ' <span class="tag">house bot</span>' : ''}</span>
              <span class="muted small">${p.level !== null ? `L${p.level} · ` : ''}${p.games} games</span>
              <b>${p.rating}</b></li>`,
          )
          .join('')}</ol>
      </section>`;
  }
}
