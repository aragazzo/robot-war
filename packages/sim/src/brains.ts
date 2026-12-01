// M1 brains: plain functions with the signature the node graph will have later
// (sensors in, one action out).
import type { Brain } from './types';

/** Seeks the enemy out. */
export const hunter: Brain = (s) => {
  if (s.aware) return { action: 'fire', branch: 'aware' };
  if (s.tookDamage) return { action: 'turnToHit', branch: 'tookDamage' };
  if (s.hasLastKnown) return { action: 'chase', branch: 'lastKnown' };
  return { action: 'explore', branch: 'default' }; // sweeps once the whole map is known
};

/** Stays put and scans. */
export const camper: Brain = (s) => {
  if (s.aware) return { action: 'fire', branch: 'aware' };
  if (s.tookDamage) return { action: 'turnToHit', branch: 'tookDamage' };
  return { action: 'sweep', branch: 'default' };
};

/** Fires when aware, otherwise stands still. Used by the worked-duel test. */
export const duelist: Brain = (s) => {
  if (s.aware) return { action: 'fire', branch: 'aware' };
  return { action: 'hold', branch: 'default' };
};

/** Never does anything. */
export const idle: Brain = () => ({ action: 'hold', branch: 'default' });
