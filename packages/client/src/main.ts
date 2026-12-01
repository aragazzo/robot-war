// Page wiring. Build screen: the behavior graph editor and saved builds. Fight screen: runs a
// practice match with the simulation core, hands it to the Phaser scene, and drives the controls.
import Phaser from 'phaser';
import {
  BASE_STATS,
  M1_MAP,
  SIM_VERSION,
  TEMPLATES,
  TICKS_PER_SECOND,
  camper,
  compileGraph,
  describeNode,
  duelist,
  hasErrors,
  hunter,
  idle,
  runMatch,
  validateGraph,
  walk,
  type Brain,
  type BrainGraph,
  type Build,
  type MatchEvent,
  type Stats,
} from '@rbm/sim';
import { MatchScene, TILE_PX, buildReplay, type FogMode } from './scene';
import { GraphEditor } from './editor';
import { clampProcessor, loadBuilds, loadDraft, newBuild, saveBuilds, saveDraft, type SavedBuild } from './store';

const $ = <T extends HTMLElement>(sel: string) => document.querySelector(sel) as T;
const esc = (s: string) => s.replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);
const LETTERS = ['A', 'B'];

// ---------- Brains on offer ----------

const BOTS: Record<string, { label: string; brain: Brain }> = {
  hunter: { label: 'Hunter', brain: hunter },
  camper: { label: 'Camper', brain: camper },
  duelist: { label: 'Duelist', brain: duelist },
  idle: { label: 'Idle', brain: idle },
};

let draft: SavedBuild = loadDraft();
let saved: SavedBuild[] = loadBuilds();

interface Resolved {
  label: string;
  brain: Brain | null;
  graph: BrainGraph | null;
  error: string | null;
}

/** Turn a brain choice ("bot:hunter", "draft", "saved:<id>") into something runMatch can use. */
function resolveBrain(value: string): Resolved {
  if (value.startsWith('bot:')) {
    const b = BOTS[value.slice(4)] ?? BOTS.hunter;
    return { label: `${b.label} bot`, brain: b.brain, graph: null, error: null };
  }
  const build = value === 'draft' ? draft : saved.find((s) => `saved:${s.id}` === value);
  if (!build) return { label: 'Hunter bot', brain: hunter, graph: null, error: null };
  const issues = validateGraph(build.graph, build.processor);
  const err = issues.find((i) => i.level === 'error');
  if (err) return { label: build.name, brain: null, graph: build.graph, error: `“${build.name}” can't fight yet: ${err.message}` };
  return { label: build.name, brain: compileGraph(build.graph, build.processor), graph: build.graph, error: null };
}

function brainOptions(selected: string): string {
  const opt = (v: string, label: string) => `<option value="${esc(v)}"${v === selected ? ' selected' : ''}>${esc(label)}</option>`;
  return (
    `<optgroup label="Your build">${opt('draft', `${draft.name} (editing)`)}</optgroup>` +
    (saved.length ? `<optgroup label="Saved builds">${saved.map((s) => opt(`saved:${s.id}`, s.name)).join('')}</optgroup>` : '') +
    `<optgroup label="Bots">${Object.entries(BOTS).map(([k, b]) => opt(`bot:${k}`, `${b.label} bot`)).join('')}</optgroup>`
  );
}

// ---------- Stats form (Fight > Robots) ----------

