import { z } from 'zod';
import { ASPECT_RATIOS } from '../core/document.ts';
import type { Claude, Content } from './claude.ts';
import type { Compiled } from './compile.ts';
import { eventsIn } from './facts.ts';
import { roomFor } from './frames.ts';
import { LIMITS } from './limits.ts';
import { Mix } from './mix.ts';
import { pictureOf } from './observe.ts';
import { REVIEW_PROMPT } from './prompts.ts';
import { captionTimes } from './report.ts';
import type { Source } from './source.ts';
import { saidIn } from './speech-cuts.ts';
import { drawStory, regularFrames, type DrawStills } from './storyboard.ts';

/**
 * A second pair of eyes. Whoever made a film knows what it means to say, so it is
 * shown to somebody who only knows the request and has never seen the footage.
 */

const reviewSchema = z.object({
  impression: z.string().describe('What the film is about and what it feels like, told as to a friend. Two or three sentences.'),
  problems: z
    .array(
      z.object({
        second: z.number().describe('Second of the film.'),
        problem: z.string().describe('What a viewer notices there, and why it disturbs. One or two sentences.'),
        weight: z.enum(['serious', 'minor']),
      }),
    )
    .describe('The most serious first, eight at most. Empty when nothing disturbs.'),
});
export type Review = z.infer<typeof reviewSchema>;

export interface ReviewOptions {
  claude: Claude;
  compiled: Compiled;
  drawStills: DrawStills;
  /** What was asked for, the latest wish last. */
  requests: string[];
  /** Length, format and so on, in words. */
  settings: string[];
}

/** Seconds between the pictures of a film that is short. */
const APART = 0.5;
/** Original sound that is quieter than this is not noticed. */
const NOTICED = -45;
/** How sure a program has to be of a sound before it is called by its name. */
const CERTAIN = 0.5;

export async function reviewFilm({ claude, compiled, drawStills, requests, settings }: ReviewOptions): Promise<Review> {
  const { document, shots } = compiled;
  const most = Math.min(LIMITS.review, roomFor(ASPECT_RATIOS[document.settings.aspect], 'story'));
  const frames = regularFrames(compiled, most, APART);
  const { sheets } = await drawStory(document, frames, drawStills, 'story');
  const length = shots.at(-1)!.end / document.settings.fps;
  const [last, ...earlier] = requests.toReversed();
  const text = [
    ...(earlier.length > 0
      ? ['The film was made before for this request:', ...earlier.toReversed().map(quoted), 'Then the person asked for this change. What the change does not touch was fine for them already:', quoted(last!)]
      : ['This was asked for:', quoted(last!)]),
    ...settings,
    '',
    `The film is ${length.toFixed(1)} s long. You see a picture for every ${(length / frames.length).toFixed(2)} s, with its second above it.`,
    `It cuts at ${cutsOf(compiled).map((frame) => (frame / document.settings.fps).toFixed(1)).join(', ') || 'no point'}.`,
    ...titlesIn(compiled),
    ...captionTimes(document),
    '',
    'What can be heard:',
    ...soundtrack(compiled),
  ].join('\n');
  const content: Content[] = [{ type: 'text', text }, ...sheets.map(({ data }) => pictureOf(data))];
  return claude.ask({ system: REVIEW_PROMPT, content, schema: reviewSchema, effort: 'medium' });
}

const quoted = (request: string) => `<request>\n${request}\n</request>`;

/** Frames at which another picture fills the screen, whether it is a shot or lies in front of one. */
export function cutsOf({ shots, overlays }: Compiled): number[] {
  const last = shots.at(-1)!.end;
  const inFront = overlays.flatMap(({ overlay, start, end }) => (overlay.box ? [] : [start, end]));
  return [...new Set([...shots.map(({ start }) => start), ...inFront])].filter((frame) => frame > 0 && frame < last).toSorted((a, b) => a - b);
}

