// The match viewer: one Phaser scene that plays back a MatchOutput (spec 12.10).
// Two cameras over the same flat simulation grid (spec 9: the view is a rendering choice only):
//   - 'iso': isometric.
//   - 'top': top-down with a little height, clearer on small screens.
// Both use the same art, drawn through a projection. Everything is drawn with Graphics, so there
// are no assets to load; all art lives in this file, so a bought tile and robot pack can replace
// it without touching the rest.
//
// Layers: the ground and the blocks are static and are only redrawn when what is known changes
// (fog view). Robots, effects and the HUD are redrawn every frame. Blocks and robots are separate
// objects sorted by depth, so a robot behind a building is hidden by it.
import Phaser from 'phaser';
import { MAP_POOL, TICKS_PER_SECOND, TILE, hazardRing, type GameMap, type Gun, type MatchOutput, type Stats } from '@rbm/sim';

export const TILE_PX = 48; // top view: pixels per tile
const ISO_W = 64; // iso view: diamond width of one tile
const ISO_H = 32; // iso view: diamond height of one tile
const ISO_ROOM = 96; // room above the map for tall things, HP bars and icons
const TOP_ROOM = 40;
const PAD = 8;
export type ViewMode = 'iso' | 'top';

/** Canvas size for a map in a view mode. */
export function viewSize(map: GameMap, mode: ViewMode): { width: number; height: number } {
  if (mode === 'top') return { width: map.width * TILE_PX, height: map.height * TILE_PX + TOP_ROOM };
  return { width: ((map.width + map.height) * ISO_W) / 2 + PAD * 2, height: ((map.width + map.height) * ISO_H) / 2 + ISO_ROOM + PAD };
}

// ---------- Tile kinds and themes ----------

/**
 * What a blocked tile looks like. The simulation only knows walls and water; the art reads the
 * shape: tiles in a solid 2 x 2 (or bigger) block are buildings, single tiles are crates, a
 * straight run is a line (a fence, a container row), anything else is a structure wall, and the
 * edge of the map is a low boundary.
 */
export enum Kind {
  Floor,
  Border,
  Building,
  Wall,
  Line,
  Crate,
  Water,
}

interface MapArt {
  kinds: Uint8Array;
  comp: Int16Array; // connected group of wall tiles, for per-building colours
  indoor: Uint8Array; // floor inside a building
  bridge: Uint8Array; // floor with water on both sides
}

export function mapArt(map: GameMap): MapArt {
  const { width: w, height: h, tiles } = map;
  const n = w * h;
  const border = (x: number, y: number) => x === 0 || y === 0 || x === w - 1 || y === h - 1;
  const wall = (x: number, y: number) => x >= 0 && y >= 0 && x < w && y < h && tiles[y * w + x] === 1 && !border(x, y);
  const kinds = new Uint8Array(n);
  const comp = new Int16Array(n).fill(-1);
  // Connected groups of wall tiles, and whether each group is a straight run.
  const straight: boolean[] = [];
  for (let i = 0; i < n; i++) {
    if (comp[i] >= 0 || !wall(i % w, Math.floor(i / w))) continue;
    const id = straight.length;
    const stack = [i];
    comp[i] = id;
    const xs = new Set<number>();
    const ys = new Set<number>();
    while (stack.length) {
      const c = stack.pop()!;
      const cx = c % w;
      const cy = (c - cx) / w;
      xs.add(cx);
      ys.add(cy);
      for (const [dx, dy] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) {
        const j = (cy + dy) * w + cx + dx;
        if (wall(cx + dx, cy + dy) && comp[j] < 0) {
          comp[j] = id;
          stack.push(j);
        }
      }
    }
    straight.push(xs.size === 1 || ys.size === 1);
  }
  for (let y = 0; y < h; y++)
    for (let x = 0; x < w; x++) {
      const i = y * w + x;
      const t = tiles[i];
      if (t === 2) kinds[i] = Kind.Water;
      else if (t !== 1) kinds[i] = Kind.Floor;
      else if (border(x, y)) kinds[i] = Kind.Border;
      else {
        const inBlock = [[0, 0], [-1, 0], [0, -1], [-1, -1]].some(
          ([dx, dy]) => wall(x + dx, y + dy) && wall(x + dx + 1, y + dy) && wall(x + dx, y + dy + 1) && wall(x + dx + 1, y + dy + 1),
        );
        const alone = !wall(x - 1, y) && !wall(x + 1, y) && !wall(x, y - 1) && !wall(x, y + 1);
        kinds[i] = inBlock ? Kind.Building : alone ? Kind.Crate : straight[comp[i]] ? Kind.Line : Kind.Wall;
      }
    }
  // Indoor floor: a structure wall within a few tiles in at least three directions.
  const indoor = new Uint8Array(n);
  const bridge = new Uint8Array(n);
  const isWater = (x: number, y: number) => x >= 0 && y >= 0 && x < w && y < h && tiles[y * w + x] === 2;
  for (let y = 1; y < h - 1; y++)
    for (let x = 1; x < w - 1; x++) {
      const i = y * w + x;
      if (tiles[i] !== 0) continue;
      let hits = 0;
      for (const [dx, dy] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) {
        for (let k = 1; k <= 6; k++) {
          const j = (y + dy * k) * w + x + dx * k;
          if (kinds[j] === Kind.Wall) {
            hits++;
            break;
          }
          if (tiles[j] !== 0) break;
        }
      }
      if (hits >= 3) indoor[i] = 1;
      const reach = (dx: number, dy: number) => {
        for (let k = 1; k <= 3; k++) {
          if (isWater(x + dx * k, y + dy * k)) return true;
          if (tiles[(y + dy * k) * w + x + dx * k] !== 0) return false;
        }
        return false;
      };
      if ((reach(1, 0) && reach(-1, 0)) || (reach(0, 1) && reach(0, -1))) bridge[i] = 1;
    }
  return { kinds, comp, indoor, bridge };
}

type Ground = 'asphalt' | 'grass' | 'dirt' | 'paving';
type BuildingArt = 'office' | 'tree' | 'townhouse' | 'ruin';
type WallArt = 'metal' | 'brick' | 'ruin' | 'barn';
type LineArt = 'container' | 'stone' | 'ruin' | 'hedge';
type CrateArt = 'crate' | 'rubble' | 'planter' | 'hay';

interface Theme {
  ground: Ground;
  base: number[]; // ground tones, picked per tile
  indoor: number; // floor inside buildings
  border: { top: number; side: number; h: number };
  building: BuildingArt;
  wall: WallArt;
  line: LineArt;
  crate: CrateArt;
  sky: number; // fog colour for unknown ground
}

const THEMES: Record<string, Theme> = {
  depot: {
    ground: 'asphalt',
    base: [0x3a3f4a, 0x3d424e, 0x373c47],
    indoor: 0x565c68,
    border: { top: 0x8d939e, side: 0x5d636e, h: 9 },
    building: 'office',
    wall: 'metal',
    line: 'container',
    crate: 'crate',
    sky: 0x14161b,
  },
  crossing: {
    ground: 'grass',
    base: [0x4c7a3d, 0x527f41, 0x47743a],
    indoor: 0x8a6a45,
    border: { top: 0x8a8577, side: 0x5f5b50, h: 9 },
    building: 'tree',
    wall: 'brick',
    line: 'stone',
    crate: 'crate',
    sky: 0x0f1a12,
  },
  ruins: {
    ground: 'dirt',
    base: [0x6f5b40, 0x6f5b40, 0x6f5b40],
    indoor: 0x857b68,
    border: { top: 0xa59a84, side: 0x756c5a, h: 9 },
    building: 'ruin',
    wall: 'ruin',
    line: 'ruin',
    crate: 'rubble',
    sky: 0x1a1610,
  },
  plaza: {
    ground: 'paving',
    base: [0x8b8478, 0x857e72],
    indoor: 0x8b8478,
    border: { top: 0x6d665c, side: 0x4a453e, h: 9 },
    building: 'townhouse',
    wall: 'brick',
    line: 'stone',
    crate: 'planter',
    sky: 0x17150f,
  },
  outskirts: {
    ground: 'grass',
    base: [0x5b8a3c, 0x62913f, 0x558437],
    indoor: 0x8a6a45,
    border: { top: 0x4f7a34, side: 0x355524, h: 11 },
    building: 'tree',
    wall: 'barn',
    line: 'hedge',
    crate: 'hay',
    sky: 0x0f1a0f,
  },
};

function themeFor(map: GameMap): Theme {
  const info = MAP_POOL.find((m) => m.map.tiles === map.tiles);
  return THEMES[info?.key ?? 'depot'] ?? THEMES.depot;
}

