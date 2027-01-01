import { EncodedPacketSink, VideoSampleSink, type InputAudioTrack, type InputVideoTrack, type VideoSample } from 'mediabunny';
import type * as server from '../../../server/ingest.ts';
import type { QuarterTurns } from '../../../core/asset.ts';
import { HttpError } from '../../../server/errors.ts';
import {
  BACKGROUND,
  constantFrameRate,
  COVER_LONG_SIDE,
  coverSecond,
  earliestDate,
  PEAKS_PER_SECOND,
  PHOTO_LONG_SIDE,
  plausibleDate,
  PREVIEW_LONG_SIDE,
  STRIP_COLUMNS,
  stripCell,
  stripCells,
  turned,
  unreadable,
  type PreparedMedia,
} from '../../../server/prepared.ts';
import { awake } from '../../awake.ts';
import { disk, toBlob, toBytes, type Contents } from '../../disk/disk.ts';
import { drawTurned, onCanvas, within, type Context, type Size } from '../../media/canvas.ts';
import { openMedia, picturesAt, type Media } from '../../media/open.ts';
import { isSeeThrough, openPhoto, photoType } from '../../media/photo.ts';
import { soundOf } from '../../media/sound.ts';
import { turnedNote } from '../../media/turn.ts';

/**
 * Turns a video, photo or sound into files that the editor can rely on. The
 * browser can play what was recorded with the same device, so nothing is
 * converted: the preview and the sound are the recording itself under other names.
 */

const MAX_SECONDS = 24 * 60 * 60;
const PEAK_RATE = 8000;
/** Cameras write the date into the beginning of a photo. */
const NOTES = 256 * 1024;

export const prepareMedia: typeof server.prepareMedia = (input, directory, options) => awake(() => prepareFile(input, directory, options));

const prepareFile: typeof server.prepareMedia = async (input, directory, { turn = 0, signal, onProgress = () => {} } = {}) => {
  const contents = toBlob(await disk().read(input));
  const type = await photoType(contents);
  if (type) return preparePhoto(contents, type, directory, turn);

  const media = await open(contents);
  let shown = media;
  try {
    let isTurned = false;
    if (media.video && turn !== 0) {
      const change = await turnedNote(contents, media.video.id, turn);
      if (!change) throw new HttpError(422, 'not_turnable', 'Bu video döndürülemedi, çünkü biçimi bunu desteklemiyor.');
      const { at, note } = change;
      const copy = `${directory}/render.mp4`;
      await disk().compose(copy, [{ file: input, from: 0, until: at }, note, { file: input, from: at + note.length, until: contents.size }]);
      shown = await open(toBlob(await disk().read(copy)));
      isTurned = true;
    }
    return await prepare(shown, { input, directory, turn, isTurned, signal, onProgress });
  } finally {
    media.input.dispose();
    shown.input.dispose();
  }
};

async function open(contents: Blob): Promise<Media> {
  let media: Media;
  try {
    media = await openMedia(contents);
  } catch (error) {
    console.warn('The browser could not open a file:', error);
    throw unreadable();
  }
  if (media.video) return media;
  // A video of which only the sound can be read is not a sound.
  const picture = await media.input.getPrimaryVideoTrack();
  if (media.audio && !picture) return media;
  const codec = await (picture ?? (await media.input.getPrimaryAudioTrack()))?.getCodec();
  media.input.dispose();
  if (!codec) throw unreadable();
  throw new HttpError(422, 'unreadable_media', `Bu cihazın tarayıcısı ${codec.toUpperCase()} biçimindeki dosyaları açamıyor.`);
}

interface Work {
  input: string;
  directory: string;
  turn: QuarterTurns;
  /** Whether there is a render.mp4 that shows the picture in another way than the recording. */
  isTurned: boolean;
  signal: AbortSignal | undefined;
  onProgress: (fraction: number) => void;
}

