import { ANALYSIS_VERSION } from '../core/analysis.ts';
import { stableId } from '../core/ids.ts';
import { clamp } from '../core/time.ts';
import type { Source } from '../director/source.ts';
import { decayOf, Filter, gainOf, randomFrom, RATE, seedOf, silence, type Stereo } from './dsp.ts';
import { reverberate, saturate } from './effects.ts';

/** Short sounds for cuts, titles and impacts. All of them are calculated, so there is nothing to license. */

interface SoundEffect {
  /** For the director. */
  what: string;
  /** For the person, in the list of media. */
  name: string;
  seconds: number;
  /** Second at which the sound happens. What comes before leads up to it. */
  hit: number;
  /** Size and share of the room around it. */
  room?: readonly [size: number, share: number];
  draw: (out: Stereo, random: () => number) => void;
}

/** A value that changes over the course of a sound, from 0 to 1. */
type Course = (t: number) => number;

const slide = (from: number, to: number): Course => (t) => from * (to / from) ** t;
/** Swells until `top` and dies away after it. */
const swell =
  (top: number, rise = 2, fall = 2): Course =>
  (t) =>
    t < top ? (t / top) ** rise : (1 - (t - top) / (1 - top)) ** fall;
/** Goes from one value to another until `top`, and on to a third one after it. */
const arch =
  (from: number, high: number, to: number, top: number): Course =>
  (t) =>
    t < top ? slide(from, high)(t / top) : slide(high, to)((t - top) / (1 - top));
const dying = (sharpness: number): Course => (t) => Math.exp(-t * sharpness);

interface Layer {
  from?: number;
  seconds: number;
  /** Hertz. */
  pitch: Course;
  loud: Course;
  level?: number;
  /** -1 is left, 1 is right. */
  pan?: Course;
}

/** Noise of which only the part around a pitch is heard. */
function air([left, right]: Stereo, random: () => number, { from = 0, seconds, pitch, loud, level = 1, pan = () => 0, focus = 1 }: Layer & { focus?: number }): void {
  const start = Math.round(from * RATE);
  const length = Math.min(Math.round(seconds * RATE), left.length - start);
  const filters = [new Filter(1000, focus), new Filter(1000, focus)] as const;
  for (let index = 0; index < length; index += 1) {
    const t = index / length;
    if (index % 32 === 0) for (const filter of filters) filter.set(pitch(t), focus);
    const [gain, side] = [loud(t) * level, pan(t)];
    const shared = random() * 2 - 1;
    filters[0].process(0.6 * shared + 0.4 * (random() * 2 - 1));
    filters[1].process(0.6 * shared + 0.4 * (random() * 2 - 1));
    left[start + index]! += filters[0].band * gain * Math.min(1, 1 - side);
    right[start + index]! += filters[1].band * gain * Math.min(1, 1 + side);
  }
}

/** A tone, from a pure one to one with an edge. */
function tone([left, right]: Stereo, { from = 0, seconds, pitch, loud, level = 1, pan = () => 0, edge = 0 }: Layer & { edge?: number }): void {
  const start = Math.round(from * RATE);
  const length = Math.min(Math.round(seconds * RATE), left.length - start);
  let phase = 0;
  for (let index = 0; index < length; index += 1) {
    const t = index / length;
    const wave = Math.sin(2 * Math.PI * phase);
    const shaped = edge === 0 ? wave : Math.tanh(wave * (1 + edge * 6)) / Math.tanh(1 + edge * 6);
    // Without the first and the last millisecond a tone would click.
    const value = shaped * loud(t) * level * Math.min(1, index / 48, (length - index) / 48);
    const side = pan(t);
    left[start + index]! += value * Math.min(1, 1 - side);
    right[start + index]! += value * Math.min(1, 1 + side);
    phase = (phase + pitch(t) / RATE) % 1;
  }
}

/** Something hard that is touched for a moment. */
function knock([left, right]: Stereo, random: () => number, at: number, pitch: number, ring: number, level: number): void {
  const start = Math.round(at * RATE);
  const length = Math.min(Math.round(ring * 7 * RATE), left.length - start);
  const [filter, decay] = [new Filter(pitch, 2.2), decayOf(ring)];
  let gain = level;
  for (let index = 0; index < length; index += 1) {
    filter.process(random() * 2 - 1);
    left[start + index]! += filter.band * gain;
    right[start + index]! += filter.band * gain;
    gain *= decay;
  }
}

const BELL: ReadonlyArray<readonly [ratio: number, level: number, ring: number]> = [[1, 1, 3], [2.76, 0.45, 5], [5.4, 0.2, 9]];

