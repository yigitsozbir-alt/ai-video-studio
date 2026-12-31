import type { Listening, SpokenWord } from '../core/analysis.ts';
import { wordsOf, type Source } from './source.ts';

/** Where footage of people who talk can be cut. All times are seconds in the source. */

export type Span = readonly [from: number, to: number];

/** Breath that is left around the words, so their first and last sounds are not cut off. */
const BEFORE = 0.1;
const AFTER = 0.16;
/** Differences too small to be worth a change: half a frame. */
const TINY = 0.02;
/** Pauses are only shortened when that saves at least this much. */
const WORTH_CUTTING = 0.1;

/** Moves the start of a shot out of a word, to the nearest place where a word begins. */
export function snapIn(words: readonly SpokenWord[], second: number): number {
  const index = words.findIndex((word) => word.end > second + TINY);
  const word = words[index];
  if (!word) return second;
  const before = startOf(words, index);
  if (second <= before + TINY) return second;
  if (second <= word.start) return before;
  const after = index + 1 < words.length ? startOf(words, index + 1) : word.end;
  return second - before <= after - second ? before : after;
}

/** Moves the end of a shot out of a word, to the nearest place where a word is over. */
export function snapOut(words: readonly SpokenWord[], second: number): number {
  const index = words.findLastIndex((word) => word.start < second - TINY);
  const word = words[index];
  if (!word) return second;
  const after = endOf(words, index);
  if (second >= after - TINY) return second;
  if (second >= word.end) return after;
  const before = index > 0 ? endOf(words, index - 1) : word.start;
  return after - second <= second - before ? after : before;
}

/** Where to start before a word. Close neighbours share the pause between them. */
function startOf(words: readonly SpokenWord[], index: number): number {
  const { start } = words[index]!;
  const pause = Math.max(0, start - (words[index - 1]?.end ?? 0));
  return start - Math.min(BEFORE, pause / 2);
}

function endOf(words: readonly SpokenWord[], index: number): number {
  const { end } = words[index]!;
  const pause = Math.max(0, (words[index + 1]?.start ?? Number.POSITIVE_INFINITY) - end);
  return end + Math.min(AFTER, pause / 2);
}

/** The word a cut goes through. */
export const wordAt = (words: readonly SpokenWord[], second: number): SpokenWord | undefined =>
  words.find((word) => word.start + 0.04 < second && word.end - 0.04 > second);

/**
 * Splits a range where nobody says anything for longer than `longest` seconds.
 * That much of every pause is kept.
 */
export function tighten(source: Source, [from, to]: Span, longest: number): Span[] {
  const kept: Array<[number, number]> = [];
  const breath = longest / 2;
  for (const [start, end] of spokenSpans(source)) {
    if (end <= from || start >= to) continue;
    const [a, b] = [Math.max(from, start - breath), Math.min(to, end + breath)];
    const last = kept.at(-1);
    if (last && a - last[1] < WORTH_CUTTING) last[1] = Math.max(last[1], b);
    else kept.push([a, b]);
  }
  const [first, last] = [kept[0], kept.at(-1)];
  if (!first || !last) return [[from, to]];
  if (first[0] - from < WORTH_CUTTING) first[0] = from;
  if (to - last[1] < WORTH_CUTTING) last[1] = to;
  return kept;
}

/** Seconds around a written line in which speech that was heard belongs to it. */
const NEAR = 1.5;
/** How sure a program has to be of what it heard. */
const LIKELY = 0.5;

/**
 * When somebody speaks or may be speaking. What was heard as speech but could not
 * be written down counts as well: it must not disappear as if it was a pause.
 */
function spokenSpans({ listening }: Source): Span[] {
  if (!listening) return [];
  const spans: Span[] = listening.lines.flatMap((line) => line.words.map((word): Span => [word.start, word.end]));
  if (spans.length === 0) return [];
  spans.push(...unwrittenSpeech(listening));
  for (const { name, start, end, certainty } of listening.events) {
    if (certainty >= LIKELY && /laugh|giggle|chuckle/i.test(name)) spans.push([start, end]);
  }
  return spans.toSorted((a, b) => a[0] - b[0]);
}

/** Seconds in which somebody seems to speak although the transcript has nothing there. */
export function unwrittenSpeech({ lines, events }: Listening): Span[] {
  const spans: Span[] = [];
  for (const { name, start, end, certainty } of events) {
    if (certainty < LIKELY || !/speech|conversation|monologue|singing/i.test(name)) continue;
    for (let at = start; at < end; at += 1) {
      const until = Math.min(end, at + 1);
      if (lines.every((line) => line.end < at - NEAR || line.start > until + NEAR)) spans.push([at, until]);
    }
  }
  return spans;
}

/** What is said in a range, as text. */
export function saidIn(source: Source, [from, to]: Span): string {
  return wordsOf(source)
    .filter((word) => (word.start + word.end) / 2 >= from && (word.start + word.end) / 2 < to)
    .map((word) => word.text)
    .join(' ');
}
