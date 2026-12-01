// Integer-only angle helpers built on the fixed sine table.
import { SIN } from './sintable';

/** Normalize degrees to 0..359. */
export function norm(d: number): number {
  return ((d % 360) + 360) % 360;
}

export function sinD(d: number): number {
  return SIN[norm(d)];
}

export function cosD(d: number): number {
  return SIN[norm(d + 90)];
}

/** Signed shortest turn from `from` to `to`, in [-180, 180). Positive = clockwise. */
export function angleDiff(from: number, to: number): number {
  return norm(to - from + 180) - 180;
}

/**
 * Bearing in whole degrees from the origin to (dx, dy), without atan2.
 * Picks the table direction with the largest dot product; ties go to the
 * smallest sideways error, then the lowest angle.
 */
export function bearing(dx: number, dy: number): number {
  if (dx === 0 && dy === 0) return 0;
  let best = 0;
  let bestDot = -Infinity;
  let bestCross = Infinity;
  for (let d = 0; d < 360; d++) {
    const c = cosD(d);
    const s = sinD(d);
    const dot = dx * c + dy * s;
    if (dot < bestDot) continue;
    const cross = Math.abs(dx * s - dy * c);
    if (dot > bestDot || cross < bestCross) {
      best = d;
      bestDot = dot;
      bestCross = cross;
    }
  }
  return best;
}

/** Is the offset (dx, dy) within `halfAngle` degrees of `heading`? Uses a dot product, no angle function. */
export function inCone(heading: number, halfAngle: number, dx: number, dy: number): boolean {
  const d2 = dx * dx + dy * dy;
  if (d2 === 0) return true;
  if (halfAngle >= 180) return true;
  const dot = dx * cosD(heading) + dy * sinD(heading); // scaled by 1024
  const c = cosD(halfAngle); // scaled by 1024
  // Condition: dot >= |d| * c, compared via squares to stay in integers.
  if (c >= 0) return dot >= 0 && dot * dot >= d2 * c * c;
  return dot >= 0 || dot * dot <= d2 * c * c;
}

/** Turn `heading` toward `target` by at most `speed` degrees, the shorter way round. */
export function turnToward(heading: number, target: number, speed: number): number {
  const diff = angleDiff(heading, target);
  if (Math.abs(diff) <= speed) return norm(target);
  return norm(heading + (diff > 0 ? speed : -speed));
}
