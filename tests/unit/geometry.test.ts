import { describe, expect, it } from 'vitest';
import type { ProjectDocument } from '../../src/core/document.ts';
import { moveClip, updateSettings } from '../../src/core/timeline.ts';
import { locateClip } from '../../src/core/tracks.ts';
import { edgeScroll, findLanding, rulerSteps, thumbnailTiles, trackAt, type Row } from '../../src/editor/timeline/geometry.ts';
import { clip, documentWith, media, MUSIC, VIDEO } from './helpers.ts';

describe('rulerSteps', () => {
  it('keeps labels readable at every zoom', () => {
    for (const fps of [24, 25, 30, 50, 60]) {
      for (let pixelsPerSecond = 0.05; pixelsPerSecond < 1500; pixelsPerSecond *= 1.07) {
        const { label, tick } = rulerSteps(pixelsPerSecond / fps, fps);
        if (label < 3600 * fps) expect((label * pixelsPerSecond) / fps).toBeGreaterThanOrEqual(84);
        expect(label % tick).toBe(0);
        expect(Number.isInteger(tick)).toBe(true);
      }
    }
  });

  it('uses round times', () => {
    expect(rulerSteps(60 / 30, 30)).toEqual({ label: 60, tick: 6 });
    expect(rulerSteps(20, 30)).toEqual({ label: 5, tick: 1 });
    expect(rulerSteps(1 / 30, 30).label).toBe(120 * 30);
  });
});

describe('thumbnailTiles', () => {
  const base = { sourceOffset: 0, sourceWidth: 1000, tileWidth: 100, count: 10 };

  it('covers exactly the visible part', () => {
    expect(thumbnailTiles({ ...base, from: 150, to: 350 })).toEqual([
      { left: 100, index: 1 },
      { left: 200, index: 2 },
      { left: 300, index: 3 },
    ]);
    expect(thumbnailTiles({ ...base, from: 10, to: 10 })).toEqual([]);
  });

  it('stays fixed to the source when the start is trimmed', () => {
    const whole = thumbnailTiles({ ...base, from: 0, to: 1000 });
    const trimmed = thumbnailTiles({ ...base, from: 0, to: 750, sourceOffset: 250 });
    expect(trimmed[0]).toEqual({ left: -50, index: 2 });
    expect(trimmed.map(({ index }) => index)).toEqual(whole.slice(2).map(({ index }) => index));
  });

  it('repeats the only picture of a photo', () => {
    const tiles = thumbnailTiles({ ...base, sourceWidth: 0, count: 1, from: 0, to: 450 });
    expect(tiles.map(({ index }) => index)).toEqual([0, 0, 0, 0, 0]);
  });
});

describe('trackAt', () => {
  const rows: Row[] = [
    { trackId: 'overlay', kind: 'video', top: 40, height: 40 },
    { trackId: 'main', kind: 'video', top: 86, height: 60 },
    { trackId: 'music', kind: 'audio', top: 152, height: 40 },
  ];

  it('finds the row under the pointer, or the nearest one of the right kind', () => {
    expect(trackAt(rows, 'video', 50)).toBe('overlay');
    expect(trackAt(rows, 'video', 100)).toBe('main');
    expect(trackAt(rows, 'video', 500)).toBe('main');
    expect(trackAt(rows, 'audio', 0)).toBe('music');
  });

  it('asks for a new track beyond the outermost one', () => {
    expect(trackAt(rows, 'video', 30)).toBeNull();
    expect(trackAt(rows, 'audio', 210)).toBeNull();
    expect(trackAt(rows.slice(0, 2), 'audio', 100)).toBeNull();
  });
});

describe('findLanding', () => {
  const picture = (id: string, start: number, duration: number) => clip({ asset: VIDEO, id, start, duration });
  const sound = (id: string, start: number, duration: number) => clip({ asset: MUSIC, id, start, duration });
  const magnetic = documentWith([
    { kind: 'video', clips: [picture('a', 0, 100), picture('b', 100, 20), picture('c', 120, 80)] },
    { kind: 'audio', clips: [sound('x', 0, 30), sound('y', 100, 50)] },
  ]);
  const free = updateSettings(magnetic, { magnet: false });
  const main = magnetic.tracks.find((track) => track.kind === 'video')!.id;
  const music = magnetic.tracks.find((track) => track.kind === 'audio')!.id;
  const clipOf = (document: ProjectDocument, id: string) => locateClip(document, id)!.clip;
  const options = { playhead: 0, snapDistance: 0 };

  it('announces the place that the drop then uses', () => {
    // The marker and the edit are computed separately, so compare them everywhere.
    for (const document of [magnetic, free]) {
      for (const name of ['a', 'b', 'c', 'x', 'y']) {
        const dragged = clipOf(document, name);
        const trackId = dragged.kind === 'audio' ? music : main;
        for (let start = 0; start <= 260; start += 1) {
          const landing = findLanding(document, dragged, { trackId, start }, options);
          const landed = locateClip(moveClip(document, name, landing.target, media), name)!;
          if (landing.type === 'slot') {
            expect(landed.clip.start).toBe(landing.start);
          } else {
            const before = landed.track.clips[landed.clipIndex - 1];
            const shown = before ? clipOf(document, before.id) : null;
            expect(landing.start).toBe(shown ? shown.start + shown.duration : 0);
          }
        }
      }
    }
  });

  it('snaps to edges and reports the guide', () => {
    const dragged = clipOf(free, 'y');
    const near = findLanding(free, dragged, { trackId: music, start: 33 }, { playhead: 0, snapDistance: 5 });
    expect(near).toMatchObject({ start: 30, guide: 30 });
    const end = findLanding(free, dragged, { trackId: null, start: 148 }, { playhead: 0, snapDistance: 5 });
    expect(end).toMatchObject({ start: 150, guide: 200, target: { trackId: null, start: 150 } });
    const off = findLanding(free, dragged, { trackId: music, start: 33 }, options);
    expect(off).toMatchObject({ start: 33, guide: null });
  });

  it('shows no guide when another clip is in the way', () => {
    const wanted = { trackId: music, start: 2 };
    const blocked = findLanding(free, clipOf(free, 'y'), wanted, { playhead: 0, snapDistance: 5 });
    expect(blocked).toMatchObject({ start: 30, guide: null });
  });
});

describe('edgeScroll', () => {
  it('is still in the middle and faster towards the edges', () => {
    expect(edgeScroll(500, 100, 900)).toBe(0);
    expect(edgeScroll(90, 100, 900)).toBeLessThan(edgeScroll(140, 100, 900));
    expect(edgeScroll(1200, 100, 900)).toBe(18);
    expect(edgeScroll(-50, 100, 900)).toBe(-18);
  });
});
