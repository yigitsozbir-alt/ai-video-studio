import { writeFile } from 'node:fs/promises';
import type { IncomingMessage } from 'node:http';
import net, { type AddressInfo } from 'node:net';
import path from 'node:path';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { installedHeadlessShell } from '../../src/chat/browser.ts';
import type { MediaInfo } from '../../src/core/asset.ts';
import {
  createDocument,
  createTrack,
  DEFAULT_CAPTION_STYLE,
  DEFAULT_LAYOUT,
  DEFAULT_TEXT_STYLE,
  EFFECT_KINDS,
  FONT_IDS,
  NEUTRAL_COLOR,
  NEUTRAL_LOOK,
  TRANSITION_KINDS,
  type Clip,
  type ColorCorrection,
  type Look,
  type ProjectDocument,
  type TextClip,
  type Track,
  type VideoClip,
} from '../../src/core/document.ts';
import { gradeColor, gradeStage, toneOf, type Rgb } from '../../src/core/grade.ts';
import { sceneOf } from '../../src/core/scene.ts';
import { createClip, createTitle } from '../../src/core/timeline.ts';
import { sharp } from '../../src/server/sharp.ts';
import { openStudio, type Studio } from '../../src/worker/studio.ts';
import { openBrowsers } from '../support/browser.ts';
import { askLocal } from '../support/local.ts';
import { decodeBarcode, makeVideo, readFrames, temporaryDirectory } from '../support/media.ts';

/** Draws documents in the browser the export uses, and measures the pictures. */

const [WIDTH, HEIGHT] = [640, 360];
const RED = [200, 20, 20] as const;
const BLUE = [20, 20, 200] as const;

/** 8 by 4 patches: greys, and colours of different strength. */
const PATCHES: Rgb[] = Array.from({ length: 32 }, (_, index) => {
  if (index < 8) return [index / 7, index / 7, index / 7];
  const angle = ((index % 8) / 8) * 2 * Math.PI;
  const [middle, spread] = [0.25 * Math.floor(index / 8), index < 16 ? 0.12 : 0.22];
  return [0, 2.1, 4.2].map((shift) => middle + spread * Math.cos(angle + shift)) as unknown as Rgb;
});

let studio: Studio;
let directory: string;
let remove: () => Promise<void>;
let media: Record<string, MediaInfo>;
const abort = new AbortController();

const flat = ([r, g, b]: readonly number[]) =>
  sharp({ create: { width: WIDTH, height: HEIGHT, channels: 3, background: { r: r!, g: g!, b: b! } } })
    .png()
    .toBuffer();

