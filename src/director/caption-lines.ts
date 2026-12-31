import type { SpokenLine } from '../core/analysis.ts';
import { retimeLine, timedWords, type CaptionReport } from '../core/captions.ts';
import {
  ASPECT_RATIOS,
  DEFAULT_CAPTION_STYLE,
  isPlayingClip,
  type AspectRatio,
  type CaptionLine,
  type Captions,
  type CaptionStyle,
  type ProjectDocument,
} from '../core/document.ts';
import { stableId } from '../core/ids.ts';
import { sourceRange } from '../core/source-time.ts';
import { clamp } from '../core/time.ts';
import type { Plan, PlanCaptions } from './plan.ts';
import { isSure, type Source, type SourceMap } from './source.ts';

/** Turns the transcripts of the footage into the captions of a film. */

interface CaptionResult {
  captions: Captions | null;
  notes: string[];
  problems: string[];
}

/** Apps draw their own buttons and texts over the lower part of upright videos. */
const UPRIGHT_Y = 0.72;
/** A caption has two lines at most, and never more letters than people can read in time. */
const LINES = 2;
const MOST_LETTERS = 84;
const LEAST_LETTERS = 16;
/** Width of an average letter, as a part of its size. */
const LETTER_WIDTH = 0.52;
/** Silence after which the next words may start a new caption. */
const PAUSE = 0.3;

/** How captions look when nobody says anything about it. */
export function captionStyleOf(aspect: AspectRatio): CaptionStyle {
  return { ...DEFAULT_CAPTION_STYLE, ...(aspect === '9:16' && { y: UPRIGHT_Y }) };
}

const lineId = ({ assetId }: Source, index: number) => stableId(`line/${assetId}/${index}`);
/** A long line becomes several captions. */
const partId = (id: string, part: number) => (part === 0 ? id : stableId(`${id}/${part}`));

/** Ids of all captions that a line of the transcript can become. */
export function captionIdsOf(source: Source, index: number): string[] {
  const words = source.listening?.lines[index]?.words.length ?? 0;
  // A corrected line can have more words than what was heard.
  return Array.from({ length: words + 10 }, (_, part) => partId(lineId(source, index), part));
}

/**
 * The sources with the lines that the plan puts into words. Those are certain from
 * then on, not only in the captions but also for cuts, the mix and the reports.
 */
export function withWordings(sources: SourceMap, captions: PlanCaptions | null | undefined): Map<string, Source> {
  const wordings = new Map<string, Map<number, string>>();
  for (const { source, line, text } of captions?.lines ?? []) {
    if (text.trim() === '') continue;
    const known = wordings.get(source);
    if (known) known.set(line - 1, text.trim());
    else wordings.set(source, new Map([[line - 1, text.trim()]]));
  }
  return new Map(
    [...sources].map(([label, source]): [string, Source] => {
      const worded = wordings.get(label);
      if (!worded || !source.listening) return [label, source];
      const lines = source.listening.lines.map((line, index): SpokenLine => {
        const wording = worded.get(index);
        if (wording === undefined) return line;
        // What was said stays what it was when the captions translate it.
        const words = captions?.translated ? line.words : timedWords(captionLine(source, index, line, wording, false));
        return { ...line, words, certainty: 1 };
      });
      return [label, { ...source, listening: { ...source.listening, lines } }];
    }),
  );
}

/** Takes the sources as they were heard, and the plan for what is different from that. */
export function captionsFor(plan: Plan, document: ProjectDocument, sources: SourceMap): CaptionResult {
  const { captions: wished } = plan;
  const notes: string[] = [];
  const problems: string[] = [];
  if (!wished) return { captions: null, notes, problems };

  const style: CaptionStyle = { ...captionStyleOf(document.settings.aspect), ...wished.style };
  const wordings = new Map<string, string>();
  for (const { source: label, line, text } of wished.lines ?? []) {
    const count = sources.get(label)?.listening?.lines.length ?? 0;
    if (line > count) problems.push(`captions.lines: the transcript of ${label} has ${count} lines, so there is no line ${line}`);
    wordings.set(`${label}/${line}`, text.trim());
  }

  const limit = lettersAtOnce(style, document);
  const lines: CaptionLine[] = [];
  const [unsure, untranslated]: [string[], string[]] = [[], []];
  for (const { source, ranges } of heardSources(document, sources)) {
    for (const [index, line] of (source.listening?.lines ?? []).entries()) {
      const name = `${source.label}/${index + 1}`;
      const wording = wordings.get(name);
      if (wording === '') continue;
      const isHeard = ranges.some(({ start, end }) => line.start < end && line.end > start);
      if (wording === undefined && (wished.translated || !isSure(line))) {
        if (isHeard) (isSure(line) ? untranslated : unsure).push(name.replace('/', ' line '));
        continue;
      }
      lines.push(...partsOf(captionLine(source, index, line, wording, wished.translated ?? false), style, limit));
    }
  }
  if (untranslated.length > 0) notes.push(`captions: no translation for ${untranslated.join(', ')}, so nothing is shown there`);
  if (unsure.length > 0) {
    notes.push(`captions: left out, because it is not certain what was said: ${unsure.join(', ')}. Give their text in captions.lines to show them`);
  }
  return { captions: { hidden: false, style, lines }, notes, problems };
}

