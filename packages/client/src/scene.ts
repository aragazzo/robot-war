// The match viewer: one Phaser scene that plays back a MatchOutput (spec 12.10).
// Two views of the same flat simulation grid (spec 9: isometric is a rendering choice only):
//   - 'iso': isometric, walls as blocks, robots as small tanks, depth-sorted.
//   - 'top': the plain 2D top-down view, clearer on small screens.
// Everything is drawn with Graphics, so there are no assets to load. All art lives in the draw
// functions here, so a bought tile and robot pack can replace them without touching the rest.
import Phaser from 'phaser';
import { TICKS_PER_SECOND, TILE, ROBOT_RADIUS, hazardRing, type GameMap, type Gun, type MatchOutput, type Stats } from '@rbm/sim';

export const TILE_PX = 32;
const PX = TILE_PX / TILE; // screen pixels per sim unit (top view)

// Isometric geometry, in screen pixels.
const ISO_W = 40; // diamond width of one tile
const ISO_H = 20; // diamond height of one tile
const WALL_H = 30; // tallest block (buildings); the projection leaves room for it
const ISO_TOP = 34; // room above the map for robots, HP bars and labels
export type ViewMode = 'iso' | 'top';

/** Canvas size for a map in a view mode. */
export function viewSize(map: GameMap, mode: ViewMode): { width: number; height: number } {
  if (mode === 'top') return { width: map.width * TILE_PX, height: map.height * TILE_PX };
  return { width: ((map.width + map.height) * ISO_W) / 2 + 8, height: ((map.width + map.height) * ISO_H) / 2 + WALL_H + ISO_TOP + 6 };
}

// Iso palette.
const ISO = {
  floor: 0x232a37,
  floorLine: 0x2d3545,
  floorFog: 0x0b0d12,
  water: 0x1d4f7a,
  waterLine: 0x2c6596,
  burn: 0xff5a2a,
};

/**
 * What a blocked tile looks like. The simulation only knows walls and water; the art reads the
 * shape: tiles in a solid 2 x 2 (or bigger) block are buildings, single tiles are crates, other
 * walls are walls and fences, and the edge of the map is a low boundary wall.
 */
export enum Kind {
  Floor,
  Border,
  Building,
  Wall,
  Crate,
  Water,
}

// Per kind: height in pixels, inset (share of a tile on each side), and top / left / right shades.
const BLOCK: Record<number, { h: number; inset: number; top: number; left: number; right: number; line: number }> = {
  [Kind.Border]: { h: 12, inset: 0, top: 0x3c4456, left: 0x2d3443, right: 0x252b37, line: 0x4a5366 },
  [Kind.Building]: { h: 30, inset: 0, top: 0x6f6a7e, left: 0x4f4a5e, right: 0x403c4d, line: 0x857f96 },
  [Kind.Wall]: { h: 16, inset: 0.06, top: 0x6b7890, left: 0x4a5468, right: 0x3a4255, line: 0x7d8aa3 },
  [Kind.Crate]: { h: 11, inset: 0.18, top: 0xa8814f, left: 0x7d5f3a, right: 0x654b2e, line: 0xc09a63 },
};

export function tileKinds(map: GameMap): Uint8Array {
  const { width: w, height: h, tiles } = map;
  const border = (x: number, y: number) => x === 0 || y === 0 || x === w - 1 || y === h - 1;
  const wall = (x: number, y: number) => x >= 0 && y >= 0 && x < w && y < h && tiles[y * w + x] === 1 && !border(x, y);
  const kinds = new Uint8Array(w * h);
  for (let y = 0; y < h; y++)
    for (let x = 0; x < w; x++) {
      const t = tiles[y * w + x];
      if (t === 2) kinds[y * w + x] = Kind.Water;
      else if (t !== 1) kinds[y * w + x] = Kind.Floor;
      else if (border(x, y)) kinds[y * w + x] = Kind.Border;
      else {
        const inBlock = [[0, 0], [-1, 0], [0, -1], [-1, -1]].some(([dx, dy]) => wall(x + dx, y + dy) && wall(x + dx + 1, y + dy) && wall(x + dx, y + dy + 1) && wall(x + dx + 1, y + dy + 1));
        const alone = !wall(x - 1, y) && !wall(x + 1, y) && !wall(x, y - 1) && !wall(x, y + 1);
        kinds[y * w + x] = inBlock ? Kind.Building : alone ? Kind.Crate : Kind.Wall;
      }
    }
  return kinds;
}