const EFFECTS = {
  whoosh: {
    what: 'something large rushes past. For fast transitions and camera moves.',
    ...{ name: 'Hızlı geçiş', seconds: 1, hit: 0.45, room: [0.2, 0.12] },
    draw: (out, random) => {
      air(out, random, { seconds: 1, pitch: arch(260, 2200, 420, 0.45), loud: swell(0.45, 2.4, 2.2), pan: (t) => t * 1.2 - 0.6, focus: 0.9 });
      air(out, random, { seconds: 1, pitch: arch(90, 420, 120, 0.45), loud: swell(0.45, 2, 2.6), level: 0.9 });
    },
  },
  swish: {
    what: 'a short, light cut through the air. For quick cuts and titles that fly in.',
    ...{ name: 'Kısa hışırtı', seconds: 0.36, hit: 0.16 },
    draw: (out, random) =>
      air(out, random, { seconds: 0.36, pitch: arch(1200, 5200, 2300, 0.45), loud: swell(0.45, 1.8, 2), pan: (t) => t - 0.5, focus: 1.3 }),
  },
  impact: {
    what: 'a dry, heavy hit. For a hard cut or a word that lands.',
    ...{ name: 'Vuruş', seconds: 1.6, hit: 0, room: [0.35, 0.3] },
    draw: (out, random) => {
      tone(out, { seconds: 0.9, pitch: (t) => 44 + 80 * Math.exp(-t * 30), loud: dying(5), level: 0.7 });
      air(out, random, { seconds: 1.1, pitch: slide(420, 70), loud: dying(6), level: 2.6, focus: 0.6 });
      air(out, random, { seconds: 0.12, pitch: slide(3800, 900), loud: dying(9), level: 1.1, focus: 0.6 });
      saturate(out, 1.8);
    },
  },
  boom: {
    what: 'a deep blow with a long tail, as in a film trailer.',
    ...{ name: 'Derin patlama', seconds: 4.5, hit: 0, room: [0.95, 0.55] },
    draw: (out, random) => {
      tone(out, { seconds: 2.4, pitch: (t) => 36 + 50 * Math.exp(-t * 20), loud: dying(5), level: 0.7 });
      air(out, random, { seconds: 4.2, pitch: slide(260, 60), loud: dying(5.5), level: 3, focus: 0.6 });
      air(out, random, { seconds: 0.9, pitch: slide(2400, 200), loud: dying(7), level: 1.2, focus: 0.6 });
      saturate(out, 2);
    },
  },
  riser: {
    what: 'tension that grows for 2.5 seconds and stops. Ends at the moment it is tied to.',
    ...{ name: 'Yükselen gerilim', seconds: 2.6, hit: 2.5 },
    draw: (out, random) => {
      const grows: Course = (t) => (t < 0.96 ? (t / 0.96) ** 2.2 : (1 - t) / 0.04);
      air(out, random, { seconds: 2.6, pitch: slide(350, 7500), loud: grows, focus: 1.4 });
      const pulse: Course = (t) => 0.6 + 0.4 * Math.sin(2 * Math.PI * (4 * t + 14 * t * t));
      for (const [detune, side] of [[1, -0.5], [1.008, 0.5]] as const) {
        tone(out, { seconds: 2.6, pitch: (t) => slide(130, 520)(t) * detune, loud: (t) => grows(t) * pulse(t), level: 0.3, pan: () => side, edge: 0.4 });
      }
    },
  },
  drop: {
    what: 'a tone that falls away. For a joke that fails or energy that leaves.',
    ...{ name: 'Düşüş', seconds: 1.6, hit: 0, room: [0.5, 0.2] },
    draw: (out, random) => {
      tone(out, { seconds: 1.4, pitch: slide(720, 55), loud: (t) => (1 - t) ** 1.3, edge: 0.15 });
      air(out, random, { seconds: 1.2, pitch: slide(4200, 240), loud: dying(4), level: 0.35 });
    },
  },
  pop: {
    what: 'a small bubble bursts. For titles, stickers and counters that appear.',
    ...{ name: 'Pıt', seconds: 0.14, hit: 0 },
    draw: (out) => tone(out, { seconds: 0.12, pitch: (t) => 380 + 900 * Math.min(1, t * 2.6), loud: (t) => (1 - t) ** 2.5 }),
  },
  click: {
    what: 'a mouse button.',
    ...{ name: 'Tık', seconds: 0.16, hit: 0 },
    draw: (out, random) => {
      knock(out, random, 0, 2600, 0.0022, 1);
      knock(out, random, 0.078, 3400, 0.0016, 0.55);
    },
  },
  clock: {
    what: 'a clock that ticks twice a second for four seconds.',
    ...{ name: 'Saat', seconds: 4, hit: 0 },
    draw: (out, random) => {
      for (let tick = 0; tick < 8; tick += 1) {
        const [pitch, level] = tick % 2 === 0 ? [1, 1] : [0.8, 0.75];
        for (const [later, share] of [[0, 1], [0.011, 0.5], [0.03, 0.25]] as const) {
          air(out, random, { from: tick / 2 + later, seconds: 0.004, pitch: () => 5600 * pitch, loud: dying(4), level: level * share, focus: 0.8 });
        }
        knock(out, random, tick / 2, 3100 * pitch, 0.0015, level * 0.4);
      }
    },
  },
  ding: {
    what: 'a small bell, once. For something that is right or done.',
    ...{ name: 'Çan', seconds: 2, hit: 0, room: [0.4, 0.15] },
    draw: (out) => {
      for (const [ratio, level, ring] of BELL) tone(out, { seconds: 1.9, pitch: () => 1318.5 * ratio, loud: dying(ring * 1.3), level });
    },
  },
  shimmer: {
    what: 'tiny bells that rise and glitter. For a magical or a tender moment.',
    ...{ name: 'Parıltı', seconds: 2.6, hit: 0.2, room: [0.7, 0.5] },
    draw: (out, random) => {
      const scale = [0, 2, 4, 7, 9];
      for (let bell = 0; bell < 16; bell += 1) {
        const note = 79 + scale[bell % 5]! + 12 * Math.floor(bell / 5);
        const [pitch, side] = [440 * 2 ** ((note - 69) / 12), random() * 1.4 - 0.7];
        const from = 0.03 + bell * 0.055 + random() * 0.03;
        tone(out, { from, seconds: 1, pitch: () => pitch, loud: dying(6), level: 0.35 + 0.3 * random(), pan: () => side });
      }
    },
  },
  shutter: {
    what: 'a camera takes a picture. For freezes and photos.',
    ...{ name: 'Deklanşör', seconds: 0.3, hit: 0.01 },
    draw: (out, random) => {
      for (const [at, pitch, ring, level] of [[0.004, 4200, 0.006, 1], [0.008, 1100, 0.007, 0.9], [0.1, 3300, 0.008, 0.9], [0.106, 800, 0.008, 0.7]] as const) {
        knock(out, random, at, pitch, ring, level);
      }
      // The curtain runs down between the two clacks.
      air(out, random, { from: 0.02, seconds: 0.1, pitch: slide(2600, 5200), loud: (t) => 0.4 + 0.6 * t, level: 0.35 });
    },
  },
  glitch: {
    what: 'a digital disturbance. Goes with the glitch effect.',
    ...{ name: 'Dijital bozulma', seconds: 0.55, hit: 0 },
    draw: (out, random) => {
      for (let at = 0; at < 0.5; ) {
        const seconds = 0.015 + 0.05 * random();
        const [kind, side] = [random(), random() * 1.2 - 0.6];
        const pitch = 90 * 2 ** (random() * 5);
        if (kind < 0.45) tone(out, { from: at, seconds, pitch: () => pitch, loud: () => 1, level: 0.7, pan: () => side, edge: 1 });
        else if (kind < 0.8) air(out, random, { from: at, seconds, pitch: () => pitch * 6, loud: () => 1, level: 1.4, pan: () => side, focus: 3 });
        at += seconds;
      }
    },
  },
  heartbeat: {
    what: 'a heart that beats twice, slowly. For suspense.',
    ...{ name: 'Kalp atışı', seconds: 2, hit: 0 },
    draw: (out, random) => {
      for (const [at, level] of [[0, 1], [0.26, 0.7], [0.98, 1], [1.24, 0.7]] as const) {
        tone(out, { from: at, seconds: 0.2, pitch: (t) => 45 + 35 * Math.exp(-t * 8), loud: swell(0.12, 1, 3), level });
        air(out, random, { from: at, seconds: 0.16, pitch: () => 110, loud: swell(0.15, 1, 3), level: level * 1.6, focus: 0.8 });
      }
    },
  },
  whistle: {
    what: "a referee's whistle.",
    ...{ name: 'Düdük', seconds: 0.95, hit: 0.02, room: [0.45, 0.18] },
    draw: (out, random) => {
      const blow: Course = (t) => Math.min(1, t * 30) * Math.min(1, (1 - t) * 14);
      // The pea in the whistle covers the hole about forty times a second.
      const trill = (t: number) => Math.sin(2 * Math.PI * 36 * t);
      tone(out, { seconds: 0.8, pitch: (t) => 2850 + 110 * trill(t), loud: (t) => blow(t) * (0.62 + 0.38 * trill(t)), level: 0.8 });
      tone(out, { seconds: 0.8, pitch: (t) => 3120 + 90 * trill(t), loud: (t) => blow(t) * (0.6 - 0.35 * trill(t)), level: 0.35 });
      air(out, random, { seconds: 0.8, pitch: () => 3000, loud: blow, level: 0.35, focus: 2 });
    },
  },
} satisfies Record<string, SoundEffect>;

