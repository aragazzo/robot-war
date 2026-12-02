// Page wiring.
//   Build:  the behavior graph editor (the draft is kept in this browser; saved builds on the server).
//   Garage: upgrades and challenges, applied by the server.
//   Ranked: async matches against other players' locked builds.
//   Fight:  replays. Server matches are replayed here from their record and checked against the
//           server's stateHash; practice matches run locally and pay nothing.
import Phaser from 'phaser';
import {
  CHALLENGES,
  GUN_INFO,
  MAP_POOL,
  MAX_NODE_BUDGET,
  mapByKey,
  MODULE_INFO,
  SIM_VERSION,
  TEMPLATES,
  TICKS_PER_SECOND,
  canReplay,
  compileGraph,
  describeNode,
  hasErrors,
  idle,
  lockedNodes,
  loadoutOf,
  newProfile,
  playRecord,
  recordMap,
  runMatch,
  unlocksAt,
  validateGraph,
  walk,
  type Brain,
  type BrainGraph,
  type Build,
  type Challenge,
  type GameMap,
  type Gun,
  type Loadout,
  type MatchEvent,
  type MatchOutput,
  type MatchRecord,
  type Profile,
  type Stats,
  type ValidateOptions,
} from '@rbm/sim';
import { MatchScene, buildReplay, viewSize, type FogMode, type ViewMode } from './scene';
import { GraphEditor } from './editor';
import { Garage, loadoutSummary } from './garage';
import { RankedScreen } from './ranked';
import { TracePanel } from './trace';
import { Tutorial } from './tutorial';
import { api, ApiError, type FightResult, type Me, type ServerBuild } from './api';
import { loadDraft, localBuildsToImport, markImported, newBuild, saveDraft, type SavedBuild } from './store';

const $ = <T extends HTMLElement>(sel: string) => document.querySelector(sel) as T;
const esc = (s: string) => s.replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);
const LETTERS = ['A', 'B'];

let draft: SavedBuild = loadDraft();
let saved: SavedBuild[] = [];
let profile: Profile = newProfile();
let account = { username: '', rating: 1000, games: 0 };

const fromServer = (b: ServerBuild): SavedBuild => ({ id: b.id, name: b.name, graph: b.graph, processor: 8, updated: Date.parse(b.updated_at) || Date.now() });

// ---------- Loadouts and brains (practice) ----------

interface Robot {
  label: string;
  level: number;
  loadout: Loadout;
}

/** A loadout choice: "me" (your robot), "base" (no upgrades) or "ch:<key>" (a challenge bot). */
function resolveLoadout(value: string): Robot {
  if (value.startsWith('ch:')) {
    const c = CHALLENGES.find((x) => `ch:${x.key}` === value);
    if (c) return { label: `${c.name} loadout`, level: c.level, loadout: loadoutOf(c.profile) };
  }
  if (value === 'base') return { label: 'Base robot', level: 1, loadout: loadoutOf(newProfile()) };
  return { label: 'Your robot', level: profile.level, loadout: loadoutOf(profile) };
}

function rulesFor(r: Robot): ValidateOptions {
  return { modules: r.loadout.modules, locked: lockedNodes(r.level) };
}

/** Your robot's rules: Processor budget, equipped modules, nodes unlocked by level. */
function myRules(): { budget: number; rules: ValidateOptions } {
  const me = resolveLoadout('me');
  return { budget: me.loadout.processor, rules: rulesFor(me) };
}

interface Resolved {
  label: string;
  brain: Brain | null;
  graph: BrainGraph | null;
  error: string | null;
}

