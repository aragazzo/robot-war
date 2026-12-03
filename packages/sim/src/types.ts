// Shared types for the simulation. All numeric values are integers.

export const SIM_VERSION = '0.8.0'; // bumped when match rules change; a replay only runs on the version that made it
export const TILE = 1000; // units per tile
export const ROBOT_RADIUS = 300;
export const TICKS_PER_SECOND = 20;
export const DEFAULT_TICK_LIMIT = 3600; // 3 minutes
export const QUICK_REACQUIRE_TICKS = 40; // 2 seconds
export const HIT_MEMORY_TICKS = 20; // how long the "took damage" sensor stays on
export const GUN_READY_SOON = 10; // "gun ready" also counts a cooldown with this many ticks or fewer left

// Equipment modules (spec section 6). M3 ships two of them.
export type Module = 'shield' | 'repair';
export const SHIELD_TICKS = 40; // a raised shield lasts 2 seconds
export const SHIELD_COOLDOWN = 300; // 15 seconds from raising to ready again, after it drops
export const SHIELD_HALF_ARC = 45; // blocks shots arriving within 45 degrees of the robot's heading
export const REPAIR_TICKS = 160; // the repair kit heals over 8 seconds
export const REPAIR_PERCENT = 20; // of max hull

export interface Pose {
  x: number; // units
  y: number; // units
  heading: number; // whole degrees, 0 = east, clockwise (y points down)
}

export interface GameMap {
  width: number; // tiles
  height: number; // tiles
  tiles: number[]; // row-major: 0 floor, 1 wall (blocks movement and sight), 2 water (blocks movement only)
  spawns: [Pose, Pose];
}

export interface Stats {
  moveSpeed: number; // units per tick
  turnSpeed: number; // degrees per tick
  sensorRange: number; // units
  fov: number; // degrees, centered on heading
  reaction: number; // ticks
  hull: number; // HP
  armor: number; // flat damage reduction per hit (per pellet), at most half of it
}

export interface Gun {
  name: string;
  damage: number;
  windup: number; // ticks
  cooldown: number; // ticks after a shot
  range: number; // units
  aimTolerance: number; // degrees
  pellets: number; // projectiles per shot, each rolled and damaged separately
  accuracy: number; // % chance per pellet to hit at up to 1 tile
  falloff: number; // % chance lost per tile beyond the first
  heatPerShot: number; // 0 = the gun never overheats
  maxHeat: number; // at this heat the gun locks until fully cooled
  cooling: number; // heat lost per tick
  pierce?: number; // armor this gun ignores on each hit (default 0)
}

export type Action = 'fire' | 'chase' | 'charge' | 'retreat' | 'watch' | 'turnToHit' | 'explore' | 'sweep' | 'hold' | 'shield' | 'repair';

/** What a brain can read each tick. */
export interface Sensors {
  tick: number;
  aware: boolean; // "enemy visible" - true only in the Aware state
  tookDamage: boolean;
  hasLastKnown: boolean; // an unvisited last known enemy position exists
  gunReady: boolean; // Ready or winding up (not cooling down or overheated)
  hp: number;
  maxHp: number;
  heading: number;
  enemyDistSq: number; // squared distance to the enemy in units, -1 unless Aware
  enemyHp: number; // -1 unless Aware
  enemyMaxHp: number; // -1 unless Aware
  ticksSinceLost: number; // ticks since sight was lost from Aware, -1 if never or Aware now
  shieldReady: boolean; // has a Shield module that can be raised now
  shieldUp: boolean;
  repairReady: boolean; // has an unused repair kit
  exposed: boolean; // a clear line (by known walls) from me to where the enemy is or was last seen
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
  modules?: Module[];
  brain: Brain;
}

export interface MatchInput {
  simVersion: string;
  seed: number;
  map: GameMap;
  builds: [Build, Build];
  tickLimit?: number; // defaults to 3600; shorter limits are for tests
  shrink?: boolean; // the shrinking maze (default on); tests of other rules can turn it off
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
  shield: boolean; // shield raised
  heat: number; // gun heat, 0 to 100 %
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
  | 'blocked'
  | 'overheat'
  | 'shield'
  | 'repair'
  | 'hazard'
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
  sensorRange: 7000, // 5 tiles in the M1 spec; 7 since the open battle maps
  fov: 90,
  reaction: 12,
  hull: 100,
  armor: 0,
};

// Guns (spec section 6). Fire period = wind-up + cooldown ticks.
export const BLASTER: Gun = {
  name: 'Blaster',
  damage: 20,
  windup: 4,
  cooldown: 36, // one shot every 2 seconds
  range: 5000,
  aimTolerance: 5,
  pellets: 1,
  accuracy: 100,
  falloff: 4, // 100% at 1 tile, 84% at 5 tiles
  heatPerShot: 0,
  maxHeat: 0,
  cooling: 0,
};

export const SCATTER: Gun = {
  name: 'Scatter',
  damage: 8, // per pellet
  windup: 6,
  cooldown: 66, // one volley every 3.6 seconds
  range: 4000,
  aimTolerance: 10,
  pellets: 5,
  accuracy: 100,
  falloff: 12, // 100% at 1 tile, 76% at 3 tiles
  heatPerShot: 0,
  maxHeat: 0,
  cooling: 0,
};

export const PULSE: Gun = {
  name: 'Pulse',
  damage: 6,
  windup: 2,
  cooldown: 8, // 2 shots per second
  range: 5000,
  aimTolerance: 5,
  pellets: 1,
  accuracy: 85,
  falloff: 3,
  heatPerShot: 13,
  maxHeat: 100,
  cooling: 1, // overheats after about 16 seconds of fire, then locks for 5 seconds
  pierce: 99, // armor-piercing: armor does not reduce its hits
};

export const GUNS = { blaster: BLASTER, scatter: SCATTER, pulse: PULSE } as const;
export type GunKey = keyof typeof GUNS;
