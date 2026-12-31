import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { activeWord, captionCues, retimeLine, rewordLine, toSrt } from '../../src/core/captions.ts';
import {
  createDocument,
  DEFAULT_CAPTION_STYLE,
  documentSchema,
  type CaptionLine,
  type Clip,
  type ProjectDocument,
} from '../../src/core/document.ts';
import { addCaptionLines, addTitle, updateCaptionLine, updateCaptions, updateClip, updateTrack } from '../../src/core/timeline.ts';
import { missingLines } from '../../src/director/caption-lines.ts';
import { compilePlan } from '../../src/director/compile.ts';
import type { SourceMap } from '../../src/director/source.ts';
import { line as spoken, mapOf, planOf, video } from '../support/director.ts';
import { clip, documentWith, MUSIC, PHOTO, SHORT_VIDEO, VIDEO } from './helpers.ts';

const closeTo = (value: number) => expect.closeTo(value, 2) as unknown as number;

describe('captions', () => {
  const line = (change: Partial<CaptionLine> = {}): CaptionLine => ({
    id: 'line00000001',
    assetId: VIDEO,
    start: 1,
    end: 3,
    text: 'bir iki üç dört',
    times: [1, 1.4, 1.5, 1.9, 2, 2.4, 2.5, 3],
    ...change,
  });
  const withCaptions = (clips: Clip[], lines: CaptionLine[], style = {}): ProjectDocument => ({
    ...documentWith([{ kind: 'video', clips }]),
    captions: { hidden: false, style: { ...DEFAULT_CAPTION_STYLE, ...style }, lines },
  });
  const texts = (document: ProjectDocument) => captionCues(document).map((cue) => cue.words.map((word) => word.text).join(' '));

  it('follow the words to where they are heard', () => {
    const cues = captionCues(withCaptions([clip({ asset: VIDEO, start: 100, sourceStart: 30, duration: 90 })], [line()]));
    expect(cues).toHaveLength(1);
    expect(cues[0]!.words.map((word) => [word.text, word.from, word.to])).toEqual([
      ['bir', 100, 112],
      ['iki', 115, 127],
      ['üç', 130, 142],
      ['dört', 145, 160],
    ]);
    // Stays a moment longer than the voice.
    expect(cues[0]!.to).toBe(172);
    expect([99, 100, 129, 130, 200].map((frame) => activeWord(cues[0]!, frame))).toEqual([-1, 0, 1, 2, 3]);
  });

  it('follow a change of speed', () => {
    const cues = captionCues(withCaptions([clip({ asset: VIDEO, sourceStart: 30, duration: 45, speed: 2 })], [line()]));
    expect(cues[0]!.words.at(-1)).toMatchObject({ from: 23, to: 30 });
  });

  it('leave out words that were cut out, and go on over the cut', () => {
    const clips = [
      clip({ asset: VIDEO, sourceStart: 30, duration: 14 }),
      clip({ asset: VIDEO, start: 14, sourceStart: 60, duration: 40 }),
    ];
    expect(texts(withCaptions(clips, [line()]))).toEqual(['bir üç dört']);
  });

  it('come and go together with the shot', () => {
    const shown = (clips: Clip[], lines: CaptionLine[] = [line()]) => captionCues(withCaptions(clips, lines)).map(({ from, to }) => [from, to]);
    const next = clip({ asset: SHORT_VIDEO, start: 95, duration: 60 });
    // The first word comes 5 frames after the cut, the last one ends 5 frames before the next cut.
    expect(shown([clip({ asset: VIDEO, start: 25, sourceStart: 25, duration: 70 }), next])).toEqual([[25, 95]]);
    // Nobody waits for a word that comes later than that, and nobody needs more than a moment to finish reading.
    expect(shown([clip({ asset: VIDEO, start: 15, sourceStart: 15, duration: 100 })])).toEqual([[30, 102]]);
    // The words of the shot before are not hidden by those of the next one.
    const other = line({ id: 'line00000002', assetId: SHORT_VIDEO, start: 0.1, end: 1, text: 'beş', times: [0.1, 1] });
    expect(shown([clip({ asset: VIDEO, start: 25, sourceStart: 25, duration: 65 }), { ...next, start: 90 }], [line(), other])).toEqual([[25, 90], [90, 132]]);
  });

  it('do not wait for a cut in the picture when the voice goes on', () => {
    const film = documentWith([
      { kind: 'video', clips: [clip({ asset: SHORT_VIDEO, duration: 92 }), clip({ asset: PHOTO, start: 92, duration: 60 })] },
      { kind: 'audio', clips: [clip({ asset: MUSIC, duration: 150 })] },
    ]);
    const captions = { hidden: false, style: DEFAULT_CAPTION_STYLE, lines: [line({ assetId: MUSIC })] };
    expect(captionCues({ ...film, captions })).toMatchObject([{ from: 30, to: 102 }]);
  });

  it('stay whole when the sound of a shot begins before its picture', () => {
    // 'bir' is heard over the end of the shot before, whose own words are still there.
    const lead = clip({ asset: VIDEO, start: 30, sourceStart: 30, duration: 14 });
    const [before, shot] = [clip({ asset: SHORT_VIDEO, duration: 44 }), clip({ asset: VIDEO, start: 44, sourceStart: 44, duration: 60 })];
    const said = line({ id: 'line00000002', assetId: SHORT_VIDEO, start: 0.2, end: 1.1, text: 'beş altı', times: [0.2, 0.6, 0.7, 1.1] });
    const film: ProjectDocument = {
      ...documentWith([{ kind: 'video', clips: [before, shot] }, { kind: 'audio', clips: [lead] }]),
      captions: { hidden: false, style: DEFAULT_CAPTION_STYLE, lines: [line(), said] },
    };
    expect(texts(film)).toEqual(['beş altı', 'bir iki üç dört']);
  });

  it('stay whole over a jump cut in a pause', () => {
    // Nothing is said in the middle part, which lies between two words.
    const pause = line({ text: 'bir iki', times: [1, 1.4, 2.5, 3] });
    const clips = [[0, 45], [45, 15], [60, 60]].map(([start, duration]) => clip({ asset: VIDEO, start: start!, sourceStart: start!, duration: duration! }));
    expect(texts(withCaptions(clips, [pause]))).toEqual(['bir iki']);
  });

  it('show nothing for sound that is switched off', () => {
    expect(texts(withCaptions([clip({ asset: VIDEO, duration: 200, muted: true })], [line()]))).toEqual([]);
  });

  it('are divided into groups without a lonely last word', () => {
    const five = line({ text: 'a b c d e', times: Array.from({ length: 10 }, (_, index) => 1 + index * 0.2) });
    expect(texts(withCaptions([clip({ asset: VIDEO, duration: 200 })], [five], { wordsAtOnce: 4 }))).toEqual(['a b c', 'd e']);
  });

  it('show a translation whole, or not at all', () => {
    const translated = line({ text: 'one two three four', times: [] });
    const most = [clip({ asset: VIDEO, sourceStart: 45, duration: 60 })];
    expect(texts(withCaptions(most, [translated]))).toEqual(['one two three four']);
    const little = [clip({ asset: VIDEO, sourceStart: 85, duration: 60 })];
    expect(texts(withCaptions(little, [translated]))).toEqual([]);
    const jumpCut = [
      clip({ asset: VIDEO, sourceStart: 30, duration: 20 }),
      clip({ asset: VIDEO, start: 20, sourceStart: 60, duration: 30 }),
    ];
    expect(texts(withCaptions(jumpCut, [translated]))).toEqual(['one two three four']);
  });

  it('keep the times of the words around a correction', () => {
    expect(retimeLine(line(), 'bir iki uç dört').times).toEqual(line().times);
    // Two words where there was one share its time.
    expect(retimeLine(line(), 'bir ik i üç dört').times).toEqual([1, 1.4, 1.5, closeTo(1.74), closeTo(1.74), 1.9, 2, 2.4, 2.5, 3]);
    expect(retimeLine(line(), 'bir üç dört').times).toEqual([1, 1.4, 2, 2.4, 2.5, 3]);
    const document = withCaptions([clip({ asset: VIDEO, duration: 200 })], [line()]);
    expect(updateCaptionLine(document, line().id, '  ').captions!.lines).toEqual([]);
  });

  it('keep the times of every word that stayed, wherever it stands', () => {
    // A name that was heard wrongly, a comma, and two words that are one.
    const long = line({ text: 'bugün ali geldi ve bir şey dedi', times: Array.from({ length: 14 }, (_, index) => index) });
    const { times } = retimeLine(long, 'Bugün, Alim geldi ve birşey dedi');
    expect(times).toEqual([0, 1, 2, 3, 4, 5, 6, 7, 8, 11, 12, 13]);
    expect(retimeLine(long, 'geldi dedi').times).toEqual([4, 5, 12, 13]);
  });

  it('give an added word enough time to be read', () => {
    const added = ['bir iki buçuk üç dört', 'yarım bir iki üç dört', 'bir iki üç dört beş'].map((text) => retimeLine(line(), text));
    for (const { text, times } of added) {
      expect(times).toHaveLength(text.split(' ').length * 2);
      expect([times[0], times.at(-1)]).toEqual([1, 3]);
      expect(times).toEqual(times.toSorted((a, b) => a - b));
      const lengths = times.flatMap((time, index) => (index % 2 === 1 ? [time - times[index - 1]!] : []));
      expect(Math.min(...lengths)).toBeGreaterThan(0.1);
    }
    // Everything else stays where it was.
    expect(added[0]!.times.slice(0, 3)).toEqual([1, 1.4, 1.5]);
    expect(added[0]!.times.slice(6)).toEqual([2, 2.4, 2.5, 3]);
  });

  it('keep the words that were cut out when somebody corrects the others', () => {
    const clips = [
      clip({ asset: VIDEO, sourceStart: 30, duration: 14 }),
      clip({ asset: VIDEO, start: 14, sourceStart: 60, duration: 40 }),
    ];
    const document = withCaptions(clips, [line()]);
    const [cue] = captionCues(document);
    expect(cue!.words.map(({ text, index }) => [text, index])).toEqual([['bir', 0], ['üç', 2], ['dört', 3]]);
    const write = (text: string) => updateCaptionLine(document, line().id, rewordLine(line(), cue!.words, text));
    const written = (text: string) => write(text).captions!.lines.map((one) => one.text);
    expect(write('bir üç dört')).toBe(document);
    expect(written('Bir üç dört')).toEqual(['Bir iki üç dört']);
    expect(written('bir uç dört')).toEqual(['bir iki uç dört']);
    expect(written('bir üç')).toEqual(['bir iki üç']);
    expect(written('')).toEqual(['iki']);
    for (const text of ['Bir üç dört', 'bir üç', 'bir üç buçuk dört', 'bir buçuk üç dört', 'bir üç dört beş', 'sıfır bir üç dört']) {
      expect(texts(write(text))).toEqual([text]);
    }
  });

  it('keep every other word of the line, whatever is written', () => {
    const word = fc.constantFrom('a', 'b', 'c', 'ç');
    fc.assert(
      fc.property(fc.array(fc.tuple(word, fc.boolean()), { minLength: 1, maxLength: 8 }), fc.array(word, { maxLength: 8 }), (words, next) => {
        const long = line({ text: words.map(([text]) => text).join(' '), times: [] });
        const heard = words.flatMap(([text, isHeard], index) => (isHeard ? [{ text, index, from: index, to: index + 1 }] : []));
        fc.pre(heard.length > 0);
        const unheard = words.filter(([, isHeard]) => !isHeard).map(([text]) => text);
        const result = rewordLine(long, heard, next.join(' ')).split(' ').filter(Boolean);
        expect(result).toHaveLength(unheard.length + next.length);
        for (const letter of 'abcç') {
          const count = (list: string[]) => list.filter((one) => one === letter).length;
          expect(count(result)).toBe(count(unheard) + count(next));
        }
        if (heard.map(({ text }) => text).join(' ') === next.join(' ')) expect(result.join(' ')).toBe(long.text);
      }),
    );
  });

  it('are added to those that are there already', () => {
    const [first, second] = [line(), line({ id: 'line00000002', start: 4, end: 5, text: 'beş', times: [4, 5] })];
    const empty = documentWith([{ kind: 'video', clips: [clip({ asset: VIDEO, duration: 200 })] }]);
    const style = { ...DEFAULT_CAPTION_STYLE, y: 0.7 };
    const begun = addCaptionLines(empty, { style, lines: [first] });
    expect(begun.captions).toEqual({ hidden: false, style, lines: [first] });
    const corrected = updateCaptions(updateCaptionLine(begun, first.id, 'Bir iki üç dört'), { hidden: true });
    const both = addCaptionLines(corrected, { style: DEFAULT_CAPTION_STYLE, lines: [first, second] });
    // What somebody wrote and chose before stays.
    expect(both.captions).toMatchObject({ hidden: false, style, lines: [{ text: 'Bir iki üç dört' }, { text: 'beş' }] });
    expect(documentSchema.parse(both)).toEqual(both);
  });

  it('can be saved as a subtitle file', () => {
    const cues = captionCues(withCaptions([clip({ asset: VIDEO, duration: 200 })], [line()]));
    expect(toSrt(cues, 30)).toBe('1\n00:00:01,000 --> 00:00:03,400\nbir iki üç dört\n');
  });
});

