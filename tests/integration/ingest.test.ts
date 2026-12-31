import { mkdir, readFile, stat, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import type { QuarterTurns } from '../../src/core/asset.ts';
import { ffmpeg, numberedFiles, toolchains } from '../../src/server/ffmpeg.ts';
import { nominalFrameRate, PeakCollector, prepareMedia } from '../../src/server/ingest.ts';
import { sharp } from '../../src/server/sharp.ts';
import { writeHeic } from '../support/heic.ts';
import { decodeBarcode, ffmpegBundled, makeVideo, readFrames, readSound, temporaryDirectory, tone, toneLevel, wav } from '../support/media.ts';

let root: string;
let remove: () => Promise<void>;
beforeAll(async () => {
  ({ directory: root, remove } = await temporaryDirectory('ingest'));
});
afterAll(() => remove());

async function prepare(input: string, turn: QuarterTurns = 0) {
  const directory = `${input}.out${turn}`;
  await mkdir(directory);
  const steps: number[] = [];
  const prepared = await prepareMedia(input, directory, { turn, onProgress: (fraction) => steps.push(fraction) });
  return { prepared, steps, out: (name: string) => path.join(directory, name) };
}

const numbered = (id: number, count: number) => Array.from({ length: count }, (_, frame) => `${id}:${frame}`);

describe('ordinary video', () => {
  it('keeps every frame and the sound', async () => {
    const input = await makeVideo(path.join(root, 'plain.mp4'), { id: 3, frames: 60, sound: tone(440) });
    const { prepared, steps, out } = await prepare(input);
    expect(prepared).toMatchObject({
      media: { kind: 'video', duration: 2, hasAudio: true, width: 640, height: 360, fps: 30 },
      picture: 'preview.mp4',
      renderPicture: 'original',
      strip: { count: 2, columns: 2, width: 160, height: 90 },
    });
    expect(await readFrames(out('preview.mp4'))).toEqual(numbered(3, 60));

    const sound = await readSound(out('audio.m4a'));
    expect(sound.data.length / sound.rate).toBeCloseTo(2, 1);
    expect(toneLevel(sound, 440, 0.2, 1.8)).toBeCloseTo(0.5, 1);

    const peaks = await readFile(out('peaks.bin'));
    expect(peaks.length).toBeGreaterThanOrEqual(200);
    expect(peaks.length).toBeLessThanOrEqual(206);
    expect(peaks[100]).toBeGreaterThan(110);
    expect(peaks[100]).toBeLessThan(145);

    const strip = await sharp(out('strip.jpg')).metadata();
    expect([strip.width, strip.height]).toEqual([320, 90]);
    expect(await decodeBarcode(await readFile(out('cover.jpg')))).toBe('3:0');
    expect(steps.at(-1)).toBe(1);
    expect(steps).toEqual(steps.toSorted((a, b) => a - b));
  });

  it('shrinks large pictures for the preview only', async () => {
    const input = await makeVideo(path.join(root, 'large.mp4'), { id: 1, frames: 5, width: 1920, height: 1080 });
    const { prepared, out } = await prepare(input);
    expect(prepared.media).toMatchObject({ width: 1920, height: 1080, hasAudio: false });
    expect(prepared.hasAudioFile).toBe(false);
    expect((await sharp(await firstFrame(out('preview.mp4'))).metadata()).height).toBe(720);
  });
});

async function firstFrame(file: string): Promise<Buffer> {
  return ffmpegBundled(['-i', file, '-frames:v', '1', '-c:v', 'png', '-f', 'image2pipe', 'pipe:1']);
}

describe('difficult sources', () => {
  it('turns a rotated phone video upright', async () => {
    const flat = await makeVideo(path.join(root, 'flat.mp4'), { id: 2, frames: 10 });
    const input = path.join(root, 'rotated.mp4');
    await ffmpegBundled(['-display_rotation', '90', '-i', flat, '-c', 'copy', input]);
    const { prepared, out } = await prepare(input);
    expect(prepared.media).toMatchObject({ width: 360, height: 640 });
    // Turned a quarter anticlockwise, so turning it back makes it readable.
    expect(await readFrames(out('preview.mp4'), { rotate: 90 })).toEqual(numbered(2, 10));
  });

  it('gives a varying frame rate a steady one without drifting', async () => {
    // 1 second at 30 fps, then 1 second where only every third frame exists.
    const kept = [...Array(30).keys(), ...Array.from({ length: 10 }, (_, index) => 30 + index * 3)];
    const source = await makeVideo(path.join(root, 'steady.mp4'), { id: 4, frames: 60 });
    const pictures = path.join(root, 'vfr-pictures');
    await mkdir(pictures);
    await ffmpegBundled(['-i', source, '-f', 'image2', '-start_number', '0', numberedFiles(pictures, '%d.png')]);
    const nameOf = (frame: number) => path.join(pictures, `${frame}.png`).replaceAll("'", String.raw`'\''`);
    const lines = kept.map((frame, index) => `file '${nameOf(frame)}'\nduration ${((kept[index + 1] ?? 60) - frame) / 30}`);
    await writeFile(path.join(pictures, 'list.txt'), `ffconcat version 1.0\n${lines.join('\n')}\n`);
    const input = path.join(root, 'vfr.mp4');
    await ffmpegBundled(['-f', 'concat', '-safe', '0', '-i', path.join(pictures, 'list.txt'), '-fps_mode', 'vfr', '-c:v', 'libx264', '-pix_fmt', 'yuv420p', input]);

    const { prepared, out } = await prepare(input);
    const frames = await readFrames(out('preview.mp4'));
    const fps = prepared.media.fps;
    expect(Number.isInteger(fps)).toBe(true);
    // At every moment the preview shows the frame that was on screen then.
    for (const [index, frame] of frames.entries()) {
      const expected = kept.findLast((candidate) => candidate / 30 <= index / fps + 0.001)!;
      expect(Math.abs(Number(frame.split(':')[1]) - expected)).toBeLessThanOrEqual(3);
    }
    expect(prepared.media.duration).toBeCloseTo(59 / 30, 0);
  });

  it('keeps late sound in sync by padding it with silence', async () => {
    const silent = await makeVideo(path.join(root, 'silent.mp4'), { id: 5, frames: 60 });
    const soundFile = path.join(root, 'late.wav');
    await writeFile(soundFile, wav(1, tone(700)));
    const input = path.join(root, 'late.mp4');
    await ffmpegBundled(['-i', silent, '-itsoffset', '1', '-i', soundFile, '-c:v', 'copy', '-c:a', 'aac', input]);
    const { out } = await prepare(input);
    const sound = await readSound(out('audio.m4a'));
    expect(toneLevel(sound, 700, 0.1, 0.9)).toBeLessThan(0.01);
    expect(toneLevel(sound, 700, 1.1, 1.9)).toBeCloseTo(0.5, 1);
  });

  it('converts HDR to standard colours and exports from that copy', async () => {
    const input = await makeVideo(path.join(root, 'hdr.mov'), {
      id: 6,
      frames: 10,
      encode: [
        ...['-c:v', 'libx265', '-preset', 'ultrafast', '-tag:v', 'hvc1', '-pix_fmt', 'yuv420p10le'],
        ...['-x265-params', 'log-level=error:colorprim=bt2020:transfer=arib-std-b67:colormatrix=bt2020nc'],
        ...['-color_primaries', 'bt2020', '-color_trc', 'arib-std-b67', '-colorspace', 'bt2020nc'],
      ],
    });
    const { prepared, out } = await prepare(input);
    expect(prepared.renderPicture).toBe('render.mp4');
    expect((await stat(out('render.mp4'))).size).toBeGreaterThan(0);
  });

  it('makes a render copy for codecs Chromium cannot decode, with square pixels', async () => {
    const input = await makeVideo(path.join(root, 'old.avi'), {
      id: 7,
      frames: 25,
      fps: 25,
      width: 720,
      height: 576,
      sound: tone(500),
      encode: ['-c:v', 'mjpeg', '-pix_fmt', 'yuvj420p', '-q:v', '2', '-aspect', '16:9', '-c:a', 'pcm_s16le'],
    });
    const { prepared, out } = await prepare(input);
    expect(prepared).toMatchObject({ renderPicture: 'render.mp4', media: { width: 1024, height: 576, fps: 25 } });
    expect(await readFrames(out('render.mp4'))).toEqual(numbered(7, 25));
  });

  it('makes a render copy of an MP4 with stretched pixels', async () => {
    const encode = ['-c:v', 'libx264', '-preset', 'veryfast', '-pix_fmt', 'yuv420p', '-aspect', '16:9'];
    const input = await makeVideo(path.join(root, 'stretched.mp4'), { id: 7, frames: 5, width: 640, height: 480, encode });
    const { prepared } = await prepare(input);
    expect(prepared).toMatchObject({ renderPicture: 'render.mp4', media: { width: 853, height: 480 } });
  });

  it('exports HEVC from the original, which Remotion can decode', async () => {
    const input = await makeVideo(path.join(root, 'phone.mov'), {
      id: 8,
      frames: 10,
      encode: ['-c:v', 'libx265', '-preset', 'ultrafast', '-tag:v', 'hvc1', '-pix_fmt', 'yuv420p', '-x265-params', 'log-level=error'],
    });
    const { prepared, out } = await prepare(input);
    expect(prepared.renderPicture).toBe('original');
    expect(await readFrames(out('preview.mp4'))).toEqual(numbered(8, 10));
  });
});

describe('a picture that is turned', () => {
  const TURNS = [1, 2, 3] as const;
  /** What a video holds, whatever is written around it. */
  const contentOf = (file: string) =>
    ffmpegBundled(['-i', file, '-map', '0:v', '-c', 'copy', '-bsf:v', 'h264_mp4toannexb', '-f', 'h264', 'pipe:1']);

  type Colour = 'red' | 'green' | 'blue' | 'white' | 'black';
  const LEVELS: Record<Colour, number[]> = { red: [255, 0, 0], green: [0, 255, 0], blue: [0, 0, 255], white: [255, 255, 255], black: [0, 0, 0] };
  /** Red and green above, blue and white below. */
  const fourColours = async (): Promise<Buffer> =>
    sharp(Buffer.from((['red', 'green', 'blue', 'white'] as const).flatMap((colour) => LEVELS[colour])), { raw: { width: 2, height: 2, channels: 3 } })
      .resize(400, 200, { kernel: 'nearest', fit: 'fill' })
      .png()
      .toBuffer();
  /** The colours in the corners, clockwise from the upper left one. */
  async function cornersOf(picture: Buffer): Promise<string[]> {
    const { data, info } = await sharp(picture).removeAlpha().raw().toBuffer({ resolveWithObject: true });
    const [left, right, top, bottom] = [info.width * 0.25, info.width * 0.75, info.height * 0.25, info.height * 0.75].map(Math.round) as [number, number, number, number];
    return [[left, top], [right, top], [right, bottom], [left, bottom]].map(([x, y]) => {
      const at = (y! * info.width + x!) * 3;
      const seen = [...data.subarray(at, at + 3)].map((value) => (value > 127 ? 255 : 0)).join();
      return Object.entries(LEVELS).find(([, levels]) => levels.join() === seen)?.[0] ?? seen;
    });
  }
  const turnedBy = (corners: string[], turn: number) => [...corners.slice(4 - turn), ...corners.slice(0, 4 - turn)];

  it.each(TURNS)('is turned by %d quarters without losing quality', async (turn) => {
    const input = await makeVideo(path.join(root, `turned-${turn}.mp4`), { id: 10, frames: 45, sound: tone(440) });
    const { prepared, out } = await prepare(input, turn);
    const size = turn === 2 ? { width: 640, height: 360 } : { width: 360, height: 640 };
    expect(prepared).toMatchObject({ turn, renderPicture: 'render.mp4', media: { ...size, duration: 1.5, hasAudio: true } });
    for (const name of ['preview.mp4', 'render.mp4']) {
      expect(await readFrames(out(name), { rotate: 360 - turn * 90 })).toEqual(numbered(10, 45));
    }
    expect((await contentOf(out('render.mp4'))).equals(await contentOf(input))).toBe(true);
    expect(toneLevel(await readSound(out('audio.m4a')), 440, 0.2, 1.1)).toBeCloseTo(0.5, 1);

    const cover = await sharp(await readFile(out('cover.jpg'))).rotate(360 - turn * 90).png().toBuffer();
    expect(await decodeBarcode(cover)).toBe('10:0');
    const strip = await sharp(out('strip.jpg')).metadata();
    expect([strip.width, strip.height]).toEqual([2 * (turn === 2 ? 160 : 51), 90]);
  });

  it('is turned further when the camera has turned it already', async () => {
    const flat = await makeVideo(path.join(root, 'held.mp4'), { id: 11, frames: 5 });
    const input = path.join(root, 'held-upright.mp4');
    await ffmpegBundled(['-display_rotation', '-90', '-i', flat, '-c', 'copy', input]);
    for (const turn of TURNS) {
      const { prepared, out } = await prepare(input, turn);
      expect(prepared.media).toMatchObject(turn === 2 ? { width: 360, height: 640 } : { width: 640, height: 360 });
      for (const name of ['preview.mp4', 'render.mp4']) {
        expect(await readFrames(out(name), { rotate: (630 - turn * 90) % 360 })).toEqual(numbered(11, 5));
      }
    }
  });

  it('stays a mirror image', async () => {
    const flat = path.join(root, 'selfie-flat.mp4');
    const encode = ['-c:v', 'libx264', '-pix_fmt', 'yuv420p'];
    await ffmpegBundled(['-f', 'image2pipe', '-framerate', '30', '-c:v', 'png', '-i', 'pipe:0', ...encode, flat], Array(5).fill(await fourColours()));
    const input = path.join(root, 'selfie.mp4');
    await ffmpegBundled(['-display_rotation', '90', '-display_hflip', '-i', flat, '-c', 'copy', input]);
    const seen = await cornersOf(await firstFrame((await prepare(input)).out('preview.mp4')));
    expect(seen).toEqual(['white', 'green', 'red', 'blue']);
    for (const turn of TURNS) {
      const { out } = await prepare(input, turn);
      for (const name of ['preview.mp4', 'render.mp4']) {
        expect(await cornersOf(await firstFrame(out(name))), `${name}, ${turn}`).toEqual(turnedBy(seen, turn));
      }
    }
  });

  it('is copied from HEVC as well', async () => {
    const encode = ['-c:v', 'libx265', '-preset', 'ultrafast', '-tag:v', 'hvc1', '-pix_fmt', 'yuv420p', '-x265-params', 'log-level=error'];
    const input = await makeVideo(path.join(root, 'turned-hevc.mov'), { id: 13, frames: 5, encode });
    const { out } = await prepare(input, 3);
    expect(await readFrames(out('render.mp4'), { rotate: 90 })).toEqual(numbered(13, 5));
    expect((await readFile(out('render.mp4'))).includes('hvc1')).toBe(true);
  });

  it('is drawn anew when the file has no place for the turn', async () => {
    // MP4 does not know VP8.
    const encode = ['-c:v', 'libvpx', '-b:v', '2M', '-deadline', 'realtime', '-cpu-used', '8', '-pix_fmt', 'yuv420p'];
    const input = await makeVideo(path.join(root, 'turned.webm'), { id: 14, frames: 10, encode });
    expect((await prepare(input)).prepared.renderPicture).toBe('original');
    const { prepared, out } = await prepare(input, 1);
    expect(prepared.renderPicture).toBe('render.mp4');
    expect(await readFrames(out('render.mp4'), { rotate: 270 })).toEqual(numbered(14, 10));
  });

  it('turns photos on top of what the camera says', async () => {
    const photo = path.join(root, 'held.png');
    // The camera was turned, and wrote that down.
    await sharp(await sharp(await fourColours()).rotate(270).png().toBuffer()).withMetadata({ orientation: 6 }).png().toFile(photo);
    for (const turn of [0, ...TURNS] as const) {
      const { prepared, out } = await prepare(photo, turn);
      const [width, height] = turn % 2 === 1 ? [200, 400] : [400, 200];
      expect(prepared).toMatchObject({ media: { width, height }, renderPicture: 'render.webp' });
      expect(prepared.turn).toBe(turn || undefined);
      for (const name of ['render.webp', 'preview.webp', 'cover.jpg', 'strip.jpg']) {
        expect(await cornersOf(await readFile(out(name))), `${name}, ${turn}`).toEqual(turnedBy(['red', 'green', 'white', 'blue'], turn));
      }
    }
  });

  it('means nothing for sound', async () => {
    const input = path.join(root, 'turned.wav');
    await writeFile(input, wav(1, tone(440)));
    const { prepared } = await prepare(input, 1);
    expect(prepared).toMatchObject({ picture: null, renderPicture: null, media: { kind: 'audio' } });
    expect(prepared.turn).toBeUndefined();
  });
});

describe('sound', () => {
  it('treats a song with an album cover as audio', async () => {
    const soundFile = path.join(root, 'song.wav');
    await writeFile(soundFile, wav(3, tone(440)));
    const cover = path.join(root, 'cover.jpg');
    await sharp({ create: { width: 300, height: 300, channels: 3, background: 'red' } }).jpeg().toFile(cover);
    const input = path.join(root, 'song.mp3');
    await ffmpegBundled([
      ...['-i', soundFile, '-i', cover, '-map', '0:a', '-map', '1:v'],
      ...['-c:a', 'libmp3lame', '-c:v', 'copy', '-disposition:v', 'attached_pic', input],
    ]);
    const { prepared } = await prepare(input);
    expect(prepared).toMatchObject({ picture: null, renderPicture: null, strip: null, hasAudioFile: true });
    expect(prepared.media).toMatchObject({ kind: 'audio', width: 0 });
    expect(prepared.media.duration).toBeCloseTo(3, 1);
  });

  it('measures peaks across chunk boundaries', () => {
    const data = wav(1, (seconds) => (seconds < 0.5 ? 0 : 1), 8000);
    const whole = new PeakCollector();
    whole.push(data);
    const pieces = new PeakCollector();
    for (let offset = 0; offset < data.length; offset += 7) pieces.push(data.subarray(offset, offset + 7));
    const expected = [...Array(50).fill(0), ...Array(50).fill(255)];
    expect([...whole.finish()]).toEqual(expected);
    expect([...pieces.finish()]).toEqual(expected);
  });
});

describe('images', () => {
  it('applies the camera orientation and keeps transparency', async () => {
    const photo = path.join(root, 'photo.jpg');
    await sharp({ create: { width: 400, height: 200, channels: 3, background: 'blue' } })
      .jpeg()
      .withMetadata({ orientation: 6 })
      .toFile(photo);
    const { prepared, out } = await prepare(photo);
    expect(prepared.media).toMatchObject({ kind: 'image', width: 200, height: 400, duration: 0 });
    const rendered = await sharp(out('render.webp')).metadata();
    expect([rendered.width, rendered.height]).toEqual([200, 400]);

    const logo = path.join(root, 'logo.png');
    await sharp({ create: { width: 50, height: 50, channels: 4, background: { r: 0, g: 0, b: 0, alpha: 0 } } }).png().toFile(logo);
    const second = await prepare(logo);
    expect((await sharp(second.out('render.webp')).metadata()).hasAlpha).toBe(true);
  });

  const plain = (background: string | { r: number; g: number; b: number; alpha: number }) =>
    sharp({ create: { width: 60, height: 40, channels: 4, background } });
  const clear = { r: 200, g: 100, b: 50, alpha: 0.5 };
  it.each([
    { name: 'grey.jpg', picture: plain('#5a5a5a').removeAlpha().toColourspace('b-w').jpeg({ quality: 100 }), space: 'b-w', colour: [90, 90, 90, 255] },
    { name: 'grey and clear.png', picture: plain({ r: 90, g: 90, b: 90, alpha: 0.5 }).toColourspace('b-w').png(), space: 'b-w', colour: [90, 90, 90, 128] },
    { name: 'deep.png', picture: plain('#c86432').removeAlpha().toColourspace('rgb16').png(), space: 'rgb16', colour: [200, 100, 50, 255] },
    { name: 'few colours.png', picture: plain(clear).png({ palette: true }), space: 'srgb', colour: [200, 100, 50, 128] },
    { name: 'print.jpg', picture: plain('#c86432').removeAlpha().toColourspace('cmyk').jpeg({ quality: 100 }), space: 'cmyk', colour: [200, 100, 50, 255] },
    { name: 'opaque.png', picture: plain('#c86432').png(), space: 'srgb', colour: [200, 100, 50, 255] },
  ])('keeps the colours of $name', async ({ name, picture, space, colour }) => {
    const photo = path.join(root, name);
    await picture.toFile(photo);
    expect((await sharp(photo).metadata()).space).toBe(space);
    const { prepared, out } = await prepare(photo);
    expect(prepared.media.isTransparent ?? false).toBe(colour[3] !== 255);
    for (const file of ['render.webp', 'preview.webp']) {
      const pixel = await sharp(out(file)).ensureAlpha().extract({ left: 30, top: 20, width: 1, height: 1 }).raw().toBuffer();
      // Print colours are never quite the same on a screen.
      const furthest = Math.max(...colour.map((value, channel) => Math.abs(pixel[channel]! - value)));
      expect([file, furthest <= (space === 'cmyk' ? 25 : 2)]).toEqual([file, true]);
    }
  });
});

describe('photos of iPhones', () => {
  const width = 310;
  const height = 200;
  /** Colours that change from left to right and from top to bottom, so no turn and no wrong tile goes unnoticed. */
  const pixels = Buffer.from(
    Array.from({ length: width * height }, (_, index) => {
      const x = (index % width) / width;
      const y = Math.floor(index / width) / height;
      return [40 + 180 * x, 40 + 180 * y, x < 0.3 && y < 0.3 ? 230 : 60];
    }).flat(),
  );
  const stored = () => sharp(pixels, { raw: { width, height, channels: 3 } });

  /** Mean and largest difference between two pictures, from 0 to 255. */
  async function compare(file: string, expected: Buffer) {
    const [seen, wanted] = await Promise.all(
      [file, expected].map((input) => sharp(input).removeAlpha().raw().toBuffer({ resolveWithObject: true })),
    );
    expect([seen!.info.width, seen!.info.height]).toEqual([wanted!.info.width, wanted!.info.height]);
    const differences = [...seen!.data].map((value, index) => Math.abs(value - wanted!.data[index]!));
    const { length } = differences;
    return { mean: differences.reduce((sum, value) => sum + value, 0) / length, wrong: differences.filter((value) => value > 24).length / length };
  }

  it.each([
    { name: 'in one piece', options: {}, upright: () => stored() },
    { name: 'cut into tiles', options: { tile: 128 }, upright: () => stored() },
    { name: 'turned to the left', options: { tile: 128, turn: 1 }, upright: () => stored().rotate(270) },
    { name: 'upside down', options: { tile: 128, turn: 2 }, upright: () => stored().rotate(180) },
    { name: 'turned to the right', options: { tile: 128, turn: 3 }, upright: () => stored().rotate(90) },
    { name: 'mirrored left to right', options: { mirror: 'left-right' as const }, upright: () => stored().flop() },
    { name: 'mirrored top to bottom', options: { tile: 128, mirror: 'top-bottom' as const }, upright: () => stored().flip() },
    {
      name: 'turned and then mirrored',
      options: { tile: 128, turn: 3, mirror: 'left-right' as const },
      upright: async () => sharp(await stored().rotate(90).png().toBuffer()).flop(),
    },
  ])('opens a photo $name', async ({ name, options, upright }) => {
    const photo = await writeHeic(path.join(root, `${name}.heic`), { pixels, width, height, ...options });
    const expected = await (await upright()).png().toBuffer();
    const size = await sharp(expected).metadata();
    const { prepared, out } = await prepare(photo);
    expect(prepared).toMatchObject({
      media: { kind: 'image', width: size.width, height: size.height },
      picture: 'preview.webp',
      renderPicture: 'render.webp',
      strip: { count: 1 },
    });
    const difference = await compare(out('render.webp'), expected);
    expect(difference.mean).toBeLessThan(3);
    expect(difference.wrong).toBeLessThan(0.005);
    const cover = await sharp(out('cover.jpg')).metadata();
    expect([cover.width, cover.height]).toEqual([size.width, size.height]);
  });

  it('shows the colours of the screen profile it was taken with', async () => {
    const { icc: profile } = await sharp(await stored().withIccProfile('p3').png().toBuffer()).metadata();
    const flat = Buffer.from(Array.from({ length: 128 * 128 }, () => [200, 80, 60]).flat());
    const photo = await writeHeic(path.join(root, 'wide colours.heic'), {
      ...{ pixels: flat, width: 128, height: 128, profile: profile! },
    });
    const { out } = await prepare(photo);
    const { data } = await sharp(out('render.webp')).raw().toBuffer({ resolveWithObject: true });
    // The same colour in sRGB, which every browser takes for granted.
    const middle = [...data.subarray((64 * 128 + 64) * 3, (64 * 128 + 64) * 3 + 3)];
    for (const [channel, value] of [217, 71, 51].entries()) expect(Math.abs(middle[channel]! - value)).toBeLessThanOrEqual(4);
  });

  it('says so when the picture in it is damaged', async () => {
    const photo = await writeHeic(path.join(root, 'damaged.heic'), { pixels, width, height, tile: 128 });
    const data = await readFile(photo);
    data.fill(0, data.lastIndexOf('mdat', undefined, 'latin1') + 4);
    await writeFile(photo, data);
    await expect(prepare(photo)).rejects.toMatchObject({ status: 422, code: 'unreadable_media' });
  });
});

describe('the date of a recording', () => {
  it('is read from videos and photos, unless the clock was never set', async () => {
    const encode = (date: string) => ['-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-metadata', `creation_time=${date}`];
    const dated = await makeVideo(path.join(root, 'dated.mp4'), { id: 1, frames: 5, encode: encode('2026-07-12T14:03:20Z') });
    expect((await prepare(dated)).prepared.recordedAt).toBe('2026-07-12T14:03:20');
    const undated = await makeVideo(path.join(root, 'undated.mp4'), { id: 1, frames: 5, encode: encode('1970-01-01T00:00:00Z') });
    expect((await prepare(undated)).prepared.recordedAt).toBeNull();

    const photo = path.join(root, 'dated.jpg');
    await sharp({ create: { width: 40, height: 20, channels: 3, background: 'blue' } })
      .jpeg()
      .withExif({ IFD0: { DateTime: '2026:08:01 10:00:00' }, IFD2: { DateTimeOriginal: '2026:07:12 09:15:00' } })
      .toFile(photo);
    expect((await prepare(photo)).prepared.recordedAt).toBe('2026-07-12T09:15:00');
  });
});

describe('refused files', () => {
  const refuse = async (name: string, content: string | Buffer) => {
    const input = path.join(root, name);
    await writeFile(input, content);
    await expect(prepare(input)).rejects.toMatchObject({ status: 422, code: 'unreadable_media' });
  };

  it('rejects text, SVG and truncated files', async () => {
    await refuse('notes.mp4', 'bu bir video değil');
    await refuse('drawing.png', '<svg xmlns="http://www.w3.org/2000/svg" width="10" height="10"><rect width="10" height="10"/></svg>');
    const video = await readFile(await makeVideo(path.join(root, 'whole.mp4'), { id: 1, frames: 10 }));
    await refuse('truncated.mp4', video.subarray(0, 600));
  });

  it('rejects a small file that would fill the disk', async () => {
    const endless = path.join(root, 'endless gaps.mp4');
    // Six pictures, each more than five hours after the one before.
    const encode = ['-c:v', 'libx264', '-bf', '0', '-pix_fmt', 'yuv420p'];
    await makeVideo(endless, { id: 1, frames: 6, fps: 1 / 20_000, width: 64, height: 64, encode });
    expect((await stat(endless)).size).toBeLessThan(5000);
    await expect(prepare(endless)).rejects.toMatchObject({ status: 422, code: 'media_too_long' });
  });

  it('does not follow playlists to other files', async () => {
    const secret = await makeVideo(path.join(root, 'secret.mp4'), { id: 9, frames: 5 });
    await refuse('list.mp4', `ffconcat version 1.0\nfile '${secret}'\n`);
    await refuse('stream.m3u8', `#EXTM3U\n#EXT-X-TARGETDURATION:1\n#EXTINF:1,\n${secret}\n#EXT-X-ENDLIST\n`);
  });

  it('stops when cancelled', async () => {
    const input = await makeVideo(path.join(root, 'cancel.mp4'), { id: 1, frames: 30 });
    const directory = `${input}.out`;
    await mkdir(directory);
    const controller = new AbortController();
    const pending = prepareMedia(input, directory, { signal: controller.signal });
    controller.abort();
    await expect(pending).rejects.toMatchObject({ name: 'AbortError' });
  });
});

describe('stopping', () => {
  it('is over only when nothing writes any more', async () => {
    const source = await makeVideo(path.join(root, 'endless.mp4'), { id: 1, frames: 30 });
    const output = path.join(root, 'stopped.ts');
    const controller = new AbortController();
    const [tools] = await toolchains();
    const work = ffmpeg(tools!, source, ['-c:v', 'libx264', '-flush_packets', '1', '-f', 'mpegts', output], {
      signal: controller.signal,
      inputOptions: ['-stream_loop', '-1'],
    });
    await vi.waitFor(() => stat(output), { timeout: 10_000 });
    controller.abort();
    await expect(work).rejects.toMatchObject({ name: 'AbortError' });
    const { size, mtimeMs } = await stat(output);
    await sleep(300);
    expect(await stat(output)).toMatchObject({ size, mtimeMs });
  });
});

describe('nominalFrameRate', () => {
  it.each([
    ['30/1', '30/1', 30],
    ['30000/1001', '30000/1001', 30000 / 1001],
    ['2987/100', '90000/1', 30],
    ['120/1', '120/1', 60],
    ['0/0', '0/0', 30],
    ['330/19', '30/1', 30],
  ])('average %s with base %s becomes %d', (average, base, expected) => {
    expect(nominalFrameRate({ avg_frame_rate: average, r_frame_rate: base })).toBeCloseTo(expected, 6);
  });
});
