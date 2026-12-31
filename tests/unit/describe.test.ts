import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import {
  assetOf,
  documentDuration,
  findDocumentProblem,
  type AudioClip,
  type Clip,
  type ProjectDocument,
  type VideoClip,
} from '../../src/core/document.ts';
import { settle } from '../../src/core/follow.ts';
import {
  addTitle,
  moveClip,
  removeClip,
  splitClip,
  trimClip,
  updateCaptionLine,
  updateCaptions,
  updateClip,
  updateLook,
  updateSettings,
  updateTrack,
} from '../../src/core/timeline.ts';
import { changePlan, type Change } from '../../src/director/changes.ts';
import { compilePlan, mediaOf, PlanProblems, type Compiled } from '../../src/director/compile.ts';
import { describeDocument, type Described } from '../../src/director/describe.ts';
import { planSchema, type PictureItem, type Plan } from '../../src/director/plan.ts';
import type { SourceMap } from '../../src/director/source.ts';
import { anyPlan, footage } from '../support/any-plan.ts';
import { anyStep, changeByHand, differences } from '../support/by-hand.ts';
import { line, mapOf, music, photo, planOf, video } from '../support/director.ts';

const V1 = video('V1', { lines: [line(2, 'bir iki üç dört'), line(9, 'beş altı')] });
const V2 = video('V2', { width: 1080, height: 1920, duration: 12 });
const P1 = photo('P1');
const S1 = music('S1');
const sources = mapOf(V1, V2, P1, S1);
const media = mediaOf(sources);

const plan = planSchema.parse(
  planOf(
    [
      { source: 'V1', in: 1.6, out: 4.4, subject: 'the woman', why: 'Açılış.' },
      { source: 'V2', in: 3, beats: 4, why: 'Hareket.', soundLead: 0.4 },
      { source: 'P1', beats: 3, why: 'Fotoğraf.', transition: { kind: 'dissolve' } },
      { source: 'V2', in: 7, out: 9, speed: 0.5, why: 'Yavaş an.', volume: 0.6 },
      { source: 'V1', in: 9, out: 12, why: 'Son.', fadeOut: 0.5 },
    ],
    {
      titles: [{ id: 'name', text: 'Bir gün', start: { shot: 's1', second: 2 }, seconds: 1.5, y: 0.8 }],
      overlays: [{ id: 'inset', source: 'V2', in: 1, start: { shot: 's5' }, until: { shot: 's5' }, why: 'Köşede.', box: { x: 0.6, y: 0.1, width: 0.3, height: 0.3 } }],
      music: [{ id: 'song', source: 'S1', volume: 0.8 }],
      sounds: [{ id: 'hit', source: 'whoosh', start: { shot: 's3' } }],
      captions: { lines: [{ source: 'V1', line: 2, text: 'Beş, altı' }] },
      look: { contrast: 0.1 },
    },
  ),
);

const made = compilePlan(plan, { sources });
const version = { plan, document: made.document, items: made.items };

const describeEdited = (document: ProjectDocument, known: SourceMap = sources): Described => {
  const described = describeDocument(document, { sources: known, version });
  // Whatever is written has to be readable for the director.
  planSchema.parse(described.plan);
  return described;
};

const rebuilt = ({ plan: written }: Described, known: SourceMap = sources): Compiled => compilePlan(written, { sources: known });
const clipOf = ({ document, items }: Compiled, id: string): Clip => document.tracks.flatMap(({ clips }) => clips).find((clip) => items[clip.id] === id)!;
const idOf = (id: string) => clipOf(made, id).id;
const shotOf = (described: Described, id: string) => described.plan.shots.find((shot) => shot.id === id)!;

describe('a film that nobody touched', () => {
  it('stays word for word', () => {
    expect(describeEdited(made.document)).toEqual({ plan, changed: [], removed: [], isReordered: false, tail: null, lost: [] });
  });

  it('keeps its words where only its neighbours change', () => {
    // The sound of the slow shot lies on a track of its own.
    const parts = made.document.tracks.flatMap(({ clips }) => clips).filter(({ id }) => made.items[id] === 's4');
    expect(parts).toHaveLength(2);
    const { plan: written, changed, removed } = describeEdited(parts.reduce((document, { id }) => removeClip(document, id), made.document));
    expect(removed).toEqual(['s4']);
    expect(changed).toEqual([]);
    for (const id of ['s1', 's2', 's3', 's5']) expect(written.shots.find((shot) => shot.id === id)).toEqual(plan.shots.find((shot) => shot.id === id));
    expect(written.captions).toEqual(plan.captions);
  });
});

