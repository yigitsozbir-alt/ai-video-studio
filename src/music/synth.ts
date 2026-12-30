import { corner, decayOf, Filter, hertz, RATE, type Stereo } from './dsp.ts';

/** A note as it is played: seconds from the start of the piece, and a strength from 0 to 1. */
export interface PlayedNote {
  start: number;
  length: number;
  note: number;
  strength: number;
}

type Player = (out: Stereo, note: PlayedNote, random: () => number) => void;

/** Saws and squares through a filter that opens and closes, the way analogue synthesizers work. */
interface Patch {
  saws: number;
  /** Distance of the outermost saws in cents. */
  detune: number;
  /** 0 is mono, 1 puts the saws all over the room. */
  width: number;
  square?: number;
  /** A plain sine at the pitch of the note, which gives it weight. */
  body?: number;
  attack: number;
  decay: number;
  sustain: number;
  release: number;
  /** Hertz for the C in the middle. Higher notes open the filter further. */
  cutoff: number;
  /** Octaves by which every note opens the filter for a moment. */
  bite: number;
  biteDecay: number;
  resonance: number;
  drive?: number;
  vibrato?: number;
}

function subtractive(patch: Patch): Player {
  return ([left, right], { start, length, note, strength }, random) => {
    const from = Math.round(start * RATE);
    const held = Math.max(1, Math.round(length * RATE));
    const total = Math.min(held + Math.round(patch.release * 4 * RATE), left.length - from);
    const saws = Array.from({ length: patch.saws }, (_, index) => {
      const place = patch.saws === 1 ? 0 : (index / (patch.saws - 1)) * 2 - 1;
      const pan = 0.5 + 0.5 * patch.width * place * (index % 2 === 0 ? 1 : -1);
      return {
        phase: random(),
        step: hertz(note + (place * patch.detune) / 100) / RATE,
        left: Math.cos((pan * Math.PI) / 2),
        right: Math.sin((pan * Math.PI) / 2),
      };
    });
    const pitch = hertz(note) / RATE;
    const filters = [0, 1, 2, 3].map(() => new Filter(1000)) as [Filter, Filter, Filter, Filter];
    const gain = (0.35 * strength) / Math.sqrt(patch.saws + (patch.square ?? 0) + (patch.body ?? 0));
    const attack = 1 / Math.max(1, patch.attack * RATE);
    const decay = decayOf(patch.decay);
    const release = decayOf(patch.release);
    const bite = decayOf(patch.biteDecay);
    const base = patch.cutoff * 2 ** ((note - 60) / 24) * (0.6 + 0.6 * strength);
    let [level, opening, square, body, rising] = [0, 1, random(), 0, true];

    for (let index = 0; index < total; index += 1) {
      if (index % 16 === 0) {
        const cutoff = base * 2 ** (patch.bite * opening);
        filters[0].set(cutoff, patch.resonance);
        filters[1].set(cutoff, patch.resonance);
        filters[2].set(cutoff, 0.6);
        filters[3].set(cutoff, 0.6);
      }
      if (index >= held) level *= release;
      else if (rising) {
        level += attack;
        if (level >= 1) [level, rising] = [1, false];
      } else level = patch.sustain + (level - patch.sustain) * decay;
      if (index >= held && level < 1e-4) break;
      opening *= bite;

      // The hand of a player begins to tremble once a note has been held for a moment.
      const tremble = patch.vibrato ? 1 + patch.vibrato * Math.min(1, index / (0.5 * RATE)) * Math.sin((2 * Math.PI * 5.4 * index) / RATE) : 1;
      let [l, r] = [0, 0];
      for (const saw of saws) {
        const value = 2 * saw.phase - 1 - corner(saw.phase, saw.step);
        l += value * saw.left;
        r += value * saw.right;
        saw.phase += saw.step * tremble;
        if (saw.phase >= 1) saw.phase -= 1;
      }
      let middle = 0;
      if (patch.square) {
        middle += patch.square * ((square < 0.5 ? 1 : -1) + corner(square, pitch) - corner((square + 0.5) % 1, pitch));
        square += pitch * tremble;
        if (square >= 1) square -= 1;
      }
      if (patch.body) {
        middle += patch.body * 1.4 * Math.sin(2 * Math.PI * body);
        body += pitch * tremble;
        if (body >= 1) body -= 1;
      }
      filters[0].process(l + 0.7 * middle);
      filters[1].process(r + 0.7 * middle);
      filters[2].process(filters[0].low);
      filters[3].process(filters[1].low);
      [l, r] = [filters[2].low, filters[3].low];
      if (patch.drive) {
        l = Math.tanh(l * patch.drive) / Math.tanh(patch.drive);
        r = Math.tanh(r * patch.drive) / Math.tanh(patch.drive);
      }
      left[from + index]! += l * level * gain;
      right[from + index]! += r * level * gain;
    }
  };
}