beforeAll(async () => {
  ({ directory, remove } = await temporaryDirectory('studio'));
  const file = (name: string) => path.join(directory, name);
  const patches = await sharp(
    Buffer.from(PATCHES.flatMap((color) => color.map((value) => Math.round(value * 255)))),
    { raw: { width: 8, height: 4, channels: 3 } },
  )
    .resize(WIDTH, HEIGHT, { kernel: 'nearest', fit: 'fill' })
    .png()
    .toBuffer();
  const halves = await sharp(await flat(RED))
    .composite([{ input: await sharp(await flat(BLUE)).resize(WIDTH / 2, HEIGHT, { fit: 'fill' }).toBuffer(), left: WIDTH / 2, top: 0 }])
    .png()
    .toBuffer();
  // Fine lines, so everything that moves or smears a picture changes it.
  const pattern = await sharp({ create: { width: WIDTH, height: HEIGHT, channels: 3, background: '#30363c' } })
    .composite(
      Array.from({ length: 40 }, (_, index) => ({
        input: { create: { width: 6, height: 300, channels: 3 as const, background: index % 2 ? '#f4e8c8' : '#7fb0d8' } },
        left: 10 + index * 16,
        top: 10 + (index % 5) * 8,
      })),
    )
    .png()
    .toBuffer();
  // Taller than the screen, and with far more pixels than it.
  const [tall, stripe] = [{ width: 1080, height: 1920 }, 15];
  const stripes = await sharp({ create: { ...tall, channels: 3, background: '#000' } })
    .composite(
      Array.from({ length: tall.width / stripe / 2 }, (_, index) => ({
        input: { create: { width: stripe, height: tall.height, channels: 3 as const, background: '#fff' } },
        ...{ left: index * 2 * stripe, top: 0 },
      })),
    )
    .png()
    .toBuffer();
  await Promise.all([
    writeFile(file('patches.png'), patches),
    writeFile(file('stripes.png'), stripes),
    writeFile(file('halves.png'), halves),
    writeFile(file('pattern.png'), pattern),
    flat(RED).then((png) => writeFile(file('red.png'), png)),
    flat(BLUE).then((png) => writeFile(file('blue.png'), png)),
    makeVideo(file('numbers.mp4'), { id: 5, frames: 90 }),
  ]);
  const image: MediaInfo = { kind: 'image', duration: 0, hasAudio: false, width: WIDTH, height: HEIGHT, fps: 0 };
  media = {
    patchesasset: image,
    halvesasset: image,
    patternasset: image,
    redasset: image,
    blueasset: image,
    stripesasset: { ...image, ...tall },
    numbersasset: { ...image, kind: 'video', duration: 3, fps: 30 },
  };
  studio = await openStudio({
    files: Object.fromEntries(
      Object.entries(media).map(([id, info]) => [
        id,
        { picture: file(id.replace('asset', info.kind === 'video' ? '.mp4' : '.png')), media: info },
      ]),
    ),
    browserExecutable: installedHeadlessShell() ?? null,
    signal: abort.signal,
  });
}, 120_000);
afterAll(async () => {
  await studio?.close();
  await remove();
});

/** Picture and video clips share all of these fields. */
type Change = Partial<Omit<VideoClip, 'kind' | 'assetId'>>;

const clip = (asset: string, change: Change = {}): Clip =>
  ({ ...createClip(asset, media[asset]!, 30), duration: 60, ...change }) as Clip;
const track = (...clips: Clip[]): Track => ({ ...createTrack('video'), clips });
const title = (text: string, change: Partial<TextClip>): TextClip => ({ ...createTitle(text, 30), duration: 60, ...change });

function documentOf(tracks: Track[], change: Partial<ProjectDocument> = {}): ProjectDocument {
  return { ...createDocument('Deneme'), ...change, tracks };
}

interface Pixels {
  at: (x: number, y: number) => number[];
  mean: number[];
  data: Buffer;
}

async function draw(document: ProjectDocument, frames: number[]): Promise<Pixels[]> {
  return Promise.all(
    (await studio.renderStills(document, frames, HEIGHT)).map(async (jpeg) => {
      const { data, info } = await sharp(jpeg).removeAlpha().raw().toBuffer({ resolveWithObject: true });
      const mean = [0, 0, 0];
      for (let index = 0; index < data.length; index += 1) mean[index % 3]! += data[index]! / (data.length / 3);
      const at = (x: number, y: number) => {
        const start = (Math.round(y) * info.width + Math.round(x)) * 3;
        return [...data.subarray(start, start + 3)];
      };
      return { at, mean, data };
    }),
  );
}

const distance = (a: readonly number[], b: readonly number[]) =>
  Math.max(...a.map((value, index) => Math.abs(value - b[index]!)));

/** Average difference of two pictures per pixel and channel. */
const difference = (a: Pixels, b: Pixels) =>
  a.data.reduce((sum, value, index) => sum + Math.abs(value - b.data[index]!), 0) / a.data.length;

