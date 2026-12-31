import { clipEnd, isPlayingClip, type CaptionLine, type CaptionStyle, type ProjectDocument } from './document.ts';
import { clipFrameAt, sourceRange } from './source-time.ts';

/** A word on the timeline, in frames. */
export interface CueWord {
  text: string;
  from: number;
  to: number;
  /** Which word of its line it is. Words that were cut out of the edit are missing in between. */
  index: number;
}

/** Words that are on screen together. */
export interface Cue {
  lineId: string;
  from: number;
  to: number;
  words: CueWord[];
  /** False when the time of single words is only estimated. */
  isTimed: boolean;
}

/** What is said in a film and has no caption yet, or how far the computer is with listening to it. */
export type CaptionReport =
  | { isReady: false; step: 'waiting' | 'measuring' | 'fetching' | 'listening' | 'transcribing'; fraction: number }
  | {
      isReady: true;
      style: CaptionStyle;
      lines: CaptionLine[];
      /** Lines that were hard to understand, by id. */
      unsure: string[];
      /** How many of the lines can be heard in the film as it is now. */
      heard: number;
    };

export const wordsOf = (text: string): string[] => text.split(/\s+/).filter((word) => word !== '');

/** Seconds a caption stays after its last word, unless the next one is due or the shot is over. */
const HOLD = 0.4;
/** A caption comes together with the shot when its first word follows within this many seconds. */
const EARLY = 0.25;
/** Pieces of the same line this close to each other stay one caption, across jump cuts. */
const JOIN = 0.35;
/** A line without word times is left out when less than this part of it can be heard. */
const LEAST_PART = 0.3;

/** A cue while it is put together from the clips that play its line. */
interface Draft extends Cue {
  /** Where these clips begin and end, in frames. */
  edges: number[];
  /** Second of the source up to which the line was played, and when that is on the timeline. */
  playedUntil: number;
  heardUntil: number;
  /** Seconds of the line that can be heard. */
  heard: number;
}

/**
 * Puts the lines, which are timed in their sources, onto the timeline. Words
 * that were cut out of the edit disappear from the captions as well.
 */
export function captionCues(document: Pick<ProjectDocument, 'captions' | 'settings' | 'tracks'>): Cue[] {
  const { captions, settings, tracks } = document;
  if (!captions || captions.lines.length === 0) return [];
  const { fps } = settings;
  const lines = new Map<string, CaptionLine[]>();
  for (const line of captions.lines) lines.set(line.assetId, [...(lines.get(line.assetId) ?? []), line]);

  const audible = tracks
    .filter((track) => !track.muted)
    .flatMap((track) => track.clips)
    .filter(isPlayingClip)
    .filter((clip) => !clip.muted && clip.volume > 0 && lines.has(clip.assetId))
    // Which track something lies on makes no difference, not even when it is heard twice.
    .toSorted((a, b) => a.start - b.start || b.duration - a.duration);

  const drafts: Draft[] = [];
  for (const clip of audible) {
    const range = sourceRange(clip, fps);
    const place = (seconds: number) =>
      Math.round(clip.start + Math.min(clip.duration, Math.max(0, clipFrameAt(clip, seconds * fps))));
    for (const line of lines.get(clip.assetId)!.toSorted((a, b) => a.start - b.start)) {
      const [start, end] = [Math.max(line.start, range.start), Math.min(line.end, range.end)];
      if (end <= start) continue;
      const isTimed = line.times.length > 0;
      const words = timedWords(isTimed ? line : { ...line, start, end })
        .map((word, index) => ({ ...word, index }))
        .filter((word) => !isTimed || isInside((word.start + word.end) / 2, range))
        .map((word) => ({ text: word.text, from: place(word.start), to: place(word.end), index: word.index }));
      const edges = [clip.start, clipEnd(clip)];
      const played = { playedUntil: end, heardUntil: place(end) };

      const previous = drafts.findLast((draft) => draft.lineId === line.id);
      // Also when somebody pauses there, or when the piece is nothing but a pause.
      if (previous && place(start) - previous.heardUntil <= JOIN * fps && start >= previous.playedUntil - 0.01) {
        Object.assign(previous, played);
        previous.edges.push(...edges);
        previous.heard += end - start;
        previous.to = words.at(-1)?.to ?? previous.to;
        // A translation is shown whole, so its words spread over everything that is heard of it.
        previous.words = isTimed ? [...previous.words, ...words] : estimateFrames(line.text, previous.from, previous.to);
      } else if (words.length > 0) {
        const [from, to] = [words[0]!.from, words.at(-1)!.to];
        drafts.push({ ...{ lineId: line.id, from, to, words, isTimed, edges }, ...played, heard: end - start });
      }
    }
  }

  const lengths = new Map(captions.lines.map((line) => [line.id, line.end - line.start]));
  const limit = captions.style.wordsAtOnce;
  const spoken = drafts
    .filter((draft) => draft.isTimed || draft.heard >= (lengths.get(draft.lineId) ?? 0) * LEAST_PART)
    .flatMap((draft) => (limit === null ? [draft] : splitDraft(draft, limit)))
    .toSorted((a, b) => a.from - b.from || a.to - b.to);

  // A caption that changes shortly before or after a cut looks like a mistake, so it changes with it.
  const starts = spoken.map(({ from, edges }, index) => {
    const cut = edges.findLast((edge) => edge <= from) ?? from;
    return from - cut <= EARLY * fps ? Math.min(from, Math.max(cut, spoken[index - 1]?.to ?? 0)) : from;
  });
  return spoken
    .map(({ lineId, to, words, isTimed, edges }, index): Cue => {
      const cut = edges.find((edge) => edge >= to) ?? to;
      const next = starts[index + 1] ?? Number.POSITIVE_INFINITY;
      return { lineId, from: starts[index]!, to: Math.min(next, cut, to + Math.round(HOLD * fps)), words, isTimed };
    })
    .filter((cue) => cue.to > cue.from);
}