/**
 * What is said in a film and has no caption yet, for somebody who writes the
 * captions by hand. They see every line, so the uncertain ones are offered too.
 */
export function missingLines(document: ProjectDocument, sources: SourceMap): Extract<CaptionReport, { isReady: true }> {
  const style = document.captions?.style ?? captionStyleOf(document.settings.aspect);
  const known = new Set(document.captions?.lines.map(({ id }) => id));
  const limit = lettersAtOnce(style, document);
  const found = heardSources(document, sources).flatMap(({ source, ranges }) =>
    (source.listening?.lines ?? []).flatMap((line, index) => {
      if (captionIdsOf(source, index).some((id) => known.has(id))) return [];
      const parts = partsOf(captionLine(source, index, line, undefined, false), style, limit);
      const isHeard = ({ start, end }: CaptionLine) => ranges.some((range) => start < range.end && end > range.start);
      return parts.map((part) => ({ part, isSure: isSure(line), isHeard: isHeard(part) }));
    }),
  );
  return {
    ...{ isReady: true, style, lines: found.map(({ part }) => part) },
    unsure: found.filter((one) => !one.isSure).map(({ part }) => part.id),
    heard: found.filter((one) => one.isHeard).length,
  };
}

/** Whether a line of a source can be heard in the film, at least a part of it. */
export function audibleLines(document: ProjectDocument, sources: SourceMap): (source: Source, line: SpokenLine) => boolean {
  const ranges = new Map(heardSources(document, sources).map((one) => [one.source.assetId, one.ranges]));
  return ({ assetId }, line) => ranges.get(assetId)?.some(({ start, end }) => line.start < end && line.end > start) ?? false;
}

/** Sources that can be heard in the film, with the seconds of them that are used. */
function heardSources(
  document: ProjectDocument,
  sources: SourceMap,
): Array<{ source: Source; ranges: Array<{ start: number; end: number }> }> {
  const clips = document.tracks
    .filter(({ muted }) => !muted)
    .flatMap((track) => track.clips)
    .filter(isPlayingClip);
  return [...sources.values()].flatMap((source) => {
    const own = clips.filter((clip) => clip.assetId === source.assetId && !clip.muted && clip.volume > 0);
    return own.length === 0 ? [] : [{ source, ranges: own.map((clip) => sourceRange(clip, document.settings.fps)) }];
  });
}

function captionLine(source: Source, index: number, line: SpokenLine, wording: string | undefined, isTranslated: boolean): CaptionLine {
  const { start, end, words } = line;
  const heard: CaptionLine = {
    id: lineId(source, index),
    assetId: source.assetId,
    start,
    end,
    text: words.map((word) => word.text).join(' '),
    times: words.flatMap((word) => [word.start, word.end]),
  };
  if (wording === undefined) return heard;
  // The words of a translation have nothing to do with the times of the original ones.
  return isTranslated ? { ...heard, text: wording, times: [] } : retimeLine(heard, wording);
}

/** Letters that fit on the screen at once. */
function lettersAtOnce({ size }: CaptionStyle, { settings }: ProjectDocument): number {
  const { width, height } = ASPECT_RATIOS[settings.aspect];
  const lineWidth = Math.min(width * 0.86, height * 1.25);
  const letters = (LINES * lineWidth) / (size * Math.min(width, height) * LETTER_WIDTH);
  return Math.round(clamp(letters, LEAST_LETTERS, MOST_LETTERS));
}

/** Splits a long line into captions that can be read at a glance. */
function partsOf(line: CaptionLine, { wordsAtOnce }: CaptionStyle, limit: number): CaptionLine[] {
  const words = timedWords(line);
  if (words.length === 0) return [];
  const isTimed = line.times.length > 0;
  const groups = wordsAtOnce ? [words] : split(words, limit);
  return groups.map((group, index) => ({
    ...line,
    id: partId(line.id, index),
    start: groups.length === 1 ? line.start : group[0]!.start,
    end: groups.length === 1 ? line.end : group.at(-1)!.end,
    text: group.map((word) => word.text).join(' '),
    times: isTimed ? group.flatMap((word) => [word.start, word.end]) : [],
  }));
}

type Word = ReturnType<typeof timedWords>[number];

const lettersOf = (words: readonly Word[]) => words.reduce((sum, word) => sum + word.text.length + 1, -1);

/** Halves the words where it hurts least, until every part is short enough. */
function split(words: Word[], limit: number): Word[][] {
  const total = lettersOf(words);
  if (total <= limit || words.length < 2) return [words];
  const [best] = words
    .slice(0, -1)
    .map((word, index) => {
      const pause = words[index + 1]!.start - word.end;
      const uneven = Math.abs(2 * lettersOf(words.slice(0, index + 1)) - total) / total;
      const stop = /[.?!…]["'”’»)]*$/.test(word.text) ? 0.5 : /[,;:–—]["'”’»)]*$/.test(word.text) ? 0.35 : 0;
      return { index, cost: uneven - stop - (pause > PAUSE ? 0.3 : 0) };
    })
    .toSorted((a, b) => a.cost - b.cost);
  const middle = best!.index + 1;
  return [...split(words.slice(0, middle), limit), ...split(words.slice(middle), limit)];
}
