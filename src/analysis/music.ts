import type { MusicMeasures } from '../core/analysis.ts';
import { Spectrum } from './fft.ts';
import { median } from './motion-field.ts';
import { RATE, type SoundFile } from './sound-file.ts';

const WINDOW = 1024;
const HOP = 160;
/** Measurements per second. */
const FRAMES = RATE / HOP;
const BANDS = 36;
/** Bands below this one hold the bass drum and the bass. */
const LOW_BANDS = 7;
/** An onset shows up this long before the middle of the window reaches it. */
const EARLY = 0.012;

const SLOWEST = 60 / 60;
const FASTEST = 60 / 190;
/** How strictly the beats keep their distance. */
const TIGHTNESS = 100;

interface Envelopes {
  /** How much new sound starts in every frame. */
  onset: Float32Array;
  low: Float32Array;
  /** Loudness in dB. */
  level: Float32Array;
  /** `BANDS` values for every frame. */
  bands: Float32Array;
}

/** Finds the beats of a track. Null when it is too short to have any. */
export async function measureMusic(sound: SoundFile): Promise<MusicMeasures | null> {
  if (sound.seconds < 6) return null;
  const envelopes = await listen(sound);
  const { onset, low } = envelopes;
  const { period, confidence } = findPeriod(onset);
  // The bass drum tells the beat from the notes in between.
  const pulse = onset.map((value, index) => value + 0.7 * low[index]!);
  const beats = onBeat(evenGrid(pulse, period) ?? track(pulse, period), pulse);
  if (beats.length < 8) return null;
  const firstDownbeat = findDownbeat(beats, envelopes);
  const distances = beats.slice(1).map((beat, index) => beat - beats[index]!);
  return {
    tempo: Math.round(((60 * FRAMES) / median(distances)) * 100) / 100,
    confidence: Math.round(confidence * 100) / 100,
    beats: beats.map((beat) => Math.round(Math.max(0, secondsOf(beat)) * 1000) / 1000),
    firstDownbeat,
    sections: findSections(beats, firstDownbeat, envelopes, sound.seconds),
  };
}

const secondsOf = (frame: number) => frame / FRAMES + WINDOW / 2 / RATE - EARLY;

/** Lower edge of every band, as a position in the spectrum. */
const EDGES = Array.from({ length: BANDS + 1 }, (_, band) => ((45 * (7600 / 45) ** (band / BANDS)) / RATE) * WINDOW);

async function listen(sound: SoundFile): Promise<Envelopes> {
  const count = Math.max(1, Math.floor((sound.length - WINDOW) / HOP));
  const spectrum = new Spectrum(WINDOW);
  const strength = new Float32Array(WINDOW / 2);
  const bands = new Float32Array(count * BANDS);
  const level = new Float32Array(count);
  const batch = 2000;
  for (let first = 0; first < count; first += batch) {
    const frames = Math.min(batch, count - first);
    const samples = await sound.read(first * HOP, frames * HOP + WINDOW);
    for (let frame = 0; frame < frames; frame += 1) {
      const piece = samples.subarray(frame * HOP, frame * HOP + WINDOW);
      spectrum.of(piece, strength);
      let power = 0;
      for (const sample of piece) power += sample * sample;
      level[first + frame] = 10 * Math.log10(power / WINDOW + 1e-9);
      for (let band = 0; band < BANDS; band += 1) {
        const [from, to] = [EDGES[band]!, EDGES[band + 1]!];
        let sum = 0;
        const last = Math.max(Math.floor(from), Math.ceil(to) - 1);
        for (let bin = Math.floor(from); bin <= last; bin += 1) sum = Math.max(sum, strength[bin]!);
        bands[(first + frame) * BANDS + band] = Math.log1p(8 * sum);
      }
    }
  }

  const onset = new Float32Array(count);
  const low = new Float32Array(count);
  const lag = 2;
  for (let frame = lag; frame < count; frame += 1) {
    for (let band = 0; band < BANDS; band += 1) {
      const now = bands[frame * BANDS + band]!;
      // A tone that only wavers a little in pitch is no new sound.
      let before = bands[(frame - lag) * BANDS + band]!;
      if (band > 0) before = Math.max(before, bands[(frame - lag) * BANDS + band - 1]!);
      if (band < BANDS - 1) before = Math.max(before, bands[(frame - lag) * BANDS + band + 1]!);
      const rise = Math.max(0, now - before);
      onset[frame]! += rise;
      if (band < LOW_BANDS) low[frame]! += Math.max(0, now - bands[(frame - lag) * BANDS + band]!);
    }
  }
  return { onset: normalize(onset), low: normalize(low), level, bands };
}