export const ROBOT_COLORS = [0x3fd0e0, 0xff8a3d] as const;
const CONE_COLORS = { unaware: 0x8a93a6, reacting: 0xffd24a, aware: 0xff4d4d } as const;
const FLOOR = 0x1c222d;
const FOG = 0x07080b;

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
  firstKnown: [Int32Array, Int32Array]; // tick each tile became known to each robot
  kinds: Uint8Array; // what each tile looks like
}

export type FogMode = 'off' | 0 | 1;

export interface ViewerHooks {
  onTick(tick: number): void;
  onPlaying(playing: boolean): void;
}

/** Precompute what the scene needs from a match. */
export function buildReplay(
  map: GameMap,
  out: MatchOutput,
  stats: [Stats, Stats],
  guns: [Gun, Gun],
  names: [string, string],
): Replay {
  const shots: Shot[] = [];
  const hitTicks: [Set<number>, Set<number>] = [new Set(), new Set()];
  const blockTicks: [Set<number>, Set<number>] = [new Set(), new Set()];
  for (const e of out.events) {
    if (e.type === 'shot') {
      const d = e.data as { hit: boolean; pellets?: number; target: { x: number; y: number } };
      shots.push({ tick: e.tick, robot: e.robot, hit: d.hit, landed: d.pellets ?? (d.hit ? 1 : 0), to: d.target });
    } else if (e.type === 'damage') {
      hitTicks[e.robot].add(e.tick);
    } else if (e.type === 'blocked') {
      blockTicks[e.robot].add(e.tick);
    }
  }
  const n = map.width * map.height;
  const firstKnown: [Int32Array, Int32Array] = [new Int32Array(n).fill(2 ** 30), new Int32Array(n).fill(2 ** 30)];
  for (const f of out.frames) {
    for (let r = 0; r < 2; r++) for (const idx of f.robots[r].revealed) firstKnown[r][idx] = Math.min(firstKnown[r][idx], f.tick);
  }
  return { map, out, stats, guns, names, shots, hitTicks, blockTicks, firstKnown, kinds: tileKinds(map) };
}

export class MatchScene extends Phaser.Scene {
  private replay: Replay | null = null;
  private hooks: ViewerHooks | null = null;
  private g!: Phaser.GameObjects.Graphics;
  private labels: Phaser.GameObjects.Text[] = [];

  private t = 0; // playback position in ticks (fractional, for smooth motion)
  private playing = false;
  private speed = 1;
  private fog: FogMode = 'off';
  private mode: ViewMode = 'iso';
  private lastReported = -1;
  private dirty = true;

  constructor() {
    super('match');
  }

  create(): void {
    this.g = this.add.graphics();
    this.labels = [0, 1].map((i) =>
      this.add
        .text(0, 0, i === 0 ? 'A' : 'B', { fontFamily: 'system-ui, sans-serif', fontSize: '13px', fontStyle: 'bold', color: '#ffffff' })
        .setOrigin(0.5)
        .setStroke('#000000', 3)
        .setVisible(false),
    );
    this.game.events.emit('scene-ready', this);
  }

  attach(hooks: ViewerHooks): void {
    this.hooks = hooks;
  }

  loadReplay(replay: Replay): void {
    this.replay = replay;
    this.t = 0;
    this.lastReported = -1;
    this.dirty = true;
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
    this.dirty = true;
  }

  setFog(mode: FogMode): void {
    this.fog = mode;
    this.dirty = true;
  }

  setMode(mode: ViewMode, map: GameMap): void {
    this.mode = mode;
    const { width, height } = viewSize(map, mode);
    this.scale.setGameSize(width, height);
    this.dirty = true;
  }

