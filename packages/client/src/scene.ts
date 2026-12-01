// The match viewer: one Phaser scene that plays back a MatchOutput (spec 12.10).
// Everything is drawn with Graphics, so there are no assets to load.
import Phaser from 'phaser';
import { TICKS_PER_SECOND, TILE, ROBOT_RADIUS, type GameMap, type Gun, type MatchOutput, type Stats } from '@rbm/sim';

export const TILE_PX = 32;
const PX = TILE_PX / TILE; // screen pixels per sim unit

export const ROBOT_COLORS = [0x3fd0e0, 0xff8a3d] as const;
const CONE_COLORS = { unaware: 0x8a93a6, reacting: 0xffd24a, aware: 0xff4d4d } as const;
const FLOOR = 0x1c222d;
const WALL = 0x4b5569;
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
  return { map, out, stats, guns, names, shots, hitTicks, blockTicks, firstKnown };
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

    // Tiles.
    for (let y = 0; y < map.height; y++) {
      for (let x = 0; x < map.width; x++) {
        const idx = y * map.width + x;
        const known = viewer < 0 || r.firstKnown[viewer as 0 | 1][idx] <= tick;
        const color = !known ? FOG : map.tiles[idx] === 1 ? WALL : FLOOR;
        g.fillStyle(color, 1);
        g.fillRect(x * TILE_PX, y * TILE_PX, TILE_PX, TILE_PX);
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