// Stats are edited in player-facing units (spec section 5) and converted to sim units (spec 12.1).
interface StatField {
  key: keyof Stats;
  label: string;
  unit: string;
  step: number;
  min: number;
  max: number;
  toUi(v: number): number;
  toSim(v: number): number;
}
const STAT_FIELDS: StatField[] = [
  { key: 'reaction', label: 'Reaction time', unit: 'ms', step: 50, min: 50, max: 2000, toUi: (v) => v * 50, toSim: (v) => Math.round(v / 50) },
  { key: 'sensorRange', label: 'Sensor range', unit: 'tiles', step: 0.5, min: 1, max: 15, toUi: (v) => v / 1000, toSim: (v) => Math.round(v * 1000) },
  { key: 'fov', label: 'Field of view', unit: '°', step: 5, min: 10, max: 180, toUi: (v) => v, toSim: (v) => Math.round(v) },
  { key: 'moveSpeed', label: 'Move speed', unit: 'tiles/s', step: 0.1, min: 0.2, max: 6, toUi: (v) => v / 50, toSim: (v) => Math.round(v * 50) },
  { key: 'turnSpeed', label: 'Turn speed', unit: '°/s', step: 20, min: 20, max: 720, toUi: (v) => v * 20, toSim: (v) => Math.round(v / 20) },
  { key: 'hull', label: 'Hull', unit: 'HP', step: 10, min: 10, max: 500, toUi: (v) => v, toSim: (v) => Math.round(v) },
];

function buildStatsForm(): void {
  for (const fs of document.querySelectorAll<HTMLFieldSetElement>('fieldset.robot')) {
    const i = Number(fs.dataset.robot);
    const current = fs.querySelector<HTMLSelectElement>('select')?.value ?? (i === 0 ? 'draft' : 'bot:camper');
    fs.innerHTML =
      `<legend>Robot ${LETTERS[i]}</legend>` +
      `<label class="field">Brain <select name="brain${i}">${brainOptions(current)}</select></label>` +
      STAT_FIELDS.map(
        (f) =>
          `<label class="field">${f.label} <span class="unit">(${f.unit})</span>` +
          `<input name="${f.key}${i}" type="number" step="${f.step}" min="${f.min}" max="${f.max}" value="${f.toUi(BASE_STATS[f.key])}" /></label>`,
      ).join('');
  }
}

/** Refresh the brain lists after builds change, keeping the current choices. */
function refreshBrainSelects(): void {
  for (const sel of document.querySelectorAll<HTMLSelectElement>('select[name^="brain"], #b-opp')) {
    const v = sel.value;
    const isOpp = sel.id === 'b-opp';
    sel.innerHTML = brainOptions(v);
    if (isOpp) sel.querySelector('option[value="draft"]')!.textContent = `${draft.name} (mirror match)`;
    if (!sel.value) sel.value = isOpp ? 'bot:hunter' : 'draft';
  }
}

function readSetup(): { builds: [Build, Build]; stats: [Stats, Stats]; names: [string, string]; graphs: (BrainGraph | null)[]; seed: number; error: string | null } {
  const data = new FormData($<HTMLFormElement>('#setup'));
  const stats: Stats[] = [];
  const builds: Build[] = [];
  const names: string[] = [];
  const graphs: (BrainGraph | null)[] = [];
  let error: string | null = null;
  for (let i = 0; i < 2; i++) {
    const s: Stats = { ...BASE_STATS };
    for (const f of STAT_FIELDS) {
      const raw = Number(data.get(`${f.key}${i}`));
      const ui = Number.isFinite(raw) ? Math.min(f.max, Math.max(f.min, raw)) : f.toUi(BASE_STATS[f.key]);
      s[f.key] = Math.max(1, f.toSim(ui));
    }
    const r = resolveBrain(String(data.get(`brain${i}`) ?? 'bot:hunter'));
    error ??= r.error;
    stats.push(s);
    names.push(`${r.label} (${LETTERS[i]})`);
    graphs.push(r.graph);
    builds.push({ name: names[i], stats: s, brain: r.brain ?? idle });
  }
  const seed = Math.trunc(Number(data.get('seed'))) || 0;
  return { builds: builds as [Build, Build], stats: stats as [Stats, Stats], names: names as [string, string], graphs, seed, error };
}

// ---------- Event list ----------

const fmtTime = (tick: number) => `${(tick / TICKS_PER_SECOND).toFixed(2)}s`;
const ms = (ticks: number) => `${ticks * (1000 / TICKS_PER_SECOND)} ms`;

