// Page wiring: runs a match with the simulation core, hands it to the Phaser scene,
// and drives the HTML controls (playback, fog, event list, stats form).
import Phaser from 'phaser';
import {
  BASE_STATS,
  M1_MAP,
  SIM_VERSION,
  TICKS_PER_SECOND,
  camper,
  duelist,
  hunter,
  idle,
  runMatch,
  type Brain,
  type Build,
  type MatchEvent,
  type Stats,
} from '@rbm/sim';
import { MatchScene, TILE_PX, buildReplay, type FogMode } from './scene';

const BRAINS: Record<string, { label: string; brain: Brain }> = {
  hunter: { label: 'Hunter', brain: hunter },
  camper: { label: 'Camper', brain: camper },
  duelist: { label: 'Duelist', brain: duelist },
  idle: { label: 'Idle', brain: idle },
};
const DEFAULT_BRAINS = ['hunter', 'camper'];
const LETTERS = ['A', 'B'];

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

const $ = <T extends HTMLElement>(sel: string) => document.querySelector(sel) as T;

// ---------- Stats form ----------

function buildForm(): void {
  for (const fs of document.querySelectorAll<HTMLFieldSetElement>('fieldset.robot')) {
    const i = Number(fs.dataset.robot);
    const options = Object.entries(BRAINS)
      .map(([k, b]) => `<option value="${k}"${k === DEFAULT_BRAINS[i] ? ' selected' : ''}>${b.label}</option>`)
      .join('');
    fs.innerHTML =
      `<legend>Robot ${LETTERS[i]}</legend>` +
      `<label class="field">Brain <select name="brain${i}">${options}</select></label>` +
      STAT_FIELDS.map(
        (f) =>
          `<label class="field">${f.label} <span class="unit">(${f.unit})</span>` +
          `<input name="${f.key}${i}" type="number" step="${f.step}" min="${f.min}" max="${f.max}" value="${f.toUi(BASE_STATS[f.key])}" /></label>`,
      ).join('');
  }
}

function readForm(): { builds: [Build, Build]; stats: [Stats, Stats]; names: [string, string]; seed: number } {
  const form = $<HTMLFormElement>('#setup');
  const data = new FormData(form);
  const stats: Stats[] = [];
  const builds: Build[] = [];
  const names: string[] = [];
  for (let i = 0; i < 2; i++) {
    const s: Stats = { ...BASE_STATS };
    for (const f of STAT_FIELDS) {
      const raw = Number(data.get(`${f.key}${i}`));
      const ui = Number.isFinite(raw) ? Math.min(f.max, Math.max(f.min, raw)) : f.toUi(BASE_STATS[f.key]);
      s[f.key] = Math.max(1, f.toSim(ui));
    }
    const key = String(data.get(`brain${i}`) ?? DEFAULT_BRAINS[i]);
    const brain = BRAINS[key] ?? BRAINS[DEFAULT_BRAINS[i]];
    stats.push(s);
    names.push(`${brain.label} (${LETTERS[i]})`);
    builds.push({ name: names[i], stats: s, brain: brain.brain });
  }
  const seed = Math.trunc(Number(data.get('seed'))) || 0;
  return { builds: builds as [Build, Build], stats: stats as [Stats, Stats], names: names as [string, string], seed };
}

// ---------- Event list ----------

const fmtTime = (tick: number) => `${(tick / TICKS_PER_SECOND).toFixed(2)}s`;
const ms = (ticks: number) => `${ticks * (1000 / TICKS_PER_SECOND)} ms`;

function describe(e: MatchEvent, names: [string, string]): string {
  const d = (e.data ?? {}) as Record<string, any>;
  switch (e.type) {
    case 'sighted':
      return d.countdown > 0 ? `spots the enemy, reacting for ${ms(d.countdown)}` : 'spots the enemy';
    case 'aware':
      return 'is <b>aware</b> of the enemy';
    case 'lost':
      return d.lastKnown ? `loses sight, last seen at tile ${d.lastKnown.x},${d.lastKnown.y}` : 'loses sight';
    case 'action':
      return `→ <b>${d.action}</b> <span class="t">(${d.branch})</span>`;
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
      const who = d.winner === 'draw' ? 'Draw' : `${names[d.winner]} wins`;
      return `<b>${who}</b> (${d.reason})`;
    }
  }
}

let eventItems: { li: HTMLLIElement; tick: number; action: boolean }[] = [];