/** A brain choice: "draft", "saved:<id>", "tpl:<template>" (bot brains) or "idle". */
function resolveBrain(value: string, robot: Robot): Resolved {
  if (value === 'idle') return { label: 'Idle bot', brain: idle, graph: null, error: null };
  if (value.startsWith('tpl:')) {
    const t = TEMPLATES.find((x) => `tpl:${x.key}` === value) ?? TEMPLATES[0];
    const graph = t.make();
    return { label: `${t.name} bot`, brain: compileGraph(graph, MAX_NODE_BUDGET), graph, error: null };
  }
  const build = value === 'draft' ? draft : saved.find((s) => `saved:${s.id}` === value);
  if (!build) return resolveBrain('tpl:hunter', robot);
  const err = validateGraph(build.graph, robot.loadout.processor, rulesFor(robot)).find((i) => i.level === 'error');
  if (err) return { label: build.name, brain: null, graph: build.graph, error: `“${build.name}” can't run on ${robot.label.toLowerCase()}: ${err.message}` };
  return { label: build.name, brain: compileGraph(build.graph, robot.loadout.processor), graph: build.graph, error: null };
}

function brainOptions(selected: string, mirrorLabel = false): string {
  const opt = (v: string, label: string) => `<option value="${esc(v)}"${v === selected ? ' selected' : ''}>${esc(label)}</option>`;
  return (
    `<optgroup label="Your build">${opt('draft', mirrorLabel ? `${draft.name} (mirror match)` : `${draft.name} (editing)`)}</optgroup>` +
    (saved.length ? `<optgroup label="Saved builds">${saved.map((s) => opt(`saved:${s.id}`, s.name)).join('')}</optgroup>` : '') +
    `<optgroup label="Bot brains">${TEMPLATES.map((t) => opt(`tpl:${t.key}`, `${t.name} bot`)).join('')}${opt('idle', 'Idle bot')}</optgroup>`
  );
}

function loadoutOptions(selected: string): string {
  const opt = (v: string, label: string) => `<option value="${esc(v)}"${v === selected ? ' selected' : ''}>${esc(label)}</option>`;
  return (
    opt('me', `Your robot (level ${profile.level})`) +
    opt('base', 'Base robot (no upgrades)') +
    `<optgroup label="Challenge bots">${CHALLENGES.map((c) => opt(`ch:${c.key}`, `L${c.level} ${c.name}`)).join('')}</optgroup>`
  );
}

function robotSummary(l: Loadout): string {
  const key = (l.gun.name.toLowerCase() in GUN_INFO ? l.gun.name.toLowerCase() : 'blaster') as keyof typeof GUN_INFO;
  const mods = l.modules.map((m) => MODULE_INFO[m].label).join(' + ');
  return `${GUN_INFO[key].label}${mods ? ` · ${mods}` : ''} · ${l.stats.hull} HP · armor ${l.stats.armor} · reaction ${l.stats.reaction * 50} ms · ${l.processor} nodes`;
}

function buildRobotsForm(): void {
  for (const fs of document.querySelectorAll<HTMLFieldSetElement>('fieldset.robot')) {
    const i = Number(fs.dataset.robot);
    const brain = fs.querySelector<HTMLSelectElement>('select[name^="brain"]')?.value ?? (i === 0 ? 'draft' : 'tpl:camper');
    const loadout = fs.querySelector<HTMLSelectElement>('select[name^="loadout"]')?.value ?? (i === 0 ? 'me' : 'base');
    fs.innerHTML =
      `<legend>Robot ${LETTERS[i]}</legend>` +
      `<label class="field">Brain <select name="brain${i}">${brainOptions(brain)}</select></label>` +
      `<label class="field">Loadout <select name="loadout${i}">${loadoutOptions(loadout)}</select></label>` +
      `<p class="muted small loadout-sum">${esc(robotSummary(resolveLoadout(loadout).loadout))}</p>`;
  }
}

function setRobot(i: number, brain: string, loadout: string): void {
  const b = document.querySelector<HTMLSelectElement>(`select[name="brain${i}"]`)!;
  const l = document.querySelector<HTMLSelectElement>(`select[name="loadout${i}"]`)!;
  b.value = brain;
  l.value = loadout;
  l.closest('fieldset')!.querySelector('.loadout-sum')!.textContent = robotSummary(resolveLoadout(loadout).loadout);
}

