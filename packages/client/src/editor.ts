// The behavior graph editor (spec 4): a touch-first, auto-laid-out tree.
// Tap "+ Add step" to add a node, tap a node to edit it, drag the grip to move it,
// tap the arrow to fold a section. Layout is automatic: the tree is an indented outline,
// which fits a 30-node graph on a phone without pinch and pan.
import {
  ACTIONS,
  LOGIC,
  MODULE_LABELS,
  SENSORS,
  actionDef,
  childLists,
  countNodes,
  describeNode,
  paramOf,
  sensorDef,
  validateGraph,
  type BrainGraph,
  type GraphNode,
  type Issue,
  type Module,
  type SensorKind,
  type ValidateOptions,
} from '@rbm/sim';
import {
  duplicate,
  findNode,
  insert,
  locate,
  listAt,
  move,
  remove,
  setConditionType,
  shift,
  subtreeSize,
  update,
  type NewNode,
  type Slot,
} from './model';

const esc = (s: string) => s.replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);

const CHIP: Record<GraphNode['type'], string> = {
  priority: 'Priority',
  sensor: 'If',
  not: 'If not',
  branch: 'If / else',
  action: 'Do',
};

function conditionText(n: GraphNode): string {
  if (n.type === 'action' || n.type === 'priority') return '';
  const d = sensorDef(n.sensor);
  if (!d) return n.sensor;
  if (!d.param) return d.label;
  return `${d.label} ${paramOf(n)}${d.param.unit === '%' ? '%' : ' ' + d.param.unit}`;
}

function rowLabel(n: GraphNode, isRoot: boolean): string {
  if (n.type === 'priority') return isRoot ? 'Every tick, do the first step that applies' : 'First step that applies';
  if (n.type === 'action') return actionDef(n.action)?.label ?? n.action;
  return conditionText(n);
}

export interface EditorOptions {
  onChange(graph: BrainGraph): void;
}

export class GraphEditor {
  private graph: BrainGraph;
  private budget = 8;
  private rules: ValidateOptions = {};
  private collapsed = new Set<string>();
  private history: BrainGraph[] = [];
  private issues: Issue[] = [];
  private readonly tree: HTMLElement;
  private readonly meter: HTMLElement;
  private readonly summary: HTMLElement;
  private readonly undoBtn: HTMLButtonElement;
  private readonly dialog: HTMLDialogElement;
  private drag: {
    id: string;
    ghost: HTMLElement;
    line: HTMLElement;
    target: { slot: Slot; index: number } | null;
    y: number;
    raf: number;
  } | null = null;

  constructor(root: HTMLElement, graph: BrainGraph, private readonly opts: EditorOptions) {
    this.graph = graph;
    root.classList.add('editor');
    root.innerHTML = `
      <div class="ed-bar">
        <div class="ed-meter" aria-live="polite"></div>
        <button type="button" class="btn small ed-undo" disabled>Undo</button>
        <button type="button" class="btn small ed-fold">Fold all</button>
      </div>
      <div class="ed-summary" aria-live="polite"></div>
      <div class="ed-tree"></div>`;
    this.tree = root.querySelector('.ed-tree')!;
    this.meter = root.querySelector('.ed-meter')!;
    this.summary = root.querySelector('.ed-summary')!;
    this.undoBtn = root.querySelector('.ed-undo')!;
    this.dialog = document.createElement('dialog');
    this.dialog.className = 'sheet';
    document.body.appendChild(this.dialog);

    this.undoBtn.addEventListener('click', () => this.undo());
    root.querySelector('.ed-fold')!.addEventListener('click', (ev) => {
      const btn = ev.currentTarget as HTMLButtonElement;
      if (this.collapsed.size > 0) {
        this.collapsed.clear();
      } else {
        for (const c of this.graph.root.type === 'priority' ? this.graph.root.children : []) {
          if (childLists(c).some((l) => l.length > 0)) this.collapsed.add(c.id);
        }
      }
      btn.textContent = this.collapsed.size > 0 ? 'Unfold all' : 'Fold all';
      this.render();
    });
    this.tree.addEventListener('click', (ev) => this.onTreeClick(ev));
    this.tree.addEventListener('pointerdown', (ev) => this.onPointerDown(ev));
    this.summary.addEventListener('click', (ev) => {
      const b = (ev.target as HTMLElement).closest<HTMLElement>('[data-goto]');
      if (b) this.reveal(b.dataset.goto!);
    });
    this.dialog.addEventListener('click', (ev) => {
      if (ev.target === this.dialog) this.dialog.close(); // tap on the backdrop
    });
    this.render();
  }