const CONTAINER_COLORS = [0xc0483a, 0x2f6ea8, 0x3f8f5a, 0xd08a2e, 0x7a5aa6];
const HOUSE_COLORS = [0xd9c9a8, 0xcfa07a, 0xb9c2c9, 0xd7b98c, 0xc9a9a0];
const ROOF_COLORS = [0xa5553c, 0x6a7078, 0x8a4a3a, 0x59616b, 0x9a6040];

const ROBOT_SCALE = 1.25; // robots are drawn a little larger than their collision size, to read well
type GunKind = 'blaster' | 'scatter' | 'pulse';
const gunKind = (gun: Gun): GunKind => (gun.pellets > 1 ? 'scatter' : gun.heatPerShot > 0 ? 'pulse' : 'blaster');
/** How far in front of the robot each gun's muzzle is, in tiles before scaling. */
const MUZZLE: Record<GunKind, number> = { blaster: 0.84, scatter: 0.6, pulse: 0.78 };

export const ROBOT_COLORS = [0x38d6e8, 0xff8a3d] as const;
const CONE_COLORS = { unaware: 0xbfd0e6, reacting: 0xffd24a, aware: 0xff4d4d } as const;

/** Darken (k < 1) or lighten (k > 1) a colour. */
function shade(c: number, k: number): number {
  const f = (v: number) => Math.max(0, Math.min(255, Math.round(k <= 1 ? v * k : v + (255 - v) * (k - 1))));
  return (f((c >> 16) & 255) << 16) | (f((c >> 8) & 255) << 8) | f(c & 255);
}

/** A stable pseudo-random number in [0, 1) for a tile, so details do not flicker. */
function hash(x: number, y: number, salt = 0): number {
  const v = Math.sin(x * 127.1 + y * 311.7 + salt * 74.7) * 43758.5453;
  return v - Math.floor(v);
}

// ---------- Replay data ----------

export interface Shot {
  tick: number;
  robot: number;
  hit: boolean;
  landed: number; // pellets that hit
  to: { x: number; y: number };
}

export interface Replay {
  map: GameMap;
  out: MatchOutput;
  stats: [Stats, Stats];
  guns: [Gun, Gun];
  names: [string, string];
  shots: Shot[];
  hitTicks: [Set<number>, Set<number>];
  blockTicks: [Set<number>, Set<number>];
  deaths: [number, number]; // tick each robot was destroyed, or -1
  repairs: [number, number]; // tick each robot used its repair kit, or -1
  firstKnown: [Int32Array, Int32Array]; // tick each tile became known to each robot
  art: MapArt;
  theme: Theme;
}

export type FogMode = 'off' | 0 | 1;

export interface ViewerHooks {
  onTick(tick: number): void;
  onPlaying(playing: boolean): void;
}

/** Precompute what the scene needs from a match. */
export function buildReplay(map: GameMap, out: MatchOutput, stats: [Stats, Stats], guns: [Gun, Gun], names: [string, string]): Replay {
  const shots: Shot[] = [];
  const hitTicks: [Set<number>, Set<number>] = [new Set(), new Set()];
  const blockTicks: [Set<number>, Set<number>] = [new Set(), new Set()];
  const deaths: [number, number] = [-1, -1];
  const repairs: [number, number] = [-1, -1];
  for (const e of out.events) {
    if (e.type === 'shot') {
      const d = e.data as { hit: boolean; pellets?: number; target: { x: number; y: number } };
      shots.push({ tick: e.tick, robot: e.robot, hit: d.hit, landed: d.pellets ?? (d.hit ? 1 : 0), to: d.target });
    } else if (e.type === 'damage') hitTicks[e.robot].add(e.tick);
    else if (e.type === 'blocked') blockTicks[e.robot].add(e.tick);
    else if (e.type === 'destroyed') deaths[e.robot] = e.tick;
    else if (e.type === 'repair') repairs[e.robot] = e.tick;
  }
  const n = map.width * map.height;
  const firstKnown: [Int32Array, Int32Array] = [new Int32Array(n).fill(2 ** 30), new Int32Array(n).fill(2 ** 30)];
  for (const f of out.frames) {
    for (let r = 0; r < 2; r++) for (const idx of f.robots[r].revealed) firstKnown[r][idx] = Math.min(firstKnown[r][idx], f.tick);
  }
  return { map, out, stats, guns, names, shots, hitTicks, blockTicks, deaths, repairs, firstKnown, art: mapArt(map), theme: themeFor(map) };
}

type G = Phaser.GameObjects.Graphics;
interface P {
  x: number;
  y: number;
}
interface Pose {
  x: number; // tiles
  y: number;
  heading: number; // degrees
  hp: number;
  perception: 'unaware' | 'reacting' | 'aware';
}

export class MatchScene extends Phaser.Scene {
  private replay: Replay | null = null;
  private hooks: ViewerHooks | null = null;

  private ground!: G; // static: floor, shadows, water
  private floorFx!: G; // per frame: cones, flames, scorch marks
  private blocks = new Map<number, G>(); // static, one per depth row
  private robotG: G[] = [];
  private fx!: G; // per frame, above everything: shots, sparks, HUD
  private badges: Phaser.GameObjects.Text[] = [];
  private alerts: Phaser.GameObjects.Text[] = [];

  private t = 0; // playback position in ticks (fractional, for smooth motion)
  private playing = false;
  private speed = 1;
  private fog: FogMode = 'off';
  private mode: ViewMode = 'iso';
  private lastReported = -1;
  private staticKey = '';

  constructor() {
    super('match');
  }

  create(): void {
    this.ground = this.add.graphics().setDepth(0);
    this.floorFx = this.add.graphics().setDepth(1);
    this.robotG = [this.add.graphics(), this.add.graphics()];
    this.fx = this.add.graphics().setDepth(5000);
    const text = (s: string, size: number) =>
      this.add.text(0, 0, s, { fontFamily: 'system-ui, "Segoe UI", sans-serif', fontSize: `${size}px`, fontStyle: 'bold', color: '#ffffff' }).setOrigin(0.5).setDepth(5001).setVisible(false);
    this.badges = [text('A', 15), text('B', 15)];
    this.alerts = [text('!', 26), text('!', 26)];
    for (const a of this.alerts) a.setStroke('#000000', 5);
    this.game.events.emit('scene-ready', this);
  }

  attach(hooks: ViewerHooks): void {
    this.hooks = hooks;
  }

  loadReplay(replay: Replay): void {
    this.replay = replay;
    this.t = 0;
    this.lastReported = -1;
    this.staticKey = '';
    this.setPlaying(true);
  }

  get lastTick(): number {
    return this.replay ? this.replay.out.frames.length - 1 : 0;
  }

  setPlaying(p: boolean): void {
    if (p && this.t >= this.lastTick) this.t = 0; // play again from the start
    this.playing = p && !!this.replay;
    this.hooks?.onPlaying(this.playing);
  }

  togglePlay(): void {
    this.setPlaying(!this.playing);
  }

  setSpeed(s: number): void {
    this.speed = s;
  }

  seek(tick: number): void {
    this.t = Phaser.Math.Clamp(tick, 0, this.lastTick);
  }

  setFog(mode: FogMode): void {
    this.fog = mode;
  }

  setMode(mode: ViewMode, map: GameMap): void {
    this.mode = mode;
    const { width, height } = viewSize(map, mode);
    this.scale.setGameSize(width, height);
    this.staticKey = '';
  }

  update(time: number, delta: number): void {
    if (!this.replay) return;
    if (this.playing) {
      this.t += (delta / 1000) * TICKS_PER_SECOND * this.speed;
      if (this.t >= this.lastTick) {
        this.t = this.lastTick;
        this.setPlaying(false);
      }
    }
    const tick = Math.floor(this.t);
    if (tick !== this.lastReported) {
      this.lastReported = tick;
      this.hooks?.onTick(tick);
    }
    this.draw(time / 1000);
  }

  // ---------- Projection ----------

  /** Size of one art unit in pixels: line widths and radii are given in units and scaled by this. */
  private get u(): number {
    return this.mode === 'iso' ? ISO_W / 40 : TILE_PX / 32;
  }

  /** Tile coordinates and a height (in art units) to screen pixels. */
  private pt(tx: number, ty: number, z = 0): P {
    if (this.mode === 'top') return { x: tx * TILE_PX, y: ty * TILE_PX + TOP_ROOM - z * 0.9 * this.u };
    const h = this.replay!.map.height;
    return { x: ((tx - ty) * ISO_W) / 2 + (h * ISO_W) / 2 + PAD, y: ((tx + ty) * ISO_H) / 2 + ISO_ROOM - z * this.u };
  }

