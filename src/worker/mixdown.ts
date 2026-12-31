import { open } from 'node:fs/promises';
import type { MediaInfo } from '../core/asset.ts';
import { documentDuration, type ProjectDocument } from '../core/document.ts';
import { soundLevel, soundPieces, speechIntervals, type Interval, type SoundPiece, type SpeechRange } from '../core/sound.ts';
import { sourceFrameAt } from '../core/source-time.ts';
import type { Toolchain } from '../server/ffmpeg.ts';
import { ClipReader } from './clip-reader.ts';
import { Limiter, LoudnessMeter, SAMPLE_RATE } from './loudness.ts';

/**
 * Mixes the sound of an export. Remotion can do that as well, but sets the
 * volume once per video frame, which makes short fades crackle. Here the volume
 * moves smoothly, cuts do not click, and the loudness of the result is measured.
 */

export interface SoundSource {
  audio: string | null;
  media: MediaInfo;
  speech: SpeechRange[] | null;
}

export interface MixJob {
  document: ProjectDocument;
  sources: Record<string, SoundSource>;
  tools: Toolchain;
  signal: AbortSignal;
}

/** A finished mix on disk: raw stereo samples of 32 bits. */
export interface Mix {
  file: string;
  samples: number;
  /** LUFS. Null when it is silent. */
  loudness: number | null;
}

const BLOCK = 4800;
/** The volume is calculated every 5 ms and moves in a straight line in between. */
const CONTROL = 240;
/** Length of the tiny fades at cuts, in samples. */
const DECLICK = 288;
/** Decoders start this long before they are needed. */
const WARM_UP = SAMPLE_RATE * 2;

interface Voice {
  piece: SoundPiece;
  file: string;
  /** Samples on the timeline. */
  from: number;
  until: number;
  /** False where the neighbour goes on with the very next sample of the same source. */
  hasSoftStart: boolean;
  hasSoftEnd: boolean;
}

function collectVoices({ document, sources }: MixJob): Voice[] {
  const { fps } = document.settings;
  const media = Object.fromEntries(Object.entries(sources).map(([id, source]) => [id, source.media]));
  const toSamples = (frame: number) => Math.round((frame / fps) * SAMPLE_RATE);
  const pieces = soundPieces(document, media);
  const goesOn = (a: SoundPiece, b: SoundPiece) =>
    a.until === b.from &&
    a.clip.assetId === b.clip.assetId &&
    a.clip.speed === b.clip.speed &&
    Math.abs(sourceFrameAt(a.clip, a.until - a.clip.start) - sourceFrameAt(b.clip, b.from - b.clip.start)) < 0.05;
  return pieces.flatMap((piece) => {
    const file = sources[piece.clip.assetId]?.audio;
    if (!file) return [];
    return {
      piece,
      file,
      from: toSamples(piece.from),
      until: toSamples(piece.until),
      hasSoftStart: !pieces.some((other) => goesOn(other, piece)),
      hasSoftEnd: !pieces.some((other) => goesOn(piece, other)),
    };
  });
}

/** Mixes everything into a temporary file and measures it. Null when nothing can be heard. */
export async function mixSound(job: MixJob, file: string, onProgress?: (fraction: number) => void): Promise<Mix | null> {
  const { document, sources, tools, signal } = job;
  const { fps } = document.settings;
  const voices = collectVoices(job);
  if (voices.length === 0) return null;
  const speech = speechIntervals(
    document,
    Object.fromEntries(Object.entries(sources).map(([id, source]) => [id, source.speech ?? undefined])),
  );
  const total = Math.round((documentDuration(document) / fps) * SAMPLE_RATE);
  const meter = new LoudnessMeter();
  const readers = new Map<Voice, ClipReader>();
  const output = await open(file, 'w');
  try {
    for (let start = 0; start < total; start += BLOCK) {
      signal.throwIfAborted();
      const length = Math.min(BLOCK, total - start);
      const mix = new Float32Array(length * 2);
      for (const voice of voices) {
        if (voice.until <= start || voice.from >= start + length + WARM_UP) continue;
        let reader = readers.get(voice);
        if (!reader) {
          const { clip, from, until } = voice.piece;
          const position = Math.max(0, sourceFrameAt(clip, from - clip.start)) / fps;
          reader = new ClipReader(tools, voice.file, position, (until - from) / fps, clip.speed);
          readers.set(voice, reader);
        }
        if (voice.from < start + length) await addVoice(mix, start, length, voice, reader, speech, fps);
      }
      for (const [voice, reader] of readers) {
        if (voice.until > start + length) continue;
        reader.close();
        readers.delete(voice);
      }
      meter.add(mix);
      await output.write(new Uint8Array(mix.buffer));
      onProgress?.((start + length) / total);
    }
  } finally {
    for (const reader of readers.values()) reader.close();
    await output.close();
  }
  return { file, samples: total, loudness: meter.result() };
}

async function addVoice(
  mix: Float32Array,
  start: number,
  length: number,
  voice: Voice,
  reader: ClipReader,
  speech: Interval[],
  fps: number,
): Promise<void> {
  const from = Math.max(voice.from, start);
  const until = Math.min(voice.until, start + length);
  const samples = new Float32Array((until - from) * 2);
  await reader.read(samples);

  const levelAt = (sample: number) => {
    const level = soundLevel(voice.piece, (sample / SAMPLE_RATE) * fps, speech, fps);
    const rise = voice.hasSoftStart ? Math.min(1, (sample - voice.from) / DECLICK) : 1;
    const fall = voice.hasSoftEnd ? Math.min(1, (voice.until - sample) / DECLICK) : 1;
    return level * Math.max(0, Math.min(rise, fall));
  };
  for (let at = from; at < until; at += CONTROL) {
    const end = Math.min(until, at + CONTROL);
    const [first, last] = [levelAt(at), levelAt(end)];
    for (let sample = at; sample < end; sample += 1) {
      const level = first + ((last - first) * (sample - at)) / (end - at);
      const [to, take] = [(sample - start) * 2, (sample - from) * 2];
      mix[to]! += samples[take]! * level;
      mix[to + 1]! += samples[take + 1]! * level;
    }
  }
}

/** The mix is only ever turned up by this much, so a quiet room does not become a loud hiss. */
const MOST_BOOST = 10;

/** The mix in blocks, as loud as the finished video should be. Without a `loudness` in LUFS it stays as loud as it is. */
export async function* master(mix: Mix, loudness: number | null): AsyncGenerator<Float32Array> {
  const boost = loudness === null || mix.loudness === null ? 0 : Math.min(MOST_BOOST, loudness - mix.loudness);
  const limiter = new Limiter(10 ** (boost / 20));
  const input = await open(mix.file, 'r');
  try {
    let written = 0;
    let skip = Limiter.DELAY;
    while (written < mix.samples) {
      const block = new Float32Array(BLOCK * 2);
      // Past the end the block stays silent and pushes the last samples out of the limiter.
      await input.read(new Uint8Array(block.buffer));
      limiter.process(block);
      const ready = block.subarray(skip * 2, (skip + mix.samples - written) * 2);
      skip = 0;
      yield ready;
      written += ready.length / 2;
    }
  } finally {
    await input.close();
  }
}
