import { Limiter, LoudnessMeter } from '../worker/loudness.ts';
import { decayOf, Filter, gainOf, RATE, silence, type Stereo } from './dsp.ts';

/** Lengths of eight paths between walls in samples, without common factors, so no tone sticks out. */
const PATHS = [1433, 1601, 1867, 2053, 2251, 2399, 2617, 2797];
const SMEAR = [113, 162, 241, 399];

/**
 * A room. The sound runs through eight paths that feed each other, and every
 * time around it gets quieter and duller. `size` goes from 0 to 1.
 */
export function reverberate(input: Stereo, size: number): Stereo {
  const length = input[0].length;
  const output = silence(length);
  const seconds = 0.6 + 3.2 * size;
  const paths = PATHS.map((path) => Math.round(path * (0.7 + 0.9 * size)));
  const lines = paths.map((path) => new Float32Array(path + 32));
  const gains = paths.map((path) => 10 ** ((-3 * path) / (seconds * RATE)));
  const damping = 0.28 + 0.22 * size;
  const dull = new Float64Array(8);
  const smears = [0, 1].map(() => SMEAR.map((size) => ({ line: new Float32Array(size), at: 0 })));
  const cuts = [new Filter(220), new Filter(220)] as const;
  const delay = Math.round((0.008 + 0.022 * size) * RATE);
  const taps = new Float64Array(8);

  for (let index = 0; index < length; index += 1) {
    const sent = [0, 0];
    for (const side of [0, 1] as const) {
      cuts[side].process(index >= delay ? input[side][index - delay]! : 0);
      let value = cuts[side].high;
      for (const smear of smears[side]!) {
        const held = smear.line[smear.at]!;
        const next = value - 0.6 * held;
        smear.line[smear.at] = next;
        smear.at = (smear.at + 1) % smear.line.length;
        value = held + 0.6 * next;
      }
      sent[side] = value;
    }
    let sum = 0;
    for (let line = 0; line < 8; line += 1) {
      const buffer = lines[line]!;
      // The walls move by a hair, which keeps the tail from sounding like metal.
      const wander = 8 + 7 * Math.sin((2 * Math.PI * index * (0.31 + 0.07 * line)) / RATE + line);
      const whole = Math.floor(wander);
      const position = (index + buffer.length * 2 - paths[line]! - whole) % buffer.length;
      const previous = (position + buffer.length - 1) % buffer.length;
      const value = buffer[position]! + (buffer[previous]! - buffer[position]!) * (wander - whole);
      dull[line] = value + (dull[line]! - value) * damping;
      taps[line] = dull[line]! * gains[line]!;
      sum += taps[line]!;
    }
    for (let line = 0; line < 8; line += 1) {
      const buffer = lines[line]!;
      buffer[index % buffer.length] = taps[line]! - sum / 4 + sent[line % 2]! * 0.5;
    }
    output[0][index] = 0.5 * (taps[0]! - taps[2]! + taps[4]! - taps[6]! + 0.3 * (taps[1]! - taps[5]!));
    output[1][index] = 0.5 * (taps[1]! - taps[3]! + taps[5]! - taps[7]! + 0.3 * (taps[2]! - taps[6]!));
  }
  return output;
}

/** Repeats that jump from side to side and lose their brightness on the way. */
export function echo(input: Stereo, seconds: number, feedback: number): Stereo {
  const length = input[0].length;
  const output = silence(length);
  const delay = Math.max(1, Math.round(seconds * RATE));
  const dull = [new Filter(3600), new Filter(3600)] as const;
  const cut = [new Filter(320), new Filter(320)] as const;
  for (let index = delay; index < length; index += 1) {
    const before = index - delay;
    const heard = [0.5 * (input[0][before]! + input[1][before]!) + feedback * output[1][before]!, feedback * output[0][before]!];
    for (const side of [0, 1] as const) {
      dull[side].process(heard[side]!);
      cut[side].process(dull[side].low);
      output[side][index] = cut[side].high;
    }
  }
  return output;
}

/** Spreads a recording made with one microphone over the room. Played on one speaker it sounds as before. */
export function widen([left, right]: Stereo, amount: number): void {
  if (amount === 0) return;
  const delays = [Math.round(0.0113 * RATE), Math.round(0.0171 * RATE)] as const;
  const held = new Float32Array(1024);
  const cut = new Filter(280);
  for (let index = 0; index < left.length; index += 1) {
    held[index % 1024] = 0.5 * (left[index]! + right[index]!);
    cut.process(held[(index + 1024 - delays[0]) % 1024]! - 0.7 * held[(index + 1024 - delays[1]) % 1024]!);
    left[index]! += amount * cut.high;
    right[index]! -= amount * cut.high;
  }
}