  // ---------- State ----------

  getGraph(): BrainGraph {
    return this.graph;
  }

  getIssues(): Issue[] {
    return this.issues;
  }

  setGraph(g: BrainGraph, keepHistory = false): void {
    if (keepHistory) this.history.push(this.graph);
    else this.history = [];
    this.graph = g;
    this.collapsed.clear();
    this.render();
    this.opts.onChange(this.graph);
  }

  setBudget(n: number): void {
    this.budget = n;
    this.render();
  }

  /** What the robot can use: equipped modules and nodes it has not unlocked yet. */
  setRules(budget: number, rules: ValidateOptions): void {
    this.budget = budget;
    this.rules = rules;
    this.render();
  }

  /** Why a node kind cannot be used right now, or null. */
  private unavailable(kind: string, module?: Module): string | null {
    const lock = this.rules.locked?.get(kind);
    if (lock) return lock;
    if (module && this.rules.modules && !this.rules.modules.includes(module)) return `Needs ${MODULE_LABELS[module]}`;
    return null;
  }

  private commit(g: BrainGraph): void {
    if (g === this.graph) return;
    this.history.push(this.graph);
    if (this.history.length > 100) this.history.shift();
    this.graph = g;
    this.render();
    this.opts.onChange(this.graph);
  }

  private undo(): void {
    const prev = this.history.pop();
    if (!prev) return;
    this.graph = prev;
    if (this.dialog.open) this.dialog.close();
    this.render();
    this.opts.onChange(this.graph);
  }

  private used(): number {
    return countNodes(this.graph);
  }

  // ---------- Rendering ----------

  render(): void {
    this.issues = validateGraph(this.graph, this.budget, this.rules);
    const used = this.used();
    const over = used > this.budget;
    this.meter.innerHTML =
      `<span class="${over ? 'bad' : ''}"><b>${used}</b> / ${this.budget} nodes</span>` +
      `<span class="meter-bar"><span style="width:${Math.min(100, (used / this.budget) * 100)}%" class="${over ? 'bad' : used === this.budget ? 'full' : ''}"></span></span>`;
    this.undoBtn.disabled = this.history.length === 0;

    const errors = this.issues.filter((i) => i.level === 'error');
    const warnings = this.issues.filter((i) => i.level === 'warning');
    this.summary.className = `ed-summary ${errors.length ? 'bad' : warnings.length ? 'warn' : 'ok'}`;
    this.summary.innerHTML = errors.length
      ? `<b>Can't fight yet:</b> ${errors.map((e) => `<button type="button" class="linkish" data-goto="${esc(e.nodeId)}">${esc(e.message)}</button>`).join(' ')}`
      : warnings.length
        ? `Ready to fight. ${warnings.length === 1 ? '1 note' : `${warnings.length} notes`}: ${warnings
            .map((w) => `<button type="button" class="linkish" data-goto="${esc(w.nodeId)}">${esc(w.message)}</button>`)
            .join(' ')}`
        : 'Ready to fight.';

    const byNode = new Map<string, Issue[]>();
    for (const i of this.issues) byNode.set(i.nodeId, [...(byNode.get(i.nodeId) ?? []), i]);

    const ul = document.createElement('ul');
    ul.className = 'gl root-list';
    ul.appendChild(this.renderNode(this.graph.root, true, byNode));
    // Keep the old elements when nothing changed, so a tap that caused this render (for example,
    // leaving the Processor field by tapping "+ Add step") still lands on the button it started on.
    const old = this.tree.firstElementChild;
    if (!old || old.outerHTML !== ul.outerHTML) this.tree.replaceChildren(ul);
  }