  /** Where something sits in the back-to-front order. */
  private depthOf(tx: number, ty: number): number {
    return this.mode === 'iso' ? tx + ty : ty;
  }

  // ---------- Shape helpers (tile coordinates) ----------

  private quad(g: G, pts: P[], fill: number, alpha = 1): void {
    g.fillStyle(fill, alpha);
    g.fillPoints(pts as Phaser.Math.Vector2[], true);
  }

  private line(g: G, a: P, b: P, width: number, color: number, alpha = 1): void {
    g.lineStyle(Math.max(1, width * this.u), color, alpha);
    g.lineBetween(a.x, a.y, b.x, b.y);
  }

  /** A flat rectangle at height z. */
  private flat(g: G, x0: number, y0: number, x1: number, y1: number, z: number, fill: number, alpha = 1): void {
    this.quad(g, [this.pt(x0, y0, z), this.pt(x1, y0, z), this.pt(x1, y1, z), this.pt(x0, y1, z)], fill, alpha);
  }

  /** A vertical face on the plane y = const, facing the viewer. */
  private faceS(g: G, x0: number, x1: number, y: number, z0: number, z1: number, fill: number, alpha = 1): void {
    this.quad(g, [this.pt(x0, y, z1), this.pt(x1, y, z1), this.pt(x1, y, z0), this.pt(x0, y, z0)], fill, alpha);
  }

  /** A vertical face on the plane x = const; only the isometric camera sees it. */
  private faceE(g: G, x: number, y0: number, y1: number, z0: number, z1: number, fill: number, alpha = 1): void {
    if (this.mode !== 'iso') return;
    this.quad(g, [this.pt(x, y0, z1), this.pt(x, y1, z1), this.pt(x, y1, z0), this.pt(x, y0, z0)], fill, alpha);
  }

  /** An upright box: two visible faces and a top. */
  private box(g: G, x0: number, y0: number, x1: number, y1: number, z0: number, z1: number, top: number, south: number, east: number): void {
    this.faceS(g, x0, x1, y1, z0, z1, south);
    this.faceE(g, x1, y0, y1, z0, z1, east);
    this.flat(g, x0, y0, x1, y1, z1, top);
  }

  /**
   * A box turned to a heading, centred on (cx, cy): fwd / side extents in tiles. Draws the faces
   * turned toward the viewer, then the top.
   */
  private obox(g: G, cx: number, cy: number, h: number, f0: number, f1: number, s0: number, s1: number, z0: number, z1: number, top: number, side: number): void {
    const cos = Math.cos(h);
    const sin = Math.sin(h);
    const corner = (f: number, s: number, z: number) => this.pt(cx + cos * f - sin * s, cy + sin * f + cos * s, z);
    const local = [[f1, s1], [f1, s0], [f0, s0], [f0, s1]];
    const lo = local.map(([f, s]) => corner(f, s, z0));
    const hi = local.map(([f, s]) => corner(f, s, z1));
    const mid = { x: (lo[0].x + lo[2].x) / 2, y: (lo[0].y + lo[2].y) / 2 };
    for (let k = 0; k < 4; k++) {
      const n = (k + 1) % 4;
      const ex = (lo[k].x + lo[n].x) / 2;
      const ey = (lo[k].y + lo[n].y) / 2;
      if (ey < mid.y + 0.01) continue; // faces turned away
      this.quad(g, [hi[k], hi[n], lo[n], lo[k]], shade(side, ex < mid.x ? 1 : 0.78));
    }
    this.quad(g, hi, top);
  }

  // ---------- Frame ----------

  private draw(time: number): void {
    const r = this.replay!;
    const { map, out } = r;
    const tick = Math.floor(this.t);
    const frac = this.t - tick;
    const f0 = out.frames[tick];
    const f1 = out.frames[Math.min(tick + 1, out.frames.length - 1)];
    const viewer = this.fog === 'off' ? -1 : this.fog;
    const known = (idx: number) => viewer < 0 || r.firstKnown[viewer as 0 | 1][idx] <= tick;
    const u = this.u;

    // Static layers: redraw only when the set of known tiles changes.
    let count = 0;
    if (viewer >= 0) for (let i = 0; i < map.tiles.length; i++) if (known(i)) count++;
    const key = `${this.mode}|${viewer}|${count}`;
    if (key !== this.staticKey) {
      this.staticKey = key;
      this.drawStatic(known);
    }

    const poses: Pose[] = [0, 1].map((i) => {
      const a = f0.robots[i];
      const b = f1.robots[i];
      const dh = ((b.heading - a.heading + 540) % 360) - 180;
      return { x: (a.x + (b.x - a.x) * frac) / TILE, y: (a.y + (b.y - a.y) * frac) / TILE, heading: a.heading + dh * frac, hp: a.hp, perception: a.perception };
    });
    const visible = (i: number) => viewer < 0 || viewer === i || f0.robots[viewer as 0 | 1].perception === 'aware';

    // ----- Floor effects: water ripples, fire, scorch marks, vision cones.
    const fl = this.floorFx;
    fl.clear();
    const burning = hazardRing(tick, map);
    for (let y = 1; y < map.height - 1; y++)
      for (let x = 1; x < map.width - 1; x++) {
        const idx = y * map.width + x;
        if (!known(idx)) continue;
        const h = hash(x, y);
        if (map.tiles[idx] === 2) {
          // Two ripples per water tile, drifting.
          for (let k = 0; k < 2; k++) {
            const ph = (time * 0.12 + h + k * 0.5) % 1;
            const yy = y + 0.2 + 0.6 * ((h * 7 + k * 0.37) % 1);
            const xx = x + ph * 0.7;
            this.line(fl, this.pt(xx, yy), this.pt(xx + 0.3, yy), 1, 0xbfe6ff, 0.5 * Math.sin(ph * Math.PI));
          }
        } else if (map.tiles[idx] === 0 && burning && Math.min(x, y, map.width - 1 - x, map.height - 1 - y) <= burning) {
          this.flat(fl, x, y, x + 1, y + 1, 0, 0xff5a1f, 0.2 + 0.06 * Math.sin(time * 5 + h * 30));
          if (h < 0.6) {
            const c = this.pt(x + 0.3 + 0.4 * hash(x, y, 1), y + 0.3 + 0.4 * hash(x, y, 2));
            const fh = (9 + 5 * Math.sin(time * 9 + h * 40)) * u;
            const fw = 4 * u;
            fl.fillStyle(0xff7a1a, 0.9);
            fl.fillTriangle(c.x - fw, c.y, c.x + fw, c.y, c.x + Math.sin(time * 7 + h * 9) * 2 * u, c.y - fh);
            fl.fillStyle(0xffd84a, 0.95);
            fl.fillTriangle(c.x - fw * 0.5, c.y, c.x + fw * 0.5, c.y, c.x, c.y - fh * 0.55);
          }
        }
      }
    for (let i = 0; i < 2; i++) {
      // Scorch mark under a wreck.
      if (r.deaths[i] >= 0 && tick >= r.deaths[i] && visible(i)) {
        const c = this.pt(poses[i].x, poses[i].y);
        fl.fillStyle(0x000000, 0.45);
        fl.fillEllipse(c.x, c.y, 34 * u, (this.mode === 'iso' ? 17 : 30) * u);
      }
    }
    for (let i = 0; i < 2; i++) {
      if (!visible(i) || poses[i].hp <= 0) continue;
      const p = poses[i];
      const color = CONE_COLORS[p.perception];
      const pts = this.cone(map, p.x, p.y, p.heading, r.stats[i]).map((v) => this.pt(v.x, v.y));
      this.quad(fl, pts, color, p.perception === 'unaware' ? 0.1 : 0.2);
      fl.lineStyle(Math.max(1, u), color, p.perception === 'unaware' ? 0.25 : 0.6);
      fl.strokePoints(pts as Phaser.Math.Vector2[], true);
    }

    // ----- Robots, each on its own layer so buildings in front hide them.
    for (let i = 0; i < 2; i++) {
      const g = this.robotG[i];
      g.clear();
      if (!visible(i)) continue;
      g.setDepth(10 + this.depthOf(poses[i].x, poses[i].y));
      this.drawRobot(g, i, poses[i], tick, time);
    }

    // ----- Effects and HUD on top.
    const fx = this.fx;
    fx.clear();
    for (const s of r.shots) {
      const age = this.t - s.tick;
      if (age < 0 || age > 6 || !visible(s.robot)) continue;
      this.drawShot(fx, s, age);
    }
    for (let i = 0; i < 2; i++) {
      const p = poses[i];
      // Explosion.
      const d = r.deaths[i];
      if (d >= 0 && visible(i)) this.drawExplosion(fx, p, this.t - d, i);
      // Repair: green plus signs rising while the kit works.
      const rep = r.repairs[i];
      if (rep >= 0 && this.t >= rep && this.t < rep + 160 && p.hp > 0 && visible(i)) {
        for (let k = 0; k < 3; k++) {
          const ph = (time * 0.7 + k / 3) % 1;
          const c = this.pt(p.x + (k - 1) * 0.25, p.y, 18 + ph * 26);
          fx.lineStyle(2.2 * u, 0x6dff9c, 1 - ph);
          fx.lineBetween(c.x - 3.5 * u, c.y, c.x + 3.5 * u, c.y);
          fx.lineBetween(c.x, c.y - 3.5 * u, c.x, c.y + 3.5 * u);
        }
      }
    }
    this.drawHud(fx, poses, f0.robots.map((x) => x.heat), visible, tick);
  }