/** For graph brains, name the condition that chose an action, from the node path in `branch`. */
function branchLabel(graph: BrainGraph | null, branch: string): string {
  if (!graph) return branch;
  if (branch === 'none') return 'nothing matched';
  const labels = new Map<string, string>();
  walk(graph.root, (n) => labels.set(n.id, n.type === 'action' || n.type === 'priority' ? '' : describeNode(n)));
  const path = branch.split('>');
  for (let k = path.length - 1; k >= 0; k--) {
    const l = labels.get(path[k]);
    if (l) return l;
  }
  return 'fallback';
}

function describe(e: MatchEvent, names: [string, string], graphs: (BrainGraph | null)[]): string {
  const d = (e.data ?? {}) as Record<string, any>;
  switch (e.type) {
    case 'sighted':
      return d.countdown > 0 ? `spots the enemy, reacting for ${ms(d.countdown)}` : 'spots the enemy';
    case 'aware':
      return 'is <b>aware</b> of the enemy';
    case 'lost':
      return d.lastKnown ? `loses sight, last seen at tile ${d.lastKnown.x},${d.lastKnown.y}` : 'loses sight';
    case 'action':
      return `→ <b>${esc(d.action)}</b> <span class="t">(${esc(branchLabel(graphs[e.robot] ?? null, d.branch))})</span>`;
    case 'windup':
      return 'pulls the trigger';
    case 'cancel':
      return 'cancels the shot';
    case 'shot':
      return d.hit ? '<span class="hit">fires: hit</span>' : '<span class="miss">fires: miss</span>';
    case 'damage':
      return `<span class="dmg">takes ${d.amount} damage, ${d.hp} HP left</span>`;
    case 'destroyed':
      return '<span class="dmg">is destroyed</span>';
    case 'end': {
      const who = d.winner === 'draw' ? 'Draw' : `${esc(names[d.winner])} wins`;
      return `<b>${who}</b> (${d.reason})`;
    }
  }
}

let eventItems: { li: HTMLLIElement; tick: number; action: boolean }[] = [];

function renderEvents(events: MatchEvent[], names: [string, string], graphs: (BrainGraph | null)[]): void {
  const list = $<HTMLOListElement>('#events');
  list.innerHTML = '';
  const showActions = $<HTMLInputElement>('#show-actions').checked;
  const firstAction = [true, true];
  eventItems = events.map((e) => {
    const li = document.createElement('li');
    const cls = e.robot === 0 ? 'a' : e.robot === 1 ? 'b' : 'm';
    const who = e.robot >= 0 ? LETTERS[e.robot] : '•';
    li.innerHTML = `<span class="t">${fmtTime(e.tick)}</span><span class="who ${cls}">${who}</span><span>${describe(e, names, graphs)}</span>`;
    li.dataset.tick = String(e.tick);
    // Action changes are frequent while exploring: show each robot's first, then only on request.
    let action = false;
    if (e.type === 'action') {
      action = !firstAction[e.robot];
      firstAction[e.robot] = false;
    }
    li.hidden = action && !showActions;
    list.appendChild(li);
    return { li, tick: e.tick, action };
  });
}

function markEvents(tick: number, follow: boolean): void {
  let latest: HTMLLIElement | null = null;
  for (const it of eventItems) {
    const past = it.tick <= tick;
    it.li.classList.toggle('future', !past);
    it.li.classList.toggle('now', it.tick === tick);
    if (past && !it.li.hidden) latest = it.li;
  }
  if (follow && latest) {
    const list = $<HTMLOListElement>('#events');
    const top = latest.offsetTop - list.offsetTop;
    if (top < list.scrollTop || top > list.scrollTop + list.clientHeight - 30) list.scrollTop = top - list.clientHeight / 2;
  }
}

