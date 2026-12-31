import { mkdir, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import sharp, { type Metadata, type Sharp } from 'sharp';
import type { MediaInfo, QuarterTurns, ThumbnailStrip } from '../core/asset.ts';
import { clamp } from '../core/time.ts';
import { HttpError } from './errors.ts';
import { ffmpeg, probe, toolchains, type ProbeResult, type ProbeStream, type Toolchain } from './ffmpeg.ts';
import { listDirectory } from './files.ts';
import { openHeic } from './heic.ts';

/**
 * Turns an upload into files the editor can rely on.
 *
 * Phones record HEVC, HDR, variable frame rates and rotated pictures, and few
 * browsers play all of that smoothly. Every source therefore gets:
 *
 *   preview.mp4 / preview.webp  light picture for the editor, without sound
 *   audio.m4a                   the sound, used in the preview and in the export
 *   cover.jpg                   one larger picture for lists
 *   strip.jpg                   thumbnails for the timeline
 *   peaks.bin                   waveform, one byte per peak
 *
 * The export draws from the original file. Only sources that Chromium and
 * Remotion cannot decode reliably also get a high-quality render copy, and so do
 * those that somebody turned.
 */

export interface PreparedMedia {
  media: MediaInfo;
  picture: 'preview.mp4' | 'preview.webp' | null;
  renderPicture: 'original' | 'render.mp4' | 'render.webp' | null;
  hasAudioFile: boolean;
  strip: Omit<ThumbnailStrip, 'url'> | null;
  peaksPerSecond: number | null;
  /** When the camera recorded it, as 2026-07-12T14:03:20. */
  recordedAt?: string | null;
  /** How the picture was turned. Missing when it is as it was recorded. */
  turn?: QuarterTurns;
}

interface PrepareOptions {
  /** Added to how the camera says that it was held. */
  turn?: QuarterTurns;
  signal?: AbortSignal;
  onProgress?: (fraction: number) => void;
}

const PREVIEW_SHORT_SIDE = 720;
const HDR_RENDER_SHORT_SIDE = 1080;
const RENDER_SHORT_SIDE = 2160;
const MAX_FPS = 60;
/** A broken file can claim to be much longer, and its gaps would be filled until the disk is full. */
const MAX_SECONDS = 24 * 60 * 60;
/** Longest side of a photo in the export. */
const PHOTO_LONG_SIDE = 3840;
const STRIP_HEIGHT = 90;
const STRIP_COLUMNS = 10;
const MAX_STRIP_CELLS = 120;
const PEAKS_PER_SECOND = 100;
const PEAK_SAMPLE_RATE = 8000;

const unreadable = () =>
  new HttpError(422, 'unreadable_media', 'Bu dosya açılamadı. Dosya bozuk olabilir veya biçimi desteklenmiyor.');

export async function prepareMedia(
  input: string,
  directory: string,
  { turn = 0, signal, onProgress = () => {} }: PrepareOptions = {},
): Promise<PreparedMedia> {
  const image = await readImage(input, signal);
  if (image) return prepareImage(image, directory, turn);

  const available = await toolchains();
  if (available.length === 0) {
    throw new HttpError(500, 'ffmpeg_missing', 'Sunucuda çalışan bir FFmpeg bulunamadı.');
  }
  // The bundled build covers everyday formats. Older ones may need the system FFmpeg.
  let failure: unknown;
  for (const tools of available) {
    try {
      return await prepareWith(tools, input, directory, { turn, signal, onProgress });
    } catch (error) {
      if (signal?.aborted) throw error;
      failure = error;
      console.warn(`FFmpeg (${tools.name}) could not prepare the file:`, error);
    }
  }
  throw failure instanceof HttpError ? failure : unreadable();
}

/* ------------------------------------------------------------------ */
/* Images                                                              */
/* ------------------------------------------------------------------ */

const IMAGE_FORMATS = new Set(['jpeg', 'png', 'webp', 'heif', 'tiff', 'gif']);

interface Photo {
  /** What sharp opens: the file itself, or its contents in a form that sharp can read. */
  input: string | Buffer;
  metadata: Metadata;
}

async function readImage(input: string, signal: AbortSignal | undefined): Promise<Photo | null> {
  let metadata: Metadata;
  try {
    metadata = await sharp(input).metadata();
  } catch {
    return null;
  }
  // An animated GIF is a short video. SVG is refused: it can carry scripts and links.
  const isAnimatedGif = metadata.format === 'gif' && (metadata.pages ?? 1) > 1;
  if (!IMAGE_FORMATS.has(metadata.format ?? '') || isAnimatedGif) return null;
  if (metadata.compression !== 'hevc') return { input, metadata };
  // The photos of iPhones.
  const opened = await openHeic(input, metadata.icc, signal);
  if (!opened) throw unreadable();
  return { input: opened, metadata: { ...(await sharp(opened).metadata()), exif: metadata.exif } };
}

async function prepareImage({ input, metadata }: Photo, directory: string, turn: QuarterTurns): Promise<PreparedMedia> {
  const { width, height } = turned(metadata.autoOrient, turn);
  const fitted = (picture: Sharp, longSide: number) =>
    picture.resize({ width: longSide, height: longSide, fit: 'inside', withoutEnlargement: true });
  const strip = { count: 1, columns: 1, ...stripCell(width, height) };
  let isTransparent = false;
  try {
    // An open photo can take up a gigabyte, however small its file is. So it is opened only once.
    const { data, info } = await fitted(sharp(input).autoOrient().rotate(turn * 90), PHOTO_LONG_SIDE)
      .raw()
      .toBuffer({ resolveWithObject: true });
    const { width: rowLength, height: rows, channels } = info;
    const photo = () => sharp(data, { raw: { width: rowLength, height: rows, channels } });
    // Many files have an alpha channel without using it.
    isTransparent = metadata.hasAlpha && !(await photo().stats()).isOpaque;
    await Promise.all([
      photo().webp({ quality: 92 }).toFile(path.join(directory, 'render.webp')),
      fitted(photo(), 1600).webp({ quality: 85 }).toFile(path.join(directory, 'preview.webp')),
      makeCover(photo(), directory),
      photo()
        .resize(strip.width, strip.height, { fit: 'cover' })
        .flatten({ background: '#1c1c1f' })
        .jpeg({ quality: 80 })
        .toFile(path.join(directory, 'strip.jpg')),
    ]);
  } catch (error) {
    console.warn('sharp could not prepare the image:', error);
    throw unreadable();
  }
  return {
    media: { kind: 'image', duration: 0, hasAudio: false, width, height, fps: 0, ...(isTransparent && { isTransparent }) },
    picture: 'preview.webp',
    renderPicture: 'render.webp',
    hasAudioFile: false,
    strip,
    peaksPerSecond: null,
    recordedAt: earliestDate(metadata.exif?.toString('latin1') ?? ''),
    ...(turn !== 0 && { turn }),
  };
}

/** A quarter turn swaps the sides. */
function turned({ width, height }: { width: number; height: number }, turn: QuarterTurns): { width: number; height: number } {
  return turn % 2 === 1 ? { width: height, height: width } : { width, height };
}

/** Cameras write several dates into a photo. The first one is when it was taken. */
function earliestDate(text: string): string | null {
  const dates = text.match(/\d{4}:\d\d:\d\d \d\d:\d\d:\d\d/g) ?? [];
  return dates.map((date) => plausibleDate(date.replace(':', '-').replace(':', '-'))).filter((date) => date !== null).toSorted()[0] ?? null;
}

/** Clocks that were never set say 1904, 1970 or 2000. */
export function plausibleDate(text: string | undefined): string | null {
  const [, day, time] = /^(\d{4}-\d\d-\d\d)[T ](\d\d:\d\d:\d\d)/.exec(text ?? '') ?? [];
  if (!day || !time || day < '2000-01-02' || Number.isNaN(Date.parse(`${day}T${time}Z`))) return null;
  return `${day}T${time}`;
}

/* ------------------------------------------------------------------ */
/* Video and audio                                                     */
/* ------------------------------------------------------------------ */

async function prepareWith(
  tools: Toolchain,
  input: string,
  directory: string,
  { turn, signal, onProgress }: Required<Pick<PrepareOptions, 'turn' | 'onProgress'>> & Pick<PrepareOptions, 'signal'>,
): Promise<PreparedMedia> {
  const file = (name: string) => path.join(directory, name);
  const source = await probe(tools, input, signal);
  // Album covers are stored as a video stream with a single picture.
  const video = source.streams.find((stream) => stream.codec_type === 'video' && !stream.disposition?.attached_pic);
  const audio = source.streams.find((stream) => stream.codec_type === 'audio');
  if (!video && !audio) throw unreadable();
  const expected = Number(source.format.duration) || 0;
  if (expected > MAX_SECONDS) {
    throw new HttpError(422, 'media_too_long', 'Bu dosya 24 saatten uzun görünüyor. Kısa parçalara bölüp yeniden yükleyin.');
  }

  const picture = video ? describePicture(source, video, turn) : null;
  const outputs: string[] = [];
  if (video && picture) {
    outputs.push(...videoOutput(video, picture, 'preview', file('preview.mp4')));
    if (picture.needsRenderCopy) outputs.push(...videoOutput(video, picture, 'render', file('render.mp4')));
  }
  if (audio) {
    outputs.push(
      ...['-map', `0:${audio.index}`, '-t', String(MAX_SECONDS)],
      // Fills gaps with silence, so sound stays in sync with the picture throughout.
      // Mono stays mono: FFmpeg would make it 3 dB quieter when spreading it to two channels.
      ...['-af', 'aresample=async=1:first_pts=0', '-ac', audio.channels === 1 ? '1' : '2', '-ar', '48000'],
      ...['-c:a', 'aac', '-b:a', '192k', '-map_metadata', '-1', '-movflags', '+faststart', '-f', 'mp4'],
      file('audio.m4a'),
    );
  }

  await ffmpeg(tools, input, outputs, {
    signal,
    onProgress: (seconds) => onProgress(expected > 0 ? clamp(seconds / expected, 0, 1) * 0.92 : 0),
  });
  if (video && picture && picture.copyRotation !== null) {
    await copyPicture(tools, input, video, picture.copyRotation, file('render.mp4'), signal);
  }

  // Measure the result rather than trusting the header of the upload.
  const result = await probe(tools, file(video ? 'preview.mp4' : 'audio.m4a'), signal);
  const duration = Number(result.streams[0]?.duration ?? result.format.duration);
  if (!Number.isFinite(duration) || duration <= 0) throw unreadable();

  if (picture) {
    const still = file('still.png');
    // One second in, because many videos open on black. Short ones use the first frame.
    const at = duration > 2 ? 1 : 0;
    await ffmpeg(tools, file('preview.mp4'), ['-frames:v', '1', '-f', 'image2', '-update', '1', still], {
      signal,
      inputOptions: ['-ss', String(at)],
    });
    await makeCover(sharp(still), directory);
    await rm(still, { force: true });
  }
  const strip = picture ? await makeStrip(tools, directory, picture, duration, signal) : null;
  onProgress(0.96);
  if (audio) await makePeaks(tools, file('audio.m4a'), file('peaks.bin'), signal);
  onProgress(1);

  return {
    media: {
      kind: video ? 'video' : 'audio',
      duration,
      hasAudio: audio !== undefined,
      width: picture?.width ?? 0,
      height: picture?.height ?? 0,
      fps: picture?.fps ?? 0,
    },
    picture: video ? 'preview.mp4' : null,
    renderPicture: picture ? (picture.needsRenderCopy || picture.copyRotation !== null ? 'render.mp4' : 'original') : null,
    hasAudioFile: audio !== undefined,
    strip,
    peaksPerSecond: audio ? PEAKS_PER_SECOND : null,
    // iPhones also write down the local time.
    recordedAt: plausibleDate(source.format.tags?.['com.apple.quicktime.creationdate'] ?? source.format.tags?.creation_time),
    ...(picture && turn !== 0 && { turn }),
  };
}

interface Picture {
  /** Display size: rotated and with square pixels. */
  width: number;
  height: number;
  fps: number;
  hdrTransfer: string | null;
  turn: QuarterTurns;
  needsRenderCopy: boolean;
  /** Degrees to write into a copy of a turned video that is otherwise fine. Null when it needs none. */
  copyRotation: number | null;
}

function parseRatio(text: string | undefined, separator: string): number {
  const [numerator, denominator] = (text ?? '').split(separator).map(Number);
  const value = (numerator ?? 0) / (denominator ?? 1);
  return Number.isFinite(value) && value > 0 ? value : 0;
}

/** The constant frame rate that suits a source, including phones with a varying one. */
export function nominalFrameRate(stream: Pick<ProbeStream, 'avg_frame_rate' | 'r_frame_rate'>): number {
  const average = parseRatio(stream.avg_frame_rate, '/');
  const base = parseRatio(stream.r_frame_rate, '/');
  if (base >= 1 && base <= MAX_FPS) return base;
  if (average === 0) return 30;
  return [24, 25, 30, 50, 60].find((rate) => average <= rate * 1.02) ?? MAX_FPS;
}

function describePicture(source: ProbeResult, video: ProbeStream, turn: QuarterTurns): Picture {
  const pixelAspect = parseRatio(video.sample_aspect_ratio, ':') || 1;
  const storedWidth = Math.round((video.width ?? 0) * pixelAspect);
  const storedHeight = video.height ?? 0;
  if (storedWidth < 2 || storedHeight < 2) throw unreadable();
  const { rotation = 0, displaymatrix } = video.side_data_list?.find((data) => data.rotation !== undefined) ?? {};
  const sideways = Math.abs(rotation) % 180 === 90;
  const shown = sideways ? { width: storedHeight, height: storedWidth } : { width: storedWidth, height: storedHeight };

  const hdrTransfer =
    video.color_transfer === 'smpte2084' || video.color_transfer === 'arib-std-b67' ? video.color_transfer : null;
  const container = source.format.format_name ?? '';
  const isReliable =
    /\b(mov|matroska)\b/.test(container) &&
    ['h264', 'hevc', 'vp8', 'vp9', 'av1'].includes(video.codec_name ?? '') &&
    pixelAspect === 1;
  // HDR is converted once here, so the preview and the export share the same colours.
  const isFine = isReliable && hdrTransfer === null;
  // How to turn the picture is only a note in these files. Changing it costs no quality.
  const canCopy = isFine && /\bmov\b/.test(container) && Math.abs(rotation) % 90 === 0 && !isMirrored(displaymatrix);

  return {
    ...turned(shown, turn),
    fps: nominalFrameRate(video),
    hdrTransfer,
    turn,
    needsRenderCopy: !isFine || (turn !== 0 && !canCopy),
    // FFmpeg counts the other way round.
    copyRotation: canCopy && turn !== 0 ? rotation - turn * 90 : null,
  };
}

/** Whether a video is shown as in a mirror. Some apps do that with selfies. */
function isMirrored(matrix: string | undefined): boolean {
  const [a = 1, b = 0, , c = 0, d = 1] = (matrix?.match(/-?\d+(?![\d:])/g) ?? []).map(Number);
  return a * d - b * c < 0;
}

/** Writes the picture into another file as it is, with a new note about how it is to be turned. */
async function copyPicture(
  tools: Toolchain,
  input: string,
  video: ProbeStream,
  rotation: number,
  output: string,
  signal: AbortSignal | undefined,
): Promise<void> {
  const outputs = ['-map', `0:${video.index}`, '-c', 'copy', '-map_metadata', '-1', '-movflags', '+faststart', '-f', 'mp4', output];
  await ffmpeg(tools, input, outputs, { signal, inputOptions: [`-display_rotation:${video.index}`, String(rotation)] });
}

/** Scales the short side down to `limit`. H.264 needs even dimensions. */
function fitShortSide(width: number, height: number, limit: number): { width: number; height: number } {
  const scale = Math.min(1, limit / Math.min(width, height));
  const even = (value: number) => Math.max(2, Math.round((value * scale) / 2) * 2);
  return { width: even(width), height: even(height) };
}

/** Same conversion as Remotion's frame extractor, ending in the limited range H.264 expects. */
function toneMap(transfer: string): string[] {
  return [
    `zscale=tin=${transfer}:t=linear:npl=100`,
    'format=gbrpf32le',
    'zscale=primaries=709',
    'tonemap=tonemap=hable:desat=0',
    'zscale=transfer=709:matrix=bt709:range=tv',
  ];
}

const TURNS: Record<QuarterTurns, string[]> = { 0: [], 1: ['transpose=clock'], 2: ['hflip', 'vflip'], 3: ['transpose=cclock'] };

function videoOutput(stream: ProbeStream, picture: Picture, purpose: 'preview' | 'render', file: string): string[] {
  const limit =
    purpose === 'preview' ? PREVIEW_SHORT_SIDE : picture.hdrTransfer ? HDR_RENDER_SHORT_SIDE : RENDER_SHORT_SIDE;
  const size = fitShortSide(picture.width, picture.height, limit);
  const filters = [
    // These come after the turn that the file itself asks for.
    ...TURNS[picture.turn],
    `scale=${size.width}:${size.height}:flags=bicubic`,
    ...(picture.hdrTransfer ? toneMap(picture.hdrTransfer) : []),
    'format=yuv420p',
  ];
  return [
    ...['-map', `0:${stream.index}`, '-t', String(MAX_SECONDS)],
    ...['-vf', filters.join(','), '-aspect', `${size.width}:${size.height}`],
    ...['-r', String(picture.fps), '-fps_mode', 'cfr'],
    ...['-c:v', 'libx264', '-preset', 'veryfast', '-crf', purpose === 'preview' ? '23' : '17'],
    // A keyframe every second keeps seeking and scrubbing quick.
    ...['-g', String(Math.max(1, Math.round(picture.fps))), '-sc_threshold', '0'],
    ...['-map_metadata', '-1', '-movflags', '+faststart', '-f', 'mp4'],
    file,
  ];
}

/* ------------------------------------------------------------------ */
/* Timeline artwork                                                    */
/* ------------------------------------------------------------------ */

function stripCell(width: number, height: number): { width: number; height: number } {
  return { width: clamp(Math.round((STRIP_HEIGHT * width) / height), 24, 320), height: STRIP_HEIGHT };
}

async function makeCover(picture: Sharp, directory: string): Promise<void> {
  await picture
    .resize({ width: 640, height: 640, fit: 'inside', withoutEnlargement: true })
    .flatten({ background: '#1c1c1f' })
    .jpeg({ quality: 80 })
    .toFile(path.join(directory, 'cover.jpg'));
}

async function makeStrip(
  tools: Toolchain,
  directory: string,
  picture: Picture,
  duration: number,
  signal: AbortSignal | undefined,
): Promise<PreparedMedia['strip']> {
  const cell = stripCell(picture.width, picture.height);
  const wanted = clamp(Math.round(duration), 1, MAX_STRIP_CELLS);
  const frames = path.join(directory, 'strip-frames');
  await rm(frames, { recursive: true, force: true });
  await mkdir(frames);
  try {
    await ffmpeg(
      tools,
      path.join(directory, 'preview.mp4'),
      [
        ...['-an', '-vf', `scale=${cell.width}:${cell.height}`, '-r', String(wanted / duration), '-fps_mode', 'cfr'],
        ...['-frames:v', String(wanted), '-q:v', '4', '-f', 'image2'],
        path.join(frames, '%04d.jpg'),
      ],
      // The preview has a keyframe every second, so the rest need not be decoded.
      { signal, inputOptions: ['-skip_frame', 'nokey'] },
    );
    const names = (await listDirectory(frames)).toSorted();
    if (names.length === 0) throw unreadable();
    const columns = Math.min(STRIP_COLUMNS, names.length);
    await sharp({
      create: {
        width: columns * cell.width,
        height: Math.ceil(names.length / columns) * cell.height,
        channels: 3,
        background: '#1c1c1f',
      },
    })
      .composite(
        names.map((name, index) => ({
          input: path.join(frames, name),
          left: (index % columns) * cell.width,
          top: Math.floor(index / columns) * cell.height,
        })),
      )
      .jpeg({ quality: 75 })
      .toFile(path.join(directory, 'strip.jpg'));
    return { count: names.length, columns, ...cell };
  } finally {
    await rm(frames, { recursive: true, force: true });
  }
}

/** Collects the loudest sample of each slice while the sound streams through. */
export class PeakCollector {
  readonly #samplesPerPeak = PEAK_SAMPLE_RATE / PEAKS_PER_SECOND;
  readonly #peaks: number[] = [];
  #rest = Buffer.alloc(0);
  #headerDone = false;
  #loudest = 0;
  #count = 0;

  push(chunk: Buffer): void {
    let data = Buffer.concat([this.#rest, chunk]);
    if (!this.#headerDone) {
      const marker = data.indexOf('data');
      if (marker === -1 || data.length < marker + 8) {
        this.#rest = data;
        return;
      }
      data = data.subarray(marker + 8);
      this.#headerDone = true;
    }
    const whole = data.length - (data.length % 2);
    for (let offset = 0; offset < whole; offset += 2) {
      this.#loudest = Math.max(this.#loudest, Math.abs(data.readInt16LE(offset)));
      this.#count += 1;
      if (this.#count === this.#samplesPerPeak) this.#flush();
    }
    this.#rest = data.subarray(whole);
  }

  finish(): Uint8Array {
    if (this.#count > 0) this.#flush();
    return Uint8Array.from(this.#peaks);
  }

  #flush(): void {
    this.#peaks.push(Math.round((Math.min(this.#loudest, 32767) / 32767) * 255));
    this.#loudest = 0;
    this.#count = 0;
  }
}

async function makePeaks(
  tools: Toolchain,
  input: string,
  output: string,
  signal: AbortSignal | undefined,
): Promise<void> {
  const collector = new PeakCollector();
  await ffmpeg(
    tools,
    input,
    ['-ac', '1', '-ar', String(PEAK_SAMPLE_RATE), '-c:a', 'pcm_s16le', '-f', 'wav', 'pipe:1'],
    { signal, onOutput: (chunk) => collector.push(chunk) },
  );
  await writeFile(output, collector.finish());
}
