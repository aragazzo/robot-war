// The replay graph trace (spec 2, "Review"): the robot's graph, with the path that was in control
// at the current moment highlighted, how much of the match each node was in control, and a summary
// of damage dealt and taken and time spent blind.
import { TICKS_PER_SECOND, childLists, describeNode, type BrainGraph, type Frame, type GraphNode, type MatchEvent } from '@rbm/sim';

const esc = (s: string) => s.replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);
const secs = (ticks: number) => `${(ticks / TICKS_PER_SECOND).toFixed(1)} s`;
const CHIP: Record<GraphNode['type'], string> = { priority: 'Priority', sensor: 'If', not: 'If not', branch: 'If / else', action: 'Do' };

interface Segment {
  from: number;
  path: string[];
}

interface RobotTrace {
  graph: BrainGraph | null;
  segments: Segment[]; // which path was in control from which tick
  share: Map<string, number>; // node id -> ticks in control
  stats: { dealt: number; taken: number; shots: number; hits: number; aware: number; blind: number };
}

export interface TraceInput {
  graphs: (BrainGraph | null)[];
  names: [string, string];
  events: MatchEvent[];
  frames: Frame[];
  endTick: number;
}

export class TracePanel {
  private traces: RobotTrace[] = [];
  private robot = 0;
  private names: [string, string] = ['A', 'B'];
  private total = 1;
  private lastPath = '';

  constructor(private readonly el: HTMLElement) {
    el.addEventListener('click', (ev) => {
      const b = (ev.target as HTMLElement).closest<HTMLButtonElement>('[data-trace-robot]');
      if (!b) return;
      this.robot = Number(b.dataset.traceRobot);
      this.render();
    });
  }

  load(input: TraceInput): void {
    this.names = input.names;
    this.total = Math.max(1, input.frames.length);
    this.traces = [0, 1].map((i) => {
      const segments: Segment[] = [];
      for (const e of input.events) {
        if (e.type === 'action' && e.robot === i) segments.push({ from: e.tick, path: String((e.data as { branch: string }).branch).split('>') });
      }
      const share = new Map<string, number>();
      segments.forEach((s, k) => {
        const to = k + 1 < segments.length ? segments[k + 1].from : this.total;
        for (const id of s.path) share.set(id, (share.get(id) ?? 0) + (to - s.from));
      });
      const stats = { dealt: 0, taken: 0, shots: 0, hits: 0, aware: 0, blind: 0 };
      for (const e of input.events) {
        if (e.type === 'damage') {
          const amount = (e.data as { amount: number }).amount;
          if (e.robot === i) stats.taken += amount;
          else stats.dealt += amount;
        } else if (e.type === 'shot' && e.robot === i) {
          stats.shots++;
          if ((e.data as { hit: boolean }).hit) stats.hits++;
        }
      }
      for (const f of input.frames) {
        const mine = f.robots[i].perception;
        if (mine === 'aware') stats.aware++;
        // Blind: the enemy knows where you are and you do not know where it is.
        else if (f.robots[1 - i].perception === 'aware') stats.blind++;
      }
      return { graph: input.graphs[i] ?? null, segments, share, stats };
    });
    this.lastPath = '';
    this.render();
  }

  /** Highlight the path in control at this tick. */
  setTick(tick: number): void {
    const t = this.traces[this.robot];
    if (!t) return;
    let path: string[] = [];
    for (const s of t.segments) {
      if (s.from > tick) break;
      path = s.path;
    }
    const key = path.join('>');
    if (key === this.lastPath) return;
    this.lastPath = key;
    const on = new Set(path);
    for (const row of this.el.querySelectorAll<HTMLElement>('.tr-row')) row.classList.toggle('on', on.has(row.dataset.id!));
  }

  private render(): void {
    const t = this.traces[this.robot];
    if (!t) {
      this.el.innerHTML = '<p class="muted">Run or open a match to see its trace.</p>';
      return;
    }
    const s = t.stats;
    const pct = (n: number) => `${Math.round((n / this.total) * 100)}%`;
    this.el.innerHTML = `
      <div class="seg" role="group" aria-label="Robot">
        ${[0, 1].map((i) => `<button type="button" class="btn small ${i === this.robot ? 'active' : ''}" data-trace-robot="${i}">${esc(this.names[i])}</button>`).join('')}
      </div>
      <dl class="tr-stats">
        <div><dt>Damage dealt</dt><dd>${s.dealt}</dd></div>
        <div><dt>Damage taken</dt><dd>${s.taken}</dd></div>
        <div><dt>Shots hit</dt><dd>${s.hits} / ${s.shots}</dd></div>
        <div><dt>Aware of enemy</dt><dd>${secs(s.aware)} (${pct(s.aware)})</dd></div>
        <div title="The enemy was Aware of this robot while this robot was not Aware of it"><dt>Blind while seen</dt><dd>${secs(s.blind)}</dd></div>
      </dl>
      ${
        t.graph
          ? `<p class="muted small">Highlighted: the path in control right now. Percent: share of the match each node was in control.</p>
             <ul class="gl tr-tree">${this.node(t.graph.root, t, true)}</ul>`
          : '<p class="muted">This robot has a built-in brain with no graph.</p>'
      }`;
    this.lastPath = '';
  }

  private node(n: GraphNode, t: RobotTrace, root = false): string {
    const share = t.share.get(n.id) ?? 0;
    const lists = childLists(n);
    const label = root ? 'Root' : n.type === 'priority' ? 'Priority' : describeNode(n).replace(/^If (not )?/, '');
    const kids = lists
      .map((l, k) => {
        if (n.type === 'branch') return `<li class="sub">${k === 0 ? 'Yes' : 'No'}</li>${l.map((c) => this.node(c, t)).join('')}`;
        return l.map((c) => this.node(c, t)).join('');
      })
      .join('');
    return `<li class="gn t-${n.type}">
      <div class="row tr-row ${share === 0 ? 'never' : ''}" data-id="${esc(n.id)}">
        <span class="body"><span class="chip">${root ? 'Root' : CHIP[n.type]}</span><span class="lbl">${esc(label)}</span>
        <span class="count">${share ? `${Math.round((share / this.total) * 100)}%` : 'never'}</span></span>
      </div>
      ${kids ? `<ul class="gl">${kids}</ul>` : ''}
    </li>`;
  }
}