  private renderNode(n: GraphNode, isRoot: boolean, byNode: Map<string, Issue[]>): HTMLLIElement {
    const li = document.createElement('li');
    li.className = `gn t-${n.type}`;
    li.dataset.id = n.id;
    const lists = childLists(n);
    const inside = lists.reduce((a, l) => a + l.reduce((b, c) => b + subtreeSize(c), 0), 0);
    const folded = this.collapsed.has(n.id);
    const own = byNode.get(n.id) ?? [];
    const level = own.some((i) => i.level === 'error') ? 'err' : own.length ? 'warn' : '';

    const row = document.createElement('div');
    row.className = `row ${level}`;
    row.dataset.id = n.id;
    row.innerHTML =
      (isRoot ? '<span class="handle ghost" aria-hidden="true"></span>' : '<button type="button" class="handle" aria-label="Drag to move"><i></i></button>') +
      (lists.length
        ? `<button type="button" class="fold" aria-label="${folded ? 'Unfold' : 'Fold'}" aria-expanded="${!folded}">${folded ? '▸' : '▾'}</button>`
        : '<span class="fold ghost"></span>') +
      `<button type="button" class="body" aria-label="Edit ${esc(describeNode(n))}">` +
      `<span class="chip">${isRoot ? 'Root' : CHIP[n.type]}</span>` +
      `<span class="lbl">${esc(rowLabel(n, isRoot))}</span>` +
      (folded && inside ? `<span class="count">${inside} inside</span>` : '') +
      `</button>`;
    li.appendChild(row);

    for (const i of own) {
      const m = document.createElement('div');
      m.className = `msg ${i.level}`;
      m.textContent = i.message;
      li.appendChild(m);
    }

    if (lists.length && !folded) {
      lists.forEach((list, slot) => {
        if (n.type === 'branch') {
          const h = document.createElement('div');
          h.className = 'sub';
          h.textContent = slot === 0 ? 'Yes' : 'No (optional: empty means move on)';
          li.appendChild(h);
        }
        const kids = document.createElement('ul');
        kids.className = 'gl';
        for (const c of list) kids.appendChild(this.renderNode(c, false, byNode));
        const add = document.createElement('li');
        add.className = 'addrow';
        add.innerHTML = `<button type="button" class="add" data-parent="${esc(n.id)}" data-slot="${slot}">+ Add step</button>`;
        kids.appendChild(add);
        li.appendChild(kids);
      });
    }
    return li;
  }

  /** Unfold the path to a node, scroll to it and flash it. */
  private reveal(id: string): void {
    let changed = false;
    let loc = locate(this.graph, id);
    while (loc) {
      if (this.collapsed.delete(loc.parent.id)) changed = true;
      loc = locate(this.graph, loc.parent.id);
    }
    if (changed) this.render();
    const row = this.tree.querySelector<HTMLElement>(`.row[data-id="${CSS.escape(id)}"]`);
    if (!row) return;
    row.scrollIntoView({ block: 'center', behavior: 'smooth' });
    row.classList.remove('flash');
    void row.offsetWidth;
    row.classList.add('flash');
  }

  // ---------- Clicks ----------

  private onTreeClick(ev: MouseEvent): void {
    const t = ev.target as HTMLElement;
    const add = t.closest<HTMLElement>('.add');
    if (add) {
      const slot = { parentId: add.dataset.parent!, slot: Number(add.dataset.slot) };
      this.openPalette(slot, this.defaultIndex(slot));
      return;
    }
    const fold = t.closest<HTMLElement>('.fold');
    if (fold && !fold.classList.contains('ghost')) {
      const id = fold.closest<HTMLElement>('.row')!.dataset.id!;
      if (!this.collapsed.delete(id)) this.collapsed.add(id);
      this.render();
      return;
    }
    const body = t.closest<HTMLElement>('.body');
    if (body) this.openInspector(body.closest<HTMLElement>('.row')!.dataset.id!);
  }

