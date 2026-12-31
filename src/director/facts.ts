import type { PictureMeasures, SoundEvent, SoundMeasures } from '../core/analysis.ts';
import { HOST } from '../core/host.ts';
import { SURE, type Source } from './source.ts';
import { unwrittenSpeech } from './speech-cuts.ts';

/** Measured facts about a part of a source, in the short words that go to the model. */

/** Width of an upright film next to its height. */
const UPRIGHT = 9 / 16;

/** How much of a wide picture is left when it fills an upright film. */
export function uprightShare({ width, height }: { width: number; height: number }): string[] {
  const share = (UPRIGHT * height) / width;
  return share >= 0.95 ? [] : [`an upright 9:16 crop shows ${Math.round(share * 100)}% of the width`];
}

export interface PictureFacts {
  /** Brightness from 0 to 255 of the middle, the darkest and the brightest parts. */
  light: number;
  dark: number;
  bright: number;
  /** Blue (u) and red (v) as the difference from grey. */
  u: number;
  v: number;
  /** 0 to 100. */
  sharpness: number;
  shake: number;
  action: number;
  /** Speed of the camera in percent of the picture per second. */
  panX: number;
  panY: number;
  zoom: number;
}

export function pictureFacts(picture: PictureMeasures, from: number, to: number): PictureFacts {
  const start = Math.min(picture.middle.length - 1, Math.max(0, Math.floor(from / picture.step)));
  const end = Math.max(start + 1, Math.min(picture.middle.length, Math.ceil(to / picture.step)));
  const average = (values: number[]) => {
    const part = values.slice(start, end);
    return part.reduce((sum, value) => sum + value, 0) / Math.max(1, part.length);
  };
  return {
    light: average(picture.middle),
    dark: average(picture.dark),
    bright: average(picture.bright),
    u: average(picture.u),
    v: average(picture.v),
    sharpness: average(picture.sharpness),
    shake: average(picture.shake),
    action: average(picture.action),
    panX: average(picture.panX),
    panY: average(picture.panY),
    zoom: average(picture.zoom),
  };
}

export function describePicture(facts: PictureFacts): string {
  const parts = [`light ${Math.round(facts.light)}${lightWord(facts)}`, `sharp ${Math.round(facts.sharpness)}`];
  parts.push(facts.shake < 0.15 ? 'steady' : facts.shake < 0.45 ? 'handheld' : facts.shake < 1 ? 'shaky' : 'very shaky');
  parts.push(...cameraWords(facts));
  if (facts.action >= 4) parts.push('much movement');
  const cast = castWords(facts);
  if (cast) parts.push(cast);
  return parts.join(', ');
}

function lightWord({ light, bright }: PictureFacts): string {
  // A stage, a fire or lamps at night: what matters is lit, only the rest is not.
  if (light < 50 && bright > 150) return ' (dark around bright parts)';
  if (light < 30) return ' (very dark)';
  if (light < 50) return ' (dark)';
  if (light > 190 || (bright >= 252 && light > 150)) return ' (blown out)';
  return '';
}

export function cameraWords({ panX, panY, zoom }: Pick<PictureFacts, 'panX' | 'panY' | 'zoom'>): string[] {
  const words: string[] = [];
  const speed = (value: number) => (Math.abs(value) > 30 ? ' fast' : Math.abs(value) < 8 ? ' slowly' : '');
  if (Math.abs(panX) >= 3) words.push(`pans ${panX > 0 ? 'right' : 'left'}${speed(panX)}`);
  if (Math.abs(panY) >= 3) words.push(`tilts ${panY > 0 ? 'up' : 'down'}${speed(panY)}`);
  if (Math.abs(zoom) >= 4) words.push(`zooms ${zoom > 0 ? 'in' : 'out'}${speed(zoom)}`);
  return words;
}

function castWords({ u, v }: PictureFacts): string | null {
  const casts: string[] = [];
  if (u > 6) casts.push('blue');
  if (u < -14) casts.push('yellow');
  if (v > 14) casts.push('red');
  if (v < -7) casts.push('green');
  return casts.length > 0 ? `${casts.join(' and ')} cast` : null;
}

/** Cuts that the source already has, strictly inside of a range. */
export const cutsIn = ({ analysis }: Source, from: number, to: number): number[] =>
  (analysis?.picture?.cuts ?? []).filter((cut) => cut > from + 0.05 && cut < to - 0.05);

/** Below the first, the name of a sound is wrong too often to be of use. Below the second, it is only a guess. */
const WORTH_SAYING = 0.4;
const LIKELY = 0.6;

/** What a sound is called, such as "Applause" or "maybe Horse". */
export const nameOfSound = ({ name, certainty }: SoundEvent): string => (certainty < LIKELY ? `maybe ${name}` : name);

/** What can be heard in a range, the most certain first. */
export function eventsIn({ listening }: Source, from: number, to: number): SoundEvent[] {
  const best = new Map<string, SoundEvent>();
  for (const event of listening?.events ?? []) {
    if (event.end <= from || event.start >= to || event.certainty < WORTH_SAYING) continue;
    const known = best.get(event.name);
    if (!known || known.certainty < event.certainty) best.set(event.name, event);
  }
  return [...best.values()].toSorted((a, b) => b.certainty - a.certainty);
}

/** Seconds that are described together. */
const STRETCH = 1;

