import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { readdir, readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { alignWords, lettersOf } from '../../src/analysis/align.ts';
import { CutFinder } from '../../src/analysis/cuts.ts';
import { fetchModels, ModelError, modelFile, type ModelName } from '../../src/analysis/models.ts';
import { motionBetween } from '../../src/analysis/motion-field.ts';
import { peaksOf } from '../../src/analysis/sound.ts';
import { linesOf, packWindows } from '../../src/analysis/speech.ts';
import { speechRanges } from '../../src/core/sound.ts';
import { JobQueue } from '../../src/server/queue.ts';
import { temporaryDirectory } from '../support/media.ts';

/** A picture of smooth random blobs. Views of the same scene at different places show parts of one large picture. */
function scene(seed: number) {
  const size = 40;
  const values = Array.from({ length: size * size }, (_, index) => {
    const wave = Math.sin((index + 1) * 12.9898 * (seed + 1)) * 43758.5453;
    return 30 + 190 * (wave - Math.floor(wave));
  });
  const at = (x: number, y: number) => {
    const [column, row] = [Math.floor(x), Math.floor(y)];
    const value = (c: number, r: number) => values[(((r % size) + size) % size) * size + (((c % size) + size) % size)]!;
    const [fx, fy] = [x - column, y - row];
    const top = value(column, row) * (1 - fx) + value(column + 1, row) * fx;
    const bottom = value(column, row + 1) * (1 - fx) + value(column + 1, row + 1) * fx;
    return top * (1 - fy) + bottom * fy;
  };
  return (width: number, height: number, { x = 0, y = 0, zoom = 1, light = 1 } = {}): Uint8Array => {
    const pixels = new Uint8Array(width * height);
    for (let row = 0; row < height; row += 1) {
      for (let column = 0; column < width; column += 1) {
        const value = at(((column - width / 2) / zoom + x + 400) / 9, ((row - height / 2) / zoom + y + 400) / 9);
        pixels[row * width + column] = Math.min(255, value * light);
      }
    }
    return pixels;
  };
}

describe('cuts', () => {
  const [width, height, fps] = [160, 88, 12];
  const cutsIn = (frames: Uint8Array[]) => {
    const finder = new CutFinder(width, height, fps);
    for (const frame of frames) finder.add(frame);
    return finder.end();
  };
  const [street, beach] = [scene(1), scene(2)];

  it('finds the frame where another shot starts', () => {
    const frames = [
      ...Array.from({ length: 20 }, (_, index) => street(width, height, { x: index * 2 })),
      ...Array.from({ length: 20 }, (_, index) => beach(width, height, { y: index })),
    ];
    expect(cutsIn(frames)).toEqual([20]);
  });

  it('is not fooled by a camera flash or a whip pan', () => {
    const flash = Array.from({ length: 30 }, (_, index) => street(width, height, { light: index === 15 ? 2.6 : 1 }));
    expect(cutsIn(flash)).toEqual([]);
    const whip = Array.from({ length: 30 }, (_, index) => street(width, height, { x: Math.max(0, Math.min(5, index - 14)) * 40 }));
    expect(cutsIn(whip)).toEqual([]);
  });
});

describe('motion between two frames', () => {
  const [width, height] = [160, 90];
  const view = scene(3);

  it('measures how far the picture moved', () => {
    const motion = motionBetween(view(width, height), view(width, height, { x: -4, y: 3 }), width, height, null);
    expect(motion.x * width).toBeCloseTo(4, 0);
    expect(motion.y * width).toBeCloseTo(-3, 0);
    expect(motion.action).toBeLessThan(0.002);
  });

  it('measures a zoom', () => {
    const motion = motionBetween(view(width, height), view(width, height, { zoom: 1.03 }), width, height, null);
    expect(motion.zoom).toBeGreaterThan(0.02);
    expect(motion.zoom).toBeLessThan(0.04);
  });

  it('tells something that moves in front of a still camera from the camera', () => {
    const [before, after] = [view(width, height), view(width, height)];
    const other = scene(4)(width, height);
    for (let row = 20; row < 70; row += 1) {
      for (let column = 40; column < 90; column += 1) {
        before[row * width + column] = other[row * width + column]!;
        after[row * width + column + 5] = other[row * width + column]!;
      }
    }
    const motion = motionBetween(before, after, width, height, null);
    expect(Math.abs(motion.x)).toBeLessThan(0.002);
    expect(motion.action).toBeGreaterThan(0.004);
  });
});

it('finds bangs in the loudness', () => {
  const level = Array.from({ length: 100 }, (_, index) => (index === 40 ? -8 : index === 41 ? -15 : index > 70 ? -20 : -45));
  expect(peaksOf(level)).toEqual([
    { at: 4, rise: 37 },
    { at: 7.1, rise: 25 },
  ]);
});

/* ------------------------------------------------------------------ */
/* Speech                                                              */
/* ------------------------------------------------------------------ */

/** Letters one after the other, the way the second recogniser reports them. "_" is a pause of a second. */
const heard = (text: string, from = 0, step = 0.08) => {
  let at = from;
  return [...text].map((letter) => {
    at += letter === '_' ? 1 : step;
    return { text: letter === '_' ? ' ' : letter, at };
  });
};
const wholeWindow = (length: number) => ({ parts: [{ at: 0, from: 100, length }], length });

describe('words', () => {
  it('ignores accents and capitals', () => {
    expect(lettersOf('İyi ışıklar, Çağrı!').join('')).toBe('iyiisiklarcagri');
  });

  it('gives every word the time at which its letters were heard', () => {
    const [good, morning] = alignWords(['Günaydın', 'Ayşe.'], heard('gunaydin_ayse'));
    expect(good).toMatchObject({ letters: 8, heard: 8 });
    expect(good!.start).toBeCloseTo(0.08);
    expect(good!.end).toBeCloseTo(0.64);
    expect(morning!.start).toBeCloseTo(1.72);
  });

  it('does not count letters that match by chance', () => {
    const [invented] = alignWords(['subtitles'], heard('b____i____e'));
    expect(invented!.heard).toBe(0);
  });
});

describe('lines', () => {
  it('ends a line at a full stop and at a pause', () => {
    const lines = linesOf('Merhaba dünya. Bugün hava güzel ama soğuk', heard('merhaba dunya bugun hava guzel__ama soguk'), wholeWindow(20));
    expect(lines.map(({ words }) => words.map(({ text }) => text).join(' '))).toEqual([
      'Merhaba dünya.',
      'Bugün hava güzel',
      'ama soğuk',
    ]);
    // Times are in the source, where this window starts at 100 seconds.
    expect(lines[0]!.start).toBeGreaterThanOrEqual(100);
    for (const { start, end, words, certainty } of lines) {
      expect(certainty).toBe(1);
      expect([start, end]).toEqual([words[0]!.start, words.at(-1)!.end]);
      words.forEach((word, index) => {
        expect(word.end).toBeGreaterThan(word.start);
        if (index > 0) expect(word.start).toBeGreaterThanOrEqual(words[index - 1]!.end);
      });
    }
  });

  it('drops a sentence that nobody said', () => {
    const lines = linesOf('Bugün geldik. Thanks for watching!', heard('bugun geldik'), wholeWindow(10));
    expect(lines).toHaveLength(1);
    expect(lines[0]!.words.map(({ text }) => text)).toEqual(['Bugün', 'geldik.']);
  });

  it('places a word that was not recognised between its neighbours', () => {
    const [line] = linesOf('biz Xyzq oraya gittik', heard('biz      oraya gittik'), wholeWindow(10));
    const [before, unknown, after] = line!.words;
    expect(unknown!.start).toBeGreaterThanOrEqual(before!.end);
    expect(unknown!.end).toBeLessThanOrEqual(after!.start);
  });

  it('finds the way back from a window that holds two parts of the source', () => {
    const window = {
      parts: [
        { at: 0, from: 10, length: 2 },
        { at: 2.5, from: 60, length: 3 },
      ],
      length: 5.5,
    };
    const lines = linesOf('ilk cümle. ikinci cümle.', [...heard('ilk cumle', 0.2), ...heard('ikinci cumle', 2.6)], window);
    expect(lines.map(({ start }) => Math.floor(start))).toEqual([10, 60]);
  });
});

describe('windows for speech recognition', () => {
  const quiet = (seconds: number[], length = 900) =>
    Array.from({ length: length * 10 }, (_, index) => (seconds.some((at) => Math.abs(index / 10 - at) < 0.15) ? -60 : -20));

  it('splits long speech where it is quiet and never exceeds what the model hears', () => {
    const windows = packWindows([{ start: 0, end: 80 }], { step: 0.1, level: quiet([22, 47]) });
    const parts = windows.flatMap((window) => window.parts);
    expect(parts.map(({ from }) => Math.round(from))).toEqual([0, 22, 47, expect.any(Number)]);
    expect(Math.max(...windows.map(({ length }) => length))).toBeLessThanOrEqual(28.1);
    expect(parts.reduce((sum, { length }) => sum + length, 0)).toBeCloseTo(80);
  });

  it('puts short parts together', () => {
    const voices = [0, 30, 60, 90].map((start) => ({ start, end: start + 6 }));
    const windows = packWindows(voices, { step: 0.1, level: quiet([]) });
    expect(windows).toHaveLength(1);
    expect(windows[0]!.parts.map(({ at }) => at)).toEqual([0, 6.5, 13, 19.5]);
  });
});

it('joins speech that goes on after a short breath', () => {
  const spans = [{ start: 1, end: 2 }, { start: 2.3, end: 3 }, { start: 5, end: 6 }];
  expect(speechRanges(spans)).toEqual([[1, 3], [5, 6]]);
});

/* ------------------------------------------------------------------ */
/* Models                                                              */
/* ------------------------------------------------------------------ */

describe('fetching models', () => {
  // A tar.bz2 with pack/readme.md, pack/tiny.int8.onnx ("model" 400 times) and pack/labels.txt.
  const archive = Buffer.from(
    'QlpoOTFBWSZTWee5pbMABJrfgMqQQAX/wAACMAB+b95gCAgwALmhgBk00GQwQ0xGjAyggAAAAAaAilBMp6m9FNqeoZNNigx6mptpPv0vSuIogUusUQ9ccaezkyGrddgw2KBAMZ60N8ePvnP+fhuZQrawK5661K5lbzojSjXjYLEFxpstJS6VroUDkw0rPHSkntIYAAQCpWa9kOzpAEGen12lS294AEGqzBVAduunCnG+OAAg+VM+u70ycJbVw+JXWtnnv2a8o4ov+LuSKcKEhz3NLZg=',
    'base64',
  );
  const sources = {
    events: {
      path: 'tiny.tar.bz2',
      sha256: 'bd2f15458fe0d3169114306691ec2566857ae379d2597145e96ce73034c97025',
      bytes: archive.length,
      unpacked: 2014,
      files: { 'model.onnx': 'tiny.int8.onnx', 'labels.csv': 'labels.txt' },
    },
  };
  let server: Server;
  let ranges: Array<string | undefined>;
  let answer: (range: number) => { status: number; body: Buffer; breakAfter?: number };
  let root: string;
  let remove: () => Promise<void>;
  let count = 0;
  let directory = '';

  beforeAll(async () => {
    ({ directory: root, remove } = await temporaryDirectory('models'));
    server = createServer((request, response) => {
      ranges.push(request.headers.range);
      const { status, body, breakAfter } = answer(Number(/\d+/.exec(request.headers.range ?? '')?.[0] ?? 0));
      response.writeHead(status, { 'Content-Length': body.length });
      if (breakAfter === undefined) response.end(body);
      else response.write(body.subarray(0, breakAfter), () => setTimeout(() => response.destroy(), 20));
    });
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    vi.stubEnv('MODEL_DOWNLOAD_URL', `http://127.0.0.1:${(server.address() as AddressInfo).port}`);
  });
  afterAll(async () => {
    server.close();
    vi.unstubAllEnvs();
    await remove();
  });
  beforeEach(() => {
    ranges = [];
    count += 1;
    directory = path.join(root, String(count));
  });
  const fetchTiny = (onProgress?: (fraction: number) => void) =>
    fetchModels(['events' as ModelName], { directory, signal: new AbortController().signal, sources, onProgress });

  it('keeps the files that are needed and fetches them only once', async () => {
    answer = () => ({ status: 200, body: archive });
    const seen: number[] = [];
    await fetchTiny((fraction) => seen.push(fraction));
    expect(seen.at(-1)).toBe(1);
    expect(await readdir(directory)).toEqual(['events']);
    expect((await readdir(path.join(directory, 'events'))).toSorted()).toEqual(['labels.csv', 'model.onnx']);
    expect(await readFile(modelFile(directory, 'events'), 'utf8')).toBe('model'.repeat(400));
    await fetchTiny();
    expect(ranges).toHaveLength(1);
  });

  it('goes on where the connection broke', async () => {
    answer = (from) =>
      from === 0 ? { status: 200, body: archive, breakAfter: 100 } : { status: 206, body: archive.subarray(from) };
    await fetchTiny();
    expect(ranges).toEqual([undefined, 'bytes=100-']);
    expect(await readdir(directory)).toEqual(['events']);
  });

  it('throws away what does not match the checksum', async () => {
    let isBroken = true;
    answer = () => {
      const body = Buffer.from(archive);
      if (isBroken) body[50]! ^= 255;
      isBroken = false;
      return { status: 200, body };
    };
    await fetchTiny();
    expect(ranges).toEqual([undefined, undefined]);
    expect(await readFile(modelFile(directory, 'events', 'labels.csv'), 'utf8')).toBe('speech\nmusic\n');
  });

  it('says what is wrong when the server refuses', async () => {
    const warning = vi.spyOn(console, 'warn').mockImplementation(() => {});
    answer = () => ({ status: 404, body: Buffer.from('no') });
    await expect(fetchTiny()).rejects.toThrow(ModelError);
    expect(ranges).toHaveLength(1);
    expect(warning).toHaveBeenCalled();
    warning.mockRestore();
    await writeFile(path.join(directory, 'note'), 'an empty folder must not look like a model');
    expect(await readdir(directory)).not.toContain('events');
  });
});

/* ------------------------------------------------------------------ */
/* Queue                                                               */
/* ------------------------------------------------------------------ */

describe('job queue', () => {
  it('runs a job once more when it was asked for again meanwhile', async () => {
    const queue = new JobQueue(() => 1);
    let runs = 0;
    let release = () => {};
    const run = () => {
      runs += 1;
      return new Promise<void>((resolve) => (release = resolve));
    };
    queue.add('a', run, { again: true });
    queue.add('a', run, { again: true });
    queue.add('a', run, { again: true });
    release();
    await vi.waitFor(() => expect(runs).toBe(2));
    release();
    await queue.idle();
    expect(runs).toBe(2);
  });

  it('does not come back after it was cancelled', async () => {
    const queue = new JobQueue(() => 1);
    let runs = 0;
    const run = (signal: AbortSignal) => {
      runs += 1;
      return new Promise<void>((resolve) => signal.addEventListener('abort', () => setTimeout(resolve, 5)));
    };
    queue.add('a', run, { again: true });
    queue.add('a', run, { again: true });
    const cancelled = queue.cancel('a');
    queue.add('a', run, { again: true });
    await cancelled;
    await queue.idle();
    expect(runs).toBe(1);
    expect(queue.has('a')).toBe(false);
  });

  it('is not started again while something is done in its place', async () => {
    const queue = new JobQueue(() => 1);
    const runs: string[] = [];
    const add = (key: string) =>
      queue.add(key, (signal) => {
        runs.push(key);
        return new Promise<void>((resolve) => signal.addEventListener('abort', () => resolve()));
      });
    for (const key of ['one/a', 'one/b', 'one-more/a']) add(key);
    expect(runs).toEqual(['one/a']);
    let isOver = false;
    const result = await queue.instead('one', async () => {
      // Only what does not belong to it goes on.
      expect([queue.has('one/a'), queue.has('one/b'), queue.keys]).toEqual([true, true, ['one-more/a']]);
      for (const key of ['one/a', 'one/c', 'one']) add(key);
      await Promise.resolve();
      isOver = true;
      return 'done';
    });
    expect([result, isOver, runs]).toEqual(['done', true, ['one/a', 'one-more/a']]);
    await expect(queue.instead('one/a', () => Promise.reject(new Error('It is in use')))).rejects.toThrow('It is in use');
    // Afterwards everybody may again.
    add('one/a');
    await queue.cancel('one-more/a');
    expect(runs.at(-1)).toBe('one/a');
    await queue.cancel('one/a');
    expect(queue.has('one/a')).toBe(false);
  });
});