function estimateFrames(text: string, from: number, to: number): CueWord[] {
  return timedWords({ text, times: [], start: from, end: to }).map((word, index) => ({
    text: word.text,
    from: Math.round(word.start),
    to: Math.round(word.end),
    index,
  }));
}

const isInside = (second: number, range: { start: number; end: number }) => second >= range.start && second < range.end;

interface TimedWord {
  text: string;
  start: number;
  end: number;
}

/** The words of a line with their times, estimated from their length when they are unknown. */
export function timedWords(line: Pick<CaptionLine, 'text' | 'times' | 'start' | 'end'>): TimedWord[] {
  const words = wordsOf(line.text);
  if (line.times.length === words.length * 2) {
    return words.map((text, index) => ({ text, start: line.times[index * 2]!, end: line.times[index * 2 + 1]! }));
  }
  const total = words.reduce((sum, word) => sum + word.length + 1, 0);
  let position = 0;
  return words.map((text) => {
    const start = line.start + ((line.end - line.start) * position) / total;
    position += text.length + 1;
    return { text, start, end: line.start + ((line.end - line.start) * position) / total };
  });
}

/** Splits evenly, so no single word is left over at the end. */
function splitDraft(draft: Draft, limit: number): Draft[] {
  const parts = Math.ceil(draft.words.length / limit);
  if (parts <= 1) return [draft];
  return Array.from({ length: parts }, (_, index) => {
    const words = draft.words.slice(
      Math.round((index * draft.words.length) / parts),
      Math.round(((index + 1) * draft.words.length) / parts),
    );
    return { ...draft, words, from: words[0]!.from, to: words.at(-1)!.to };
  });
}

/** Capitals and punctuation do not make it another word. */
const bareWord = (word: string) => word.toLocaleLowerCase('tr').replace(/[^\p{L}\p{N}]/gu, '') || word;

/**
 * Pairs the words that stayed the same, as many as possible, and closes with
 * the ends of both. What lies between two pairs was changed, added or removed.
 */
function pairsOf(before: readonly string[], after: readonly string[]): Array<[number, number]> {
  const [old, next] = [before.map(bareWord), after.map(bareWord)];
  // How many words of the rest stayed, for every place in both.
  const same = Array.from({ length: old.length + 1 }, () => new Uint16Array(next.length + 1));
  for (let i = old.length - 1; i >= 0; i -= 1) {
    for (let j = next.length - 1; j >= 0; j -= 1) {
      same[i]![j] = old[i] === next[j] ? same[i + 1]![j + 1]! + 1 : Math.max(same[i + 1]![j]!, same[i]![j + 1]!);
    }
  }
  const pairs: Array<[number, number]> = [];
  for (let [i, j] = [0, 0]; i < old.length && j < next.length; ) {
    if (old[i] === next[j]) pairs.push([i++, j++]);
    else if (same[i + 1]![j]! >= same[i]![j + 1]!) i += 1;
    else j += 1;
  }
  return [...pairs, [old.length, next.length]];
}

/** Seconds that a word needs to be seen when captions show one at a time. */
const LEAST_WORD = 0.15;

/** Words that share a time. */
interface Span {
  words: string[];
  start: number;
  end: number;
  /** Nobody heard these words, so they have no time of their own. */
  isAdded: boolean;
}