/** What was measured from second to second. Stretches that would be described in the same words are joined. */
export function pictureTimeline(picture: PictureMeasures, from: number, to: number): string[] {
  const stretches: Array<{ from: number; to: number; words: string }> = [];
  for (let at = from; at < to - 0.05; at += STRETCH) {
    const until = Math.min(to, at + STRETCH);
    const facts = pictureFacts(picture, at, until);
    const words = [
      facts.shake < 0.15 ? 'steady' : facts.shake < 0.45 ? 'handheld' : facts.shake < 1 ? 'shaky' : 'very shaky',
      ...cameraWords(facts),
      ...(facts.sharpness < 28 ? ['soft or blurred'] : []),
      ...(lightWord(facts) ? [lightWord(facts).trim()] : []),
    ].join(', ');
    const last = stretches.at(-1);
    if (last?.words === words) last.to = until;
    else stretches.push({ from: at, to: until, words });
  }
  return stretches.map((stretch) => `${stretch.from.toFixed(1)}–${stretch.to.toFixed(1)} ${stretch.words}`);
}

/** Sounds with the seconds in which they can be heard. */
export function describeSounds({ listening }: Pick<Source, 'listening'>, from: number, to: number): string[] {
  return (listening?.events ?? [])
    .filter((event) => event.end > from && event.start < to && event.certainty >= WORTH_SAYING)
    .map((event) => `${nameOfSound(event)} ${event.start.toFixed(0)}–${event.end.toFixed(0)}`);
}

/** What is not known about the sound of a source. Without it, silence in the notes would be taken for silence in the footage. */
export function hearingNote({ media, listening }: Pick<Source, 'media' | 'listening'>): string[] {
  if (!media.hasAudio) return ['It has no sound.'];
  // Where that is so for all of them, it is said once.
  if (!HOST.hearsWords) return [];
  if (!listening) return ['Nobody could listen to it, so it is not known what can be heard and whether somebody speaks.'];
  const isSpoken = listening.events.some(({ name }) => /speech|conversation|narration|monologue/i.test(name));
  if (listening.lines.length === 0) return isSpoken ? ['Somebody speaks in it, but the words could not be understood.'] : [];
  const missing = joined(unwrittenSpeech(listening)).filter(([from, to]) => to - from >= WORTH_NAMING);
  if (missing.length === 0) return [];
  return [`Somebody also seems to speak at ${missing.map(([from, to]) => `${from.toFixed(0)}–${to.toFixed(0)}`).join(', ')}, but the words could not be understood.`];
}

/** Seconds of speech without a transcript that are worth a word. */
const WORTH_NAMING = 2;

function joined(spans: ReadonlyArray<readonly [number, number]>): Array<[number, number]> {
  const result: Array<[number, number]> = [];
  for (const [from, to] of spans.toSorted((a, b) => a[0] - b[0])) {
    const last = result.at(-1);
    if (last && from <= last[1] + 0.5) last[1] = Math.max(last[1], to);
    else result.push([from, to]);
  }
  return result;
}

/** Values that fit on one line. */
const MOST_VALUES = 60;

/** Loudness by the second, so the loud moments of a stretch can be found. */
export function describeLoudness({ level, step }: SoundMeasures, from: number, to: number): string {
  const length = Math.max(1, Math.ceil((to - from) / MOST_VALUES));
  const values: number[] = [];
  for (let at = from; at < to - 0.05; at += length) {
    const part = level.slice(Math.floor(at / step), Math.max(Math.floor(at / step) + 1, Math.floor(Math.min(to, at + length) / step)));
    const power = part.reduce((sum, value) => sum + 10 ** (value / 10), 0) / Math.max(1, part.length);
    values.push(Math.round(10 * Math.log10(power + 1e-9)));
  }
  return `loudness in dB from ${from.toFixed(1)} on, one value for every ${length === 1 ? 'second' : `${length} seconds`}: ${values.join(' ')}`;
}

/** Decibels above the usual loudness of the source that make a moment stick out. */
const STICKS_OUT = 6;
/** Recordings begin with the click of the button. */
const BUTTON = 0.7;

/** Seconds at which the sound swells or bursts, the loudest first. */
export function loudMoments({ level, step }: SoundMeasures, from: number, to: number, above = STICKS_OUT): number[] {
  const usual = level.toSorted((a, b) => a - b)[Math.floor(level.length / 2)] ?? 0;
  const found: Array<{ at: number; value: number }> = [];
  const [first, last] = [Math.ceil(Math.max(from, BUTTON) / step), Math.min(level.length, Math.floor(to / step))];
  for (let index = first; index < last; index += 1) found.push({ at: Math.round(index * step * 10) / 10, value: level[index]! });
  const chosen: number[] = [];
  for (const { at, value } of found.toSorted((a, b) => b.value - a.value)) {
    if (value < usual + above) break;
    if (chosen.every((other) => Math.abs(other - at) >= 1)) chosen.push(at);
  }
  return chosen;
}

/** Lines of the transcript with their numbers, as they are used in captions. */
export function describeLines({ listening }: Pick<Source, 'listening'>, from: number, to: number): string[] {
  return (listening?.lines ?? []).flatMap(({ start, end, words, certainty }, index) => {
    if (end <= from || start >= to) return [];
    const text = words.map((word) => word.text).join(' ');
    return `${index + 1}. ${start.toFixed(2)}–${end.toFixed(2)}${certainty < SURE ? ' (uncertain)' : ''} "${text}"`;
  });
}