  // ---------- Static map ----------

  private drawStatic(known: (idx: number) => boolean): void {
    const r = this.replay!;
    const { map, art, theme } = r;
    const g = this.ground;
    g.clear();
    for (const b of this.blocks.values()) b.destroy();
    this.blocks.clear();
    const w = map.width;
    const kindAt = (x: number, y: number) => (x < 0 || y < 0 || x >= w || y >= map.height ? Kind.Border : art.kinds[y * w + x]);
    const blockH = (x: number, y: number): number => {
      const k = kindAt(x, y);
      if (k === Kind.Floor || k === Kind.Water) return 0;
      if (!known(y * w + x)) return 0;
      return k === Kind.Border ? theme.border.h : k === Kind.Building ? 30 : k === Kind.Crate ? 11 : k === Kind.Line ? 15 : 20;
    };

    // Ground.
    for (let y = 0; y < map.height; y++)
      for (let x = 0; x < w; x++) {
        const idx = y * w + x;
        const h = hash(x, y);
        if (!known(idx)) {
          this.flat(g, x, y, x + 1, y + 1, 0, shade(theme.sky, 0.9 + 0.25 * h));
          continue;
        }
        const kind = art.kinds[idx];
        if (kind === Kind.Water) {
          this.flat(g, x, y, x + 1, y + 1, 0, shade(0x2a6fa3, 0.92 + 0.14 * h));
          // Foam along the banks.
          if (kindAt(x, y - 1) !== Kind.Water) this.line(g, this.pt(x, y + 0.06), this.pt(x + 1, y + 0.06), 1.6, 0xd8f0ff, 0.55);
          if (kindAt(x, y + 1) !== Kind.Water) this.line(g, this.pt(x, y + 0.94), this.pt(x + 1, y + 0.94), 1.6, 0xd8f0ff, 0.55);
          if (kindAt(x - 1, y) !== Kind.Water) this.line(g, this.pt(x + 0.06, y), this.pt(x + 0.06, y + 1), 1.6, 0xd8f0ff, 0.55);
          if (kindAt(x + 1, y) !== Kind.Water) this.line(g, this.pt(x + 0.94, y), this.pt(x + 0.94, y + 1), 1.6, 0xd8f0ff, 0.55);
          continue;
        }
        // A gentle tone change from tile to tile, so the ground does not look like a checkerboard.
        const base = shade(theme.base[0], 0.98 + 0.04 * h);
        if (art.bridge[idx]) {
          // Wooden planks across the water.
          this.flat(g, x, y, x + 1, y + 1, 0, 0x8a6a45);
          const alongX = kindAt(x, y - 1) === Kind.Water || kindAt(x, y + 1) === Kind.Water;
          for (let k = 1; k < 4; k++) {
            if (alongX) this.line(g, this.pt(x + k / 4, y), this.pt(x + k / 4, y + 1), 1, 0x5d4428, 0.8);
            else this.line(g, this.pt(x, y + k / 4), this.pt(x + 1, y + k / 4), 1, 0x5d4428, 0.8);
          }
          continue;
        }
        if (art.indoor[idx] && kind === Kind.Floor) {
          this.flat(g, x, y, x + 1, y + 1, 0, shade(theme.indoor, 0.94 + 0.1 * h));
          this.line(g, this.pt(x, y + 0.5), this.pt(x + 1, y + 0.5), 0.8, shade(theme.indoor, 0.75), 0.6);
          continue;
        }
        this.flat(g, x, y, x + 1, y + 1, 0, base);
        if (kind !== Kind.Floor) continue; // under a block
        this.groundDetail(g, theme.ground, x, y, h, base);
      }

    // Shadows: light from the west, so each block shades the floor to its east.
    for (let y = 0; y < map.height; y++)
      for (let x = 1; x < w; x++) {
        const idx = y * w + x;
        if (!known(idx) || blockH(x, y) > 0) continue;
        const hgt = blockH(x - 1, y);
        if (hgt > 0) this.flat(g, x, y, x + Math.min(1, hgt / 34), y + 1, 0, 0x000000, 0.22);
      }

    // Blocks, grouped into one layer per depth row.
    for (let y = 0; y < map.height; y++)
      for (let x = 0; x < w; x++) {
        const idx = y * w + x;
        const kind = art.kinds[idx];
        if (kind === Kind.Floor || kind === Kind.Water || !known(idx)) continue;
        const row = this.depthOf(x, y);
        let layer = this.blocks.get(row);
        if (!layer) {
          layer = this.add.graphics().setDepth(10 + row + (this.mode === 'iso' ? 1.001 : 0.5));
          this.blocks.set(row, layer);
        }
        this.drawBlock(layer, x, y, kind, kindAt);
      }
  }

  private groundDetail(g: G, ground: Ground, x: number, y: number, h: number, base: number): void {
    const u = this.u;
    const dot = (fx: number, fy: number, rad: number, color: number, alpha = 1) => {
      const c = this.pt(x + fx, y + fy);
      g.fillStyle(color, alpha);
      g.fillEllipse(c.x, c.y, rad * 2 * u, (this.mode === 'iso' ? rad : rad * 2) * u);
    };
    if (ground === 'grass') {
      // Tufts, and the odd flower.
      for (let k = 0; k < 3; k++) {
        const fx = hash(x, y, k + 1);
        const fy = hash(x, y, k + 5);
        if (hash(x, y, k + 9) < 0.6) {
          const c = this.pt(x + 0.1 + 0.8 * fx, y + 0.1 + 0.8 * fy);
          g.lineStyle(Math.max(1, u), shade(base, 1.22), 0.9);
          g.lineBetween(c.x, c.y, c.x - 1.5 * u, c.y - 3.5 * u);
          g.lineBetween(c.x, c.y, c.x + 1.5 * u, c.y - 3.5 * u);
        }
      }
      if (h > 0.9) dot(0.3 + 0.4 * hash(x, y, 20), 0.3 + 0.4 * hash(x, y, 21), 1.1, h > 0.95 ? 0xfff2a8 : 0xf4f4f4);
    } else if (ground === 'dirt') {
      for (let k = 0; k < 2; k++) if (hash(x, y, k + 3) < 0.5) dot(0.15 + 0.7 * hash(x, y, k + 1), 0.15 + 0.7 * hash(x, y, k + 6), 1 + hash(x, y, k + 8), shade(base, k ? 0.8 : 1.15), 0.9);
    } else if (ground === 'paving') {
      // Joints between paving stones.
      this.line(g, this.pt(x, y), this.pt(x + 1, y), 0.8, shade(base, 0.78), 0.9);
      this.line(g, this.pt(x, y), this.pt(x, y + 1), 0.8, shade(base, 0.78), 0.9);
      this.line(g, this.pt(x + 0.5, y), this.pt(x + 0.5, y + 1), 0.6, shade(base, 0.86), 0.7);
    } else {
      // Asphalt: speckles and the odd crack.
      if (h < 0.35) dot(0.2 + 0.6 * hash(x, y, 2), 0.2 + 0.6 * hash(x, y, 3), 0.9, shade(base, 1.18), 0.8);
      if (h > 0.86) {
        const a = this.pt(x + 0.2, y + 0.3 + 0.4 * hash(x, y, 4));
        const b = this.pt(x + 0.8, y + 0.3 + 0.4 * hash(x, y, 5));
        g.lineStyle(Math.max(1, 0.8 * u), shade(base, 0.72), 0.9);
        g.lineBetween(a.x, a.y, b.x, b.y);
      }
    }
  }