/** A sine that drops into its pitch and rings, with enough grit to be heard on a phone. */
const boom =
  (drive: number, ring: number): Player =>
  ([left, right], { start, length, note, strength }) => {
    const from = Math.round(start * RATE);
    const held = Math.round(length * RATE);
    const total = Math.min(held + Math.round(0.08 * RATE), left.length - from);
    const step = hertz(note) / RATE;
    const decay = decayOf(ring);
    const drop = decayOf(0.018);
    const release = decayOf(0.02);
    let [phase, level, bend] = [0, 1, 1];
    for (let index = 0; index < total; index += 1) {
      const value = Math.tanh(Math.sin(2 * Math.PI * phase) * drive * (0.4 + 0.6 * level)) / Math.tanh(drive);
      const rise = Math.min(1, index / 60);
      left[from + index]! += value * level * rise * strength * 0.5;
      right[from + index]! += value * level * rise * strength * 0.5;
      phase = (phase + step * (1 + 1.6 * bend)) % 1;
      bend *= drop;
      level *= index < held ? decay : release;
    }
  };

/** Two sines, one bending the other: bells and glassy keys. */
const bell =
  (ratio: number, brightness: number, ring: number): Player =>
  ([left, right], { start, note, strength }, random) => {
    const from = Math.round(start * RATE);
    const total = Math.min(Math.round(ring * 5 * RATE), left.length - from);
    const step = hertz(note) / RATE;
    const pan = 0.5 + 0.3 * (random() - 0.5);
    const [decay, dull] = [decayOf(ring), decayOf(ring / 4)];
    let [phase, bending, level, depth] = [0, 0, 1, brightness * (0.5 + strength / 2)];
    for (let index = 0; index < total; index += 1) {
      const value = Math.sin(2 * Math.PI * phase + depth * Math.sin(2 * Math.PI * bending)) * level * strength * 0.3 * Math.min(1, index / 50);
      left[from + index]! += value * Math.cos((pan * Math.PI) / 2);
      right[from + index]! += value * Math.sin((pan * Math.PI) / 2);
      phase = (phase + step) % 1;
      bending = (bending + step * ratio) % 1;
      level *= decay;
      depth *= dull;
    }
  };

/** Noise whose colour moves over the whole note, up into a high point or down from it. */
const sweep =
  (direction: 'up' | 'down'): Player =>
  ([left, right], { start, length, strength }, random) => {
    const from = Math.round(start * RATE);
    const total = Math.min(Math.round(length * RATE), left.length - from);
    const filters = [new Filter(500, 1.6), new Filter(500, 1.6)] as const;
    for (let index = 0; index < total; index += 1) {
      const along = index / total;
      const height = direction === 'up' ? along : 1 - along;
      if (index % 32 === 0) for (const filter of filters) filter.set(350 * 30 ** height, 1.6);
      // Ends a moment early, so the note that follows hits into silence.
      const edge = Math.min(1, (total - index) / (0.012 * RATE), index / (0.004 * RATE));
      const level = height ** 1.8 * edge * strength * 0.5;
      filters[0].process(random() * 2 - 1);
      filters[1].process(random() * 2 - 1);
      left[from + index]! += filters[0].band * level;
      right[from + index]! += filters[1].band * level;
    }
  };

