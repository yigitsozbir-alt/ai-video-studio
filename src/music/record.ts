import { cutLows, gainOf, randomFrom, RATE, seedOf, silence, type Stereo } from './dsp.ts';
import { balance, compress, echo, finish, loudnessOf, reverberate, saturate, tone, widen } from './effects.ts';
import { DRUM_NAMES, drumNote, type Role } from './instruments.ts';
import { METERS } from './pattern.ts';
import type { Performance, PlayedPart, Ramp } from './perform.ts';
import { playRecorded } from './recorded.ts';
import { SYNTHS } from './synth.ts';

/** Loudness of a finished piece in LUFS, which is what music services play at. */
export const LOUDNESS = -14;

/** Loudness of every kind of part before the piece is brought to its own, in LUFS. */
const BALANCE: Record<Exclude<Role, 'effect'>, number> = { bass: -20, chords: -23, pad: -26, melody: -20 };
/** Effects and drums keep their own level, so a single soft shaker does not become a thunder. */
const DRUM_GAIN = { built: 0.34, recorded: 0.62 };
const EFFECT_GAIN = 0.4;
/** How far a recorded instrument is spread over the room. Synthesizers are wide already. */
const WIDTH: Record<Role, number> = { bass: 0, chords: 0.32, pad: 0.42, melody: 0.12, effect: 0 };

export interface Recorded {
  /** Interleaved stereo at 48 kHz. */
  samples: Float32Array;
  seconds: number;
  /** LUFS of every section. */
  loudness: Array<number | null>;
}

/** Plays and mixes a whole piece. */
export async function record(performance: Performance, { signal }: { signal: AbortSignal }): Promise<Recorded> {
  const { score, parts, drums, seconds, bar } = performance;
  const space = score.space ?? 0.4;
  const length = Math.ceil((seconds + 1.4 + 2.6 * space) * RATE);
  const [dry, room, repeats] = [silence(length), silence(length), silence(length)];
  const kicks = (drums.strokes.get('kick') ?? []).map(({ start }) => start);
  const meter = METERS[score.meter];
  const beat = bar / meter.length;
  const hasBass = parts.some(({ instrument }) => instrument.role === 'bass');

  for (const played of parts) {
    signal.throwIfAborted();
    const { part, instrument } = played;
    const sound = await play(played, length, `${score.title}/${part.name}`);
    const isBass = instrument.role === 'bass';
    // Only one thing at a time can be deep, or everything turns to mud.
    if (!isBass && instrument.role !== 'effect') cutLows(sound, hasBass ? 110 : 38);
    if (typeof instrument.sound !== 'string') widen(sound, WIDTH[instrument.role]);
    level(sound, instrument.role);
    tone(sound, played.tone.every(({ from, to }) => from === 1 && to === 1) ? 1 : curve(played.tone, length, (value) => value));
    const push = Math.max(score.pump ?? 0, isBass ? 0.25 : 0);
    const loud = curve(played.volume, length, volumeGain);
    if (push > 0 && instrument.role !== 'effect') pump(loud, kicks, push, Math.min(0.34, beat * 0.9));
    add(sound, loud, part.pan ?? 0, [
      [dry, 1],
      [room, part.reverb ?? instrument.reverb],
      [repeats, part.echo ?? instrument.echo ?? 0],
    ]);
    await breathe();
  }

  if (drums.strokes.size > 0) {
    signal.throwIfAborted();
    const sound = await playDrums(performance, length);
    if (drums.kit.drive > 1) saturate(sound, drums.kit.drive);
    tone(sound, drums.tone.every(({ from, to }) => from === 1 && to === 1) ? 1 : curve(drums.tone, length, (value) => value));
    add(sound, curve(drums.volume, length, volumeGain), 0, [
      [dry, 1],
      [room, drums.kit.reverb],
    ]);
    await breathe();
  }

  signal.throwIfAborted();
  const dotted = meter.steps / meter.length === 6 ? 2 / 3 : beat * 0.75 > 0.5 || meter.length % 1 !== 0 ? 0.5 : 0.75;
  mixIn(dry, echo(repeats, beat * dotted, 0.42), 0.8);
  mixIn(room, repeats, 0.2);
  mixIn(dry, reverberate(room, space), 1.1);
  await breathe();
  cutLows(dry, 26);
  balance(dry);
  const measured = loudnessOf(dry);
  // The compressor expects a certain level.
  if (measured !== null) scale(dry, gainOf(-17 - measured));
  compress(dry, { threshold: -15, ratio: 2, attack: 0.018, release: 0.16 });
  saturate(dry, 0.9);
  const samples = finish(dry, LOUDNESS);
  const loudness = performance.sections.map(({ start, end }) => {
    const [from, to] = [Math.round(start * RATE), Math.round(end * RATE)];
    const excerpt = silence(to - from);
    for (let index = 0; index < to - from; index += 1) {
      excerpt[0][index] = samples[(from + index) * 2] ?? 0;
      excerpt[1][index] = samples[(from + index) * 2 + 1] ?? 0;
    }
    return loudnessOf(excerpt);
  });
  return { samples, seconds: samples.length / 2 / RATE, loudness };
}

/** Lets other work of the process go on between two steps. */
const breathe = () => new Promise<void>((resolve) => setTimeout(resolve, 0));

async function play({ instrument, notes }: PlayedPart, length: number, seed: string): Promise<Stereo> {
  const { sound } = instrument;
  if (typeof sound !== 'string') return playRecorded(sound, notes, length);
  const out = silence(length);
  const random = randomFrom(seedOf(seed));
  for (const note of notes) SYNTHS[sound](out, note, random);
  return out;
}