/** Refresh every brain and loadout list after builds or the profile change, keeping the choices. */
function refreshSelects(): void {
  for (const sel of document.querySelectorAll<HTMLSelectElement>('select[name^="brain"], #b-opp')) {
    const v = sel.value;
    sel.innerHTML = brainOptions(v, sel.id === 'b-opp');
    if (!sel.value) sel.value = sel.id === 'b-opp' ? 'tpl:hunter' : 'draft';
  }
  for (const sel of document.querySelectorAll<HTMLSelectElement>('select[name^="loadout"]')) {
    const v = sel.value;
    sel.innerHTML = loadoutOptions(v);
    sel.closest('fieldset')!.querySelector('.loadout-sum')!.textContent = robotSummary(resolveLoadout(sel.value).loadout);
  }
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
      if (typeof d.pellets === 'number') return d.pellets > 0 ? `<span class="hit">fires: ${d.pellets} of 5 pellets hit</span>` : '<span class="miss">fires: all pellets miss</span>';
      return d.hit ? '<span class="hit">fires: hit</span>' : '<span class="miss">fires: miss</span>';
    case 'damage':
      return `<span class="dmg">takes ${d.amount} damage, ${d.hp} HP left</span>`;
    case 'blocked':
      return '<span class="shield">shield blocks a shot</span>';
    case 'shield':
      return '<span class="shield">raises its shield</span>';
    case 'repair':
      return '<span class="hit">uses its repair kit</span>';
    case 'overheat':
      return '<span class="dmg">gun overheats</span>';
    case 'hazard':
      return `<span class="dmg">the maze shrinks: ring ${d.ring} is burning (2 HP/s)</span>`;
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
    it.li.classList.toggle('future', !past); // hidden: no spoilers before the replay gets there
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

interface Show {
  out: MatchOutput;
  map: GameMap;
  stats: [Stats, Stats];
  guns: [Gun, Gun];
  names: [string, string];
  graphs: (BrainGraph | null)[];
  intro: string; // shown while the replay plays
  final: string; // revealed at the end
}

let scene: MatchScene | null = null;
let pendingShow: Show | null = null;
let trace: TracePanel;
let show: (s: Show) => void = (s) => {
  pendingShow = s;
};

function startViewer(s: MatchScene): void {
  scene = s;
  applyMode();
  const scrub = $<HTMLInputElement>('#scrub');
  const clock = $<HTMLSpanElement>('#clock');
  const playBtn = $<HTMLButtonElement>('#play');
  const result = $<HTMLDivElement>('#result');
  let playing = false;
  let endTick = 0;
  let reveal = '';

  s.attach({
    onTick(tick) {
      scrub.value = String(tick);
      clock.textContent = `${fmtTime(tick)} / ${fmtTime(endTick)}`;
      markEvents(tick, playing);
      trace.setTick(tick);
      if (reveal && tick >= endTick) {
        result.innerHTML = reveal;
        reveal = '';
      }
    },
    onPlaying(p) {
      playing = p;
      playBtn.textContent = p ? 'Pause' : 'Play';
      playBtn.setAttribute('aria-label', p ? 'Pause' : 'Play');
    },
  });

  show = (x) => {
    if (x.map.width !== viewMap.width || x.map.height !== viewMap.height) {
      viewMap = x.map;
      applyMode();
    }
    endTick = x.out.endTick;
    scrub.max = String(x.out.frames.length - 1);
    reveal = x.final;
    result.innerHTML = `${x.intro} <span class="muted">Result at the end, or drag to the end.</span>`;
    renderEvents(x.out.events, x.names, x.graphs);
    trace.load({ graphs: x.graphs, names: x.names, events: x.out.events, frames: x.out.frames, endTick: x.out.endTick });
    s.loadReplay(buildReplay(x.map, x.out, x.stats, x.guns, x.names));
  };

  playBtn.addEventListener('click', () => s.togglePlay());
  scrub.addEventListener('input', () => {
    s.setPlaying(false);
    s.seek(Number(scrub.value));
  });
  if (pendingShow) {
    const p = pendingShow;
    pendingShow = null;
    show(p);
  }
}

const resultLine = (out: MatchOutput, names: [string, string], took?: number) =>
  `<strong>${out.winner === 'draw' ? 'Draw' : `${esc(names[out.winner])} wins`}</strong> · ${out.reason} at ${fmtTime(out.endTick)} · ` +
  `HP ${out.finalState.robots[0].hp} / ${out.finalState.robots[1].hp} · hash <span class="hash">${out.stateHash}</span>` +
  (took !== undefined ? ` · simulated in ${took.toFixed(1)} ms` : '');

/** A practice match: runs here, pays nothing. */
function runPractice(): void {
  const data = new FormData($<HTMLFormElement>('#setup'));
  const robots: Robot[] = [];
  const builds: Build[] = [];
  const names: string[] = [];
  const graphs: (BrainGraph | null)[] = [];
  let error: string | null = null;
  for (let i = 0; i < 2; i++) {
    const robot = resolveLoadout(String(data.get(`loadout${i}`) ?? 'me'));
    const r = resolveBrain(String(data.get(`brain${i}`) ?? 'tpl:hunter'), robot);
    error ??= r.error;
    robots.push(robot);
    names.push(`${r.label} (${LETTERS[i]})`);
    graphs.push(r.graph);
    builds.push({ name: names[i], stats: robot.loadout.stats, gun: robot.loadout.gun, modules: robot.loadout.modules, brain: r.brain ?? idle });
  }
  if (error) {
    $<HTMLDivElement>('#result').innerHTML = `<span class="bad">${esc(error)}</span> Fix it on the Build screen.`;
    return;
  }
  const seed = Math.trunc(Number(data.get('seed'))) || 0;
  // The fixed path-finding order makes the two spawns slightly different, so fights can swap them.
  const info = mapByKey(String(data.get('map'))) ?? MAP_POOL[0];
  const base = info.map;
  const map: GameMap = data.get('swap') ? { ...base, spawns: [base.spawns[1], base.spawns[0]] } : base;
  const t0 = performance.now();
  const out = runMatch({ simVersion: SIM_VERSION, seed, map, builds: builds as [Build, Build] });
  const took = performance.now() - t0;
  const n = names as [string, string];
  show({
    out,
    map,
    stats: [robots[0].loadout.stats, robots[1].loadout.stats],
    guns: [robots[0].loadout.gun, robots[1].loadout.gun],
    names: n,
    graphs,
    intro: `Practice on ${esc(info.name)} · ${esc(n[0])} vs ${esc(n[1])}.`,
    final: resultLine(out, n, took),
  });
  history.replaceState(null, '', location.pathname);
}

/** A server match: replay its record here and check it matches what the server decided. */
function watchRecord(record: MatchRecord, stateHash: string, title: string, extra = ''): void {
  showView('fight');
  if (!canReplay(record)) {
    $<HTMLDivElement>('#result').innerHTML = `<span class="bad">This match was made with game version ${esc(record.simVersion)}; this client runs ${SIM_VERSION}, so it can't replay it.</span>`;
    return;
  }
  const out = playRecord(record);
  const names: [string, string] = [`${record.a.owner}: ${record.a.name}`, `${record.b.owner}: ${record.b.name}`];
  const check =
    out.stateHash === stateHash
      ? '<span class="muted small">Replay verified: same result as the server.</span>'
      : `<span class="bad">Warning: this replay (${out.stateHash}) does not match the server's result (${esc(stateHash)}).</span>`;
  show({
    out,
    map: recordMap(record),
    stats: [record.a.loadout.stats, record.b.loadout.stats],
    guns: [record.a.loadout.gun, record.b.loadout.gun],
    names,
    graphs: [record.a.graph, record.b.graph],
    intro: `${esc(title)} on ${esc(mapByKey(record.map)?.name ?? record.map)} · ${esc(names[0])} (L${record.a.level}) vs ${esc(names[1])} (L${record.b.level}).`,
    final: `${extra}${resultLine(out, names)} ${check}`,
  });
}

function rewardBanner(r: FightResult, before: Profile): string {
  const w = r.match.reward;
  const o = r.match.outcome;
  if (!w) return '';
  const ups = w.levelsGained
    ? ` <b class="lvlup">Level ${r.profile.level}!</b> ${esc(
        Array.from({ length: w.levelsGained }, (_, k) => unlocksAt(before.level + k + 1))
          .flat()
          .join(' · '),
      )}`
    : '';
  const rating = r.match.ratingDelta !== null ? ` Rating ${r.match.ratingDelta >= 0 ? '+' : ''}${r.match.ratingDelta} → ${r.rating}.` : '';
  return `<div class="reward ${o}"><b>${o === 'win' ? 'Victory' : o === 'loss' ? 'Defeat' : 'Draw'}</b> vs ${esc(r.match.opponent)}: +${w.xp} XP, +${w.credits} credits${
    w.daily ? ` (incl. ${w.daily} first-win bonus)` : ''
  }.${rating}${ups}</div>`;
}

function bindFightControls(): void {
  for (const b of document.querySelectorAll<HTMLButtonElement>('.speed')) {
    b.addEventListener('click', () => {
      document.querySelectorAll('.speed').forEach((x) => x.classList.remove('active'));
      b.classList.add('active');
      scene?.setSpeed(Number(b.dataset.speed));
    });
  }
  for (const b of document.querySelectorAll<HTMLButtonElement>('.modebtn')) {
    b.addEventListener('click', () => {
      viewMode = b.dataset.mode as ViewMode;
      try {
        localStorage.setItem(MODE_KEY, viewMode);
      } catch {
        // not remembered; still switches
      }
      applyMode();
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
      for (const k of ['events', 'trace', 'robots']) $(`#tab-${k}`).hidden = t.dataset.tab !== k;
    });
  }
  $<HTMLOListElement>('#events').addEventListener('click', (ev) => {
    const li = (ev.target as HTMLElement).closest('li');
    if (!li || !scene) return;
    scene.setPlaying(false);
    scene.seek(Number(li.dataset.tick));
  });
  $<HTMLInputElement>('#show-actions').addEventListener('change', (ev) => {
    const showAll = (ev.target as HTMLInputElement).checked;
    for (const it of eventItems) if (it.action) it.li.hidden = !showAll;
  });
  $<HTMLFormElement>('#setup').addEventListener('change', (ev) => {
    const sel = ev.target as HTMLElement;
    if (sel instanceof HTMLSelectElement && sel.name.startsWith('loadout')) {
      sel.closest('fieldset')!.querySelector('.loadout-sum')!.textContent = robotSummary(resolveLoadout(sel.value).loadout);
    }
  });
  $<HTMLFormElement>('#setup').addEventListener('submit', (ev) => {
    ev.preventDefault();
    runPractice();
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

// Camera: isometric by default, 2D on narrow screens where the isometric map gets small.
const MODE_KEY = 'rbm.view.v1';
function initialMode(): ViewMode {
  try {
    const v = localStorage.getItem(MODE_KEY);
    if (v === 'iso' || v === 'top') return v;
  } catch {
    // storage blocked: fall through to the default
  }
  return window.innerWidth >= 700 ? 'iso' : 'top';
}
let viewMode: ViewMode = initialMode();
// The map the camera is sized for: maps can differ in size, so this follows the replay on show.
let viewMap: GameMap = MAP_POOL[0].map;

function applyMode(): void {
  const { width, height } = viewSize(viewMap, viewMode);
  $('#game').style.aspectRatio = `${width} / ${height}`;
  document.querySelectorAll<HTMLButtonElement>('.modebtn').forEach((b) => b.classList.toggle('active', b.dataset.mode === viewMode));
  scene?.setMode(viewMode, viewMap);
  scene?.game.scale.refresh();
}

// The Phaser game is created the first time the Fight screen is shown, so it gets a real size.
let game: Phaser.Game | null = null;
function ensureGame(): void {
  if (game) return;
  const size = viewSize(viewMap, viewMode);
  game = new Phaser.Game({
    type: Phaser.AUTO,
    parent: 'game',
    width: size.width,
    height: size.height,
    backgroundColor: '#0a0c10',
    scale: { mode: Phaser.Scale.FIT, autoCenter: Phaser.Scale.CENTER_BOTH },
    scene: MatchScene,
    banner: false,
  });
  game.events.once('scene-ready', (s: MatchScene) => startViewer(s));
}

type View = 'auth' | 'build' | 'garage' | 'ranked' | 'fight';
const VIEWS: View[] = ['auth', 'build', 'garage', 'ranked', 'fight'];

function showView(view: View): void {
  document.querySelectorAll<HTMLButtonElement>('.view-tab').forEach((t) => {
    const on = t.dataset.view === view;
    t.classList.toggle('active', on);
    t.setAttribute('aria-selected', String(on));
  });
  for (const v of VIEWS) $(`#view-${v}`).hidden = v !== view;
  if (view === 'fight') {
    ensureGame();
    scene?.game.scale.refresh();
  } else {
    scene?.setPlaying(false);
  }
  if (view === 'ranked') void ranked.refresh();
  window.scrollTo({ top: 0 });
}

// ---------- Build screen ----------

let editor: GraphEditor;
let garage: Garage;
let ranked: RankedScreen;
let refreshBuild: () => void = () => {};

/** Why the current build cannot fight on your robot, or null. */
function draftProblem(): string | null {
  const { budget, rules } = myRules();
  const err = validateGraph(draft.graph, budget, rules).find((i) => i.level === 'error');
  return err ? `Your build “${draft.name}” can't fight yet: ${err.message} Fix it on the Build screen.` : null;
}

function setProfile(p: Profile): void {
  profile = p;
  garage?.set(p);
  refreshBuild();
  refreshSelects();
}

function renderAccount(): void {
  $('#account').innerHTML = `<span><b>${esc(account.username)}</b> · rating ${account.rating}</span> <button type="button" class="linkish small" id="tour">Tour</button> <button type="button" class="linkish small" id="logout">Sign out</button>`;
}

function bindBuild(): void {
  const nameIn = $<HTMLInputElement>('#b-name');
  const savedMsg = $<HTMLParagraphElement>('#b-saved');
  const fightBtn = $<HTMLButtonElement>('#b-fight');
  const saveBtn = $<HTMLButtonElement>('#b-save');

  const persist = () => {
    draft.updated = Date.now();
    saveDraft(draft);
    const { budget, rules } = myRules();
    const usable = !hasErrors(validateGraph(draft.graph, budget, rules));
    fightBtn.disabled = !usable;
    fightBtn.title = usable ? '' : 'Fix the errors in the graph first';
    const inList = saved.find((s) => s.id === draft.id);
    savedMsg.textContent = !inList
      ? 'Not saved to My builds yet.'
      : JSON.stringify(inList.graph) === JSON.stringify(draft.graph) && inList.name === draft.name
        ? 'Saved.'
        : 'Unsaved changes.';
    garage?.render();
  };

  editor = new GraphEditor($('#editor'), draft.graph, {
    onChange(g) {
      draft.graph = g;
      persist();
    },
  });

  refreshBuild = () => {
    const { budget, rules } = myRules();
    editor.setRules(budget, rules);
    $('#b-robot').innerHTML = `<b>Level ${profile.level}</b> · ${esc(loadoutSummary(profile))} · Processor ${budget} nodes`;
    persist();
  };

  const load = (b: SavedBuild) => {
    draft = structuredClone(b);
    nameIn.value = draft.name;
    editor.setGraph(draft.graph);
    refreshSelects();
    persist();
  };
  nameIn.value = draft.name;
  nameIn.addEventListener('input', () => {
    draft.name = nameIn.value.trim() || 'Unnamed build';
    refreshSelects();
    persist();
  });

  saveBtn.addEventListener('click', async () => {
    saveBtn.disabled = true;
    try {
      const known = saved.some((s) => s.id === draft.id);
      const { build } = await api.saveBuild({ id: known ? draft.id : undefined, name: draft.name, graph: draft.graph });
      const b = fromServer(build);
      saved = [b, ...saved.filter((s) => s.id !== b.id)];
      draft.id = b.id;
      refreshSelects();
      persist();
    } catch (e) {
      savedMsg.textContent = e instanceof Error ? e.message : String(e);
    } finally {
      saveBtn.disabled = false;
    }
  });

  const dlg = $<HTMLDialogElement>('#builds');
  dlg.addEventListener('click', (ev) => {
    if (ev.target === dlg || (ev.target as HTMLElement).closest('[data-close]')) dlg.close();
  });

  $('#b-new').addEventListener('click', () => {
    const { budget, rules } = myRules();
    dlg.innerHTML = `
      <div class="sheet-head"><h2>New build</h2><button type="button" class="btn small" data-close>Close</button></div>
      <p class="muted">Start from a template. Save your current build first if you want to keep it.</p>
      <div class="pal">${TEMPLATES.map((t) => {
        const err = validateGraph(t.make(), budget, rules).find((i) => i.level === 'error');
        return `<button type="button" class="pal-item" data-template="${t.key}"><b>${esc(t.name)}</b><span>${esc(t.description)}</span>${
          err ? `<span class="bad">Not usable on your robot yet: ${esc(err.message)}</span>` : ''
        }</button>`;
      }).join('')}</div>`;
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
                .map((s) => {
                  let nodes = 0;
                  walk(s.graph.root, () => nodes++);
                  return `<li>
                    <button type="button" class="pal-item" data-open="${s.id}"><b>${esc(s.name)}</b><span>${nodes} nodes · saved ${new Date(s.updated).toLocaleString()}</span></button>
                    <button type="button" class="btn danger small" data-delete="${s.id}" aria-label="Delete ${esc(s.name)}">Delete</button>
                  </li>`;
                })
                .join('')}</ul>`
            : '<p class="muted">No saved builds yet. Press Save on the Build screen to keep one here.</p>'
        }`;
    };
    render();
    dlg.onclick = async (ev) => {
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
          await api.deleteBuild(b.id).catch(() => undefined);
          saved = saved.filter((s) => s !== b);
          refreshSelects();
          persist();
          render();
        }
      }
    };
    dlg.showModal();
  });

  fightBtn.addEventListener('click', () => {
    const opp = $<HTMLSelectElement>('#b-opp').value;
    setRobot(0, 'draft', 'me');
    // A bot brain gets the base loadout; a mirror or saved build gets your robot's loadout.
    setRobot(1, opp, opp.startsWith('tpl:') || opp === 'idle' ? 'base' : 'me');
    showView('fight');
    runPractice();
  });

  document.querySelectorAll('[data-goto-garage]').forEach((b) => b.addEventListener('click', () => showView('garage')));
}

