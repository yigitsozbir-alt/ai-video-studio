import {
  AudioSample,
  AudioSampleSource,
  canEncodeAudio,
  EncodedPacketSink,
  EncodedVideoPacketSource,
  Mp4OutputFormat,
  Output,
  StreamTarget,
  type EncodedPacket,
  type StreamTargetChunk,
} from 'mediabunny';
import type { Toolchain } from '../../../server/ffmpeg.ts';
import type * as server from '../../../worker/join.ts';
import { SAMPLE_RATE } from '../../../worker/loudness.ts';
import { master, type Mix } from '../../../worker/mixdown.ts';
import { disk, toBlob } from '../../disk/disk.ts';
import { GrowingFile } from '../../disk/growing-file.ts';
import { openMedia } from '../../media/open.ts';
import { timesOf } from './times.ts';

/** Takes videos apart and puts them together. Their pictures are copied as they are. */

/** The pictures get their times when they are joined, so parts do not have to agree on anything. */
export const TIME_SCALE = 1;

/** Bits for a second of sound. */
const BITRATE = 256_000;
/** Samples in a block of AAC. An encoder makes a few more blocks than it is given. */
const BLOCK = 1024;
const MORE_BLOCKS = 8;
/** Seconds that the sound is written ahead of the picture. In a file both have to be close together. */
const AHEAD = 0.5;
/** Pictures that a time may be away from its place, because no computer divides exactly. */
const INEXACT = 0.01;

interface Excerpt {
  video: string;
  /** Picture that is the first one. */
  from: number;
  count: number;
}

interface Options {
  tools: Toolchain;
  signal: AbortSignal;
  fps: number;
}

/** A part begins with a complete picture, so it can be copied out of a video as it is. */
export const takeOut: typeof server.takeOut = ({ video, from, until }, output, options) =>
  writeVideo([{ video, from, count: until - from }], null, output, options);

/** Makes the video from the parts of its picture, which are copied as they are, and the mix. */
export const joinVideo: typeof server.joinVideo = async (parts, mix, output, { loudness, ...options }) => {
  const excerpts: Excerpt[] = [];
  for (const video of parts) excerpts.push({ video, from: 0, count: (await timesOf(video, options)).pictures.length });
  const sound = mix && new SoundTrack(mix, loudness, await aacSource());
  await writeVideo(excerpts, sound, output, options);
};

async function writeVideo(excerpts: Excerpt[], sound: SoundTrack | null, output: string, { signal, fps }: Options): Promise<void> {
  const file = new GrowingFile(output);
  const target = new WritableStream<StreamTargetChunk>({ write: ({ data, position }) => file.write(data, position) });
  // The table of contents comes first, so that the film can be shown before all of it was read.
  const film = new Output({ format: new Mp4OutputFormat({ fastStart: 'reserve' }), target: new StreamTarget(target) });
  try {
    const picture = new EncodedVideoPacketSource('avc');
    film.addVideoTrack(picture, { frameRate: fps, maximumPacketCount: excerpts.reduce((sum, { count }) => sum + count, 0) });
    if (sound) film.addAudioTrack(sound.source, { maximumPacketCount: Math.ceil(sound.mix.samples / BLOCK) + MORE_BLOCKS });
    await film.start();
    let format: string | null = null;
    for await (const { packet, place, video, config } of picturesOf(excerpts, fps)) {
      signal.throwIfAborted();
      const isFirst = format === null;
      format ??= formatOf(config);
      if (formatOf(config) !== format) {
        // It would be found again the next time.
        await disk().remove(video);
        throw new Error(`${video} was written in another way than the parts before it, so it has to be drawn again`);
      }
      await sound?.writeUntil(place / fps + AHEAD);
      await picture.add(packet.clone({ timestamp: place / fps, duration: 1 / fps }), isFirst ? { decoderConfig: config } : undefined);
    }
    picture.close();
    await sound?.writeUntil(Number.POSITIVE_INFINITY);
    await film.finalize();
    await file.finish();
  } catch (error) {
    await film.cancel().catch(() => {});
    await file.abandon();
    throw error;
  }
}

interface Picture {
  packet: EncodedPacket;
  /** Its number in the new video. */
  place: number;
  video: string;
  config: VideoDecoderConfig;
}

/** The pictures of all excerpts as they were written, which is not always the order in which they are shown. */
async function* picturesOf(excerpts: Excerpt[], fps: number): AsyncGenerator<Picture, void, undefined> {
  let done = 0;
  for (const { video: path, from, count } of excerpts) {
    const { input, video } = await openMedia(toBlob(await disk().read(path)));
    try {
      const config = await video?.getDecoderConfig();
      if (!video || !config) throw new Error(`There is no picture in ${path}`);
      const sink = new EncodedPacketSink(video);
      const first = await sink.getKeyPacket((from + INEXACT) / fps);
      if (!first || Math.abs(first.timestamp * fps - from) > INEXACT) throw new Error(`Nothing begins at picture ${from} of ${path}`);
      let taken = 0;
      for await (const packet of sink.packets(first)) {
        if (taken === count) break;
        yield { packet, place: done + Math.round(packet.timestamp * fps) - from, video: path, config };
        taken += 1;
      }
      done += taken;
    } finally {
      input.dispose();
    }
  }
}

const formats = new WeakMap<VideoDecoderConfig, string>();

/** How a video was written. A film only has room for one way. */
function formatOf(config: VideoDecoderConfig): string {
  let format = formats.get(config);
  if (format === undefined) {
    const { codec, codedWidth, codedHeight, description = new ArrayBuffer() } = config;
    const bytes = ArrayBuffer.isView(description)
      ? new Uint8Array(description.buffer, description.byteOffset, description.byteLength)
      : new Uint8Array(description);
    format = [codec, codedWidth, codedHeight, ...bytes].join();
    formats.set(config, format);
  }
  return format;
}

/** Writes the mix into a film, always a little ahead of the picture. */
class SoundTrack {
  readonly mix: Mix;
  readonly source: AudioSampleSource;
  readonly #blocks: AsyncGenerator<Float32Array>;
  #written = 0;
  #isOver = false;

  constructor(mix: Mix, loudness: number | null, source: AudioSampleSource) {
    this.mix = mix;
    this.source = source;
    this.#blocks = master(mix, loudness);
  }

  async writeUntil(second: number): Promise<void> {
    while (!this.#isOver && this.#written < second * SAMPLE_RATE) {
      const { value: data, done } = await this.#blocks.next();
      if (done) {
        this.#isOver = true;
        this.source.close();
        return;
      }
      const sample = new AudioSample({ data, format: 'f32', numberOfChannels: 2, sampleRate: SAMPLE_RATE, timestamp: this.#written / SAMPLE_RATE });
      this.#written += data.length / 2;
      try {
        await this.source.add(sample);
      } finally {
        sample.close();
      }
    }
  }
}

/** Not every browser can write AAC, which is the only sound that every phone plays. */
async function aacSource(): Promise<AudioSampleSource> {
  if (!(await canEncodeAudio('aac', { numberOfChannels: 2, sampleRate: SAMPLE_RATE, bitrate: BITRATE }))) {
    const { registerAacEncoder } = await import('@mediabunny/aac-encoder');
    registerAacEncoder();
  }
  return new AudioSampleSource({ codec: 'aac', bitrate: BITRATE });
}