async function prepare({ input, video, audio }: Media, { input: file, directory, turn, isTurned, signal, onProgress }: Work): Promise<PreparedMedia> {
  const duration = await (video ?? audio!).computeDuration();
  if (!Number.isFinite(duration) || duration <= 0) throw unreadable();
  if (duration > MAX_SECONDS) {
    throw new HttpError(422, 'media_too_long', 'Bu dosya 24 saatten uzun görünüyor. Kısa parçalara bölüp yeniden yükleyin.');
  }
  const put = async (name: string, contents: Contents) => disk().write(`${directory}/${name}`, await toBytes(contents));
  const size = video ? { width: await video.getDisplayWidth(), height: await video.getDisplayHeight() } : { width: 0, height: 0 };
  let strip: PreparedMedia['strip'] = null;
  if (video) {
    await put('cover.jpg', await drawCover(video, size, duration));
    onProgress(0.1);
    const { file: sheet, ...cells } = await drawStrip(video, size, duration, signal, (fraction) => onProgress(0.1 + 0.4 * fraction));
    await put('strip.jpg', sheet);
    strip = cells;
  }
  if (audio) {
    const already = video ? 0.5 : 0;
    await put('peaks.bin', await findPeaks(audio, signal, (second) => onProgress(already + (1 - already) * Math.min(1, second / duration))));
  }
  onProgress(1);
  if (video) await disk().link(isTurned ? `${directory}/render.mp4` : file, `${directory}/preview.mp4`);
  if (audio) await disk().link(file, `${directory}/audio.m4a`);

  const { raw, creationTime } = await input.getMetadataTags();
  // iPhones also write down the local time.
  const local = raw?.['com.apple.quicktime.creationdate'];
  return {
    media: {
      kind: video ? 'video' : 'audio',
      duration,
      hasAudio: audio !== null,
      ...size,
      fps: video ? await frameRateOf(video) : 0,
    },
    picture: video ? 'preview.mp4' : null,
    renderPicture: video ? (isTurned ? 'render.mp4' : 'original') : null,
    hasAudioFile: audio !== null,
    strip,
    peaksPerSecond: audio ? PEAKS_PER_SECOND : null,
    recordedAt: plausibleDate(typeof local === 'string' ? local : creationTime?.toISOString()),
    ...(isTurned && { turn }),
  };
}

async function frameRateOf(video: InputVideoTrack): Promise<number> {
  const { averageFrameRate, underlyingFrameRate } = await video.computeFrameRateMetrics();
  return constantFrameRate({ average: averageFrameRate, base: underlyingFrameRate ?? 0 });
}

const asJpeg = (canvas: OffscreenCanvas, quality: number): Promise<Blob> => canvas.convertToBlob({ type: 'image/jpeg', quality });

async function pictureAt(video: InputVideoTrack, second: number): Promise<VideoSample | null> {
  for await (const picture of picturesAt(new VideoSampleSink(video), [second])) return picture;
  return null;
}

function drawCover(video: InputVideoTrack, size: Size, duration: number): Promise<Blob> {
  const cover = within(size, COVER_LONG_SIDE);
  return onCanvas(cover, async (context, canvas) => {
    const picture = (await pictureAt(video, coverSecond(duration))) ?? (await pictureAt(video, await video.getFirstTimestamp()));
    if (!picture) throw unreadable();
    picture.draw(context, 0, 0, cover.width, cover.height);
    picture.close();
    return asJpeg(canvas, 0.8);
  });
}

/** Small pictures for the timeline. They come from key frames, so hardly anything has to be decoded. */
function drawStrip(video: InputVideoTrack, size: Size, duration: number, signal: AbortSignal | undefined, onProgress: (fraction: number) => void) {
  const cell = stripCell(size.width, size.height);
  const count = stripCells(duration);
  const columns = Math.min(STRIP_COLUMNS, count);
  return onCanvas({ width: columns * cell.width, height: Math.ceil(count / columns) * cell.height }, async (context, canvas) => {
    context.fillStyle = BACKGROUND;
    context.fillRect(0, 0, canvas.width, canvas.height);
    const packets = new EncodedPacketSink(video);
    const first = await video.getFirstTimestamp();
    const times: number[] = [];
    for (let index = 0; index < count; index += 1) {
      const key = await packets.getKeyPacket(((index + 0.5) * duration) / count, { metadataOnly: true });
      times.push(key?.timestamp ?? first);
    }
    let index = 0;
    for await (const picture of picturesAt(new VideoSampleSink(video), times)) {
      picture?.draw(context, (index % columns) * cell.width, Math.floor(index / columns) * cell.height, cell.width, cell.height);
      picture?.close();
      signal?.throwIfAborted();
      index += 1;
      onProgress(index / count);
    }
    return { count, columns, ...cell, file: await asJpeg(canvas, 0.75) };
  });
}