  // ---------- Palette (add a node) ----------

  /**
   * Where "+ Add step" inserts: at the end, except when the list ends in an action. That action is
   * the list's fallback and anything after it could never run, so the new step goes just above it.
   */
  private defaultIndex(slot: Slot): number {
    const list = listAt(this.graph, slot) ?? [];
    const last = list[list.length - 1];
    return last && last.type === 'action' ? list.length - 1 : list.length;
  }

  private slotLabel(slot: Slot, index: number): string {
    const p = findNode(this.graph, slot.parentId);
    if (!p) return '';
    const list = childLists(p)[slot.slot] ?? [];
    const before = index < list.length ? list[index] : null;
    const where = before ? ` above “${describeNode(before)}”` : '';
    if (p.id === this.graph.root.id) return before ? `in the root,${where}` : 'at the end of the root';
    const name = describeNode(p);
    if (p.type === 'branch') return `under ${slot.slot === 0 ? 'Yes' : 'No'} of “${name}”${where}`;
    return `inside “${name}”${where}`;
  }

  private openPalette(slot: Slot, index: number, conditionFor?: 'sensor' | 'not' | 'branch'): void {
    const used = this.used();
    const full = used >= this.budget;
    const d = this.dialog;
    const cond = conditionFor ?? 'sensor';
    const prefix = cond === 'not' ? 'If not' : cond === 'branch' ? 'If / else:' : 'If';
    d.innerHTML = `
      <div class="sheet-head">
        <h2>${conditionFor && conditionFor !== 'sensor' ? `${prefix} which condition?` : 'Add a step'}</h2>
        <button type="button" class="btn small" data-close>Close</button>
      </div>
      <p class="muted">${esc(this.slotLabel(slot, index))} · ${used} of ${this.budget} nodes used</p>
      ${full ? `<p class="msg error">The Processor is full. Remove a node, or raise Processor in the build settings.</p>` : ''}
      ${
        conditionFor && conditionFor !== 'sensor'
          ? ''
          : `<h3>Act <span class="muted">ends the path</span></h3>
      <div class="pal">${ACTIONS.map((a) => {
        const why = this.unavailable(a.kind, a.module);
        return `<button type="button" class="pal-item t-action" data-new="action:${a.kind}" ${full || why ? 'disabled' : ''}><b>${a.label}</b><span>${esc(why ? `${why}. ${a.help}` : a.help)}</span></button>`;
      }).join('')}</div>`
      }
      <h3>${conditionFor && conditionFor !== 'sensor' ? 'Condition' : 'Check a condition'} <span class="muted">then add steps inside</span></h3>
      <div class="pal">${SENSORS.map((s) => {
        const why = this.unavailable(s.kind, s.module);
        return `<button type="button" class="pal-item t-sensor" data-new="${cond}:${s.kind}" ${full || why ? 'disabled' : ''}><b>${prefix} ${s.label}${s.param ? ' …' : ''}</b><span>${esc(why ? `${why}. ${s.help}` : s.help)}</span></button>`;
      }).join('')}</div>
      ${
        conditionFor && conditionFor !== 'sensor'
          ? ''
          : `<h3>Logic</h3>
      <div class="pal">${LOGIC.map(
        (l) => `<button type="button" class="pal-item t-${l.type}" data-logic="${l.type}" ${full ? 'disabled' : ''}><b>${l.label}</b><span>${esc(l.help)}</span></button>`,
      ).join('')}</div>`
      }`;
    d.onclick = (ev) => {
      const t = ev.target as HTMLElement;
      if (ev.target === d || t.closest('[data-close]')) {
        d.close();
        return;
      }
      const logic = t.closest<HTMLElement>('[data-logic]');
      if (logic) {
        const type = logic.dataset.logic as 'priority' | 'not' | 'branch';
        if (type === 'priority') this.add(slot, index, { type: 'priority' });
        else this.openPalette(slot, index, type);
        return;
      }
      const item = t.closest<HTMLElement>('[data-new]');
      if (!item) return;
      const [kind, value] = item.dataset.new!.split(':');
      const spec: NewNode =
        kind === 'action' ? { type: 'action', action: value as never } : { type: kind as 'sensor' | 'not' | 'branch', sensor: value as SensorKind };
      this.add(slot, index, spec);
    };
    if (!d.open) d.showModal();
    d.scrollTop = 0;
  }