export type SoundEffectName = keyof typeof EFFECTS;
export const SOUND_EFFECTS = Object.keys(EFFECTS) as SoundEffectName[];
export const isSoundEffect = (name: string): name is SoundEffectName => Object.hasOwn(EFFECTS, name);

/** One line for each effect, for the director. */
export const describeSoundEffects = (): string => SOUND_EFFECTS.map((name) => `${name}: ${EFFECTS[name].what}`).join('\n');

/** Loudness of the loudest twentieth of a second, in dB. High enough to be heard over music. */
const LEVEL = -13;
const CEILING = 0.89;
const STEP = 0.1;

const drawn = new Map<SoundEffectName, Float32Array>();

/** The recording, interleaved. It is the same every time. */
export function drawSoundEffect(name: SoundEffectName): Float32Array {
  const known = drawn.get(name);
  if (known) return known;
  const { seconds, draw, room }: SoundEffect = EFFECTS[name];
  const sound = silence(Math.round(seconds * RATE));
  draw(sound, randomFrom(seedOf(name)));
  if (room) {
    const [size, share] = room;
    const wet = reverberate(sound, size);
    for (const side of [0, 1] as const) sound[side].forEach((_, index) => (sound[side][index]! += wet[side][index]! * share * 3));
  }
  const samples = interleaved(sound);
  drawn.set(name, samples);
  return samples;
}

