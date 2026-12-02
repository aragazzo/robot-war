// Grid helpers: tiles, line of sight and path finding. Integer math only.
import { TILE, type GameMap } from './types';

export const UNKNOWN = 0;
export const KNOWN_FLOOR = 1;
export const KNOWN_WALL = 2;
export const KNOWN_WATER = 3;

// Map tiles: 0 floor, 1 wall (blocks movement and sight), 2 water (blocks movement, not sight).
export const FLOOR = 0;
export const WALL = 1;
export const WATER = 2;

export interface TilePos {
  x: number;
  y: number;
}

export function tileOf(units: number): number {
  return Math.floor(units / TILE);
}

export function centerOf(tile: number): number {
  return tile * TILE + TILE / 2;
}

/** Does this tile block sight and shots? Walls do, water does not. Out-of-bounds counts as wall. */
export function isWall(map: GameMap, tx: number, ty: number): boolean {
  if (tx < 0 || ty < 0 || tx >= map.width || ty >= map.height) return true;
  return map.tiles[ty * map.width + tx] === WALL;
}

/**
 * Is the straight segment from (x0, y0) to (x1, y1) free of wall tiles?
 * Walks every tile the segment crosses. A segment passing exactly through a
 * tile corner is blocked if either tile touching that corner is a wall.
 * With `ignoreTarget`, the tile containing the end point is not tested
 * (used to ask "can I see this tile?", including wall tiles).
 */
export function losClear(
  map: GameMap,
  x0: number,
  y0: number,
  x1: number,
  y1: number,
  ignoreTarget = false,
): boolean {
  let tx = tileOf(x0);
  let ty = tileOf(y0);
  const ex = tileOf(x1);
  const ey = tileOf(y1);
  const dx = x1 - x0;
  const dy = y1 - y0;
  const sx = Math.sign(dx);
  const sy = Math.sign(dy);
  const adx = Math.abs(dx);
  const ady = Math.abs(dy);
  let guard = map.width + map.height + 4;

  while ((tx !== ex || ty !== ey) && guard-- > 0) {
    // Distance along each axis from the start point to the next tile boundary.
    const ax = sx === 0 ? 0 : Math.abs((sx > 0 ? (tx + 1) * TILE : tx * TILE) - x0);
    const ay = sy === 0 ? 0 : Math.abs((sy > 0 ? (ty + 1) * TILE : ty * TILE) - y0);

    let stepX = false;
    let stepY = false;
    if (sy === 0) stepX = true;
    else if (sx === 0) stepY = true;
    else {
      // Compare ax/adx with ay/ady by cross-multiplying.
      const l = ax * ady;
      const r = ay * adx;
      if (l < r) stepX = true;
      else if (l > r) stepY = true;
      else {
        stepX = true;
        stepY = true;
      }
    }

    // Never walk past the end of the segment.
    if ((stepX && !stepY && ax > adx) || (stepY && !stepX && ay > ady)) return true;

    if (stepX && stepY) {
      if (isWall(map, tx + sx, ty) || isWall(map, tx, ty + sy)) return false;
      tx += sx;
      ty += sy;
    } else if (stepX) {
      tx += sx;
    } else {
      ty += sy;
    }

    const atTarget = tx === ex && ty === ey;
    if (atTarget && ignoreTarget) return true;
    if (isWall(map, tx, ty)) return false;
  }
  return true;
}

// Fixed neighbor order (north, east, south, west) so ties always break the same way.
export const NEIGHBORS: readonly TilePos[] = [
  { x: 0, y: -1 },
  { x: 1, y: 0 },
  { x: 0, y: 1 },
  { x: -1, y: 0 },
];

/**
 * The same order turned 180 degrees (south, west, north, east), for a robot starting in the far
 * half of the map. Maps are rotationally symmetric, so with this a mirrored robot takes the
 * mirrored route, and neither spawn gets an edge from how path ties are broken.
 */
export const NEIGHBORS_ROTATED: readonly TilePos[] = [NEIGHBORS[2], NEIGHBORS[3], NEIGHBORS[0], NEIGHBORS[1]];

/** All 24 orders of the four directions. */
export const NEIGHBOR_ORDERS: readonly (readonly TilePos[])[] = (() => {
  const out: TilePos[][] = [];
  const pick = (rest: readonly TilePos[], acc: TilePos[]) => {
    if (!rest.length) out.push(acc);
    rest.forEach((d, i) => pick([...rest.slice(0, i), ...rest.slice(i + 1)], [...acc, d]));
  };
  pick(NEIGHBORS, []);
  return out;
})();

/** The same order seen from the far spawn: every direction turned 180 degrees. */
export function rotateOrder(order: readonly TilePos[]): TilePos[] {
  return order.map((d) => ({ x: -d.x, y: -d.y }));
}

/**
 * Breadth-first search over tiles the robot knows are floor.
 * Returns the tiles to step through (excluding the start, including the goal),
 * an empty array if the start is already a goal, or null if no goal is reachable.
 */
export function bfsPath(
  known: Int8Array,
  width: number,
  height: number,
  start: TilePos,
  isGoal: (x: number, y: number) => boolean,
  order: readonly TilePos[] = NEIGHBORS,
): TilePos[] | null {
  if (isGoal(start.x, start.y)) return [];
  const parent = new Int32Array(width * height).fill(-1);
  const startIdx = start.y * width + start.x;
  parent[startIdx] = startIdx;
  const queue: number[] = [startIdx];
  for (let head = 0; head < queue.length; head++) {
    const idx = queue[head];
    const cx = idx % width;
    const cy = (idx - cx) / width;
    for (const n of order) {
      const nx = cx + n.x;
      const ny = cy + n.y;
      if (nx < 0 || ny < 0 || nx >= width || ny >= height) continue;
      const nIdx = ny * width + nx;
      if (parent[nIdx] !== -1 || known[nIdx] !== KNOWN_FLOOR) continue;
      parent[nIdx] = idx;
      if (isGoal(nx, ny)) {
        const path: TilePos[] = [];
        for (let p = nIdx; p !== startIdx; p = parent[p]) {
          const px = p % width;
          path.push({ x: px, y: (p - px) / width });
        }
        return path.reverse();
      }
      queue.push(nIdx);
    }
  }
  return null;
}