  private add(slot: Slot, index: number, spec: NewNode): void {
    const { graph, id } = insert(this.graph, slot, index, spec);
    if (!id) return;
    this.commit(graph);
    const n = findNode(this.graph, id)!;
    if (n.type === 'action') {
      this.dialog.close();
      this.reveal(id);
    } else {
      // A new condition is useless until it holds a step, so go straight to adding one inside.
      this.reveal(id);
      if (this.used() < this.budget) this.openPalette({ parentId: id, slot: 0 }, 0);
      else this.dialog.close();
    }
  }

  // ---------- Inspector (edit a node) ----------

  private openInspector(id: string): void {
    const n = findNode(this.graph, id);
    if (!n) return;
    const isRoot = id === this.graph.root.id;
    const loc = locate(this.graph, id);
    const size = subtreeSize(n);
    const d = this.dialog;
    const def = n.type === 'action' || n.type === 'priority' ? null : sensorDef(n.sensor);
    const help =
      n.type === 'action'
        ? actionDef(n.action)?.help
        : n.type === 'priority'
          ? LOGIC[0].help
          : def?.help;
    const own = this.issues.filter((i) => i.nodeId === id);

    let body = '';
    if (n.type === 'sensor' || n.type === 'not' || n.type === 'branch') {
      body += `<h3>Type</h3><div class="seg" role="group">
        ${(['sensor', 'not', 'branch'] as const)
          .map((t) => `<button type="button" class="btn ${n.type === t ? 'active' : ''}" data-ctype="${t}">${CHIP[t]}</button>`)
          .join('')}</div>`;
      body += `<h3>Condition</h3><div class="pal compact">${SENSORS.map((s) => {
        const why = s.kind === n.sensor ? null : this.unavailable(s.kind, s.module);
        return `<button type="button" class="pal-item t-sensor ${s.kind === n.sensor ? 'active' : ''}" data-sensor="${s.kind}" ${why ? `disabled title="${esc(why)}"` : ''}><b>${s.label}</b>${why ? `<span>${esc(why)}</span>` : ''}</button>`;
      }).join('')}</div>`;
      if (def?.param) {
        const p = paramOf(n);
        body += `<h3>Value</h3><div class="stepper">
          <button type="button" class="btn" data-step="-1" aria-label="Less" ${p <= def.param.min ? 'disabled' : ''}>−</button>
          <output><b>${p}</b> ${esc(def.param.unit)}</output>
          <button type="button" class="btn" data-step="1" aria-label="More" ${p >= def.param.max ? 'disabled' : ''}>+</button>
        </div>`;
      }
    } else if (n.type === 'action') {
      body += `<h3>Action</h3><div class="pal compact">${ACTIONS.map((a) => {
        const why = a.kind === n.action ? null : this.unavailable(a.kind, a.module);
        return `<button type="button" class="pal-item t-action ${a.kind === n.action ? 'active' : ''}" data-action="${a.kind}" ${why ? `disabled title="${esc(why)}"` : ''}><b>${a.label}</b>${why ? `<span>${esc(why)}</span>` : ''}</button>`;
      }).join('')}</div>`;
    }

    const canAddInside = n.type !== 'action';
    body += `<div class="ops">
      ${canAddInside ? `<button type="button" class="btn" data-op="add">+ Add step inside</button>` : ''}
      ${!isRoot ? `<button type="button" class="btn" data-op="up" ${loc && loc.index > 0 ? '' : 'disabled'}>Move up</button>` : ''}
      ${!isRoot ? `<button type="button" class="btn" data-op="down" ${loc && loc.index < loc.list.length - 1 ? '' : 'disabled'}>Move down</button>` : ''}
      ${!isRoot ? `<button type="button" class="btn" data-op="dup" ${this.used() + size > this.budget ? 'disabled title="Not enough Processor budget"' : ''}>Duplicate${size > 1 ? ` (${size} nodes)` : ''}</button>` : ''}
      ${!isRoot ? `<button type="button" class="btn danger" data-op="del">Delete${size > 1 ? ` (${size} nodes)` : ''}</button>` : ''}
    </div>`;

    d.innerHTML = `
      <div class="sheet-head">
        <h2><span class="chip inline t-${n.type}">${isRoot ? 'Root' : CHIP[n.type]}</span> ${esc(isRoot ? 'Root' : describeNode(n))}</h2>
        <button type="button" class="btn small" data-close>Done</button>
      </div>
      ${help ? `<p class="muted">${esc(help)}</p>` : ''}
      ${isRoot ? '<p class="muted">The root is evaluated every tick, 20 times a second. Its steps are tried top to bottom.</p>' : ''}
      ${own.map((i) => `<p class="msg ${i.level}">${esc(i.message)}</p>`).join('')}
      ${body}`;

    d.onclick = (ev) => {
      const t = ev.target as HTMLElement;
      if (ev.target === d || t.closest('[data-close]')) {
        d.close();
        return;
      }
      const btn = t.closest<HTMLButtonElement>('button');
      if (!btn || btn.disabled) return;
      if (btn.dataset.ctype) {
        this.commit(update(this.graph, id, (x) => setConditionType(x, btn.dataset.ctype as 'sensor' | 'not' | 'branch')));
      } else if (btn.dataset.sensor) {
        const kind = btn.dataset.sensor as SensorKind;
        const pd = sensorDef(kind)?.param;
        this.commit(
          update(this.graph, id, (x) => {
            if (x.type === 'action' || x.type === 'priority') return x;
            const { param: _old, ...rest } = x;
            void _old;
            return (pd ? { ...rest, sensor: kind, param: pd.default } : { ...rest, sensor: kind }) as GraphNode;
          }),
        );
      } else if (btn.dataset.step && def?.param) {
        const pd = def.param;
        this.commit(
          update(this.graph, id, (x) => {
            if (x.type === 'action' || x.type === 'priority') return x;
            const v = Math.min(pd.max, Math.max(pd.min, paramOf(x) + Number(btn.dataset.step) * pd.step));
            return { ...x, param: v };
          }),
        );
      } else if (btn.dataset.action) {
        this.commit(update(this.graph, id, (x) => (x.type === 'action' ? { ...x, action: btn.dataset.action as never } : x)));
      } else if (btn.dataset.op === 'add') {
        const slot = { parentId: id, slot: 0 };
        this.openPalette(slot, this.defaultIndex(slot));
        return;
      } else if (btn.dataset.op === 'up' || btn.dataset.op === 'down') {
        this.commit(shift(this.graph, id, btn.dataset.op === 'up' ? -1 : 1));
      } else if (btn.dataset.op === 'dup') {
        const r = duplicate(this.graph, id);
        this.commit(r.graph);
        d.close();
        this.reveal(r.id);
        return;
      } else if (btn.dataset.op === 'del') {
        this.commit(remove(this.graph, id));
        d.close();
        return;
      } else {
        return;
      }
      this.openInspector(id); // refresh with the new values
    };
    if (!d.open) d.showModal();
  }