async function playDrums({ drums: { kit, strokes }, score }: Performance, length: number): Promise<Stereo> {
  const out = silence(length);
  const random = randomFrom(seedOf(`${score.title}/drums`));
  const recorded = [];
  for (const drum of DRUM_NAMES) {
    const played = strokes.get(drum) ?? [];
    const built = kit.built[drum];
    for (const stroke of played) {
      if (built) built(out, stroke, random);
      else recorded.push({ start: stroke.start, length: 0.12, note: drumNote(kit, drum)!, strength: stroke.strength });
    }
  }
  scale(out, DRUM_GAIN.built);
  if (recorded.length > 0) mixIn(out, await playRecorded({ program: kit.recorded, isKit: true }, recorded, length), DRUM_GAIN.recorded);
  return out;
}

/** Brings a part to the loudness its role has in a mix. */
function level(sound: Stereo, role: Role): void {
  if (role === 'effect') {
    scale(sound, EFFECT_GAIN);
    return;
  }
  // The scale of loudness hardly notices deep notes, so basses are measured by their energy.
  const measured = role === 'bass' ? energyOf(sound) : loudnessOf(sound);
  if (measured !== null) scale(sound, Math.min(30, gainOf(BALANCE[role] - measured)));
}

/** Average level in dB of the parts in which something plays. */
function energyOf([left, right]: Stereo): number | null {
  const window = RATE / 10;
  const levels: number[] = [];
  for (let from = 0; from + window <= left.length; from += window) {
    let sum = 0;
    for (let index = from; index < from + window; index += 1) sum += left[index]! ** 2 + right[index]! ** 2;
    levels.push(sum / window / 2);
  }
  const loudest = levels.reduce((most, value) => Math.max(most, value), 0);
  const audible = levels.filter((value) => value > loudest / 100);
  return loudest === 0 ? null : 10 * Math.log10(audible.reduce((sum, value) => sum + value, 0) / audible.length);
}

const volumeGain = (volume: number) => (volume / 0.7) ** 2;

/** Values for every sample. Jumps between sections are rounded off, so they do not click. */
function curve(ramps: readonly Ramp[], length: number, map: (value: number) => number): Float32Array {
  const values = new Float32Array(length);
  let index = 0;
  let last = map(ramps[0]?.from ?? 0);
  let current = last;
  for (const ramp of ramps) {
    const [start, end] = [Math.round(ramp.start * RATE), Math.min(length, Math.round(ramp.end * RATE))];
    for (; index < start; index += 1) values[index] = last;
    for (; index < end; index += 1) {
      const wanted = map(ramp.from + ((ramp.to - ramp.from) * (index - start)) / (end - start));
      current += (wanted - current) * 0.003;
      values[index] = current;
    }
    last = current;
  }
  return values.fill(last, index);
}

/** Every kick pushes the sound down for a moment. */
function pump(loud: Float32Array, kicks: readonly number[], depth: number, seconds: number): void {
  const span = Math.round(seconds * RATE);
  const push = new Float32Array(loud.length);
  for (const kick of kicks) {
    const from = Math.round(kick * RATE);
    for (let index = Math.max(0, from - 96); index < Math.min(push.length, from + span); index += 1) {
      const along = (index - from) / span;
      const value = along < 0 ? 1 + (index - from) / 96 : along < 0.08 ? 1 : (1 - (along - 0.08) / 0.92) ** 1.6;
      push[index] = Math.max(push[index]!, value);
    }
  }
  for (let index = 0; index < loud.length; index += 1) loud[index]! *= 1 - depth * push[index]!;
}

function add(sound: Stereo, loud: Float32Array, pan: number, targets: Array<[target: Stereo, share: number]>): void {
  const sides = [Math.min(1, 1 - pan), Math.min(1, 1 + pan)];
  for (const [target, share] of targets) {
    if (share === 0) continue;
    for (const side of [0, 1] as const) {
      const [from, to, gain] = [sound[side], target[side], share * sides[side]!];
      for (let index = 0; index < from.length; index += 1) to[index]! += from[index]! * loud[index]! * gain;
    }
  }
}

function mixIn(target: Stereo, sound: Stereo, gain: number): void {
  for (const side of [0, 1] as const) {
    const [from, to] = [sound[side], target[side]];
    for (let index = 0; index < to.length; index += 1) to[index]! += from[index]! * gain;
  }
}

function scale(sound: Stereo, gain: number): void {
  for (const channel of sound) for (let index = 0; index < channel.length; index += 1) channel[index]! *= gain;
}

/** An uncompressed sound file with 16 bits per sample. */
export function waveFile(samples: Float32Array): Buffer {
  const file = Buffer.alloc(44 + samples.length * 2);
  file.write('RIFF', 0);
  file.writeUInt32LE(36 + samples.length * 2, 4);
  file.write('WAVEfmt ', 8);
  file.writeUInt32LE(16, 16);
  file.writeUInt16LE(1, 20);
  file.writeUInt16LE(2, 22);
  file.writeUInt32LE(RATE, 24);
  file.writeUInt32LE(RATE * 4, 28);
  file.writeUInt16LE(4, 32);
  file.writeUInt16LE(16, 34);
  file.write('data', 36);
  file.writeUInt32LE(samples.length * 2, 40);
  samples.forEach((sample, index) => file.writeInt16LE(Math.round(Math.max(-1, Math.min(1, sample)) * 32_767), 44 + index * 2));
  return file;
}