// ---------- Fight screen ----------

let scene: MatchScene | null = null;
let pendingRun = false;
let runMatchNow: () => void = () => {
  pendingRun = true;
};

function startViewer(s: MatchScene): void {
  scene = s;
  const scrub = $<HTMLInputElement>('#scrub');
  const clock = $<HTMLSpanElement>('#clock');
  const playBtn = $<HTMLButtonElement>('#play');
  let playing = false;
  let endTick = 0;

  s.attach({
    onTick(tick) {
      scrub.value = String(tick);
      clock.textContent = `${fmtTime(tick)} / ${fmtTime(endTick)}`;
      markEvents(tick, playing);
    },
    onPlaying(p) {
      playing = p;
      playBtn.textContent = p ? 'Pause' : 'Play';
      playBtn.setAttribute('aria-label', p ? 'Pause' : 'Play');
    },
  });

  runMatchNow = () => {
    const { builds, stats, names, graphs, seed, error } = readSetup();
    if (error) {
      $<HTMLDivElement>('#result').innerHTML = `<span class="bad">${esc(error)}</span> Fix it on the Build screen.`;
      return;
    }
    const t0 = performance.now();
    const out = runMatch({ simVersion: SIM_VERSION, seed, map: M1_MAP, builds });
    const took = performance.now() - t0;
    endTick = out.endTick;
    scrub.max = String(out.frames.length - 1);
    const who = out.winner === 'draw' ? 'Draw' : `${esc(names[out.winner])} wins`;
    $<HTMLDivElement>('#result').innerHTML =
      `<strong>${who}</strong> · ${out.reason} at ${fmtTime(out.endTick)} · ` +
      `HP ${out.finalState.robots[0].hp} / ${out.finalState.robots[1].hp} · ` +
      `hash <span class="hash">${out.stateHash}</span> · simulated in ${took.toFixed(1)} ms`;
    renderEvents(out.events, names, graphs);
    s.loadReplay(buildReplay(M1_MAP, out, stats, names));
  };

  playBtn.addEventListener('click', () => s.togglePlay());
  scrub.addEventListener('input', () => {
    s.setPlaying(false);
    s.seek(Number(scrub.value));
  });
  if (pendingRun) runMatchNow();
}

function bindFightControls(): void {
  for (const b of document.querySelectorAll<HTMLButtonElement>('.speed')) {
    b.addEventListener('click', () => {
      document.querySelectorAll('.speed').forEach((x) => x.classList.remove('active'));
      b.classList.add('active');
      scene?.setSpeed(Number(b.dataset.speed));
    });
  }
  for (const b of document.querySelectorAll<HTMLButtonElement>('.fogbtn')) {
    b.addEventListener('click', () => {
      document.querySelectorAll('.fogbtn').forEach((x) => x.classList.remove('active'));
      b.classList.add('active');
      const v = b.dataset.fog!;
      scene?.setFog((v === 'off' ? 'off' : Number(v)) as FogMode);
    });
  }
  for (const t of document.querySelectorAll<HTMLButtonElement>('.tab')) {
    t.addEventListener('click', () => {
      document.querySelectorAll('.tab').forEach((x) => x.classList.toggle('active', x === t));
      $('#tab-events').hidden = t.dataset.tab !== 'events';
      $('#tab-robots').hidden = t.dataset.tab !== 'robots';
    });
  }
  $<HTMLOListElement>('#events').addEventListener('click', (ev) => {
    const li = (ev.target as HTMLElement).closest('li');
    if (!li || !scene) return;
    scene.setPlaying(false);
    scene.seek(Number(li.dataset.tick));
  });
  $<HTMLInputElement>('#show-actions').addEventListener('change', (ev) => {
    const show = (ev.target as HTMLInputElement).checked;
    for (const it of eventItems) if (it.action) it.li.hidden = !show;
  });
  $<HTMLFormElement>('#setup').addEventListener('submit', (ev) => {
    ev.preventDefault();
    runMatchNow();
  });
  $<HTMLButtonElement>('#reset').addEventListener('click', () => {
    buildStatsForm();
    runMatchNow();
  });
  document.addEventListener('keydown', (ev) => {
    if ($('#view-fight').hidden || !scene) return;
    const tag = (ev.target as HTMLElement).tagName;
    if (tag === 'INPUT' || tag === 'SELECT' || tag === 'TEXTAREA' || tag === 'BUTTON') return;
    if (ev.code === 'Space') {
      ev.preventDefault();
      scene.togglePlay();
    } else if (ev.code === 'ArrowRight' || ev.code === 'ArrowLeft') {
      ev.preventDefault();
      scene.setPlaying(false);
      const scrub = $<HTMLInputElement>('#scrub');
      scene.seek(Number(scrub.value) + (ev.code === 'ArrowRight' ? 1 : -1) * (ev.shiftKey ? 20 : 1));
    }
  });
}