describe('a shot that somebody deletes', () => {
  it.each(['s1', 's2', 's3', 's4', 's5'])('leaves the words for everything else: %s', (gone) => {
    const parts = made.document.tracks.flatMap(({ clips }) => clips).filter(({ id }) => made.items[id] === gone);
    const edited = removeClip(made.document, parts.find(({ kind }) => kind !== 'audio')!.id);
    const described = describeEdited(edited);
    const hangingOn = [plan.titles!, plan.overlays!, plan.sounds!].flat().filter(({ start }) => start?.shot === gone).map(({ id }) => id);
    expect(described.removed.toSorted()).toEqual([gone, ...hangingOn].toSorted());
    // The sound of s2 begins while s1 is on screen.
    expect(described.changed).toEqual(gone === 's1' ? ['s2'] : []);
    expect(described.plan.music).toEqual(plan.music);
    expect(documentDuration(rebuilt(described).document)).toBe(documentDuration(edited));
  });
});

describe('what somebody changes by hand', () => {
  it('is written down, and nothing else is', () => {
    let document = updateClip(made.document, idOf('song'), { volume: 0.2 });
    document = updateClip(document, idOf('name'), { text: 'İki gün' });
    document = updateClip(document, idOf('s4'), { color: { exposure: 0.4 } });
    const described = describeEdited(document);
    expect(described.changed.toSorted()).toEqual(['name', 's4', 'song']);
    expect(described.plan.titles![0]).toMatchObject({ id: 'name', text: 'İki gün', start: { shot: 's1', second: 2 }, seconds: 1.5 });
    expect(shotOf(described, 's4')).toMatchObject({ in: 7, out: 9, speed: 0.5, color: { exposure: 0.4 } });
    expect(shotOf(described, 's2')).toEqual(plan.shots[1]);
    // The track is loud, so it is turned down before the volume of the plan counts.
    expect(described.plan.music![0]).toMatchObject({ id: 'song', volume: 0.5 });
    expect((clipOf(rebuilt(described), 'song') as AudioClip).volume).toBeCloseTo(0.2, 2);
  });

  it('keeps the crop and its subject when a shot is trimmed', () => {
    const { start, duration } = clipOf(made, 's1');
    const described = describeEdited(settle(trimClip(made.document, idOf('s1'), 'end', start + duration - 20, media)));
    const shot = shotOf(described, 's1');
    expect(shot).toMatchObject({ subject: 'the woman', exact: true, why: 'Açılış.' });
    expect(shot.placed).toBeUndefined();
    expect(shot.out).toBeCloseTo(plan.shots[0]!.out! - 20 / 25, 2);
  });

  it('tells when something goes on after the last shot, and the music ends with the film without that', () => {
    const { start, duration } = clipOf(made, 's5');
    const described = describeEdited(settle(trimClip(made.document, idOf('s5'), 'end', start + duration - 10, media)));
    expect(described).toMatchObject({ tail: 'end', changed: ['s5'], removed: [] });
    expect(shotOf(described, 'end')).toMatchObject({ source: 'blank', out: 0.4 });
    // It lasts as long as before, which is longer than the shot now.
    expect(described.plan.overlays![0]).toMatchObject({ id: 'inset', until: { shot: 'end' } });
    const changes: Change[] = [
      { action: 'remove', ids: ['end'] },
      { action: 'set', id: 'inset', fields: { until: { shot: 's5' } } },
    ];
    const { document } = compilePlan(planSchema.parse(changePlan(described.plan, changes).plan), { sources });
    expect(documentDuration(document)).toBe(documentDuration(made.document) - 10);
  });

  it('lets a camera move last as long as the shot', () => {
    const moving = { ...plan, shots: plan.shots.map((shot) => (shot.id === 's5' ? { ...shot, move: { kind: 'in' as const } } : shot)) };
    const film = compilePlan(moving, { sources });
    const { id, start } = clipOf(film, 's5');
    const described = describeDocument(settle(trimClip(film.document, id, 'start', start + 25, media)), {
      ...{ sources, version: { plan: moving, document: film.document, items: film.items } },
    });
    expect(shotOf(described, 's5')).toMatchObject({ move: { kind: 'in' }, in: 9.92 });
    expect(shotOf(described, 's5').placed).toBeUndefined();
  });

  it('writes both halves of a cut shot', () => {
    const { start } = clipOf(made, 's1');
    const described = describeEdited(splitClip(made.document, idOf('s1'), start + 30)!.document);
    expect(described.plan.shots.map(({ id }) => id)).toEqual(['s1', 's1-2', 's2', 's3', 's4', 's5']);
    expect(shotOf(described, 's1-2')).toMatchObject({ subject: 'the woman', why: 'Açılış.' });
    expect(described.changed).toEqual(['s1', 's1-2']);
  });

  it('keeps a picture where somebody has placed it', () => {
    const layout = { fit: 'cover', scale: 1.7, x: 0.1, y: -0.05 } as const;
    const described = describeEdited(updateClip(made.document, idOf('s3'), { layout }));
    expect(shotOf(described, 's3').placed).toMatchObject({ layout });
    expect(shotOf(described, 's3').beats).toBe(3);
    expect((clipOf(rebuilt(described), 's3') as VideoClip).layout).toMatchObject(layout);
  });

  it('keeps what shines through where a picture moves in between the shots', () => {
    const seeThrough = updateClip(made.document, idOf('inset'), { layout: { opacity: 0.4 } });
    const described = describeEdited(moveClip(seeThrough, idOf('inset'), { trackId: made.document.tracks.findLast(({ kind }) => kind === 'video')!.id, start: 0 }, media));
    expect(described.plan.shots.map(({ id }) => id)[0]).toBe('inset');
    expect((clipOf(rebuilt(described), 'inset') as VideoClip).layout.opacity).toBe(0.4);
  });

  it('follows clips to other places', () => {
    const { start } = clipOf(made, 's2');
    const described = describeEdited(moveClip(made.document, idOf('s5'), { trackId: made.document.tracks.find(({ clips }) => clips.some(({ id }) => id === idOf('s2')))!.id, start }, media));
    expect(described.isReordered).toBe(true);
    expect(described.plan.shots.map(({ id }) => id)).toEqual(['s1', 's5', 's2', 's3', 's4']);
  });

  it('writes what is new, with a name of its own', () => {
    const { document } = addTitle(made.document, 'Teşekkürler', 60);
    const described = describeEdited(document);
    expect(described.changed).toEqual(['title']);
    expect(described.plan.titles!.map(({ text }) => text)).toEqual(['Bir gün', 'Teşekkürler']);
  });

  it('counts silence that comes from the track', () => {
    const track = made.document.tracks.find(({ clips }) => clips.some(({ id }) => id === idOf('song')))!;
    const described = describeEdited(updateTrack(made.document, track.id, { muted: true }));
    expect(described.plan.music![0]!.volume).toBe(0);
  });

  it('lets go of footage that is gone', () => {
    const left = mapOf(V1, P1, S1);
    const without = { ...made.document, tracks: made.document.tracks.map((track) => ({ ...track, clips: track.clips.filter((clip) => assetOf(clip) !== V2.assetId) })) };
    const described = describeEdited(without, left);
    expect(described.removed.toSorted()).toEqual(['inset', 's2', 's4']);
    expect(described.lost).toEqual([]);
    expect(documentDuration(rebuilt(described, left).document)).toBe(documentDuration(without));
  });

  it('says what it could not write down', () => {
    const described = describeEdited(made.document, mapOf(V1, P1, S1));
    expect(described.lost.toSorted()).toEqual(['inset', 's2', 's4']);
    expect(shotOf(described, 's2')).toMatchObject({ source: 'blank', why: 'Hareket.' });
  });

  it('takes over corrected, removed and restyled captions', () => {
    const [first, second] = made.document.captions!.lines;
    let document = updateCaptionLine(made.document, first!.id, 'Bir, iki, üç, dört');
    document = updateCaptionLine(document, second!.id, '');
    document = updateCaptions(document, { style: { color: '#ffcc00' } });
    const { captions } = describeEdited(document).plan;
    expect(captions).toEqual({
      style: { color: '#ffcc00' },
      lines: [{ source: 'V1', line: 2, text: '' }, { source: 'V1', line: 1, text: 'Bir, iki, üç, dört' }],
    });
    expect(describeEdited(updateCaptions(made.document, { hidden: true })).plan.captions).toBeUndefined();
  });

  it('leaves out lines that nobody wanted from the start', () => {
    // Captions that somebody added in the editor, without the first line.
    const captions = { ...made.document.captions!, lines: made.document.captions!.lines.slice(1) };
    const { captions: _, ...plain } = plan;
    const silent = { ...made.document, captions: null };
    for (const version of [null, { plan: plain, document: silent, items: made.items }]) {
      const described = describeDocument({ ...silent, captions }, { sources, version });
      expect(described.plan.captions!.lines).toEqual([{ source: 'V1', line: 1, text: '' }, { source: 'V1', line: 2, text: 'Beş, altı' }]);
      expect(rebuilt(described).document.captions!.lines.map(({ text }) => text)).toEqual(captions.lines.map(({ text }) => text));
    }
  });

  it('knows corrected captions again that were switched off for a while', () => {
    const corrected = updateCaptionLine(made.document, made.document.captions!.lines[0]!.id, 'Bir, iki, üç, dört');
    const hidden = updateCaptions(corrected, { hidden: true });
    const { captions: _, ...plain } = plan;
    const version = { plan: plain, document: hidden, items: made.items };
    expect(describeDocument(hidden, { sources, version }).plan.captions).toBeUndefined();
    const { plan: written } = describeDocument(updateCaptions(hidden, { hidden: false }), { sources, version });
    expect(written.captions!.lines).toEqual([{ source: 'V1', line: 1, text: 'Bir, iki, üç, dört' }, { source: 'V1', line: 2, text: 'Beş, altı' }]);
  });

  it('takes over the settings of the whole film', () => {
    let document = updateSettings(made.document, { aspect: '9:16', background: '#112233' });
    document = { ...updateLook(document, { saturation: -1 }), name: 'Yeni ad' };
    const { plan: written, changed } = describeEdited(document);
    expect(written).toMatchObject({ title: 'Yeni ad', format: { aspect: '9:16' }, background: '#112233', look: { contrast: 0.1, saturation: -1 } });
    expect(changed).toEqual([]);
  });
});