/** The loudest sample of each slice, as one byte. */
async function findPeaks(audio: InputAudioTrack, signal: AbortSignal | undefined, onProgress: (second: number) => void): Promise<Uint8Array<ArrayBuffer>> {
  const size = PEAK_RATE / PEAKS_PER_SECOND;
  const peaks: number[] = [];
  let [loudest, count] = [0, 0];
  const flush = () => {
    peaks.push(Math.round(Math.min(1, loudest) * 255));
    [loudest, count] = [0, 0];
    if (peaks.length % (5 * PEAKS_PER_SECOND) === 0) onProgress(peaks.length / PEAKS_PER_SECOND);
  };
  for await (const [samples] of soundOf(audio, { rate: PEAK_RATE, channels: 1, signal })) {
    for (const sample of samples ?? []) {
      loudest = Math.max(loudest, Math.abs(sample));
      count += 1;
      if (count === size) flush();
    }
  }
  if (count > 0) flush();
  return Uint8Array.from(peaks);
}

async function preparePhoto(contents: Blob, type: string, directory: string, turn: QuarterTurns): Promise<PreparedMedia> {
  let photo: ImageBitmap;
  try {
    photo = await openPhoto(contents, type);
  } catch (error) {
    console.warn('The browser could not open a photo:', error);
    throw unreadable();
  }
  try {
    const size = turned(photo, turn);
    const isTransparent = await isSeeThrough(photo, type);
    const strip = { count: 1, columns: 1, ...stripCell(size.width, size.height) };
    const draw = (context: Context, room: Size) => drawTurned(context, photo, turn, room);
    const fitted = async (name: string, longSide: number, quality: number) => {
      const room = within(size, longSide);
      const file = await onCanvas(room, (context, canvas) => {
        draw(context, room);
        // Safari cannot make WebP. Browsers look at what is in a file and not at its name.
        return isTransparent ? canvas.convertToBlob({ type: 'image/png' }) : asJpeg(canvas, quality);
      });
      await disk().write(`${directory}/${name}`, await toBytes(file));
    };
    const flat = async (name: string, room: Size, quality: number) => {
      const file = await onCanvas(room, (context, canvas) => {
        context.fillStyle = BACKGROUND;
        context.fillRect(0, 0, room.width, room.height);
        // Very wide and very high photos are cut off to fill the room.
        const scale = Math.max(room.width / size.width, room.height / size.height);
        const [width, height] = [size.width * scale, size.height * scale];
        drawTurned(context, photo, turn, { width, height }, (room.width - width) / 2, (room.height - height) / 2);
        return asJpeg(canvas, quality);
      });
      await disk().write(`${directory}/${name}`, await toBytes(file));
    };
    await fitted('render.webp', PHOTO_LONG_SIDE, 0.92);
    await fitted('preview.webp', PREVIEW_LONG_SIDE, 0.85);
    await flat('cover.jpg', within(size, COVER_LONG_SIDE), 0.8);
    await flat('strip.jpg', strip, 0.8);
    return {
      media: { kind: 'image', duration: 0, hasAudio: false, ...size, fps: 0, ...(isTransparent && { isTransparent }) },
      picture: 'preview.webp',
      renderPicture: 'render.webp',
      hasAudioFile: false,
      strip,
      peaksPerSecond: null,
      recordedAt: earliestDate(new TextDecoder('latin1').decode(await contents.slice(0, NOTES).arrayBuffer())),
      ...(turn !== 0 && { turn }),
    };
  } finally {
    photo.close();
  }
}