/** A deep hit with a cloud of noise behind it. */
const impact: Player = ([left, right], { start, strength }, random) => {
  const from = Math.round(start * RATE);
  const total = Math.min(3 * RATE, left.length - from);
  const [decay, drop, dull] = [decayOf(0.7), decayOf(0.09), decayOf(0.35)];
  const filters = [new Filter(4000), new Filter(4000)] as const;
  let [phase, level, bend, noise] = [0, 1, 1, 1];
  for (let index = 0; index < total; index += 1) {
    if (index % 32 === 0) for (const filter of filters) filter.set(250 + 5000 * noise);
    const low = Math.tanh(1.8 * Math.sin(2 * Math.PI * phase)) * level;
    filters[0].process(random() * 2 - 1);
    filters[1].process(random() * 2 - 1);
    const gain = 0.5 * strength * Math.min(1, index / 40);
    left[from + index]! += (0.9 * low + 0.7 * filters[0].low * noise) * gain;
    right[from + index]! += (0.9 * low + 0.7 * filters[1].low * noise) * gain;
    phase = (phase + (38 + 110 * bend) / RATE) % 1;
    level *= decay;
    bend *= drop;
    noise *= dull;
  }
};

export const SYNTHS = {
  saws: subtractive({ saws: 7, detune: 17, width: 0.9, body: 0.3, attack: 0.004, decay: 0.3, sustain: 0.75, release: 0.12, cutoff: 5200, bite: 0.8, biteDecay: 0.25, resonance: 0.8 }),
  pluck: subtractive({ saws: 3, detune: 9, width: 0.6, square: 0.4, attack: 0.002, decay: 0.22, sustain: 0, release: 0.12, cutoff: 750, bite: 3, biteDecay: 0.09, resonance: 1.1 }),
  lead: subtractive({ saws: 2, detune: 8, width: 0.4, square: 0.5, attack: 0.006, decay: 0.3, sustain: 0.8, release: 0.08, cutoff: 3000, bite: 1, biteDecay: 0.2, resonance: 1, vibrato: 0.006 }),
  pad: subtractive({ saws: 5, detune: 14, width: 1, body: 0.5, attack: 0.5, decay: 1, sustain: 0.9, release: 0.45, cutoff: 1100, bite: 0.5, biteDecay: 1.2, resonance: 0.7 }),
  drone: subtractive({ saws: 4, detune: 11, width: 0.8, body: 0.8, attack: 0.9, decay: 1, sustain: 1, release: 0.6, cutoff: 420, bite: 0.4, biteDecay: 2, resonance: 0.8, drive: 1.5 }),
  bass: subtractive({ saws: 1, detune: 0, width: 0, square: 0.6, body: 0.7, attack: 0.002, decay: 0.25, sustain: 0.6, release: 0.03, cutoff: 700, bite: 2, biteDecay: 0.1, resonance: 1, drive: 1.6 }),
  dark: subtractive({ saws: 3, detune: 24, width: 0.15, body: 1, attack: 0.005, decay: 0.4, sustain: 0.85, release: 0.05, cutoff: 620, bite: 0.6, biteDecay: 0.3, resonance: 0.9, drive: 2.2 }),
  acid: subtractive({ saws: 1, detune: 0, width: 0, attack: 0.002, decay: 0.3, sustain: 0.5, release: 0.03, cutoff: 380, bite: 3.2, biteDecay: 0.13, resonance: 5, drive: 2 }),
  sub: boom(1.2, 4),
  boom: boom(2.6, 0.9),
  bell: bell(3.5, 2.2, 0.9),
  glass: bell(2, 1.1, 0.45),
  riser: sweep('up'),
  downer: sweep('down'),
  impact,
} satisfies Record<string, Player>;
export type SynthName = keyof typeof SYNTHS;