// ---------- Server fights ----------

async function serverFight(run: () => Promise<FightResult>, title: string): Promise<void> {
  const before = profile;
  const r = await run();
  account.rating = r.rating;
  if (r.match.kind === 'ranked') account.games++;
  renderAccount();
  setProfile(r.profile);
  history.replaceState(null, '', `#match=${r.match.id}`);
  watchRecord(r.record, r.stateHash, title, rewardBanner(r, before));
}

async function openMatch(id: string): Promise<void> {
  try {
    const m = await api.match(id);
    history.replaceState(null, '', `#match=${id}`);
    watchRecord(m.record, m.stateHash, m.kind === 'ranked' ? 'Ranked replay' : 'Challenge replay');
  } catch (e) {
    showView('fight');
    $<HTMLDivElement>('#result').innerHTML = `<span class="bad">${esc(e instanceof Error ? e.message : String(e))}</span>`;
  }
}

// ---------- Accounts ----------

async function enter(me: Me): Promise<void> {
  account = { ...me.user };
  saved = me.builds.map(fromServer);
  // Builds saved in this browser before accounts existed move to the account once.
  const local = localBuildsToImport(me.user.username).filter((b) => !saved.some((s) => s.name === b.name));
  for (const b of local.slice(0, 20)) {
    try {
      saved.unshift(fromServer((await api.saveBuild({ name: b.name, graph: b.graph })).build));
    } catch {
      // A damaged old build is skipped.
    }
  }
  markImported(me.user.username);
  $('#account').hidden = false;
  document.querySelector<HTMLElement>('.views')!.hidden = false;
  renderAccount();
  setProfile(me.profile);
  const id = /#match=([0-9a-f-]{36})/.exec(location.hash)?.[1];
  if (id) await openMatch(id);
  else {
    showView('build');
    tutorial.maybeStart(me.user.username);
  }
}