/** The answer for the director, who thinks in shots. */
export function describeReview({ impression, problems }: Review, { shots, document }: Compiled): string {
  const { fps } = document.settings;
  const shotAt = (second: number) => (shots.find(({ end }) => second * fps < end) ?? shots.at(-1)!).shot.id;
  return [
    'Before it is handed over, somebody who does not know the footage has watched the film as a row of pictures and read what can be heard. They understood it like this:',
    impression,
    '',
    'What disturbed them:',
    ...problems.map(({ second, problem, weight }) => `- ${second.toFixed(1)} s (${shotAt(second)}), ${weight}: ${problem}`),
    '',
    'They cannot hear or see movement, and they can be wrong. Change what you agree with, leave what you decided for a good reason, then call finish again.',
  ].join('\n');
}

function titlesIn({ document }: Compiled): string[] {
  const { fps } = document.settings;
  const titles = document.tracks
    .flatMap((track) => track.clips)
    .flatMap((clip) => (clip.kind === 'text' && clip.text.trim() !== '' ? [clip] : []))
    .toSorted((a, b) => a.start - b.start);
  if (titles.length === 0) return [];
  return ['Titles:', ...titles.map(({ text, start, duration }) => `${(start / fps).toFixed(1)}–${((start + duration) / fps).toFixed(1)} "${text.replaceAll('\n', ' / ')}"`)];
}

/** Sounds besides words and music, by the names that are most likely right. */
function namesOf(source: Source, from: number, to: number): string {
  const events = eventsIn(source, from, to).filter(({ name, certainty }) => certainty >= CERTAIN && !/speech|conversation|narration|monologue|music/i.test(name));
  return events.slice(0, 2).map(({ name }) => name).join(' and ');
}

/** Sound in words, because it cannot be shown. */
export function soundtrack(compiled: Compiled): string[] {
  const { shots, sounds, document } = compiled;
  const { fps } = document.settings;
  const mix = new Mix(compiled);
  const time = (frame: number) => (frame / fps).toFixed(1);
  const isHeard = (id: string, from: number, until: number) => mix.layers(from, until).some((layer) => layer.id === id && layer.level > NOTICED);

  const lines: Array<{ from: number; text: string }> = [];
  const original: Array<{ from: number; until: number }> = [];
  for (const { shot, source, pieces, start, end } of shots) {
    if (!source || !isHeard(shot.id, start, end)) continue;
    const said = pieces.map(({ from, to }) => saidIn(source, [from, to])).filter(Boolean).join(' ');
    if (said) lines.push({ from: start, text: `${time(start)}–${time(end)} is said: "${said}"` });
    const names = namesOf(source, pieces[0]!.from, pieces.at(-1)!.to);
    if (names) lines.push({ from: start, text: `${time(start)}–${time(end)} in the original sound: ${names}` });
    const before = original.at(-1);
    if (before?.until === start) before.until = end;
    else original.push({ from: start, until: end });
  }
  for (const { sound, source, isMusic, from, start, end } of sounds) {
    if (!isHeard(sound.id, start, end)) continue;
    const speed = sound.speed ?? 1;
    const until = from + ((end - start) / fps) * speed;
    const said = saidIn(source, [from, until]);
    if (source.hit !== undefined) lines.push({ from: start, text: `${time(start + Math.max(0, (source.hit - from) / speed) * fps)} sound effect: ${source.label}` });
    else if (isMusic) lines.push({ from: start, text: `${time(start)}–${time(end)} music: "${source.name}"` });
    else if (said) lines.push({ from: start, text: `${time(start)}–${time(end)} a voice says: "${said}"` });
    else lines.push({ from: start, text: `${time(start)}–${time(end)} ${namesOf(source, from, until) || 'a sound'} from other footage` });
  }
  if (original.length > 0) {
    lines.push({ from: -1, text: `The original sound of the pictures can be heard at ${original.map(({ from, until }) => `${time(from)}–${time(until)}`).join(', ')}` });
  }
  return lines.length > 0 ? lines.toSorted((a, b) => a.from - b.from).map(({ text }) => text) : ['nothing'];
}