/** Takes away the average of the surroundings and brings the peaks of quiet parts up to those of loud ones. */
function normalize(values: Float32Array): Float32Array {
  const reach = Math.round(FRAMES * 0.6);
  const result = new Float32Array(values.length);
  let [sum, squares, count] = [0, 0, 0];
  let overall = 0;
  for (const value of values) overall += value * value;
  overall = Math.sqrt(overall / values.length) || 1;
  for (let ahead = 0; ahead < reach && ahead < values.length; ahead += 1) {
    sum += values[ahead]!;
    squares += values[ahead]! ** 2;
    count += 1;
  }
  for (let index = 0; index < values.length; index += 1) {
    if (index + reach < values.length) {
      sum += values[index + reach]!;
      squares += values[index + reach]! ** 2;
      count += 1;
    }
    if (index - reach - 1 >= 0) {
      sum -= values[index - reach - 1]!;
      squares -= values[index - reach - 1]! ** 2;
      count -= 1;
    }
    const mean = sum / count;
    const spread = Math.sqrt(Math.max(0, squares / count - mean * mean));
    result[index] = Math.max(0, values[index]! - mean) / (spread + 0.15 * overall);
  }
  return result;
}

/** The most likely distance between beats, in frames. */
function findPeriod(onset: Float32Array): { period: number; confidence: number } {
  const multiples = [1, 2, 3, 4, 8];
  const longest = Math.min(onset.length - 1, Math.ceil(SLOWEST * FRAMES * 8) + 2);
  const similar = new Float32Array(longest + 1);
  for (let lag = 0; lag <= longest; lag += 1) {
    let sum = 0;
    for (let index = lag; index < onset.length; index += 1) sum += onset[index]! * onset[index - lag]!;
    similar[lag] = sum / (onset.length - lag);
  }
  let mean = 0;
  for (const value of onset) mean += value / onset.length;
  const [bottom, top] = [mean * mean, similar[0]!];
  const at = (lag: number) => {
    const below = Math.floor(lag);
    if (below + 1 > longest) return bottom;
    const value = similar[below]! + (similar[below + 1]! - similar[below]!) * (lag - below);
    return value;
  };

  let best = { score: -Infinity, period: 0.5 * FRAMES, raw: 0 };
  for (let period = FASTEST * FRAMES; period <= SLOWEST * FRAMES; period += 0.05) {
    let [sum, weight] = [0, 0];
    for (const multiple of multiples) {
      if (multiple * period + 1 > longest) continue;
      sum += (at(multiple * period) - bottom) / multiple ** 0.5;
      weight += 1 / multiple ** 0.5;
    }
    const raw = weight === 0 ? 0 : sum / weight;
    // Listeners feel most music somewhere around 120 beats per minute.
    const score = raw * Math.exp(-0.5 * (Math.log2(period / (0.5 * FRAMES)) / 0.8) ** 2);
    if (score > best.score) best = { score, period, raw };
  }
  return { period: best.period, confidence: Math.max(0, Math.min(1, (best.raw / Math.max(1e-6, top - bottom)) * 1.6)) };
}