function bindAuth(): void {
  let mode: 'login' | 'register' = 'login';
  const form = $<HTMLFormElement>('#auth-form');
  const err = $<HTMLParagraphElement>('#auth-error');
  const setMode = (m: typeof mode) => {
    mode = m;
    $('#auth-title').textContent = m === 'login' ? 'Sign in' : 'Create an account';
    $('#auth-submit').textContent = m === 'login' ? 'Sign in' : 'Create account';
    $('#auth-switch').textContent = m === 'login' ? 'New here? Create an account' : 'Have an account? Sign in';
    form.querySelector<HTMLInputElement>('input[name="password"]')!.autocomplete = m === 'login' ? 'current-password' : 'new-password';
    err.hidden = true;
  };
  $('#auth-switch').addEventListener('click', () => setMode(mode === 'login' ? 'register' : 'login'));
  form.addEventListener('submit', async (ev) => {
    ev.preventDefault();
    const data = new FormData(form);
    const u = String(data.get('username') ?? '');
    const p = String(data.get('password') ?? '');
    const btn = $<HTMLButtonElement>('#auth-submit');
    btn.disabled = true;
    try {
      await enter(mode === 'login' ? await api.login(u, p) : await api.register(u, p));
      form.reset();
    } catch (e) {
      err.textContent = e instanceof Error ? e.message : String(e);
      err.hidden = false;
    } finally {
      btn.disabled = false;
    }
  });
  $('#account').addEventListener('click', async (ev) => {
    if ((ev.target as HTMLElement).closest('#tour')) {
      tutorial.start();
      return;
    }
    if (!(ev.target as HTMLElement).closest('#logout')) return;
    await api.logout().catch(() => undefined);
    location.hash = '';
    location.reload();
  });
}