describe('a film that was cut by hand from the start', () => {
  it('becomes a plan as well', () => {
    const described = describeDocument(made.document, { sources, version: null });
    planSchema.parse(described.plan);
    expect(described.plan.shots).toHaveLength(5);
    expect(described.plan.shots[0]!.why).toBe('Elle eklendi.');
    expect(differences(made.document, rebuilt(described).document, media)).toEqual([]);
  });
});

describe('any change by hand', () => {
  it('can be seen and heard again after it was written down', () => {
    let [films, lost] = [0, 0];
    fc.assert(
      fc.property(anyPlan, fc.array(anyStep, { minLength: 1, maxLength: 7 }), fc.boolean(), (random, steps, isKnown) => {
        // A camera that moves is made to fit again when a shot becomes shorter, so only those that stand still can be compared.
        const still = <Item extends PictureItem>({ move: _, path: __, ...item }: Item) => item as unknown as Item;
        const film = filmFrom({ ...random, shots: random.shots.map(still), overlays: random.overlays?.map(still) });
        if (!film) return;
        const { plan, compiled } = film;
        const media = mediaOf(compiled.sources);
        const document = steps.reduce((edited, one) => changeByHand(edited, one, media), compiled.document);
        expect(findDocumentProblem(document)).toBeNull();

        const version = { plan, document: compiled.document, items: compiled.items };
        const described = describeDocument(document, { sources: footage, version: isKnown ? version : null });
        films += 1;
        if (described.lost.length > 0) {
          lost += 1;
          return;
        }
        const again = compilePlan(planSchema.parse(described.plan), { sources: footage });
        expect(differences(document, again.document, media)).toEqual([]);
      }),
      // Always the same films, so a failure means that something has changed.
      { numRuns: 500, seed: 20261230 },
    );
    expect(films).toBeGreaterThan(200);
    expect(lost).toBeLessThan(3);
  });
});

function filmFrom(plan: Plan): { plan: Plan; compiled: Compiled } | null {
  try {
    return { plan, compiled: compilePlan(plan, { sources: footage }) };
  } catch (error) {
    if (error instanceof PlanProblems) return null;
    throw error;
  }
}
