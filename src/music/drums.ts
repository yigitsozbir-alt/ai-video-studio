import { decayOf, Filter, RATE, type Stereo } from './dsp.ts';

/** A stroke on a drum. `until` is when the hand comes down again, for cymbals that are choked. */
export interface Stroke {
  start: number;
  strength: number;
  until: number;
}

export type Drum = (out: Stereo, stroke: Stroke, random: () => number) => void;

interface Body {
  /** Hertz at the end of the stroke, and how far above it begins. */
  pitch: number;
  drop: number;
  dropTime: number;
  ring: number;
  drive: number;
  click?: number;
  level?: number;
}

/** A skin that is struck: a sine that falls into its pitch, with the click of the stick in front. */
const skin =
  ({ pitch, drop, dropTime, ring, drive, click = 0, level = 0.8 }: Body): Drum =>
  ([left, right], { start, strength }, random) => {
    const from = Math.round(start * RATE);
    const total = Math.min(Math.round(ring * 6 * RATE), left.length - from);
    const [decay, bend, snap] = [decayOf(ring), decayOf(dropTime), decayOf(0.0025)];
    const filter = new Filter(2500);
    let [phase, body, fall, tick] = [0, 1, 1, 1];
    for (let index = 0; index < total; index += 1) {
      filter.process(random() * 2 - 1);
      const wave = Math.tanh(Math.sin(2 * Math.PI * phase) * drive * (0.3 + 0.7 * body)) / Math.tanh(drive);
      const value = (wave * body + filter.high * tick * click) * strength * level * Math.min(1, index / 24);
      left[from + index]! += value;
      right[from + index]! += value;
      phase = (phase + (pitch * (1 + drop * fall)) / RATE) % 1;
      body *= decay;
      fall *= bend;
      tick *= snap;
    }
  };

interface Rattle {
  /** Two tones of the drum itself. */
  tones: readonly [number, number];
  toneRing: number;
  toneLevel: number;
  noiseRing: number;
  low: number;
  high: number;
  level?: number;
}

const snare =
  ({ tones, toneRing, toneLevel, noiseRing, low, high, level = 0.6 }: Rattle): Drum =>
  ([left, right], { start, strength }, random) => {
    const from = Math.round(start * RATE);
    const total = Math.min(Math.round(Math.max(noiseRing, toneRing) * 6 * RATE), left.length - from);
    const [toneDecay, noiseDecay, bend] = [decayOf(toneRing), decayOf(noiseRing), decayOf(0.012)];
    const filters = [
      [new Filter(low), new Filter(high)],
      [new Filter(low), new Filter(high)],
    ] as const;
    let [first, second, tone, noise, fall] = [0, 0, 1, 1, 1];
    for (let index = 0; index < total; index += 1) {
      const body = (Math.sin(2 * Math.PI * first) + 0.6 * Math.sin(2 * Math.PI * second)) * tone * toneLevel;
      const gain = strength * level * Math.min(1, index / 16);
      const shared = random() * 2 - 1;
      [left, right].forEach((channel, side) => {
        const [cut, dull] = filters[side as 0 | 1];
        cut.process(0.6 * shared + 0.5 * (random() * 2 - 1));
        dull.process(cut.high);
        channel[from + index]! += Math.tanh(1.4 * (body + dull.low * noise)) * gain;
      });
      first = (first + (tones[0] * (1 + 0.5 * fall)) / RATE) % 1;
      second = (second + (tones[1] * (1 + 0.5 * fall)) / RATE) % 1;
      tone *= toneDecay;
      noise *= noiseDecay;
      fall *= bend;
    }
  };

/** Several hands that do not meet at exactly the same moment. */
const clap =
  (pitch: number, ring: number, level = 0.9): Drum =>
  ([left, right], { start, strength }, random) => {
    const from = Math.round(start * RATE);
    const total = Math.min(Math.round(ring * 6 * RATE), left.length - from);
    const hands = [0, 0.0105, 0.021, 0.03].map((second) => Math.round(second * RATE));
    const [quick, slow] = [decayOf(0.0045), decayOf(ring)];
    const filters = [new Filter(pitch, 1.3), new Filter(pitch * 1.06, 1.3)] as const;
    let burst = 0;
    for (let index = 0; index < total; index += 1) {
      const hand = hands.indexOf(index);
      if (hand !== -1) burst = 1;
      const tail = index >= hands[3]!;
      [left, right].forEach((channel, side) => {
        const filter = filters[side as 0 | 1];
        filter.process(random() * 2 - 1);
        channel[from + index]! += filter.band * burst * strength * level * (tail ? 0.8 : 1);
      });
      burst *= tail ? slow : quick;
    }
  };