describe('drawing a document', () => {
  it('corrects colours as calculated', async () => {
    const corrections: Array<Partial<ColorCorrection>> = [
      { exposure: 0.8 },
      { exposure: -0.7, contrast: 0.4 },
      { contrast: -0.6, saturation: 0.7 },
      { highlights: -0.8, shadows: 0.6 },
      { highlights: 0.5, shadows: -0.6, saturation: -0.5 },
      { temperature: 0.6, tint: -0.4 },
    ];
    const looks: Array<Partial<Look> | null> = [
      null,
      { contrast: 0.25, shadowHue: 200, shadowTone: 0.5, highlightHue: 35, highlightTone: 0.4 },
      { fade: 0.6, saturation: -0.2 },
    ];
    for (const [index, correction] of corrections.entries()) {
      const color = { ...NEUTRAL_COLOR, ...correction };
      const wanted = looks[index % looks.length]!;
      const look = wanted && { ...NEUTRAL_LOOK, ...wanted };
      const [picture] = await draw(documentOf([track(clip('patchesasset', { color }))], { look }), [3]);
      const errors = PATCHES.map((patch, cell) => {
        const expected = gradeColor(patch, [gradeStage(color), gradeStage(look)], toneOf(look));
        const actual = picture!.at(((cell % 8) + 0.5) * 80, (Math.floor(cell / 8) + 0.5) * 90);
        return distance(actual, expected.map((value) => value * 255));
      });
      expect(Math.max(...errors), JSON.stringify(correction)).toBeLessThanOrEqual(4);
    }
  });

  it.each(TRANSITION_KINDS)('changes from one clip to the next with %s', async (kind) => {
    const transition = { kind, duration: 20, direction: 'left' as const };
    const document = documentOf([
      track(clip('redasset', { duration: 40 }), clip('blueasset', { start: 40, duration: 40, transition })),
    ]);
    const [before, early, , middle, late, after] = await draw(document, [29, 35, 39, 40, 45, 51]);
    expect(distance(before!.mean, RED)).toBeLessThan(4);
    expect(distance(after!.mean, BLUE)).toBeLessThan(4);
    if (kind === 'black') return expect(Math.max(...middle!.mean)).toBeLessThan(25);
    if (kind === 'white') return expect(Math.min(...middle!.mean)).toBeGreaterThan(225);
    // Never a hole: red and blue together stay as bright as one of them alone.
    for (const { mean } of [early!, middle!, late!]) expect(mean[0]! + mean[2]!).toBeGreaterThan(200);
    expect(early!.mean[0]).toBeGreaterThan(late!.mean[0]!);
    expect(early!.mean[2]).toBeLessThan(late!.mean[2]!);
  });

  it.each(EFFECT_KINDS)('shows the effect %s only while it lasts', async (kind) => {
    const effects = [{ kind, amount: 0.8, at: 20, duration: 20 }];
    const [before, during, later] = await draw(documentOf([track(clip('patternasset', { effects }))]), [10, 24, 50]);
    expect(difference(before!, later!)).toBeLessThan(0.5);
    expect(difference(before!, during!)).toBeGreaterThan(2);
    expect(Math.min(...during!.mean)).toBeGreaterThan(40);
  });

  it('fills what a tall photo leaves free with a soft copy of it', async () => {
    const layout = { ...DEFAULT_LAYOUT, fit: 'blur' as const };
    // Effects need the photo in a canvas, which has as many pixels as it was given.
    const color = { ...NEUTRAL_COLOR, contrast: 0.05 };
    const [picture] = await draw(documentOf([track(clip('stripesasset', { layout, color }))]), [5]);
    const row = (from: number, to: number) => Array.from({ length: to - from }, (_, x) => picture!.at(from + x, HEIGHT / 2)[0]!);
    const spread = (values: number[]) => Math.max(...values) - Math.min(...values);
    expect(spread(row(WIDTH / 2 - 60, WIDTH / 2 + 60))).toBeGreaterThan(200);
    expect(spread(row(40, 200))).toBeLessThan(100);
    expect(spread(row(WIDTH - 200, WIDTH - 40))).toBeLessThan(100);
  });

  it('moves the camera and plays at another speed', async () => {
    const motion = {
      easing: 'linear' as const,
      keys: [
        { at: 0, x: 0.5, y: 0, scale: 2 },
        { at: 30, x: -0.5, y: 0, scale: 2 },
      ],
    };
    const [left, right] = await draw(documentOf([track(clip('halvesasset', { motion }))]), [0, 30]);
    expect(distance(left!.mean, RED)).toBeLessThan(4);
    expect(distance(right!.mean, BLUE)).toBeLessThan(4);

    const fast = documentOf([track(clip('numbersasset', { sourceStart: 10, speed: 2, duration: 30 }))]);
    const slow = documentOf([track(clip('numbersasset', { sourceStart: 10, speed: 0.5, duration: 30 }))]);
    const numbers = async (document: ProjectDocument) =>
      Promise.all((await studio.renderStills(document, [0, 7, 20], HEIGHT)).map(decodeBarcode));
    expect(await numbers(fast)).toEqual(['5:10', '5:24', '5:50']);
    expect(await numbers(slow)).toEqual(['5:10', '5:13', '5:20']);
  });

  it('keeps a clip inside of its part of the picture', async () => {
    const pane = { x: 0.6, y: 0.1, width: 0.3, height: 0.3, radius: 0 };
    const layout = { ...DEFAULT_LAYOUT, fit: 'cover' as const };
    const [picture] = await draw(documentOf([track(clip('blueasset', { pane, layout })), track(clip('redasset'))]), [5]);
    for (const [x, y] of [[0.62, 0.13], [0.88, 0.37]] as const) {
      expect(distance(picture!.at(x * WIDTH, y * HEIGHT), BLUE)).toBeLessThan(6);
    }
    for (const [x, y] of [[0.58, 0.2], [0.92, 0.2], [0.75, 0.07], [0.75, 0.43]] as const) {
      expect(distance(picture!.at(x * WIDTH, y * HEIGHT), RED)).toBeLessThan(6);
    }
  });

  it.each(FONT_IDS)('has the font %s ready in the first frame', async (font) => {
    const text = title('Şöyle ığdır İZMİR', { style: { ...DEFAULT_TEXT_STYLE, font, size: 0.2, backing: 'none' }, animation: 'none' });
    const [first, later] = await draw(documentOf([track(text)]), [0, 30]);
    expect(first!.mean[0]).toBeGreaterThan(3);
    expect(difference(first!, later!)).toBeLessThan(0.05);
  });

  it('shows captions while their words can be heard', async () => {
    const words = ['bir', 'iki', 'üç'];
    const captions = {
      hidden: false,
      style: DEFAULT_CAPTION_STYLE,
      lines: [{ id: 'line00000001', assetId: 'numbersasset', start: 1, end: 2, text: words.join(' '), times: [1, 1.3, 1.3, 1.6, 1.6, 2] }],
    };
    const document = documentOf([track(clip('numbersasset', { sourceStart: 15, duration: 60, layout: { ...DEFAULT_LAYOUT, opacity: 0 } }))], { captions });
    const pictures = await draw(document, [10, 20, 40, 59]);
    // From 0.5 s to 1.5 s of the timeline, and a moment longer to read it. Small white letters on black.
    expect(pictures.map(({ mean }) => mean[0]! > 0.1)).toEqual([false, true, true, false]);
    const [hidden] = await draw({ ...document, captions: { ...captions, hidden: true } }, [20]);
    expect(hidden!.mean[0]).toBeLessThan(0.1);
  });

  it('goes on in another browser when one crashes', async () => {
    vi.spyOn(console, 'log').mockImplementation(() => {});
    const document = documentOf([track(clip('numbersasset', { duration: 90 }))]);
    const output = path.join(directory, 'crash.mp4');
    let crashed: number[] = [];
    await studio.renderVideo(sceneOf(document, media), {
      ...{ shortSide: HEIGHT, crf: 23, licenseKey: null, output },
      onProgress(fraction) {
        if (fraction < 0.2 || crashed.length > 0) return;
        crashed = openBrowsers();
        for (const browser of crashed) process.kill(browser, 'SIGKILL');
      },
    });
    vi.restoreAllMocks();
    expect(crashed).toHaveLength(1);
    expect(await readFrames(output)).toEqual(Array.from({ length: 90 }, (_, frame) => `5:${frame}`));
    // The one that crashed is not asked again.
    expect(await Promise.all((await studio.renderStills(document, [7], HEIGHT)).map(decodeBarcode))).toEqual(['5:7']);
    expect(openBrowsers()).toHaveLength(1);
  }, 60_000);

  describe('when a connection breaks', () => {
    const greeting = () => documentOf([track(title('Merhaba', {})), track(clip('numbersasset', { duration: 60 }))]);

    /** Hangs up on requests for such a file, at the servers that are started from now on. Returns how many are still to come. */
    function hangUp(file: RegExp, times: number): () => number {
      let left = times;
      const { listen } = net.Server.prototype;
      vi.spyOn(console, 'warn').mockImplementation(() => {});
      vi.spyOn(console, 'log').mockImplementation(() => {});
      vi.spyOn(net.Server.prototype, 'listen').mockImplementation(function (this: net.Server, ...given: unknown[]) {
        this.prependListener('request', ({ url, socket }: IncomingMessage) => {
          if (left === 0 || !file.test(url!)) return;
          left -= 1;
          socket.destroy();
        });
        return (listen as (...options: unknown[]) => net.Server).apply(this, given);
      });
      return () => left;
    }
    afterEach(() => vi.restoreAllMocks());

    // Chrome itself asks once more for a file that belongs to a page, but not for the page.
    it.each([
      ['page', /index\.html/, 1],
      ['font', /\.woff2/, 2],
    ])('loads the %s once more', async (_, file, times) => {
      const undisturbed = await draw(greeting(), [0, 40]);
      const left = hangUp(file, times);
      const pictures = await draw(greeting(), [0, 40]);
      expect(left()).toBe(0);
      for (const [index, picture] of pictures.entries()) expect(difference(picture, undisturbed[index]!)).toBeLessThan(0.05);
      expect(openBrowsers()).toHaveLength(1);
    });

    it('gives up when that does not help', async () => {
      const left = hangUp(/index\.html/, 100);
      await expect(draw(greeting(), [0])).rejects.toThrow(/net::ERR_/);
      expect(left()).toBe(97);
      expect(openBrowsers()).toHaveLength(0);
      vi.restoreAllMocks();
      expect(await draw(greeting(), [0])).toHaveLength(1);
    });
  });

  it('is over when it is closed', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    const before = openBrowsers().length;
    const other = await openStudio({
      files: { numbersasset: { picture: path.join(directory, 'numbers.mp4'), media: media.numbersasset! } },
      ...{ browserExecutable: installedHeadlessShell() ?? null, signal: abort.signal },
    });
    let closing: Promise<void> | null = null;
    const drawing = other.renderVideo(sceneOf(documentOf([track(clip('numbersasset', { duration: 90 }))]), media), {
      ...{ shortSide: HEIGHT, crf: 23, licenseKey: null, output: path.join(directory, 'closed.mp4') },
      onProgress: () => (closing ??= other.close()),
    });
    await expect(drawing).rejects.toThrow();
    await closing;
    expect(console.warn).not.toHaveBeenCalledWith(expect.stringMatching(/trying again/), expect.anything());
    expect(openBrowsers()).toHaveLength(before);
    vi.restoreAllMocks();
  });

  it('answers no other website while it draws', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    const listen = vi.spyOn(net.Server.prototype, 'listen');
    const drawing = studio.renderStills(documentOf([track(clip('numbersasset', { duration: 90 }))]), [0, 30, 60, 89], HEIGHT);
    const server = await vi.waitFor(() => {
      const own = (listen.mock.contexts as net.Server[]).find(({ listening }) => listening);
      expect(own).toBeDefined();
      return own!;
    });
    const { port } = server.address() as AddressInfo;
    const Host = `localhost:${port}`;
    expect((await askLocal(port, '/index.html', { Host })).status).toBe(200);
    // A page anywhere could have it read files and other computers in the network.
    const file = `/proxy?src=${encodeURIComponent('http://192.168.1.1/')}&time=0&transparent=false&toneMapped=true`;
    expect((await askLocal(port, file, { Host, 'Sec-Fetch-Site': 'cross-site' })).status).toBe(403);
    expect((await askLocal(port, file, { Host: `evil.example:${port}` })).status).toBe(403);
    // This one used to end the process.
    expect((await askLocal(port, '/proxy', { Host })).status).toBe(400);
    vi.restoreAllMocks();
    expect(await Promise.all((await drawing).map(decodeBarcode))).toEqual(['5:0', '5:30', '5:60', '5:89']);
  });
});