  // ---------- Drag to move ----------

  private onPointerDown(ev: PointerEvent): void {
    const handle = (ev.target as HTMLElement).closest<HTMLElement>('.handle:not(.ghost)');
    if (!handle || ev.button > 0) return;
    ev.preventDefault();
    const row = handle.closest<HTMLElement>('.row')!;
    const id = row.dataset.id!;
    const ghost = document.createElement('div');
    ghost.className = 'drag-ghost';
    ghost.textContent = describeNode(findNode(this.graph, id)!);
    const line = document.createElement('div');
    line.className = 'drop-line';
    line.hidden = true;
    document.body.append(ghost, line);
    row.closest('li')!.classList.add('dragging');
    this.drag = { id, ghost, line, target: null, y: ev.clientY, raf: 0 };
    handle.setPointerCapture(ev.pointerId);
    this.moveGhost(ev.clientX, ev.clientY);

    const onMove = (e: PointerEvent) => {
      if (!this.drag) return;
      this.drag.y = e.clientY;
      this.moveGhost(e.clientX, e.clientY);
      this.findTarget(e.clientX, e.clientY);
    };
    const finish = (apply: boolean) => {
      handle.removeEventListener('pointermove', onMove);
      handle.removeEventListener('pointerup', onUp);
      handle.removeEventListener('pointercancel', onCancel);
      const dr = this.drag;
      this.drag = null;
      if (!dr) return;
      cancelAnimationFrame(dr.raf);
      dr.ghost.remove();
      dr.line.remove();
      this.tree.querySelector('.dragging')?.classList.remove('dragging');
      if (apply && dr.target) {
        const g = move(this.graph, dr.id, dr.target.slot, dr.target.index);
        this.commit(g);
        if (g !== this.graph) this.reveal(dr.id);
      }
    };
    const onUp = () => finish(true);
    const onCancel = () => finish(false);
    handle.addEventListener('pointermove', onMove);
    handle.addEventListener('pointerup', onUp);
    handle.addEventListener('pointercancel', onCancel);

    // Scroll the page while the finger is held near the top or bottom edge.
    const scroll = () => {
      if (!this.drag) return;
      const y = this.drag.y;
      const edge = 70;
      if (y < edge) window.scrollBy(0, -Math.ceil((edge - y) / 5));
      else if (y > window.innerHeight - edge) window.scrollBy(0, Math.ceil((y - window.innerHeight + edge) / 5));
      this.drag.raf = requestAnimationFrame(scroll);
    };
    this.drag.raf = requestAnimationFrame(scroll);
  }