/** Tones of six squares that do not belong together sound like metal. */
const METAL = [205.3, 304.4, 369.6, 522.7, 540, 800];

interface Plate {
  ring: number;
  cut: number;
  /** Share of plain noise. */
  air: number;
  pitch?: number;
  level?: number;
  attack?: number;
  pan?: number;
}

const metal =
  ({ ring, cut, air, pitch = 1.6, level = 0.35, attack = 0.0005, pan = 0 }: Plate): Drum =>
  ([left, right], { start, strength, until }, random) => {
    const from = Math.round(start * RATE);
    const choke = Math.round((until - start) * RATE);
    const total = Math.min(Math.round(ring * 6 * RATE), choke + Math.round(0.03 * RATE), left.length - from);
    const [decay, choked] = [decayOf(ring), decayOf(0.006)];
    const filters = [new Filter(cut), new Filter(cut)] as const;
    const soft = [new Filter(11_500), new Filter(11_500)] as const;
    const phases = METAL.map(() => random());
    const steps = METAL.map((frequency) => (frequency * pitch) / RATE);
    const gains = [Math.min(1, 1 - pan), Math.min(1, 1 + pan)];
    let body = 1;
    for (let index = 0; index < total; index += 1) {
      let ringing = 0;
      for (let part = 0; part < 6; part += 1) {
        const phase = (phases[part]! + steps[part]!) % 1;
        phases[part] = phase;
        ringing += phase < 0.5 ? 1 : -1;
      }
      const gain = body * strength * level * Math.min(1, index / (attack * RATE + 1));
      [left, right].forEach((channel, side) => {
        const filter = filters[side as 0 | 1];
        filter.process((1 - air) * ringing * 0.3 + air * (random() * 2 - 1));
        soft[side as 0 | 1].process(filter.high);
        channel[from + index]! += soft[side as 0 | 1].low * gain * gains[side]!;
      });
      body *= index < choke ? decay : choked;
    }
  };

/** A short noise of one colour: shakers, snapping fingers, sticks on an edge. */
const puff =
  ({ pitch, resonance, attack, ring, level, pan = 0 }: { pitch: number; resonance: number; attack: number; ring: number; level: number; pan?: number }): Drum =>
  ([left, right], { start, strength }, random) => {
    const from = Math.round(start * RATE);
    const rise = Math.max(1, Math.round(attack * RATE));
    const total = Math.min(rise + Math.round(ring * 6 * RATE), left.length - from);
    const decay = decayOf(ring);
    const filter = new Filter(pitch, resonance);
    let body = 1;
    for (let index = 0; index < total; index += 1) {
      filter.process(random() * 2 - 1);
      const value = filter.band * strength * level * (index < rise ? index / rise : body);
      if (index >= rise) body *= decay;
      left[from + index]! += value * Math.min(1, 1 - pan);
      right[from + index]! += value * Math.min(1, 1 + pan);
    }
  };

const RIM = skin({ pitch: 480, drop: 1.4, dropTime: 0.004, ring: 0.013, drive: 2, click: 1.2, level: 0.5 });
const SNAP = puff({ pitch: 2100, resonance: 3, attack: 0.001, ring: 0.022, level: 1.6 });
const SHAKER = puff({ pitch: 6500, resonance: 0.9, attack: 0.018, ring: 0.022, level: 0.5, pan: 0.25 });
const CRASH = metal({ ring: 0.75, cut: 3800, air: 0.65, pitch: 2.1, level: 0.42 });