/** Keeps the times useful when the wording of a line changes. */
export function retimeLine(line: CaptionLine, text: string): CaptionLine {
  const [before, after] = [wordsOf(line.text), wordsOf(text)];
  const isTimed = before.length > 0 && line.times.length === before.length * 2;
  if (!isTimed || after.length === 0) return { ...line, text, times: [] };

  const startOf = (index: number) => line.times[index * 2]!;
  const endOf = (index: number) => line.times[index * 2 + 1]!;
  const spans: Span[] = [];
  const add = (span: Span) => {
    const last = spans.at(-1);
    const isShort = [last, span].some((one) => one?.isAdded && one.end - one.start < LEAST_WORD * one.words.length);
    // There is hardly any time between two words, so an added one shares that of its neighbour.
    if (last && isShort) spans[spans.length - 1] = { words: [...last.words, ...span.words], start: last.start, end: span.end, isAdded: false };
    else spans.push(span);
  };
  let [i, j] = [0, 0];
  for (const [nextI, nextJ] of pairsOf(before, after)) {
    const words = after.slice(j, nextJ);
    const replaced = nextI - i;
    if (words.length === replaced) {
      for (const [index, word] of words.entries()) add({ words: [word], start: startOf(i + index), end: endOf(i + index), isAdded: false });
    } else if (replaced > 0) {
      if (words.length > 0) add({ words, start: startOf(i), end: endOf(nextI - 1), isAdded: false });
    } else {
      const start = i > 0 ? endOf(i - 1) : startOf(0);
      add({ words, start, end: nextI < before.length ? Math.max(start, startOf(nextI)) : start, isAdded: true });
    }
    if (nextI < before.length) add({ words: [after[nextJ]!], start: startOf(nextI), end: endOf(nextI), isAdded: false });
    [i, j] = [nextI + 1, nextJ + 1];
  }
  const times = spans.flatMap(({ words, start, end }) =>
    words.length === 1
      ? [start, end]
      : timedWords({ text: words.join(' '), times: [], start, end }).flatMap((word) => [word.start, word.end]),
  );
  return { ...line, text, times };
}

/**
 * The text of a line after somebody changed the part of it that can be heard.
 * Words that were cut out of the edit were not in front of them, so those stay.
 */
export function rewordLine(line: CaptionLine, heard: readonly CueWord[], text: string): string {
  const written = wordsOf(text);
  if (heard.length === 0) return line.text;
  /** What stands in the place of every heard word. */
  const places = heard.map((): string[] => []);
  let [i, j] = [0, 0];
  for (const [nextI, nextJ] of pairsOf(heard.map((word) => word.text), written)) {
    const words = written.slice(j, nextJ);
    const changed = nextI - i;
    // An added word goes behind the one before it, or in front of the first one.
    if (changed === 0) places[Math.max(0, i - 1)]!.push(...words);
    for (let index = 0; index < changed; index += 1) {
      const [from, to] = [index, index + 1].map((part) => Math.round((part * words.length) / changed));
      places[i + index]!.push(...words.slice(from, to));
    }
    if (nextI < heard.length) places[nextI]!.push(written[nextJ]!);
    [i, j] = [nextI + 1, nextJ + 1];
  }
  const changes = new Map(heard.map(({ index }, place) => [index, places[place]!]));
  return wordsOf(line.text)
    .flatMap((word, index) => changes.get(index) ?? [word])
    .join(' ');
}

/** The word that is being spoken, or was spoken last. -1 before the first one. */
export function activeWord(cue: Cue, frame: number): number {
  return cue.words.findLastIndex((word) => word.from <= frame);
}

function subtitleTime(seconds: number, separator: string): string {
  const milliseconds = Math.round(seconds * 1000);
  const pad = (value: number, length = 2) => String(value).padStart(length, '0');
  const [hours, minutes] = [Math.floor(milliseconds / 3_600_000), Math.floor(milliseconds / 60_000) % 60];
  return `${pad(hours)}:${pad(minutes)}:${pad(Math.floor(milliseconds / 1000) % 60)}${separator}${pad(milliseconds % 1000, 3)}`;
}

/** The captions as a subtitle file that other programs can read. */
export function toSrt(cues: Cue[], fps: number): string {
  return cues
    .map((cue, index) => {
      const time = `${subtitleTime(cue.from / fps, ',')} --> ${subtitleTime(cue.to / fps, ',')}`;
      return `${index + 1}\n${time}\n${cue.words.map((word) => word.text).join(' ')}\n`;
    })
    .join('\n');
}