  update(_time: number, delta: number): void {
    if (!this.replay) return;
    if (this.playing) {
      this.t += (delta / 1000) * TICKS_PER_SECOND * this.speed;
      if (this.t >= this.lastTick) {
        this.t = this.lastTick;
        this.setPlaying(false);
      }
      this.dirty = true;
    }
    if (!this.dirty) return;
    this.dirty = false;
    const tick = Math.floor(this.t);
    if (tick !== this.lastReported) {
      this.lastReported = tick;
      this.hooks?.onTick(tick);
    }
    this.draw();
  }

  private draw(): void {
    const r = this.replay!;
    const { map, out } = r;
    const g = this.g;
    g.clear();

    const tick = Math.floor(this.t);
    const frac = this.t - tick;
    const f0 = out.frames[tick];
    const f1 = out.frames[Math.min(tick + 1, out.frames.length - 1)];
    const viewer = this.fog === 'off' ? -1 : this.fog;
    const viewerFrame = viewer < 0 ? null : f0.robots[viewer as 0 | 1];
    if (this.mode === 'iso') {
      this.drawIso(tick, frac, viewer, viewerFrame?.perception === 'aware');
      return;
    }
    const burning = hazardRing(tick, map);

    // Tiles.
    for (let y = 0; y < map.height; y++) {
      for (let x = 0; x < map.width; x++) {
        const idx = y * map.width + x;
        const known = viewer < 0 || r.firstKnown[viewer as 0 | 1][idx] <= tick;
        const kind = r.kinds[idx];
        const color = !known ? FOG : kind === Kind.Floor ? FLOOR : kind === Kind.Water ? ISO.water : BLOCK[kind].top;
        g.fillStyle(color, 1);
        g.fillRect(x * TILE_PX, y * TILE_PX, TILE_PX, TILE_PX);
        if (known && map.tiles[idx] === 0 && burning && Math.min(x, y, map.width - 1 - x, map.height - 1 - y) <= burning) {
          g.fillStyle(ISO.burn, 0.22);
          g.fillRect(x * TILE_PX, y * TILE_PX, TILE_PX, TILE_PX);
        }
        if (known && map.tiles[idx] === 0) {
          g.lineStyle(1, 0x262d3a, 1);
          g.strokeRect(x * TILE_PX + 0.5, y * TILE_PX + 0.5, TILE_PX - 1, TILE_PX - 1);
        }
      }
    }

    // Robot poses, interpolated between ticks.
    const poses = [0, 1].map((i) => {
      const a = f0.robots[i];
      const b = f1.robots[i];
      const dh = ((b.heading - a.heading + 540) % 360) - 180;
      return {
        x: (a.x + (b.x - a.x) * frac) * PX,
        y: (a.y + (b.y - a.y) * frac) * PX,
        heading: a.heading + dh * frac,
        hp: a.hp,
        perception: a.perception,
      };
    });
    const visible = (i: number) => viewer < 0 || viewer === i || viewerFrame!.perception === 'aware';

    // Vision cones, tinted by perception state, clipped by walls.
    for (let i = 0; i < 2; i++) {
      if (!visible(i) || poses[i].hp <= 0) continue;
      const p = poses[i];
      const color = CONE_COLORS[p.perception];
      const pts = this.cone(map, p.x / PX, p.y / PX, p.heading, r.stats[i]);
      g.fillStyle(color, p.perception === 'unaware' ? 0.14 : 0.24);
      g.fillPoints(pts, true);
      g.lineStyle(1, color, 0.5);
      g.strokePoints(pts, true);
    }

    // Shots: a line flash that fades over a few ticks.
    for (const s of r.shots) {
      const age = this.t - s.tick;
      if (age < 0 || age > 4) continue;
      if (!visible(s.robot)) continue;
      const from = out.frames[s.tick].robots[s.robot];
      const alpha = 1 - age / 4;
      const pellets = r.guns[s.robot].pellets;
      if (pellets <= 1) {
        g.lineStyle(s.hit ? 3 : 1.5, s.hit ? 0xffffff : ROBOT_COLORS[s.robot], alpha);
        g.lineBetween(from.x * PX, from.y * PX, s.to.x * PX, s.to.y * PX);
      } else {
        // A fan of pellets: the ones that landed in white, the misses spread wide in the robot's color.
        const fx = from.x * PX;
        const fy = from.y * PX;
        const dx = s.to.x * PX - fx;
        const dy = s.to.y * PX - fy;
        const len = Math.hypot(dx, dy) || 1;
        const base = Math.atan2(dy, dx);
        for (let k = 0; k < pellets; k++) {
          const hit = k < s.landed;
          const spread = hit ? (k - (s.landed - 1) / 2) * 0.03 : (k % 2 ? 1 : -1) * (0.12 + 0.05 * k);
          g.lineStyle(hit ? 2 : 1, hit ? 0xffffff : ROBOT_COLORS[s.robot], alpha);
          g.lineBetween(fx, fy, fx + Math.cos(base + spread) * len, fy + Math.sin(base + spread) * len);
        }
      }
    }

    // Robots.
    const rad = ROBOT_RADIUS * PX * 1.15;
    for (let i = 0; i < 2; i++) {
      const p = poses[i];
      const label = this.labels[i];
      if (!visible(i)) {
        label.setVisible(false);
        continue;
      }
      const dead = p.hp <= 0;
      const h = Phaser.Math.DegToRad(p.heading);
      const tip = { x: p.x + Math.cos(h) * rad * 1.3, y: p.y + Math.sin(h) * rad * 1.3 };
      const left = { x: p.x + Math.cos(h + 2.4) * rad, y: p.y + Math.sin(h + 2.4) * rad };
      const right = { x: p.x + Math.cos(h - 2.4) * rad, y: p.y + Math.sin(h - 2.4) * rad };
      g.fillStyle(dead ? 0x555b66 : ROBOT_COLORS[i], 1);
      g.fillTriangle(tip.x, tip.y, left.x, left.y, right.x, right.y);
      g.lineStyle(2, 0x000000, 0.8);
      g.strokeTriangle(tip.x, tip.y, left.x, left.y, right.x, right.y);

      // Flash when hit.
      for (let k = 0; k < 3; k++) {
        if (r.hitTicks[i].has(tick - k)) {
          g.lineStyle(3, 0xff4d4d, 1 - k / 3);
          g.strokeCircle(p.x, p.y, rad * 1.6);
          break;
        }
      }

      // Shield: an arc across the front, brighter when it blocks a shot.
      if (!dead && f0.robots[i].shield) {
        const blocked = [0, 1, 2].some((k) => r.blockTicks[i].has(tick - k));
        g.lineStyle(blocked ? 5 : 3, 0x7fd4ff, blocked ? 1 : 0.8);
        g.beginPath();
        g.arc(p.x, p.y, rad * 1.9, h - Math.PI / 4, h + Math.PI / 4);
        g.strokePath();
      }

      // HP bar.
      const maxHp = r.stats[i].hull;
      const w = TILE_PX * 0.9;
      const bx = p.x - w / 2;
      const by = p.y - rad * 2.1;
      g.fillStyle(0x000000, 0.7);
      g.fillRect(bx - 1, by - 1, w + 2, 6);
      const frac = Math.max(0, p.hp) / maxHp;
      g.fillStyle(frac > 0.5 ? 0x3ecf8e : frac > 0.25 ? 0xffd24a : 0xff5d5d, 1);
      g.fillRect(bx, by, w * frac, 4);

      // Heat bar for guns that overheat.
      const heat = f0.robots[i].heat;
      if (heat > 0) {
        g.fillStyle(0x000000, 0.7);
        g.fillRect(bx - 1, by + 5, w + 2, 4);
        g.fillStyle(heat >= 100 ? 0xff3b3b : 0xff9a3d, 1);
        g.fillRect(bx, by + 6, (w * Math.min(100, heat)) / 100, 2);
      }

      label.setPosition(p.x, p.y + rad * 2).setVisible(true).setAlpha(dead ? 0.5 : 1);
    }
  }

