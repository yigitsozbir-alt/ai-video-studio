import { readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { MediaInfo } from '../../src/core/asset.ts';
import {
  createDocument,
  createTrack,
  type AudioClip,
  type Clip,
  type ProjectDocument,
  type Track,
} from '../../src/core/document.ts';
import type { SpeechRange } from '../../src/core/sound.ts';
import { createClip } from '../../src/core/timeline.ts';
import { toolchains, type Toolchain } from '../../src/server/ffmpeg.ts';
import { LoudnessMeter } from '../../src/worker/loudness.ts';
import { joinVideo } from '../../src/worker/join.ts';
import { mixSound } from '../../src/worker/mixdown.ts';
import { ffmpegBundled, makeVideo, temporaryDirectory, tone, toneLevel, wav, type Samples } from '../support/media.ts';

const RATE = 48000;
const info: MediaInfo = { kind: 'audio', duration: 6, hasAudio: true, width: 0, height: 0, fps: 0 };

let directory: string;
let remove: () => Promise<void>;
let tools: Toolchain;
const signal = new AbortController().signal;

beforeAll(async () => {
  ({ directory, remove } = await temporaryDirectory('sound'));
  tools = (await toolchains())[0]!;
  await Promise.all([
    writeFile(path.join(directory, 'low.wav'), wav(6, tone(440, 0.4))),
    writeFile(path.join(directory, 'high.wav'), wav(6, tone(1000, 0.4))),
    // Swells and fades like music, with single loud hits.
    writeFile(
      path.join(directory, 'music.wav'),
      wav(6, (t) => 0.1 * Math.sin(2 * Math.PI * 220 * t) * (1 + 0.4 * Math.sin(t * 3)) + (t % 1 < 0.004 ? 0.75 * Math.sin(2 * Math.PI * 300 * t) : 0)),
    ),
  ]);
});
afterAll(() => remove());

const clip = (asset: string, change: Partial<AudioClip>): Clip =>
  ({ ...createClip(asset, info, 30), ...change }) as Clip;
const track = (...clips: Clip[]): Track => ({ ...createTrack('audio'), clips });
const documentOf = (...tracks: Track[]): ProjectDocument => ({ ...createDocument('Ses'), tracks: [createTrack('video'), ...tracks] });

/** The left channel of the mix. */
async function mix(document: ProjectDocument, speech: Record<string, SpeechRange[]> = {}): Promise<Samples> {
  const sources = Object.fromEntries(
    ['low', 'high', 'music'].map((name) => {
      const id = `${name}asset01`;
      return [id, { audio: path.join(directory, `${name}.wav`), media: info, speech: speech[id] ?? null }];
    }),
  );
  const file = path.join(directory, `mix-${Math.random().toString(36).slice(2)}.raw`);
  const result = await mixSound({ document, sources, tools, signal }, file);
  const bytes = await readFile(result!.file);
  const both = new Float32Array(bytes.buffer, bytes.byteOffset, bytes.length / 4);
  expect(both.length).toBe(result!.samples * 2);
  return { rate: RATE, data: both.filter((_, index) => index % 2 === 0) };
}

/** The largest step from one sample to the next, which is what a click is. */
function largestStep({ data }: Samples, from: number, to: number): number {
  let largest = 0;
  for (let index = Math.round(from * RATE) + 1; index < to * RATE; index += 1) {
    largest = Math.max(largest, Math.abs(data[index]! - data[index - 1]!));
  }
  return largest;
}

describe('mixing sound', () => {
  it('keeps the pitch at another speed', async () => {
    const sound = await mix(documentOf(track(
      clip('lowasset01', { start: 0, duration: 60, speed: 2 }),
      clip('lowasset01', { start: 60, duration: 60, speed: 0.5 }),
    )));
    for (const [from, to] of [[0.2, 1.8], [2.2, 3.8]] as const) {
      expect(toneLevel(sound, 440, from, to)).toBeGreaterThan(0.25);
      for (const wrong of [220, 880]) expect(toneLevel(sound, wrong, from, to)).toBeLessThan(0.02);
    }
  });

  it('cannot be heard at a cut', async () => {
    const whole = await mix(documentOf(track(clip('lowasset01', { start: 0, duration: 90 }))));
    // The same sound, cut in two: exactly the same samples.
    const cut = await mix(documentOf(track(
      clip('lowasset01', { start: 0, duration: 37 }),
      clip('lowasset01', { start: 37, duration: 53, sourceStart: 37 }),
    )));
    const error = whole.data.reduce((most, value, index) => Math.max(most, Math.abs(value - cut.data[index]!)), 0);
    expect(error).toBeLessThan(0.001);

    // A jump to another moment of the sound does not click either.
    const jump = await mix(documentOf(track(
      clip('lowasset01', { start: 0, duration: 37 }),
      clip('lowasset01', { start: 37, duration: 53, sourceStart: 95.5 }),
    )));
    expect(largestStep(jump, 1.1, 1.4)).toBeLessThan(largestStep(whole, 1.1, 1.4) * 1.15);
  });

  it('lowers music while somebody speaks', async () => {
    const document = documentOf(
      track(clip('highasset01', { start: 0, duration: 180, duck: 0.25 })),
      track(clip('lowasset01', { start: 0, duration: 180 })),
    );
    const sound = await mix(document, { lowasset01: [[2, 3]] });
    const level = (from: number, to: number) => toneLevel(sound, 1000, from, to) / 0.4;
    expect(level(0.5, 1.5)).toBeCloseTo(1, 1);
    expect(level(2.1, 2.9)).toBeCloseTo(0.25, 2);
    expect(level(4, 5)).toBeCloseTo(1, 1);
    // The voice itself stays as it is.
    expect(toneLevel(sound, 440, 2.1, 2.9)).toBeCloseTo(0.4, 2);
  });

  it('reaches the wished loudness without distortion', async () => {
    const video = path.join(directory, 'picture.mp4');
    await makeVideo(video, { id: 1, frames: 180 });
    const sources = { musicasset01: { audio: path.join(directory, 'music.wav'), media: info, speech: null } };
    const document = documentOf(track(clip('musicasset01', { start: 0, duration: 180 })));
    const mixed = (await mixSound({ document, sources, tools, signal }, path.join(directory, 'loud.raw')))!;
    expect(mixed.loudness).toBeLessThan(-18);
    const output = path.join(directory, 'loud.mp4');
    await joinVideo([video], mixed, output, { tools, signal, fps: 30, loudness: -14 });

    const decoded = await ffmpegBundled(['-i', output, '-vn', '-ac', '2', '-ar', String(RATE), '-c:a', 'pcm_s16le', '-f', 'wav', 'pipe:1']);
    const body = decoded.subarray(decoded.indexOf('data') + 8);
    const samples = Float32Array.from({ length: Math.floor(body.length / 4) * 2 }, (_, index) => body.readInt16LE(index * 2) / 32768);
    const meter = new LoudnessMeter();
    meter.add(samples);
    // Holding the loud hits back costs a little loudness.
    expect(Math.abs(meter.result()! + 14)).toBeLessThan(1);
    // The hits would be at 2.4 after the boost. AAC may add a little to the ceiling.
    expect(samples.reduce((most, value) => Math.max(most, Math.abs(value)), 0)).toBeLessThan(0.95);
  });
});