  private drawBlock(g: G, x: number, y: number, kind: Kind, kindAt: (x: number, y: number) => Kind): void {
    const r = this.replay!;
    const { theme, art } = r;
    const u = this.u;
    const w = r.map.width;
    const h = hash(x, y);
    const comp = art.comp[y * w + x];
    const same = (dx: number, dy: number) => kindAt(x + dx, y + dy) === kind && (kind === Kind.Border || art.comp[(y + dy) * w + x + dx] === comp);
    /** Lighter lines along the top edges that are not shared with the same building. */
    const rim = (z: number, color: number, alpha = 0.9) => {
      if (!same(0, -1)) this.line(g, this.pt(x, y, z), this.pt(x + 1, y, z), 1, color, alpha);
      if (!same(-1, 0)) this.line(g, this.pt(x, y, z), this.pt(x, y + 1, z), 1, color, alpha);
      if (!same(0, 1)) this.line(g, this.pt(x, y + 1, z), this.pt(x + 1, y + 1, z), 1, color, alpha);
      if (!same(1, 0)) this.line(g, this.pt(x + 1, y, z), this.pt(x + 1, y + 1, z), 1, color, alpha);
    };
    /** Horizontal lines across both visible faces (planks, bricks, ribs). */
    const bands = (zs: number[], color: number, alpha = 0.7) => {
      for (const z of zs) {
        this.line(g, this.pt(x, y + 1, z), this.pt(x + 1, y + 1, z), 0.8, color, alpha);
        if (this.mode === 'iso') this.line(g, this.pt(x + 1, y, z), this.pt(x + 1, y + 1, z), 0.8, color, alpha);
      }
    };
    /** Vertical lines on both visible faces (corrugated metal). */
    const ribs = (z0: number, z1: number, color: number, nRibs = 4) => {
      for (let k = 1; k < nRibs; k++) {
        this.line(g, this.pt(x + k / nRibs, y + 1, z0), this.pt(x + k / nRibs, y + 1, z1), 0.7, color, 0.55);
        if (this.mode === 'iso') this.line(g, this.pt(x + 1, y + k / nRibs, z0), this.pt(x + 1, y + k / nRibs, z1), 0.7, color, 0.55);
      }
    };
    const blob = (fx: number, fy: number, z: number, rad: number, color: number) => {
      const c = this.pt(x + fx, y + fy, z);
      g.fillStyle(color, 1);
      g.fillCircle(c.x, c.y, rad * u);
    };

    if (kind === Kind.Border) {
      const b = theme.border;
      this.box(g, x, y, x + 1, y + 1, 0, b.h, b.top, b.side, shade(b.side, 0.82));
      rim(b.h, shade(b.top, 1.25), 0.6);
      return;
    }

    if (kind === Kind.Crate) {
      if (theme.crate === 'rubble') {
        for (let k = 0; k < 3; k++) {
          const fx = 0.12 + 0.45 * hash(x, y, k + 1);
          const fy = 0.12 + 0.45 * hash(x, y, k + 4);
          const s = 0.22 + 0.2 * hash(x, y, k + 7);
          const c = shade(0x9a917e, 0.85 + 0.3 * hash(x, y, k + 10));
          this.box(g, x + fx, y + fy, x + fx + s, y + fy + s, 0, 5 + 8 * hash(x, y, k + 13), c, shade(c, 0.72), shade(c, 0.58));
        }
      } else if (theme.crate === 'planter') {
        this.box(g, x + 0.14, y + 0.14, x + 0.86, y + 0.86, 0, 6, 0xb7b0a2, 0x8a8377, 0x716b61);
        blob(0.5, 0.5, 10, 9, 0x3f7d3a);
        blob(0.42, 0.44, 13, 6, 0x56994b);
        blob(0.6, 0.52, 12, 5, 0x4a8c43);
      } else if (theme.crate === 'hay') {
        this.box(g, x + 0.14, y + 0.2, x + 0.86, y + 0.8, 0, 11, 0xe3c35a, 0xc09a3a, 0xa5822e);
        bands([4, 8], 0x8f6f22, 0.6);
        this.line(g, this.pt(x + 0.38, y + 0.2, 11), this.pt(x + 0.38, y + 0.8, 11), 0.9, 0x8f6f22, 0.7);
        this.line(g, this.pt(x + 0.62, y + 0.2, 11), this.pt(x + 0.62, y + 0.8, 11), 0.9, 0x8f6f22, 0.7);
      } else {
        const c = h < 0.5 ? 0xb98a52 : 0xa87d48;
        this.box(g, x + 0.16, y + 0.16, x + 0.84, y + 0.84, 0, 12, c, shade(c, 0.74), shade(c, 0.6));
        // Frame and cross-brace on the top.
        const a = this.pt(x + 0.16, y + 0.16, 12);
        const b = this.pt(x + 0.84, y + 0.16, 12);
        const cc = this.pt(x + 0.84, y + 0.84, 12);
        const d = this.pt(x + 0.16, y + 0.84, 12);
        g.lineStyle(Math.max(1, 1.2 * u), shade(c, 0.6), 1);
        g.strokePoints([a, b, cc, d] as Phaser.Math.Vector2[], true);
        g.lineBetween(a.x, a.y, cc.x, cc.y);
        bands([6], shade(c, 0.5), 0.8);
      }
      return;
    }

    if (kind === Kind.Building) {
      if (theme.building === 'tree') {
        // Grass underfoot, a trunk and a round canopy; neighbours merge into a copse.
        const cx = 0.5 + 0.16 * (hash(x, y, 1) - 0.5);
        const cy = 0.5 + 0.16 * (hash(x, y, 2) - 0.5);
        this.box(g, x + cx - 0.08, y + cy - 0.08, x + cx + 0.08, y + cy + 0.08, 0, 14, 0x6b4a2b, 0x5a3d22, 0x4a321c);
        const green = shade(0x2f7a36, 0.9 + 0.25 * h);
        blob(cx, cy, 20, 15, shade(green, 0.78));
        blob(cx - 0.12, cy - 0.06, 27, 12, green);
        blob(cx + 0.14, cy + 0.02, 25, 10, shade(green, 1.12));
        blob(cx - 0.02, cy - 0.1, 33, 8, shade(green, 1.25));
        return;
      }
      if (theme.building === 'ruin') {
        const hh = 14 + 16 * h;
        const c = shade(0xbdb5a2, 0.9 + 0.2 * hash(x, y, 3));
        this.box(g, x, y, x + 1, y + 1, 0, hh, c, shade(c, 0.72), shade(c, 0.58));
        bands([hh * 0.35, hh * 0.7], shade(c, 0.55), 0.5);
        return;
      }
      if (theme.building === 'townhouse') {
        const wallC = HOUSE_COLORS[comp % HOUSE_COLORS.length];
        const roofC = ROOF_COLORS[comp % ROOF_COLORS.length];
        this.box(g, x, y, x + 1, y + 1, 0, 30, roofC, wallC, shade(wallC, 0.8));
        rim(30, shade(roofC, 1.3));
        // Windows on the outer faces: two floors.
        if (!same(0, 1)) for (const z of [8, 19]) for (const fx of [0.2, 0.6]) this.faceS(g, x + fx, x + fx + 0.2, y + 1, z, z + 6, hash(x, y, z + fx * 10) < 0.3 ? 0xffe08a : 0x4a5a70);
        if (!same(1, 0)) for (const z of [8, 19]) for (const fy of [0.2, 0.6]) this.faceE(g, x + 1, y + fy, y + fy + 0.2, z, z + 6, hash(x, y, z + fy * 20) < 0.3 ? 0xffe08a : 0x3d4b5e);
        if (h > 0.8) this.box(g, x + 0.3, y + 0.3, x + 0.55, y + 0.55, 30, 36, 0x7a7068, 0x5f5750, 0x4f4842); // chimney
        return;
      }
      // Office block: flat roof, a band of windows, the odd roof unit.
      this.box(g, x, y, x + 1, y + 1, 0, 30, 0x767d8a, 0x9aa1ad, 0x7d8490);
      rim(30, 0xb9c0cc);
      if (!same(0, 1)) this.faceS(g, x + 0.08, x + 0.92, y + 1, 12, 22, 0x3d566f);
      if (!same(1, 0)) this.faceE(g, x + 1, y + 0.08, y + 0.92, 12, 22, 0x324960);
      if (h > 0.7) this.box(g, x + 0.3, y + 0.3, x + 0.7, y + 0.7, 30, 35, 0xaab0ba, 0x7f8691, 0x6b727c);
      return;
    }

    if (kind === Kind.Line) {
      if (theme.line === 'container') {
        const c = CONTAINER_COLORS[comp % CONTAINER_COLORS.length];
        this.box(g, x, y, x + 1, y + 1, 0, 17, shade(c, 1.12), c, shade(c, 0.78));
        ribs(1, 16, shade(c, 0.6), 5);
        rim(17, shade(c, 1.35), 0.8);
      } else if (theme.line === 'hedge') {
        const c = shade(0x3d7a33, 0.92 + 0.2 * h);
        this.box(g, x + 0.06, y + 0.06, x + 0.94, y + 0.94, 0, 13, shade(c, 1.15), c, shade(c, 0.8));
        for (let k = 0; k < 4; k++) blob(0.15 + 0.7 * hash(x, y, k + 1), 0.15 + 0.7 * hash(x, y, k + 5), 13, 2.2, shade(c, 1.35));
      } else if (theme.line === 'ruin') {
        const hh = 8 + 14 * h;
        const c = shade(0xbdb5a2, 0.9 + 0.2 * hash(x, y, 3));
        this.box(g, x + 0.05, y + 0.05, x + 0.95, y + 0.95, 0, hh, c, shade(c, 0.72), shade(c, 0.58));
        bands([hh * 0.5], shade(c, 0.55), 0.5);
      } else {
        const c = 0x9a968c;
        this.box(g, x + 0.08, y + 0.08, x + 0.92, y + 0.92, 0, 13, shade(c, 1.15), shade(c, 0.8), shade(c, 0.65));
        bands([4.5, 9], shade(c, 0.55), 0.6);
      }
      return;
    }

    // Structure walls.
    if (theme.wall === 'metal') {
      this.box(g, x, y, x + 1, y + 1, 0, 22, 0x8e98a6, 0x6f7a89, 0x5a6472);
      ribs(1, 21, 0x4a5360, 5);
      rim(22, 0xc2cad6, 0.8);
    } else if (theme.wall === 'barn') {
      this.box(g, x, y, x + 1, y + 1, 0, 21, 0x8c3b2e, 0xa8443a, 0x86362e);
      ribs(1, 18, 0x6d2a23, 4);
      bands([18.5], 0xf2ead8, 0.95);
      rim(21, 0xc86a5c, 0.7);
    } else if (theme.wall === 'ruin') {
      const hh = 9 + 15 * h;
      const c = shade(0xbdb5a2, 0.88 + 0.22 * hash(x, y, 3));
      this.box(g, x + 0.04, y + 0.04, x + 0.96, y + 0.96, 0, hh, c, shade(c, 0.72), shade(c, 0.58));
      bands([hh * 0.4, hh * 0.75], shade(c, 0.55), 0.5);
      // A broken course of stone on top of some pieces, so the wall line is ragged.
      if (hash(x, y, 5) > 0.45) {
        const ox = 0.1 + 0.3 * hash(x, y, 6);
        const oy = 0.1 + 0.3 * hash(x, y, 7);
        this.box(g, x + ox, y + oy, x + ox + 0.45, y + oy + 0.45, hh, hh + 4 + 5 * hash(x, y, 8), shade(c, 1.06), shade(c, 0.7), shade(c, 0.56));
      }
    } else {
      const c = 0xa8563f;
      this.box(g, x, y, x + 1, y + 1, 0, 20, shade(c, 1.2), c, shade(c, 0.78));
      bands([5, 10, 15], shade(c, 0.62), 0.7);
      rim(20, 0xe0c7b0, 0.8);
    }
  }

