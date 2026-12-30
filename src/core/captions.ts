import { isPlayingClip, type CaptionLine, type ProjectDocument } from './document.ts';
import { clipFrameAt, sourceRange } from './source-time.ts';

/** A word on the timeline, in frames. */
export interface CueWord {
  text: string;
  from: number;
  to: number;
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

export const wordsOf = (text: string): string[] => text.split(/\s+/).filter((word) => word !== '');

/** Seconds a caption stays after its last word, unless the next one is due. */
const HOLD = 0.4;
/** Pieces of the same line this close to each other stay one caption, across jump cuts. */
const JOIN = 0.35;
/** A line without word times is left out when less than this part of it can be heard. */
const LEAST_PART = 0.3;

/** A cue while it is put together from the clips that play its line. */
interface Draft extends Cue {
  /** Second of the source up to which the line was played. */
  playedUntil: number;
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
      const played = isTimed ? wordsInRange(line, range) : timedWords({ ...line, start, end });
      if (played.length === 0) continue;
      const words = played.map((word) => ({ text: word.text, from: place(word.start), to: place(word.end) }));
      const [from, to] = [words[0]!.from, words.at(-1)!.to];

      const previous = drafts.at(-1);
      const goesOn =
        previous?.lineId === line.id && from - previous.to <= JOIN * fps && start >= previous.playedUntil - 0.01;
      if (previous && goesOn) {
        previous.to = to;
        previous.heard += end - start;
        previous.playedUntil = end;
        // A translation is shown whole, so its words spread over everything that is heard of it.
        previous.words = isTimed ? [...previous.words, ...words] : estimateFrames(line.text, previous.from, to);
      } else {
        drafts.push({ lineId: line.id, from, to, words, isTimed, playedUntil: end, heard: end - start });
      }
    }
  }

  const lengths = new Map(captions.lines.map((line) => [line.id, line.end - line.start]));
  const limit = captions.style.wordsAtOnce;
  const cues = drafts
    .filter((draft) => draft.isTimed || draft.heard >= (lengths.get(draft.lineId) ?? 0) * LEAST_PART)
    .map(({ lineId, from, to, words, isTimed }): Cue => ({ lineId, from, to, words, isTimed }))
    .flatMap((cue) => (limit === null ? [cue] : splitCue(cue, limit)))
    .toSorted((a, b) => a.from - b.from || a.to - b.to);
  return cues
    .map((cue, index) => {
      const next = cues[index + 1]?.from ?? Number.POSITIVE_INFINITY;
      return { ...cue, to: Math.min(next, cue.to + Math.round(HOLD * fps)) };
    })
    .filter((cue) => cue.to > cue.from);
}

function estimateFrames(text: string, from: number, to: number): CueWord[] {
  return timedWords({ text, times: [], start: from, end: to }).map((word) => ({
    text: word.text,
    from: Math.round(word.start),
    to: Math.round(word.end),
  }));
}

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

function wordsInRange(line: CaptionLine, range: { start: number; end: number }): TimedWord[] {
  return timedWords(line).filter(({ start, end }) => {
    const middle = (start + end) / 2;
    return middle >= range.start && middle < range.end;
  });
}

/** Splits evenly, so no single word is left over at the end. */
function splitCue(cue: Cue, limit: number): Cue[] {
  const parts = Math.ceil(cue.words.length / limit);
  if (parts <= 1) return [cue];
  return Array.from({ length: parts }, (_, index) => {
    const words = cue.words.slice(
      Math.round((index * cue.words.length) / parts),
      Math.round(((index + 1) * cue.words.length) / parts),
    );
    return { ...cue, words, from: words[0]!.from, to: words.at(-1)!.to };
  });
}

/** Keeps the times useful when the wording of a line changes. */
export function retimeLine(line: CaptionLine, text: string): CaptionLine {
  const [before, after] = [wordsOf(line.text), wordsOf(text)];
  if (line.times.length !== before.length * 2 || after.length === 0) return { ...line, text, times: [] };
  if (before.length === after.length) return { ...line, text };
  // Words at both ends that stayed keep their times. The changed ones share the time in between.
  let head = 0;
  while (head < Math.min(before.length, after.length) && before[head] === after[head]) head += 1;
  let tail = 0;
  while (tail < Math.min(before.length, after.length) - head && before.at(-1 - tail) === after.at(-1 - tail)) tail += 1;
  const start = head > 0 ? line.times[head * 2 - 1]! : line.times[0]!;
  const end = tail > 0 ? line.times[(before.length - tail) * 2]! : line.times.at(-1)!;
  const middle = timedWords({
    text: after.slice(head, after.length - tail).join(' '),
    times: [],
    start,
    end: Math.max(start, end),
  });
  return {
    ...line,
    text,
    times: [
      ...line.times.slice(0, head * 2),
      ...middle.flatMap((word) => [word.start, word.end]),
      ...line.times.slice((before.length - tail) * 2),
    ],
  };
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