function interleaved([left, right]: Stereo): Float32Array {
  const samples = new Float32Array(left.length * 2);
  // The tail of a room is cut off by the end of the file, so it fades.
  const fade = Math.min(left.length, Math.round(0.02 * RATE));
  for (let index = 0; index < left.length; index += 1) {
    const gain = Math.min(1, (left.length - index) / fade);
    samples[index * 2] = left[index]! * gain;
    samples[index * 2 + 1] = right[index]! * gain;
  }
  const window = Math.round(RATE / 20) * 2;
  let loudest = 0;
  for (let from = 0; from < samples.length; from += window / 2) {
    const part = samples.subarray(from, from + window);
    loudest = Math.max(loudest, part.reduce((sum, sample) => sum + sample ** 2, 0) / window);
  }
  const gain = gainOf(LEVEL) / Math.sqrt(loudest);
  // Peaks are rounded off instead of turning everything else down.
  return samples.map((sample) => {
    const value = sample * gain;
    const size = Math.abs(value);
    return size < CEILING * 0.7 ? value : Math.sign(value) * CEILING * (0.7 + 0.3 * Math.tanh((size / CEILING - 0.7) / 0.3));
  });
}

/** Every film that uses an effect refers to it by the same id. */
export const soundEffectId = (name: SoundEffectName): string => stableId(`sound-effect/${name}`);

/** An effect as footage, so that it can be placed like any other sound. */
export function soundEffectSource(name: SoundEffectName): Source {
  const { seconds, hit, name: title } = EFFECTS[name];
  const samples = drawSoundEffect(name);
  const level: number[] = [];
  const window = RATE * STEP * 2;
  for (let from = 0; from < samples.length; from += window) {
    const part = samples.subarray(from, from + window);
    level.push(Math.round(clamp(10 * Math.log10(part.reduce((sum, sample) => sum + sample ** 2, 0) / part.length + 1e-12), -90, 0)));
  }
  return {
    ...{ label: name, assetId: soundEffectId(name), name: `Efekt: ${title}`, kind: 'audio', hit },
    media: { kind: 'audio', duration: seconds, hasAudio: true, width: 0, height: 0, fps: 0 },
    analysis: { version: ANALYSIS_VERSION, picture: null, sound: { step: STEP, level, floor: -90, peaks: [] }, music: null },
    listening: null,
  };
}