// ---------- Start ----------

buildRobotsForm();
applyMode();
$<HTMLSelectElement>('#practice-map').innerHTML = MAP_POOL.map((m) => `<option value="${m.key}">${esc(m.name)}</option>`).join('');
$<HTMLSelectElement>('#b-opp').innerHTML = brainOptions('tpl:hunter', true);
bindFightControls();
bindBuild();
bindAuth();
trace = new TracePanel($('#tab-trace'));
const tutorial = new Tutorial((v) => {
  showView(v);
  if (v === 'fight' && !eventItems.length) runPractice();
});
garage = new Garage($('#view-garage'), profile, {
  async onOp(op) {
    const { profile: p } = await api.robot(op);
    setProfile(p);
    return p;
  },
  canFight: draftProblem,
  onChallenge(c: Challenge) {
    if (draftProblem()) return;
    serverFight(() => api.challenge(c.key, draft.name, draft.graph), `Challenge: ${c.name} (L${c.level})`).catch((e) => {
      showView('fight');
      $<HTMLDivElement>('#result').innerHTML = `<span class="bad">${esc(e instanceof Error ? e.message : String(e))}</span>`;
    });
  },
});
ranked = new RankedScreen($('#view-ranked'), {
  me: () => account,
  canFight: draftProblem,
  draftName: () => draft.name,
  onFind: () => serverFight(() => api.ranked(draft.name, draft.graph), 'Ranked'),
  onWatch: (id) => void openMatch(id),
});
for (const t of document.querySelectorAll<HTMLButtonElement>('.view-tab')) {
  t.addEventListener('click', () => {
    showView(t.dataset.view as View);
    if (t.dataset.view === 'fight' && !eventItems.length) runPractice();
  });
}

api
  .me()
  .then(enter)
  .catch((e) => {
    showView('auth');
    if (e instanceof ApiError && e.status !== 401) {
      const err = $<HTMLParagraphElement>('#auth-error');
      err.textContent = e.message;
      err.hidden = false;
    }
  });