  // ---------- Robots ----------

  /** A circle of points at a height, for discs and cylinders. */
  private ring(cx: number, cy: number, rad: number, z: number, n = 16): P[] {
    const pts: P[] = [];
    for (let k = 0; k < n; k++) {
      const a = (k / n) * Math.PI * 2;
      pts.push(this.pt(cx + Math.cos(a) * rad, cy + Math.sin(a) * rad, z));
    }
    return pts;
  }

  /** An upright cylinder: stacked discs, darker toward the bottom, with a lighter top. */
  private cyl(g: G, cx: number, cy: number, rad: number, z0: number, z1: number, top: number, side: number): void {
    const steps = 4;
    for (let k = 0; k <= steps; k++) this.quad(g, this.ring(cx, cy, rad, z0 + ((z1 - z0) * k) / steps), shade(side, 0.75 + (0.25 * k) / steps));
    this.quad(g, this.ring(cx, cy, rad, z1), top);
  }

  /**
   * A battle robot: tracked chassis with team-coloured fenders, a round head with a glowing visor
   * that shows what it knows (pale: unaware, amber: reacting, red: aware), an antenna, a ring of
   * team light on the ground, and a gun shaped by its weapon.
   */
  private drawRobot(g: G, i: number, p: Pose, tick: number, time: number): void {
    const r = this.replay!;
    const u = this.u;
    const K = ROBOT_SCALE;
    const iso = this.mode === 'iso';
    const dead = p.hp <= 0;
    const team = ROBOT_COLORS[i];
    const body = dead ? 0x34373c : team;
    const dark = dead ? 0x1c1e21 : 0x1b222d;
    const plate = dead ? 0x26282c : 0x2c3542;
    const steel = dead ? 0x2e3034 : 0x9aa6b8;
    const kind = gunKind(r.guns[i]);
    const h = Phaser.Math.DegToRad(p.heading);
    const cos = Math.cos(h);
    const sin = Math.sin(h);
    const frames = r.out.frames;
    const c = this.pt(p.x, p.y);
    const at = (f: number, s: number, z: number) => this.pt(p.x + (cos * f - sin * s) * K, p.y + (sin * f + cos * s) * K, z);
    const ob = (f0: number, f1: number, s0: number, s1: number, z0: number, z1: number, top: number, side: number) =>
      this.obox(g, p.x, p.y, h, f0 * K, f1 * K, Math.min(s0, s1) * K, Math.max(s0, s1) * K, z0, z1, top, side);

    // Dust kicked up behind a moving robot.
    if (!dead) {
      for (const back of [4, 8, 12, 16]) {
        const q = frames[tick - back]?.robots[i];
        if (!q) continue;
        const qx = q.x / TILE;
        const qy = q.y / TILE;
        if (Math.hypot(qx - p.x, qy - p.y) < 0.15) continue;
        const d = this.pt(qx, qy, 2);
        g.fillStyle(0xe6dfd0, 0.2 * (1 - back / 20));
        g.fillCircle(d.x, d.y, (3 + back * 0.4) * u);
      }
    }

    // Shadow, and a ring of team light on the ground.
    const rw = 48 * u;
    const rh = (iso ? 24 : 44) * u;
    g.fillStyle(0x000000, 0.34);
    g.fillEllipse(c.x + 2 * u, c.y + 1.5 * u, rw * 0.9, rh * 0.9);
    if (!dead) {
      const pulse = 0.5 + 0.5 * Math.sin(time * 4 + i * 2);
      g.fillStyle(team, 0.12 + 0.06 * pulse);
      g.fillEllipse(c.x, c.y, rw, rh);
      g.lineStyle(1.6 * u, team, 0.55 + 0.3 * pulse);
      g.strokeEllipse(c.x, c.y, rw, rh);
    }

    // Recoil and muzzle flash timing.
    let recoil = 0;
    let flash = -1;
    for (const s of r.shots) {
      if (s.robot !== i) continue;
      const age = this.t - s.tick;
      if (age >= 0 && age < 6) recoil = Math.max(recoil, (1 - age / 6) * 0.13);
      if (age >= 0 && age < 2.4) flash = age;
    }

    // Tracks (far one first), with treads that roll as it drives, under team-coloured fenders.
    const trackY = (s: number) => at(0, s * 0.31, 0).y;
    const near = trackY(1) >= trackY(-1) ? 1 : -1;
    const roll = (((p.x * cos + p.y * sin) * 5) % 1 + 1) % 1;
    for (const s of [-near, near]) {
      ob(-0.47, 0.47, s * 0.24, s * 0.385, 0, 7, plate, dark);
      for (let k = 0; k < 6; k++) {
        const f = -0.45 + ((k + roll) / 6) * 0.9;
        this.line(g, at(f, s * 0.25, 7.2), at(f, s * 0.375, 7.2), 0.9, dead ? 0x3a3d42 : 0x5d6a7d, 0.95);
      }
      ob(-0.4, 0.4, s * 0.235, s * 0.4, 7.4, 8.8, shade(body, 0.8), shade(body, 0.55));
    }

    // Chassis: engine block at the back, hull, sloped nose, and a bright stripe down the spine.
    ob(-0.47, -0.34, -0.2, 0.2, 3, 10, plate, dark);
    if (!dead) {
      for (const s of [-0.1, 0.1]) {
        const e = at(-0.475, s, 7);
        g.fillStyle(0xffa64a, 0.9);
        g.fillCircle(e.x, e.y, 1.7 * u);
      }
    }
    ob(-0.36, 0.34, -0.24, 0.24, 3, 11.5, shade(body, 0.96), shade(body, 0.66));
    ob(0.34, 0.48, -0.2, 0.2, 3, 8.5, shade(body, 1.2), shade(body, 0.76));
    ob(-0.34, 0.34, -0.035, 0.035, 11.5, 12.1, shade(body, 1.7), shade(body, 1.3));
    // Armor shows as steel plates bolted to the sides.
    if (r.stats[i].armor > 0 && !dead) for (const s of [-near, near]) ob(-0.28, 0.28, s * 0.24, s * 0.31, 8.8, 13, steel, shade(steel, 0.68));

    // Head and gun. The head bobs a little while it lives.
    const bob = dead ? 0 : 0.7 * Math.sin(time * 3 + i);
    const z0 = 11.5 + bob;
    const zTop = z0 + 6.5;
    const hx = p.x - cos * 0.02 * K;
    const hy = p.y - sin * 0.02 * K;
    const zg = z0 + 1.6;
    const muzzleF = MUZZLE[kind];
    const gunArt = () => {
      if (dead) return;
      if (kind === 'scatter') {
        // Two short, wide barrels.
        for (const s of [-1, 1]) ob(0.1 - recoil, muzzleF - recoil, s * 0.02, s * 0.1, zg - 0.4, zg + 3.4, shade(steel, 1.15), shade(steel, 0.6));
        ob(0.1, 0.24, -0.12, 0.12, zg - 0.8, zg + 3.8, plate, dark);
      } else if (kind === 'pulse') {
        // A slim barrel with glowing coils that redden as the gun heats.
        const heat = frames[tick].robots[i].heat / 100;
        const glow = Phaser.Display.Color.Interpolate.ColorWithColor(Phaser.Display.Color.ValueToColor(0x9ff3ff), Phaser.Display.Color.ValueToColor(0xff5a2a), 100, Math.round(Math.min(1, heat) * 100));
        const coil = Phaser.Display.Color.GetColor(glow.r, glow.g, glow.b);
        ob(0.1 - recoil * 0.4, muzzleF - recoil * 0.4, -0.028, 0.028, zg + 0.2, zg + 2.8, shade(steel, 1.1), shade(steel, 0.6));
        for (const f of [0.3, 0.44, 0.58]) ob(f, f + 0.05, -0.06, 0.06, zg - 0.5, zg + 3.5, coil, shade(coil, 0.7));
      } else {
        // One long barrel with a muzzle brake.
        ob(0.1 - recoil, muzzleF - 0.1 - recoil, -0.04, 0.04, zg, zg + 3, shade(steel, 1.15), shade(steel, 0.6));
        ob(muzzleF - 0.14 - recoil, muzzleF - recoil, -0.068, 0.068, zg - 0.7, zg + 3.7, plate, dark);
      }
    };
    const head = () => {
      if (dead) {
        // The head is blown off and lies beside the wreck.
        this.cyl(g, p.x + 0.28, p.y - 0.12, 0.15 * K, 0, 4.5, shade(body, 1.2), body);
        this.cyl(g, hx, hy, 0.19 * K, 11.5, 12.6, dark, dark);
        return;
      }
      this.cyl(g, hx, hy, 0.2 * K, z0, z0 + 1.3, plate, dark); // collar
      this.cyl(g, hx, hy, 0.17 * K, z0 + 1.3, zTop, shade(body, 1.22), shade(body, 0.86));
      this.quad(g, this.ring(hx - 0.02, hy - 0.02, 0.085 * K, zTop + 0.2, 12), shade(body, 1.6), 0.9);
      // Visor: a glowing arc across the front of the head.
      const eye = p.perception === 'aware' ? 0xff4d4d : p.perception === 'reacting' ? 0xffd24a : 0xd8fbff;
      const arc: P[] = [];
      for (let dgr = -55; dgr <= 55; dgr += 11) {
        const a = h + Phaser.Math.DegToRad(dgr);
        arc.push(this.pt(hx + Math.cos(a) * 0.15 * K, hy + Math.sin(a) * 0.15 * K, zTop + 0.4));
      }
      g.lineStyle(5 * u, eye, 0.35);
      g.strokePoints(arc as Phaser.Math.Vector2[], false);
      g.lineStyle(2.4 * u, eye, 1);
      g.strokePoints(arc as Phaser.Math.Vector2[], false);
      // Antenna with a blinking tip.
      const a0 = at(-0.13, 0.09, zTop);
      const a1 = at(-0.13, 0.09, zTop + 11);
      g.lineStyle(Math.max(1, u), steel, 1);
      g.lineBetween(a0.x, a0.y, a1.x, a1.y);
      g.fillStyle(team, 0.55 + 0.45 * Math.sin(time * 6 + i * 3));
      g.fillCircle(a1.x, a1.y, 2 * u);
    };
    // The gun is behind the head when it points away from the camera.
    const muzzle = at(muzzleF, 0, zg + 1.5);
    const mount = at(0, 0, zg + 1.5);
    if (muzzle.y < mount.y) {
      gunArt();
      head();
    } else {
      head();
      gunArt();
    }

    // Muzzle flash, shaped by the gun.
    if (flash >= 0 && !dead) {
      const k = 1 - flash / 2.4;
      const size = kind === 'scatter' ? 1.5 : kind === 'pulse' ? 0.7 : 1;
      g.fillStyle(kind === 'pulse' ? 0x9ff3ff : 0xffe9a0, 0.9 * k);
      g.fillCircle(muzzle.x, muzzle.y, (4 + 7 * k) * u * size);
      g.fillStyle(0xffffff, k);
      g.fillCircle(muzzle.x, muzzle.y, (2 + 3 * k) * u * size);
      if (kind !== 'pulse') {
        // A spike of flame along the barrel line.
        const tip = at(muzzleF + 0.22 * k * size, 0, zg + 1.5);
        g.lineStyle(3 * u * size * k, 0xfff3b0, k);
        g.lineBetween(muzzle.x, muzzle.y, tip.x, tip.y);
      }
    }

    // Hit flash.
    for (let k = 0; k < 4; k++) {
      if (r.hitTicks[i].has(tick - k)) {
        const m = this.pt(p.x, p.y, 10);
        g.lineStyle(2.5 * u, 0xffffff, 0.9 * (1 - k / 4));
        g.strokeCircle(m.x, m.y, (13 + k * 3) * u);
        g.fillStyle(0xffd24a, 0.5 * (1 - k / 4));
        g.fillCircle(m.x, m.y, (7 + k) * u);
        break;
      }
    }

    // Shield: a glowing arc wall across the front.
    if (!dead && frames[tick].robots[i].shield) {
      const blocked = [0, 1, 2].some((k) => r.blockTicks[i].has(tick - k));
      const lo: P[] = [];
      const hi: P[] = [];
      for (let dgr = -45; dgr <= 45; dgr += 15) {
        const a = h + Phaser.Math.DegToRad(dgr);
        lo.push(this.pt(p.x + Math.cos(a) * 0.78, p.y + Math.sin(a) * 0.78, 1));
        hi.push(this.pt(p.x + Math.cos(a) * 0.78, p.y + Math.sin(a) * 0.78, 26));
      }
      this.quad(g, [...lo, ...[...hi].reverse()], 0x7fd4ff, blocked ? 0.55 : 0.25 + 0.06 * Math.sin(time * 8));
      g.lineStyle((blocked ? 3 : 1.6) * u, 0xd6f3ff, blocked ? 1 : 0.85);
      g.strokePoints(hi as Phaser.Math.Vector2[], false);
    }

    // Smoke: from a wreck, a badly hurt robot, or an overheated gun.
    const heat = frames[tick].robots[i].heat;
    const hurt = !dead && p.hp / r.stats[i].hull < 0.35;
    if (dead || hurt || heat >= 100) {
      const n = dead ? 5 : 3;
      for (let k = 0; k < n; k++) {
        const ph = (time * (dead ? 0.45 : 0.7) + k / n) % 1;
        const m = this.pt(p.x + 0.12 * Math.sin(k * 2.1 + ph * 3), p.y - 0.05, 16 + ph * (dead ? 46 : 30));
        g.fillStyle(heat >= 100 && !dead && !hurt ? 0xe8eef5 : dead ? 0x2b2b2b : 0x555555, (1 - ph) * (dead ? 0.55 : 0.4));
        g.fillCircle(m.x, m.y, (3 + ph * (dead ? 9 : 6)) * u);
      }
      // Sparks crackle on a badly hurt robot.
      if (hurt && Math.sin(time * 23 + i) > 0.6) {
        const m = this.pt(p.x + 0.2 * Math.sin(time * 31), p.y + 0.2 * Math.cos(time * 17), 12);
        g.fillStyle(0xfff3b0, 1);
        g.fillCircle(m.x, m.y, 1.8 * u);
      }
    }
  }

