import { stableId } from './ids.ts';

/**
 * Second at which each sound effect happens. What comes before leads up to it,
 * so this is the moment that has to stay on its cut.
 */
export const EFFECT_HITS = {
  whoosh: 0.45,
  swish: 0.16,
  impact: 0,
  boom: 0,
  riser: 2.5,
  drop: 0,
  pop: 0,
  click: 0,
  clock: 0,
  ding: 0,
  shimmer: 0.2,
  shutter: 0.01,
  glitch: 0,
  heartbeat: 0,
  whistle: 0.02,
} as const;

export type SoundEffectName = keyof typeof EFFECT_HITS;

/** Every film that uses an effect refers to it by the same id. */
export const soundEffectId = (name: SoundEffectName): string => stableId(`sound-effect/${name}`);

const HITS = new Map<string, number>(
  Object.entries(EFFECT_HITS).map(([name, second]) => [soundEffectId(name as SoundEffectName), second]),
);

/** Null for every other sound. */
export const hitOf = (assetId: string): number | null => HITS.get(assetId) ?? null;