/** Picks the row of onsets that is strong and evenly spaced at the same time (Ellis, 2007). */
function track(onset: Float32Array, period: number): number[] {
  const smooth = blur(onset, period / 32);
  const score = new Float32Array(onset.length);
  const previous = new Int32Array(onset.length).fill(-1);
  const [nearest, farthest] = [Math.round(period / 2), Math.round(period * 2)];
  const costs = Float32Array.from({ length: farthest + 1 }, (_, lag) =>
    lag < nearest ? Infinity : TIGHTNESS * Math.log(lag / period) ** 2,
  );
  for (let index = 0; index < onset.length; index += 1) {
    let best = 0;
    for (let lag = nearest; lag <= farthest && lag <= index; lag += 1) {
      const value = score[index - lag]! - costs[lag]!;
      if (value > best) {
        best = value;
        previous[index] = index - lag;
      }
    }
    score[index] = smooth[index]! + best;
  }
  let last = Math.max(0, onset.length - Math.round(period * 1.5));
  for (let index = last; index < onset.length; index += 1) if (score[index]! > score[last]!) last = index;
  const beats: number[] = [];
  for (let index = last; index >= 0; index = previous[index]!) beats.push(index);
  return beats.reverse();
}

function blur(values: Float32Array, width: number): Float32Array {
  const reach = Math.max(1, Math.ceil(width * 3));
  const weights = Array.from({ length: 2 * reach + 1 }, (_, i) => Math.exp(-0.5 * ((i - reach) / width) ** 2));
  return values.map((_, index) => {
    let sum = 0;
    for (let near = -reach; near <= reach; near += 1) sum += (values[index + near] ?? 0) * weights[near + reach]!;
    return sum;
  });
}

/**
 * Most music is played to a click. When a perfectly even grid meets nearly as
 * many onsets as beats that may wander, the grid is right: it does not get lost
 * in a quiet or syncopated part, and is more exact than the single beats.
 */
function evenGrid(pulse: Float32Array, period: number): number[] | null {
  const smooth = blur(pulse, 1);
  const count = Math.floor(pulse.length / period);
  const strength = (step: number, offset: number) => {
    let sum = 0;
    let beats = 0;
    for (let at = offset; at < smooth.length; at += step) {
      sum += smooth[Math.round(at)]!;
      beats += 1;
    }
    return sum / beats;
  };
  let best = { strength: 0, step: period, offset: 0 };
  for (let step = period * 0.975; step <= period * 1.025; step += 0.7 / count) {
    for (let offset = 0; offset < step; offset += 1) {
      const value = strength(step, offset);
      if (value > best.strength) best = { strength: value, step, offset };
    }
  }
  const free = track(pulse, period);
  const wandering = free.reduce((sum, beat) => sum + smooth[beat]!, 0) / Math.max(1, free.length);
  if (best.strength < 0.72 * wandering) return null;
  return Array.from({ length: Math.ceil((pulse.length - best.offset) / best.step) }, (_, index) => best.offset + best.step * index);
}

/** Moves beats that sit exactly between the strong ones. */
function onBeat(beats: number[], pulse: Float32Array): number[] {
  const strongest = (at: number) => {
    let value = 0;
    for (let near = -2; near <= 2; near += 1) value = Math.max(value, pulse[Math.round(at) + near] ?? 0);
    return value;
  };
  const between = beats.slice(1).map((beat, index) => (beat + beats[index]!) / 2);
  const average = (places: number[]) => places.reduce((sum, at) => sum + strongest(at), 0) / Math.max(1, places.length);
  return average(between) > 1.15 * average(beats) ? between : beats;
}

/** Bars start where the bass comes in and the harmony changes. */
function findDownbeat(beats: number[], { low, bands }: Envelopes): number {
  const bass = beats.map((beat) => {
    let strongest = 0;
    for (let near = -4; near <= 4; near += 1) strongest = Math.max(strongest, low[Math.round(beat) + near] ?? 0);
    return strongest;
  });
  const colors = averages(beats, bands);
  const change = colors.map((color, index) => (index === 0 ? 0 : difference(color, colors[index - 1]!)));
  const scores = [0, 1, 2, 3].map((phase) => {
    const members = beats.map((_, index) => index).filter((index) => index > 0 && index % 4 === phase);
    const average = (values: number[]) => members.reduce((sum, index) => sum + values[index]!, 0) / Math.max(1, members.length);
    return average(relative(bass)) + average(relative(change));
  });
  return scores.indexOf(Math.max(...scores));
}

