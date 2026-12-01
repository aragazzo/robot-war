// Shared types for the simulation. All numeric values are integers.

export const SIM_VERSION = '0.1.0';
export const TILE = 1000; // units per tile
export const ROBOT_RADIUS = 300;
export const TICKS_PER_SECOND = 20;
export const DEFAULT_TICK_LIMIT = 3600; // 3 minutes
export const QUICK_REACQUIRE_TICKS = 40; // 2 seconds
export const HIT_MEMORY_TICKS = 20; // how long the "took damage" sensor stays on

export interface Pose {
  x: number; // units
  y: number; // units
  heading: number; // whole degrees, 0 = east, clockwise (y points down)
}

export interface GameMap {
  width: number; // tiles
  height: number; // tiles
  tiles: number[]; // row-major, 1 = wall, 0 = floor
  spawns: [Pose, Pose];
}

export interface Stats {
  moveSpeed: number; // units per tick
  turnSpeed: number; // degrees per tick
  sensorRange: number; // units
  fov: number; // degrees, centered on heading
  reaction: number; // ticks
  hull: number; // HP
}

export interface Gun {
  name: string;
  damage: number;
  windup: number; // ticks
  cooldown: number; // ticks after a shot
  range: number; // units
  aimTolerance: number; // degrees
}

export type Action = 'fire' | 'chase' | 'charge' | 'retreat' | 'turnToHit' | 'explore' | 'sweep' | 'hold';

/** What a brain can read each tick. */
export interface Sensors {
  tick: number;
  aware: boolean; // "enemy visible" - true only in the Aware state
  tookDamage: boolean;
  hasLastKnown: boolean; // an unvisited last known enemy position exists
  gunReady: boolean; // not cooling down (Ready or winding up)
  hp: number;
  maxHp: number;
  heading: number;
  enemyDistSq: number; // squared distance to the enemy in units, -1 unless Aware
  enemyHp: number; // -1 unless Aware
  enemyMaxHp: number; // -1 unless Aware
  ticksSinceLost: number; // ticks since sight was lost from Aware, -1 if never or Aware now
}

export interface Decision {
  action: Action;
  branch: string; // which brain branch chose it (seed of the replay trace)
}

export type Brain = (sensors: Sensors) => Decision;

export interface Build {
  name: string;
  stats?: Partial<Stats>;
  gun?: Partial<Gun>;
  brain: Brain;
}

export interface MatchInput {
  simVersion: string;
  seed: number;
  map: GameMap;
  builds: [Build, Build];
  tickLimit?: number; // defaults to 3600; shorter limits are for tests
}

export interface RobotFrame {
  x: number;
  y: number;
  heading: number;
  hp: number;
}

export type PerceptionState = 'unaware' | 'reacting' | 'aware';

/** Per-tick robot data for the viewer. Not part of the state hash. */
export interface FrameRobot extends RobotFrame {
  perception: PerceptionState;
  revealed: number[]; // tile indices this robot learned about this tick (for the fog view)
}

export interface Frame {
  tick: number;
  robots: [FrameRobot, FrameRobot];
}

export type EventType =
  | 'sighted'
  | 'aware'
  | 'lost'
  | 'action'
  | 'windup'
  | 'cancel'
  | 'shot'
  | 'damage'
  | 'destroyed'
  | 'end';

export interface MatchEvent {
  tick: number;
  robot: number; // 0 or 1; -1 for match-level events
  type: EventType;
  data?: Record<string, unknown>;
}

export type Winner = 0 | 1 | 'draw';

export interface FinalRobot extends RobotFrame {
  damageDealt: number;
  known: number[]; // per tile: 0 unknown, 1 floor, 2 wall
}

export interface MatchOutput {
  simVersion: string;
  winner: Winner;
  reason: 'destroyed' | 'both-destroyed' | 'timeout-hp' | 'timeout-damage' | 'timeout-draw';
  endTick: number;
  frames: Frame[];
  events: MatchEvent[];
  stateHash: string;
  finalState: { robots: [FinalRobot, FinalRobot] };
}

export const BASE_STATS: Stats = {
  moveSpeed: 100,
  turnSpeed: 9,
  sensorRange: 5000,
  fov: 90,
  reaction: 12,
  hull: 100,
};

export const BLASTER: Gun = {
  name: 'Blaster',
  damage: 12,
  windup: 2,
  cooldown: 8,
  range: 6000,
  aimTolerance: 5,
};