  // ---------- Isometric view ----------

  /** Sim units (x, y) and a height in pixels to screen pixels. */
  private iso(xu: number, yu: number, z = 0): { x: number; y: number } {
    const map = this.replay!.map;
    const tx = xu / TILE;
    const ty = yu / TILE;
    return { x: ((tx - ty) * ISO_W) / 2 + (map.height * ISO_W) / 2 + 4, y: ((tx + ty) * ISO_H) / 2 + ISO_TOP + WALL_H - z };
  }

  private poly(pts: { x: number; y: number }[], fill: number, alpha = 1, line?: number): void {
    const g = this.g;
    g.fillStyle(fill, alpha);
    g.fillPoints(pts as Phaser.Math.Vector2[], true);
    if (line !== undefined) {
      g.lineStyle(1, line, 1);
      g.strokePoints(pts as Phaser.Math.Vector2[], true);
    }
  }

  private drawIso(tick: number, frac: number, viewer: number, viewerAware: boolean): void {
    const r = this.replay!;
    const { map, out } = r;
    const g = this.g;
    const f0 = out.frames[tick];
    const f1 = out.frames[Math.min(tick + 1, out.frames.length - 1)];
    const burning = hazardRing(tick, map);
    const known = (idx: number) => viewer < 0 || r.firstKnown[viewer as 0 | 1][idx] <= tick;
    const T = TILE;
    const corners = (x: number, y: number, z: number) => [
      this.iso(x * T, y * T, z),
      this.iso((x + 1) * T, y * T, z),
      this.iso((x + 1) * T, (y + 1) * T, z),
      this.iso(x * T, (y + 1) * T, z),
    ];

    // 1. Floor (and unknown or walled ground, drawn flat).
    for (let y = 0; y < map.height; y++)
      for (let x = 0; x < map.width; x++) {
        const idx = y * map.width + x;
        const k = known(idx);
        if (map.tiles[idx] === 1 && k) continue; // known walls are drawn as blocks below
        const water = k && map.tiles[idx] === 2;
        this.poly(corners(x, y, 0), !k ? ISO.floorFog : water ? ISO.water : ISO.floor, 1, !k ? undefined : water ? ISO.waterLine : ISO.floorLine);
        if (k && burning && Math.min(x, y, map.width - 1 - x, map.height - 1 - y) <= burning) this.poly(corners(x, y, 0), ISO.burn, 0.25);
      }

    // Robot poses, interpolated between ticks.
    const poses = [0, 1].map((i) => {
      const a = f0.robots[i];
      const b = f1.robots[i];
      const dh = ((b.heading - a.heading + 540) % 360) - 180;
      return { x: a.x + (b.x - a.x) * frac, y: a.y + (b.y - a.y) * frac, heading: a.heading + dh * frac, hp: a.hp, perception: a.perception };
    });
    const visible = (i: number) => viewer < 0 || viewer === i || viewerAware;

    // 2. Vision cones on the floor.
    for (let i = 0; i < 2; i++) {
      if (!visible(i) || poses[i].hp <= 0) continue;
      const p = poses[i];
      const color = CONE_COLORS[p.perception];
      const pts = this.cone(map, p.x, p.y, p.heading, r.stats[i]).map((v) => this.iso(v.x / PX, v.y / PX, 0));
      this.poly(pts, color, p.perception === 'unaware' ? 0.13 : 0.24);
      g.lineStyle(1, color, 0.45);
      g.strokePoints(pts as Phaser.Math.Vector2[], true);
    }

    // 3. Walls and robots, back to front. A robot is drawn after the walls behind it.
    const robotsByDepth = [0, 1].filter(visible).sort((a, b) => poses[a].x + poses[a].y - (poses[b].x + poses[b].y));
    let next = 0;
    const drawRobotsUpTo = (depth: number) => {
      while (next < robotsByDepth.length && (poses[robotsByDepth[next]].x + poses[robotsByDepth[next]].y) / T <= depth) {
        this.drawIsoRobot(robotsByDepth[next], poses[robotsByDepth[next]], tick);
        next++;
      }
    };
    for (let d = 0; d <= map.width + map.height - 2; d++) {
      drawRobotsUpTo(d + 1);
      for (let x = Math.max(0, d - map.height + 1); x <= Math.min(d, map.width - 1); x++) {
        const y = d - x;
        const idx = y * map.width + x;
        if (map.tiles[idx] !== 1 || !known(idx)) continue;
        const b = BLOCK[r.kinds[idx]];
        const box = (z: number) => {
          const i = b.inset;
          return [
            this.iso((x + i) * T, (y + i) * T, z),
            this.iso((x + 1 - i) * T, (y + i) * T, z),
            this.iso((x + 1 - i) * T, (y + 1 - i) * T, z),
            this.iso((x + i) * T, (y + 1 - i) * T, z),
          ];
        };
        const top = box(b.h);
        const base = box(0);
        this.poly([top[3], top[2], base[2], base[3]], b.left); // face toward +y
        this.poly([top[1], top[2], base[2], base[1]], b.right); // face toward +x
        this.poly(top, b.top, 1, b.line);
      }
    }
    drawRobotsUpTo(Infinity);

    // X-ray: an outline of each robot over the walls, so one standing behind a wall stays visible.
    for (const i of robotsByDepth) {
      const t = this.iso(poses[i].x, poses[i].y, 16);
      g.lineStyle(1.5, ROBOT_COLORS[i], 0.55);
      g.strokeCircle(t.x, t.y, 7);
    }

    // 4. Shots, on top so they are always readable.
    for (const s of r.shots) {
      const age = this.t - s.tick;
      if (age < 0 || age > 4 || !visible(s.robot)) continue;
      const from = out.frames[s.tick].robots[s.robot];
      const a = this.iso(from.x, from.y, 11);
      const b = this.iso(s.to.x, s.to.y, 9);
      const alpha = 1 - age / 4;
      const pellets = r.guns[s.robot].pellets;
      for (let k = 0; k < Math.max(1, pellets); k++) {
        const hit = pellets <= 1 ? s.hit : k < s.landed;
        const off = pellets <= 1 ? 0 : hit ? (k - (s.landed - 1) / 2) * 2 : (k % 2 ? 1 : -1) * (6 + 3 * k);
        g.lineStyle(hit ? 2.5 : 1, hit ? 0xffffff : ROBOT_COLORS[s.robot], alpha);
        g.lineBetween(a.x, a.y, b.x + off, b.y + off / 2);
      }
    }

    // 5. HP bars and labels above everything.
    for (let i = 0; i < 2; i++) {
      const label = this.labels[i];
      if (!visible(i)) {
        label.setVisible(false);
        continue;
      }
      const p = poses[i];
      const top = this.iso(p.x, p.y, 36);
      const w = 26;
      g.fillStyle(0x000000, 0.75);
      g.fillRect(top.x - w / 2 - 1, top.y - 1, w + 2, 6);
      const hpFrac = Math.max(0, p.hp) / r.stats[i].hull;
      g.fillStyle(hpFrac > 0.5 ? 0x3ecf8e : hpFrac > 0.25 ? 0xffd24a : 0xff5d5d, 1);
      g.fillRect(top.x - w / 2, top.y, w * hpFrac, 4);
      const heat = f0.robots[i].heat;
      if (heat > 0) {
        g.fillStyle(heat >= 100 ? 0xff3b3b : 0xff9a3d, 1);
        g.fillRect(top.x - w / 2, top.y + 5, (w * Math.min(100, heat)) / 100, 2);
      }
      label.setPosition(top.x - w / 2 - 8, top.y + 2).setVisible(true).setAlpha(p.hp <= 0 ? 0.5 : 1);
    }
  }