  // ---------- Effects ----------

  private drawShot(g: G, s: Shot, age: number): void {
    const r = this.replay!;
    const u = this.u;
    const gun = r.guns[s.robot];
    const from = r.out.frames[s.tick].robots[s.robot];
    const h = Phaser.Math.DegToRad(from.heading);
    const reach = MUZZLE[gunKind(gun)] * ROBOT_SCALE;
    const fx = from.x / TILE + Math.cos(h) * reach;
    const fy = from.y / TILE + Math.sin(h) * reach;
    const tx = s.to.x / TILE;
    const ty = s.to.y / TILE;
    const team = ROBOT_COLORS[s.robot];
    const travel = 2; // ticks for a bolt to cross
    const n = Math.max(1, gun.pellets);
    for (let k = 0; k < n; k++) {
      const hit = n === 1 ? s.hit : k < s.landed;
      // Misses fly wide and past the target.
      const spread = n === 1 ? (hit ? 0 : 0.35) : hit ? (k - (s.landed - 1) / 2) * 0.1 : (k % 2 ? 1 : -1) * (0.45 + 0.2 * k);
      const dx = tx - fx;
      const dy = ty - fy;
      const len = Math.hypot(dx, dy) || 1;
      const ex = tx - (dy / len) * spread + (hit ? 0 : (dx / len) * 0.8);
      const ey = ty + (dx / len) * spread + (hit ? 0 : (dy / len) * 0.8);
      const at = (f: number) => this.pt(fx + (ex - fx) * f, fy + (ey - fy) * f, 15 - 5 * f);
      if (age < travel) {
        const f1 = age / travel;
        const f0 = Math.max(0, f1 - (gun.pellets > 1 ? 0.12 : gun.heatPerShot > 0 ? 0.22 : 0.3));
        const a = at(f0);
        const b = at(f1);
        const thick = gun.pellets > 1 ? 2 : gun.heatPerShot > 0 ? 2.2 : 3.6;
        g.lineStyle(thick * 2.4 * u, team, 0.35);
        g.lineBetween(a.x, a.y, b.x, b.y);
        g.lineStyle(thick * u, 0xffffff, 1);
        g.lineBetween(a.x, a.y, b.x, b.y);
      } else if (hit) {
        // Impact sparks.
        const k2 = (age - travel) / (6 - travel);
        const c = at(1);
        g.fillStyle(0xfff3b0, 1 - k2);
        g.fillCircle(c.x, c.y, (3 + 7 * k2) * u);
        for (let q = 0; q < 5; q++) {
          const ang = q * 1.26 + s.tick + k;
          g.lineStyle(1.4 * u, 0xffd24a, 1 - k2);
          g.lineBetween(c.x + Math.cos(ang) * 4 * u * k2, c.y + Math.sin(ang) * 3 * u * k2, c.x + Math.cos(ang) * (6 + 10 * k2) * u, c.y + Math.sin(ang) * (4 + 7 * k2) * u);
        }
      }
    }
  }