/** Average spectrum from every beat to the next. */
function averages(beats: number[], bands: Float32Array): Float32Array[] {
  const frames = bands.length / BANDS;
  return beats.map((beat, index) => {
    const from = Math.max(0, Math.round(beat));
    const to = Math.min(frames, Math.max(from + 1, Math.round(beats[index + 1] ?? frames)));
    const average = new Float32Array(BANDS);
    for (let frame = from; frame < to; frame += 1) {
      for (let band = 0; band < BANDS; band += 1) average[band]! += bands[frame * BANDS + band]! / (to - from);
    }
    return average;
  });
}

function difference(a: Float32Array, b: Float32Array): number {
  let sum = 0;
  for (let index = 0; index < a.length; index += 1) sum += Math.abs(a[index]! - b[index]!);
  return sum;
}

function relative(values: number[]): number[] {
  const mean = values.reduce((sum, value) => sum + value, 0) / values.length;
  const spread = Math.sqrt(values.reduce((sum, value) => sum + (value - mean) ** 2, 0) / values.length) || 1;
  return values.map((value) => (value - mean) / spread);
}

const SHORTEST_SECTION = 4;

/** Splits the track where its sound changes, at the beginning of a bar. */
function findSections(beats: number[], downbeat: number, { level, bands }: Envelopes, duration: number): MusicMeasures['sections'] {
  const bars = beats.filter((_, index) => index % 4 === downbeat);
  if (bars.length < 2) return [{ start: 0, end: duration, energy: 1 }];
  const colors = averages(bars, bands);
  const loudness = bars.map((bar, index) => {
    const [from, to] = [Math.max(0, Math.round(bar)), Math.min(level.length, Math.round(bars[index + 1] ?? level.length))];
    let power = 0;
    for (let frame = from; frame < to; frame += 1) power += 10 ** (level[frame]! / 10);
    return 10 * Math.log10(power / Math.max(1, to - from) + 1e-9);
  });

  const novelty = bars.map((_, bar) => {
    if (bar < SHORTEST_SECTION / 2 || bar > bars.length - SHORTEST_SECTION / 2) return 0;
    const [before, after] = [
      colors.slice(Math.max(0, bar - SHORTEST_SECTION), bar),
      colors.slice(bar, bar + SHORTEST_SECTION),
    ];
    return difference(meanOf(before), meanOf(after));
  });
  const usual = median(novelty.filter((value) => value > 0));
  const starts = [0];
  const strongest = novelty
    .map((value, bar) => ({ value, bar }))
    .filter(({ value }) => value > 1.6 * usual && value > 3)
    .toSorted((a, b) => b.value - a.value);
  for (const { bar } of strongest) {
    if ([...starts, bars.length].every((start) => Math.abs(start - bar) >= SHORTEST_SECTION)) starts.push(bar);
  }
  starts.sort((a, b) => a - b);

  const usable = loudness.toSorted((a, b) => a - b);
  const [quiet, loud] = [usable[Math.floor(usable.length * 0.05)]!, usable[Math.floor(usable.length * 0.95)]!];
  return starts.map((start, index) => {
    const next = starts[index + 1];
    const inside = loudness.slice(start, next);
    const mean = inside.reduce((sum, value) => sum + value, 0) / inside.length;
    // Tracks that are equally loud from start to end have full energy everywhere.
    const energy = loud - quiet < 2 ? 1 : (mean - quiet) / (loud - quiet);
    return {
      start: index === 0 ? 0 : Math.round(secondsOf(bars[start]!) * 1000) / 1000,
      end: next === undefined ? Math.round(duration * 1000) / 1000 : Math.round(secondsOf(bars[next]!) * 1000) / 1000,
      energy: Math.round(Math.max(0, Math.min(1, energy)) * 100) / 100,
    };
  });
}

function meanOf(rows: Float32Array[]): Float32Array {
  const mean = new Float32Array(BANDS);
  for (const row of rows) row.forEach((value, index) => (mean[index]! += value / rows.length));
  return mean;
}