  /** A small tank: shadow, a box hull turned to its heading, a turret and a barrel. */
  private drawIsoRobot(i: number, p: { x: number; y: number; heading: number; hp: number }, tick: number): void {
    const g = this.g;
    const r = this.replay!;
    const dead = p.hp <= 0;
    const color = dead ? 0x555b66 : ROBOT_COLORS[i];
    const shade = (c: number, k: number) => {
      const rr = Math.floor(((c >> 16) & 255) * k), gg = Math.floor(((c >> 8) & 255) * k), bb = Math.floor((c & 255) * k);
      return (rr << 16) | (gg << 8) | bb;
    };
    const h = Phaser.Math.DegToRad(p.heading);
    const L = ROBOT_RADIUS * 1.5; // half length, sim units (drawn a little larger than the
    const W = ROBOT_RADIUS * 1.15; // collision radius so it reads at phone size)
    const at = (fwd: number, side: number, z: number) =>
      this.iso(p.x + Math.cos(h) * fwd - Math.sin(h) * side, p.y + Math.sin(h) * fwd + Math.cos(h) * side, z);

    // Shadow.
    const c = this.iso(p.x, p.y, 0);
    g.fillStyle(0x000000, 0.35);
    g.fillEllipse(c.x, c.y + 1, ISO_W * 0.8, ISO_H * 0.8);

    // Hull: four corners at two heights; draw the two faces turned toward the viewer, then the top.
    const z0 = 2, z1 = 12;
    const pts = [
      [L, W],
      [L, -W],
      [-L, -W],
      [-L, W],
    ];
    const lo = pts.map(([f, s]) => at(f, s, z0));
    const hi = pts.map(([f, s]) => at(f, s, z1));
    for (let k = 0; k < 4; k++) {
      const n = (k + 1) % 4;
      // A face is toward the viewer when its outward direction points down the screen.
      const mid = { x: (lo[k].x + lo[n].x) / 2, y: (lo[k].y + lo[n].y) / 2 };
      if (mid.y < c.y + 2) continue;
      this.poly([hi[k], hi[n], lo[n], lo[k]], shade(color, 0.6));
    }
    this.poly(hi, shade(color, 0.85), 1, 0x000000);

    // Turret and barrel.
    const t = at(0, 0, 16);
    g.fillStyle(color, 1);
    g.fillCircle(t.x, t.y, 6);
    g.lineStyle(1, 0x000000, 0.8);
    g.strokeCircle(t.x, t.y, 6);
    const muzzle = at(L * 1.45, 0, 16);
    g.lineStyle(4, shade(color, 0.45), 1);
    g.lineBetween(t.x, t.y, muzzle.x, muzzle.y);

    // Hit flash and shield.
    for (let k = 0; k < 3; k++) {
      if (r.hitTicks[i].has(tick - k)) {
        g.lineStyle(2, 0xff4d4d, 1 - k / 3);
        g.strokeEllipse(c.x, c.y - 6, ISO_W * 0.9, ISO_H * 1.2);
        break;
      }
    }
    if (!dead && r.out.frames[tick].robots[i].shield) {
      const blocked = [0, 1, 2].some((k) => r.blockTicks[i].has(tick - k));
      const arc = [-45, -22, 0, 22, 45].map((dgr) => {
        const a = h + Phaser.Math.DegToRad(dgr);
        return this.iso(p.x + Math.cos(a) * ROBOT_RADIUS * 2, p.y + Math.sin(a) * ROBOT_RADIUS * 2, 8);
      });
      g.lineStyle(blocked ? 4 : 2.5, 0x7fd4ff, blocked ? 1 : 0.85);
      g.strokePoints(arc as Phaser.Math.Vector2[], false);
    }
  }

  /** Visible area of a robot: rays across its field of view, stopped by walls. Display only. */
  private cone(map: GameMap, x: number, y: number, heading: number, s: Stats): Phaser.Math.Vector2[] {
    const pts = [new Phaser.Math.Vector2(x * PX, y * PX)];
    const half = s.fov / 2;
    const steps = Math.max(8, Math.ceil(s.fov / 2));
    const step = TILE / 25;
    for (let k = 0; k <= steps; k++) {
      const a = Phaser.Math.DegToRad(heading - half + (s.fov * k) / steps);
      const dx = Math.cos(a);
      const dy = Math.sin(a);
      let d = 0;
      while (d < s.sensorRange) {
        const nd = Math.min(d + step, s.sensorRange);
        const tx = Math.floor((x + dx * nd) / TILE);
        const ty = Math.floor((y + dy * nd) / TILE);
        if (tx < 0 || ty < 0 || tx >= map.width || ty >= map.height || map.tiles[ty * map.width + tx] === 1) break;
        d = nd;
      }
      pts.push(new Phaser.Math.Vector2((x + dx * d) * PX, (y + dy * d) * PX));
    }
    return pts;
  }
}
