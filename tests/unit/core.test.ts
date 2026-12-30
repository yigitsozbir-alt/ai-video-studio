import { describe, expect, it } from 'vitest';
import { createDocument, documentSchema } from '../../src/core/document.ts';
import { fadeLevel } from '../../src/core/envelope.ts';
import { commit, createHistory, redo, rewrite, undo } from '../../src/core/history.ts';
import { createId } from '../../src/core/ids.ts';
import { parseRange } from '../../src/core/range.ts';
import { formatDuration, formatTimecode, sourceFrameCount } from '../../src/core/time.ts';
import { clip, documentWith, MUSIC, VIDEO } from './helpers.ts';

describe('time', () => {
  it('counts whole source frames and forgives rounding in the container', () => {
    expect(sourceFrameCount(8, 30)).toBe(240);
    expect(sourceFrameCount(7.9999996, 30)).toBe(240);
    expect(sourceFrameCount(8.02, 30)).toBe(240);
    expect(sourceFrameCount(0.001, 30)).toBe(1);
  });

  it('formats timecodes', () => {
    expect(formatTimecode(0, 30)).toBe('00:00:00');
    expect(formatTimecode(30 * 72 + 8, 30)).toBe('01:12:08');
    expect(formatTimecode(25 * 3661 + 24, 25)).toBe('1:01:01:24');
    expect(formatTimecode(Number.NaN, 30)).toBe('00:00:00');
  });

  it('formats durations', () => {
    expect(formatDuration(8.4)).toBe('0:08');
    expect(formatDuration(3750)).toBe('1:02:30');
    expect(formatDuration(Number.POSITIVE_INFINITY)).toBe('0:00');
  });
});

describe('fadeLevel', () => {
  it('rises, holds and falls', () => {
    const shape = { duration: 100, fadeIn: 10, fadeOut: 20 };
    expect([0, 5, 10, 80, 90, 99].map((frame) => fadeLevel(shape, frame))).toEqual([0, 0.5, 1, 1, 0.5, 0.05]);
  });

  it('is constant without fades', () => {
    expect(fadeLevel({ duration: 10, fadeIn: 0, fadeOut: 0 }, 0)).toBe(1);
  });
});

describe('history', () => {
  it('drops the redo branch after a new edit', () => {
    let history = commit(commit(createHistory('a'), 'b'), 'c');
    history = commit(undo(history), 'd');
    expect(redo(history)).toBe(history);
    expect(undo(history).present).toBe('b');
  });

  it('rewrites every snapshot', () => {
    const history = undo(commit(commit(createHistory('a1'), 'b1'), 'c1'));
    expect(rewrite(history, (text) => text.replace('1', ''))).toEqual({ past: ['a'], present: 'b', future: ['c'] });
  });
});

describe('ids', () => {
  it('are valid and do not repeat', () => {
    const ids = Array.from({ length: 2000 }, () => createId());
    expect(new Set(ids).size).toBe(2000);
    expect(ids.every((id) => /^[a-z0-9]{16}$/.test(id))).toBe(true);
  });
});

describe('document schema', () => {
  const problemOf = (value: unknown) => {
    const result = documentSchema.safeParse(value);
    return result.success ? null : result.error.issues[0]?.message;
  };

  it('accepts a new document and survives a JSON round trip', () => {
    const document = createDocument('Tatil videosu');
    expect(documentSchema.parse(JSON.parse(JSON.stringify(document)))).toEqual(document);
  });

  it('rejects overlapping clips', () => {
    const document = documentWith([
      { kind: 'video', clips: [clip({ asset: VIDEO, start: 0, duration: 50 }), clip({ asset: VIDEO, start: 49, duration: 50 })] },
    ]);
    expect(problemOf(document)).toMatch(/overlaps/);
  });

  it('rejects sound on a video track and tracks in the wrong order', () => {
    expect(problemOf(documentWith([{ kind: 'video', clips: [clip({ asset: MUSIC })] }]))).toMatch(/wrong kind/);
    expect(problemOf(documentWith([{ kind: 'audio', clips: [] }, { kind: 'video', clips: [] }]))).toMatch(/before audio/);
    expect(problemOf(documentWith([{ kind: 'audio', clips: [] }]))).toMatch(/at least one video/);
  });

  it('rejects ids that could escape a file name', () => {
    const document = createDocument('Test');
    expect(problemOf({ ...document, tracks: [{ ...document.tracks[0], id: '../../etc/passwd' }] })).not.toBeNull();
  });
});

describe('parseRange', () => {
  it.each([
    [null, undefined],
    ['bytes=0-', { start: 0, end: 99 }],
    ['bytes=10-19', { start: 10, end: 19 }],
    ['bytes=90-500', { start: 90, end: 99 }],
    ['bytes=-10', { start: 90, end: 99 }],
    ['bytes=-500', { start: 0, end: 99 }],
    ['bytes=100-', null],
    ['bytes=-0', null],
    ['bytes=20-10', undefined],
    ['bytes=0-1,5-6', undefined],
    ['items=0-1', undefined],
  ])('%s of 100 bytes', (header, expected) => {
    expect(parseRange(header, 100)).toEqual(expected);
  });
});