  private drawExplosion(g: G, p: Pose, age: number, seed: number): void {
    if (age < 0 || age > 26) return;
    const u = this.u;
    const k = age / 26;
    const c = this.pt(p.x, p.y, 10);
    const ground = this.pt(p.x, p.y);
    // Shock ring on the ground.
    g.lineStyle(3 * u * (1 - k), 0xffe2a0, 1 - k);
    g.strokeEllipse(ground.x, ground.y, (20 + 90 * k) * u, (this.mode === 'iso' ? 10 + 45 * k : 20 + 90 * k) * u);
    // Fireball.
    if (age < 14) {
      const f = age / 14;
      g.fillStyle(0xff6a1a, 0.9 * (1 - f));
      g.fillCircle(c.x, c.y - 6 * u * f, (10 + 22 * f) * u);
      g.fillStyle(0xffd84a, 0.95 * (1 - f));
      g.fillCircle(c.x, c.y - 8 * u * f, (6 + 13 * f) * u);
      if (age < 4) {
        g.fillStyle(0xffffff, 1 - age / 4);
        g.fillCircle(c.x, c.y, (8 + 10 * f) * u);
      }
    }
    // Debris.
    for (let q = 0; q < 9; q++) {
      const ang = q * 0.7 + seed * 2.3;
      const dist = (0.35 + 0.8 * hash(q, seed)) * k;
      const z = 10 + (40 + 30 * hash(q, seed, 2)) * k * (1 - k) * 2.2;
      const d = this.pt(p.x + Math.cos(ang) * dist, p.y + Math.sin(ang) * dist, z);
      g.fillStyle(q % 3 === 0 ? 0xffb347 : 0x2f2f2f, 1 - k * 0.7);
      g.fillRect(d.x - 1.5 * u, d.y - 1.5 * u, 3 * u, 3 * u);
    }
  }

  private drawHud(g: G, poses: Pose[], heat: number[], visible: (i: number) => boolean, tick: number): void {
    const r = this.replay!;
    const u = this.u;
    for (let i = 0; i < 2; i++) {
      const badge = this.badges[i];
      const alert = this.alerts[i];
      if (!visible(i)) {
        badge.setVisible(false);
        alert.setVisible(false);
        continue;
      }
      const p = poses[i];
      const dead = p.hp <= 0;
      const top = this.pt(p.x, p.y, 44);
      const w = 34 * u;
      const hgt = 6 * u;
      const x0 = top.x - w / 2 + 6 * u;
      // Bar.
      g.fillStyle(0x0b0e13, 0.85);
      g.fillRoundedRect(x0 - 1.5 * u, top.y - 1.5 * u, w + 3 * u, hgt + 3 * u, 3 * u);
      const frac = Math.max(0, p.hp) / r.stats[i].hull;
      if (frac > 0) {
        g.fillStyle(frac > 0.5 ? 0x3ecf8e : frac > 0.25 ? 0xffd24a : 0xff5d5d, 1);
        g.fillRoundedRect(x0, top.y, Math.max(2 * u, w * frac), hgt, 2 * u);
      }
      if (heat[i] > 0 && !dead) {
        g.fillStyle(0x0b0e13, 0.85);
        g.fillRect(x0 - u, top.y + hgt + 2 * u, w + 2 * u, 3.5 * u);
        g.fillStyle(heat[i] >= 100 ? 0xff3b3b : 0xff9a3d, 1);
        g.fillRect(x0, top.y + hgt + 2.6 * u, (w * Math.min(100, heat[i])) / 100, 2.3 * u);
      }
      // Team badge with the robot's letter.
      const bx = x0 - 8 * u;
      const by = top.y + hgt / 2;
      g.fillStyle(0x0b0e13, 0.9);
      g.fillCircle(bx, by, 8.5 * u);
      g.fillStyle(dead ? 0x555b66 : ROBOT_COLORS[i], 1);
      g.fillCircle(bx, by, 7 * u);
      badge.setPosition(bx, by).setFontSize(10 * u).setColor('#0b0e13').setVisible(true);
      // Perception: "?" while reacting, "!" once aware.
      if (!dead && p.perception !== 'unaware') {
        const aware = p.perception === 'aware';
        // A little pop when the state begins.
        let since = 0;
        while (since < 6 && tick - since - 1 >= 0 && r.out.frames[tick - since - 1].robots[i].perception === p.perception) since++;
        alert
          .setText(aware ? '!' : '?')
          .setColor(aware ? '#ff5d5d' : '#ffd24a')
          .setFontSize((17 + (since < 6 ? (6 - since) * 1.2 : 0)) * u)
          .setPosition(top.x + 6 * u, top.y - 13 * u)
          .setVisible(true);
      } else alert.setVisible(false);
    }
  }

  /** Visible area of a robot, in tiles: rays across its field of view, stopped by walls. Display only. */
  private cone(map: GameMap, x: number, y: number, heading: number, s: Stats): P[] {
    const pts: P[] = [{ x, y }];
    const half = s.fov / 2;
    const steps = Math.max(8, Math.ceil(s.fov / 2));
    const range = s.sensorRange / TILE;
    const step = 1 / 25;
    for (let k = 0; k <= steps; k++) {
      const a = Phaser.Math.DegToRad(heading - half + (s.fov * k) / steps);
      const dx = Math.cos(a);
      const dy = Math.sin(a);
      let d = 0;
      while (d < range) {
        const nd = Math.min(d + step, range);
        const tx = Math.floor(x + dx * nd);
        const ty = Math.floor(y + dy * nd);
        if (tx < 0 || ty < 0 || tx >= map.width || ty >= map.height || map.tiles[ty * map.width + tx] === 1) break;
        d = nd;
      }
      pts.push({ x: x + dx * d, y: y + dy * d });
    }
    return pts;
  }
}