describe('lines that somebody asks for', () => {
  const talk = video('V1', {
    lines: [
      spoken(1, 'Bugün buraya geldik, çünkü bu yolun sonunda bizi bekleyen küçük bir köy var ve orada herkes birbirini tanıyor.'),
      spoken(12, 'Belirsiz bir cümle.', 0.4),
      spoken(15, 'Kısa.'),
    ],
  });
  const sources = mapOf(talk, video('V2', { lines: [spoken(2, 'Hiç kullanılmadı.')] }));
  const film = (shots: Parameters<typeof planOf>[0], from: SourceMap = sources) => compilePlan(planOf(shots), { sources: from }).document;

  it('come from everything that can be heard, also when it is not certain', () => {
    const document = film([{ source: 'V1', out: 14 }]);
    const found = missingLines(document, sources);
    const texts = found.lines.map(({ text }) => text);
    expect(texts.join(' ')).toBe(talk.listening!.lines.flatMap(({ words }) => words.map(({ text }) => text)).join(' '));
    // The long one is divided, so nobody has to read three lines at once.
    expect(texts.length).toBeGreaterThan(3);
    expect(found.unsure).toEqual([found.lines.find(({ text }) => text === 'Belirsiz bir cümle.')!.id]);
    // The last line lies behind the end of the shot. It is there when somebody makes the shot longer.
    expect(found.heard).toBe(found.lines.length - 1);
    const captioned = addCaptionLines(document, found);
    expect(captionCues(captioned).map(({ words }) => words.map(({ text }) => text).join(' '))).toEqual(texts.slice(0, -1));
  });

  it('are only those that are missing', () => {
    const document = film([{ source: 'V1', out: 20 }]);
    const all = addCaptionLines(document, missingLines(document, sources));
    expect(missingLines(all, sources)).toMatchObject({ lines: [], heard: 0 });
    // A line that was corrected is not missing, and neither is one of which only a part is left.
    const [first, second] = all.captions!.lines;
    const changed = updateCaptionLine(updateCaptionLine(all, first!.id, 'Bugün geldik'), second!.id, '');
    expect(changed.captions!.lines).toHaveLength(all.captions!.lines.length - 1);
    expect(missingLines(changed, sources).lines).toEqual([]);
    const without = updateCaptions(all, { lines: all.captions!.lines.filter(({ text }) => text !== 'Kısa.') });
    expect(missingLines(without, sources).lines.map(({ text }) => text)).toEqual(['Kısa.']);
  });

  it('are none where nobody can be heard', () => {
    const document = film([{ source: 'V1', out: 20 }]);
    const main = document.tracks.findLast(({ kind }) => kind === 'video')!;
    expect(missingLines(updateTrack(document, main.id, { muted: true }), sources).lines).toEqual([]);
    expect(missingLines(updateClip(document, main.clips[0]!.id, { muted: true }), sources).lines).toEqual([]);
    expect(missingLines(addTitle(createDocument('Boş'), 'Başlık', 0).document, sources).lines).toEqual([]);
  });

  it('stay clear of the buttons on upright videos', () => {
    const upright = (document: ProjectDocument): ProjectDocument => ({ ...document, settings: { ...document.settings, aspect: '9:16' } });
    const document = film([{ source: 'V1', out: 20 }]);
    expect(missingLines(document, sources).style.y).toBe(DEFAULT_CAPTION_STYLE.y);
    expect(missingLines(upright(document), sources).style.y).toBeLessThan(DEFAULT_CAPTION_STYLE.y);
  });
});