/** Share of the energy above `BRIGHT` hertz that finished music usually has, in dB. */
const USUAL = -9;
const BRIGHT = 1500;

/** Brings the bright part of a mix closer to what is usual next to the rest, by a few decibels at most. */
export function balance(sound: Stereo): void {
  const split = () => [new Filter(BRIGHT), new Filter(BRIGHT)] as const;
  let [all, bright] = [0, 0];
  const measuring = split();
  for (const side of [0, 1] as const) {
    for (const sample of sound[side]) {
      measuring[side].process(sample);
      all += sample ** 2;
      bright += measuring[side].high ** 2;
    }
  }
  if (all === 0) return;
  const gain = gainOf(Math.max(-3, Math.min(4, 0.6 * (USUAL - 10 * Math.log10(bright / all + 1e-9))))) - 1;
  const changing = split();
  for (const side of [0, 1] as const) {
    const channel = sound[side];
    for (let index = 0; index < channel.length; index += 1) {
      changing[side].process(channel[index]!);
      channel[index]! += changing[side].high * gain;
    }
  }
}

/** A filter that closes with `openness` from 1 (everything) to 0 (only what is deep), which may change over time. */
export function tone(sound: Stereo, openness: Float32Array | number): void {
  if (openness === 1) return;
  const at = (index: number) => (typeof openness === 'number' ? openness : openness[index]!);
  for (const channel of sound) {
    const [first, second] = [new Filter(20_000), new Filter(20_000, 0.8)];
    for (let index = 0; index < channel.length; index += 1) {
      const open = at(index);
      if (index % 32 === 0) {
        const cutoff = 160 * 125 ** open;
        first.set(cutoff);
        second.set(cutoff, 0.8);
      }
      first.process(channel[index]!);
      second.process(first.low);
      // Fully open means untouched.
      const wet = Math.min(1, (1 - open) * 20);
      channel[index] = channel[index]! * (1 - wet) + second.low * wet;
    }
  }
}

/** Loudness of the parts in which something can be heard, in LUFS. Null for silence. */
export function loudnessOf(sound: Stereo): number | null {
  const meter = new LoudnessMeter();
  const block = new Float32Array(RATE / 5);
  for (let from = 0; from < sound[0].length; from += block.length / 2) {
    block.fill(0);
    for (let index = 0; index < block.length / 2; index += 1) {
      block[index * 2] = sound[0][from + index] ?? 0;
      block[index * 2 + 1] = sound[1][from + index] ?? 0;
    }
    meter.add(block);
  }
  return meter.result();
}

/** Turns down what sticks out, so that the parts of a mix sound like one piece. */
export function compress(sound: Stereo, { threshold, ratio, attack, release }: { threshold: number; ratio: number; attack: number; release: number }): void {
  const [left, right] = sound;
  const [rise, fall] = [decayOf(attack), decayOf(release)];
  const slope = 1 / ratio - 1;
  let [level, gain] = [0, 1];
  for (let index = 0; index < left.length; index += 1) {
    const power = Math.max(left[index]! ** 2, right[index]! ** 2);
    level = power + (level - power) * (power > level ? rise : fall);
    if (index % 8 === 0) {
      const over = 10 * Math.log10(level + 1e-12) - threshold;
      gain = over > 0 ? gainOf(over * slope) : 1;
    }
    left[index]! *= gain;
    right[index]! *= gain;
  }
}

/** Rounds the peaks off, which adds a little warmth. */
export function saturate(sound: Stereo, drive: number): void {
  const scale = 1 / Math.tanh(drive);
  for (const channel of sound) {
    for (let index = 0; index < channel.length; index += 1) channel[index] = Math.tanh(channel[index]! * drive) * scale;
  }
}

/** The finished recording, interleaved, at the given loudness and without a sample that is too loud. */
export function finish(sound: Stereo, loudness: number): Float32Array {
  const [left, right] = sound;
  const measured = loudnessOf(sound);
  const limiter = new Limiter(measured === null ? 1 : gainOf(loudness - measured));
  const samples = new Float32Array((left.length + Limiter.DELAY) * 2);
  for (let index = 0; index < left.length; index += 1) {
    samples[index * 2] = left[index]!;
    samples[index * 2 + 1] = right[index]!;
  }
  limiter.process(samples);
  return samples.subarray(Limiter.DELAY * 2);
}
