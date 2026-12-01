// Perception state machine (spec 12.6): seeing the enemy and knowing about it are separate.
import { QUICK_REACQUIRE_TICKS } from './types';

export type PerceptionState = 'unaware' | 'reacting' | 'aware';

export interface Perception {
  state: PerceptionState;
  countdown: number; // ticks left while reacting
  lostTick: number | null; // tick when sight was last lost from Aware
}

export type PerceptionEvent = 'sighted' | 'aware' | 'lost';

export const INITIAL_PERCEPTION: Perception = { state: 'unaware', countdown: 0, lostTick: null };

/** Advance the perception state by one Sense phase. Pure function. */
export function updatePerception(
  p: Perception,
  visible: boolean,
  tick: number,
  reaction: number,
): { next: Perception; events: PerceptionEvent[] } {
  switch (p.state) {
    case 'unaware': {
      if (!visible) return { next: p, events: [] };
      const quick = p.lostTick !== null && tick - p.lostTick <= QUICK_REACQUIRE_TICKS;
      const countdown = quick ? Math.ceil(reaction / 2) : reaction;
      if (countdown <= 0) {
        return { next: { ...p, state: 'aware', countdown: 0 }, events: ['sighted', 'aware'] };
      }
      return { next: { ...p, state: 'reacting', countdown }, events: ['sighted'] };
    }
    case 'reacting': {
      if (!visible) return { next: { ...p, state: 'unaware', countdown: 0 }, events: ['lost'] };
      const countdown = p.countdown - 1;
      if (countdown <= 0) return { next: { ...p, state: 'aware', countdown: 0 }, events: ['aware'] };
      return { next: { ...p, countdown }, events: [] };
    }
    case 'aware': {
      if (visible) return { next: p, events: [] };
      return { next: { state: 'unaware', countdown: 0, lostTick: tick }, events: ['lost'] };
    }
  }
}