// The Phaser game is created the first time the Fight screen is shown, so it gets a real size.
let game: Phaser.Game | null = null;
function ensureGame(): void {
  if (game) return;
  game = new Phaser.Game({
    type: Phaser.AUTO,
    parent: 'game',
    width: M1_MAP.width * TILE_PX,
    height: M1_MAP.height * TILE_PX,
    backgroundColor: '#0a0c10',
    scale: { mode: Phaser.Scale.FIT, autoCenter: Phaser.Scale.CENTER_BOTH },
    scene: MatchScene,
    banner: false,
  });
  game.events.once('scene-ready', (s: MatchScene) => startViewer(s));
}

function showView(view: 'build' | 'fight'): void {
  document.querySelectorAll<HTMLButtonElement>('.view-tab').forEach((t) => {
    const on = t.dataset.view === view;
    t.classList.toggle('active', on);
    t.setAttribute('aria-selected', String(on));
  });
  $('#view-build').hidden = view !== 'build';
  $('#view-fight').hidden = view !== 'fight';
  if (view === 'fight') {
    ensureGame();
    scene?.game.scale.refresh();
  } else {
    scene?.setPlaying(false);
  }
}

// ---------- Build screen ----------

function bindBuild(): void {
  const nameIn = $<HTMLInputElement>('#b-name');
  const procIn = $<HTMLInputElement>('#b-proc');
  const savedMsg = $<HTMLParagraphElement>('#b-saved');
  const fightBtn = $<HTMLButtonElement>('#b-fight');

  const persist = () => {
    draft.updated = Date.now();
    saveDraft(draft);
    const usable = !hasErrors(validateGraph(draft.graph, draft.processor));
    fightBtn.disabled = !usable;
    fightBtn.title = usable ? '' : 'Fix the errors in the graph first';
    const inList = saved.find((s) => s.id === draft.id);
    savedMsg.textContent = !inList
      ? 'Not saved to My builds yet.'
      : JSON.stringify(inList.graph) === JSON.stringify(draft.graph) && inList.name === draft.name && inList.processor === draft.processor
        ? 'Saved.'
        : 'Unsaved changes.';
  };

  const editor = new GraphEditor($('#editor'), draft.graph, {
    onChange(g) {
      draft.graph = g;
      persist();
    },
  });
  editor.setBudget(draft.processor);

  const load = (b: SavedBuild) => {
    draft = structuredClone(b);
    nameIn.value = draft.name;
    procIn.value = String(draft.processor);
    editor.setBudget(draft.processor);
    editor.setGraph(draft.graph);
    refreshBrainSelects();
    persist();
  };
  nameIn.value = draft.name;
  procIn.value = String(draft.processor);
  nameIn.addEventListener('input', () => {
    draft.name = nameIn.value.trim() || 'Unnamed build';
    refreshBrainSelects();
    persist();
  });
  procIn.addEventListener('change', () => {
    draft.processor = clampProcessor(Number(procIn.value));
    procIn.value = String(draft.processor);
    editor.setBudget(draft.processor);
    persist();
  });

  $('#b-save').addEventListener('click', () => {
    const copy = structuredClone(draft);
    const i = saved.findIndex((s) => s.id === draft.id);
    if (i >= 0) saved[i] = copy;
    else saved.unshift(copy);
    saveBuilds(saved);
    refreshBrainSelects();
    persist();
  });

  const dlg = $<HTMLDialogElement>('#builds');
  dlg.addEventListener('click', (ev) => {
    if (ev.target === dlg || (ev.target as HTMLElement).closest('[data-close]')) dlg.close();
  });

  $('#b-new').addEventListener('click', () => {
    dlg.innerHTML = `
      <div class="sheet-head"><h2>New build</h2><button type="button" class="btn small" data-close>Close</button></div>
      <p class="muted">Start from a template. Your current build stays in My builds if you saved it.</p>
      <div class="pal">${TEMPLATES.map(
        (t) => `<button type="button" class="pal-item" data-template="${t.key}"><b>${esc(t.name)}</b><span>${esc(t.description)}</span></button>`,
      ).join('')}</div>`;
    dlg.onclick = (ev) => {
      const b = (ev.target as HTMLElement).closest<HTMLElement>('[data-template]');
      if (!b) return;
      load(newBuild(b.dataset.template));
      dlg.close();
    };
    dlg.showModal();
  });

  $('#b-open').addEventListener('click', () => {
    const render = () => {
      dlg.innerHTML = `
        <div class="sheet-head"><h2>My builds</h2><button type="button" class="btn small" data-close>Close</button></div>
        ${
          saved.length
            ? `<ul class="build-list">${saved
                .map(
                  (s) => `<li>
                    <button type="button" class="pal-item" data-open="${s.id}"><b>${esc(s.name)}</b><span>${s.processor}-node Processor · saved ${new Date(s.updated).toLocaleString()}</span></button>
                    <button type="button" class="btn danger small" data-delete="${s.id}" aria-label="Delete ${esc(s.name)}">Delete</button>
                  </li>`,
                )
                .join('')}</ul>`
            : '<p class="muted">No saved builds yet. Press Save on the Build screen to keep one here.</p>'
        }`;
    };
    render();
    dlg.onclick = (ev) => {
      const t = ev.target as HTMLElement;
      const open = t.closest<HTMLElement>('[data-open]');
      const del = t.closest<HTMLElement>('[data-delete]');
      if (open) {
        const b = saved.find((s) => s.id === open.dataset.open);
        if (b) load(b);
        dlg.close();
      } else if (del) {
        const b = saved.find((s) => s.id === del.dataset.delete);
        if (b && confirm(`Delete “${b.name}”?`)) {
          saved = saved.filter((s) => s !== b);
          saveBuilds(saved);
          refreshBrainSelects();
          persist();
          render();
        }
      }
    };
    dlg.showModal();
  });

  fightBtn.addEventListener('click', () => {
    const a = document.querySelector<HTMLSelectElement>('select[name="brain0"]')!;
    const b = document.querySelector<HTMLSelectElement>('select[name="brain1"]')!;
    a.value = 'draft';
    b.value = $<HTMLSelectElement>('#b-opp').value;
    showView('fight');
    runMatchNow();
  });

  persist();
}

// ---------- Start ----------

buildStatsForm();
$<HTMLSelectElement>('#b-opp').innerHTML = brainOptions('bot:hunter');
refreshBrainSelects();
bindFightControls();
bindBuild();
for (const t of document.querySelectorAll<HTMLButtonElement>('.view-tab')) {
  t.addEventListener('click', () => {
    showView(t.dataset.view as 'build' | 'fight');
    if (t.dataset.view === 'fight' && !eventItems.length) runMatchNow();
  });
}