function renderEvents(events: MatchEvent[], names: [string, string]): void {
  const list = $<HTMLOListElement>('#events');
  list.innerHTML = '';
  const showActions = $<HTMLInputElement>('#show-actions').checked;
  eventItems = events.map((e, idx) => {
    const li = document.createElement('li');
    const cls = e.robot === 0 ? 'a' : e.robot === 1 ? 'b' : 'm';
    const who = e.robot >= 0 ? LETTERS[e.robot] : '•';
    li.innerHTML = `<span class="t">${fmtTime(e.tick)}</span><span class="who ${cls}">${who}</span><span>${describe(e, names)}</span>`;
    li.dataset.tick = String(e.tick);
    // Action changes are frequent while exploring: show the first per robot, then only on request.
    const action = e.type === 'action' && idx > 1;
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

// ---------- Main ----------

function start(scene: MatchScene): void {
  const scrub = $<HTMLInputElement>('#scrub');
  const clock = $<HTMLSpanElement>('#clock');
  const playBtn = $<HTMLButtonElement>('#play');
  let playing = false;
  let endTick = 0;

  scene.attach({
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

  const run = () => {
    const { builds, stats, names, seed } = readForm();
    const t0 = performance.now();
    const out = runMatch({ simVersion: SIM_VERSION, seed, map: M1_MAP, builds });
    const took = performance.now() - t0;
    endTick = out.endTick;
    scrub.max = String(out.frames.length - 1);
    const who = out.winner === 'draw' ? 'Draw' : `${names[out.winner]} wins`;
    $<HTMLDivElement>('#result').innerHTML =
      `<strong>${who}</strong> · ${out.reason} at ${fmtTime(out.endTick)} · ` +
      `HP ${out.finalState.robots[0].hp} / ${out.finalState.robots[1].hp} · ` +
      `hash <span class="hash">${out.stateHash}</span> · simulated in ${took.toFixed(1)} ms`;
    renderEvents(out.events, names);
    scene.loadReplay(buildReplay(M1_MAP, out, stats, names));
  };

  playBtn.addEventListener('click', () => scene.togglePlay());
  scrub.addEventListener('input', () => {
    scene.setPlaying(false);
    scene.seek(Number(scrub.value));
  });

  for (const b of document.querySelectorAll<HTMLButtonElement>('.speed')) {
    b.addEventListener('click', () => {
      document.querySelectorAll('.speed').forEach((x) => x.classList.remove('active'));
      b.classList.add('active');
      scene.setSpeed(Number(b.dataset.speed));
    });
  }
  for (const b of document.querySelectorAll<HTMLButtonElement>('.fogbtn')) {
    b.addEventListener('click', () => {
      document.querySelectorAll('.fogbtn').forEach((x) => x.classList.remove('active'));
      b.classList.add('active');
      const v = b.dataset.fog!;
      scene.setFog((v === 'off' ? 'off' : Number(v)) as FogMode);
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
    if (!li) return;
    scene.setPlaying(false);
    scene.seek(Number(li.dataset.tick));
  });
  $<HTMLInputElement>('#show-actions').addEventListener('change', (ev) => {
    const show = (ev.target as HTMLInputElement).checked;
    for (const it of eventItems) if (it.action) it.li.hidden = !show;
  });

  $<HTMLFormElement>('#setup').addEventListener('submit', (ev) => {
    ev.preventDefault();
    run();
  });
  $<HTMLButtonElement>('#reset').addEventListener('click', () => {
    buildForm();
    run();
  });

  document.addEventListener('keydown', (ev) => {
    const tag = (ev.target as HTMLElement).tagName;
    if (tag === 'INPUT' || tag === 'SELECT' || tag === 'TEXTAREA') return;
    if (ev.code === 'Space') {
      ev.preventDefault();
      scene.togglePlay();
    } else if (ev.code === 'ArrowRight' || ev.code === 'ArrowLeft') {
      ev.preventDefault();
      scene.setPlaying(false);
      scene.seek(Number(scrub.value) + (ev.code === 'ArrowRight' ? 1 : -1) * (ev.shiftKey ? 20 : 1));
    }
  });

  run();
}

buildForm();
const size = M1_MAP.width * TILE_PX;
const game = new Phaser.Game({
  type: Phaser.AUTO,
  parent: 'game',
  width: size,
  height: M1_MAP.height * TILE_PX,
  backgroundColor: '#0a0c10',
  scale: { mode: Phaser.Scale.FIT, autoCenter: Phaser.Scale.CENTER_BOTH },
  scene: MatchScene,
  banner: false,
});
game.events.once('scene-ready', (scene: MatchScene) => start(scene));