  private moveGhost(x: number, y: number): void {
    if (!this.drag) return;
    this.drag.ghost.style.transform = `translate(${x + 12}px, ${y - 18}px)`;
  }

  private findTarget(x: number, y: number): void {
    const dr = this.drag!;
    dr.target = null;
    dr.line.hidden = true;
    const el = document.elementFromPoint(x, y) as HTMLElement | null;
    if (!el || !this.tree.contains(el)) return;

    const show = (top: number, left: number, width: number) => {
      dr.line.hidden = false;
      dr.line.style.transform = `translate(${left}px, ${top - 2}px)`;
      dr.line.style.width = `${width}px`;
    };

    const add = el.closest<HTMLElement>('.addrow');
    if (add) {
      const btn = add.querySelector<HTMLElement>('.add')!;
      const slot = { parentId: btn.dataset.parent!, slot: Number(btn.dataset.slot) };
      if (slot.parentId === dr.id || this.isInsideDragged(slot.parentId)) return;
      dr.target = { slot, index: Number.MAX_SAFE_INTEGER };
      const r = btn.getBoundingClientRect();
      show(r.top, r.left, r.width);
      return;
    }
    const row = el.closest<HTMLElement>('.row');
    if (!row) return;
    const id = row.dataset.id!;
    if (id === dr.id || this.isInsideDragged(id)) return;
    const r = row.getBoundingClientRect();
    if (id === this.graph.root.id) {
      dr.target = { slot: { parentId: id, slot: 0 }, index: 0 };
      show(r.bottom, r.left + 24, r.width - 24);
      return;
    }
    const loc = locate(this.graph, id)!;
    const below = y > r.top + r.height / 2;
    dr.target = { slot: { parentId: loc.parent.id, slot: loc.slot }, index: loc.index + (below ? 1 : 0) };
    show(below ? r.bottom : r.top, r.left, r.width);
  }

  private isInsideDragged(id: string): boolean {
    const dr = this.drag;
    if (!dr) return false;
    const n = findNode(this.graph, dr.id);
    if (!n) return false;
    let inside = false;
    const visit = (x: GraphNode) => {
      if (x.id === id) inside = true;
      for (const l of childLists(x)) l.forEach(visit);
    };
    visit(n);
    return inside;
  }
}