/** Everything that is synthesized. What a kit does not have here is played by the recorded drums. */
export const BUILT_KITS = {
  club: {
    kick: skin({ pitch: 49, drop: 4.2, dropTime: 0.022, ring: 0.16, drive: 2.4, click: 0.35 }),
    snare: snare({ tones: [188, 331], toneRing: 0.055, toneLevel: 0.5, noiseRing: 0.09, low: 1100, high: 9500 }),
    clap: clap(1250, 0.085),
    rim: RIM,
    snap: SNAP,
    hat: metal({ ring: 0.022, cut: 8200, air: 0.55 }),
    open_hat: metal({ ring: 0.13, cut: 7400, air: 0.55 }),
    ride: metal({ ring: 0.28, cut: 6200, air: 0.25, pitch: 2.6, level: 0.22, pan: 0.2 }),
    crash: CRASH,
    shaker: SHAKER,
    tom_low: skin({ pitch: 84, drop: 0.9, dropTime: 0.05, ring: 0.14, drive: 1.5, click: 0.12, level: 0.65 }),
    tom_mid: skin({ pitch: 118, drop: 0.9, dropTime: 0.045, ring: 0.12, drive: 1.5, click: 0.12, level: 0.65 }),
    tom_high: skin({ pitch: 164, drop: 0.9, dropTime: 0.04, ring: 0.1, drive: 1.5, click: 0.12, level: 0.65 }),
  },
  trap: {
    kick: skin({ pitch: 46, drop: 5, dropTime: 0.014, ring: 0.24, drive: 2, click: 0.25 }),
    snare: snare({ tones: [205, 372], toneRing: 0.04, toneLevel: 0.55, noiseRing: 0.075, low: 1700, high: 12_000, level: 0.62 }),
    clap: clap(1500, 0.065),
    rim: RIM,
    snap: SNAP,
    hat: metal({ ring: 0.014, cut: 9000, air: 0.5, level: 0.34 }),
    open_hat: metal({ ring: 0.11, cut: 8200, air: 0.5, level: 0.32 }),
    ride: metal({ ring: 0.28, cut: 6200, air: 0.25, pitch: 2.6, level: 0.22, pan: 0.2 }),
    crash: CRASH,
    shaker: SHAKER,
    tom_low: skin({ pitch: 70, drop: 1.4, dropTime: 0.05, ring: 0.2, drive: 1.6, level: 0.6 }),
    tom_mid: skin({ pitch: 98, drop: 1.4, dropTime: 0.045, ring: 0.17, drive: 1.6, level: 0.6 }),
    tom_high: skin({ pitch: 138, drop: 1.4, dropTime: 0.04, ring: 0.14, drive: 1.6, level: 0.6 }),
  },
  lofi: {
    kick: skin({ pitch: 54, drop: 2.2, dropTime: 0.02, ring: 0.1, drive: 1.6, click: 0.08, level: 0.75 }),
    snare: snare({ tones: [172, 290], toneRing: 0.05, toneLevel: 0.6, noiseRing: 0.06, low: 700, high: 4200, level: 0.5 }),
    clap: clap(1000, 0.055, 0.7),
    rim: skin({ pitch: 420, drop: 1.2, dropTime: 0.004, ring: 0.015, drive: 1.5, click: 0.7, level: 0.42 }),
    snap: SNAP,
    hat: metal({ ring: 0.018, cut: 6200, air: 0.7, level: 0.2 }),
    open_hat: metal({ ring: 0.09, cut: 5600, air: 0.7, level: 0.2 }),
    shaker: puff({ pitch: 4800, resonance: 0.9, attack: 0.02, ring: 0.02, level: 0.42, pan: 0.25 }),
  },
  cinematic: {
    kick: skin({ pitch: 38, drop: 2.4, dropTime: 0.045, ring: 0.42, drive: 2.2, click: 0.2, level: 0.9 }),
    snare: snare({ tones: [142, 228], toneRing: 0.1, toneLevel: 0.7, noiseRing: 0.16, low: 600, high: 6500, level: 0.6 }),
    clap: clap(900, 0.16),
    crash: metal({ ring: 1.1, cut: 3000, air: 0.7, pitch: 1.7, level: 0.4 }),
    tom_low: skin({ pitch: 62, drop: 0.7, dropTime: 0.06, ring: 0.3, drive: 1.8, click: 0.25, level: 0.85 }),
    tom_mid: skin({ pitch: 86, drop: 0.7, dropTime: 0.055, ring: 0.26, drive: 1.8, click: 0.25, level: 0.85 }),
    tom_high: skin({ pitch: 124, drop: 0.7, dropTime: 0.05, ring: 0.2, drive: 1.8, click: 0.25, level: 0.8 }),
  },
} satisfies Record<string, Record<string, Drum>>;
