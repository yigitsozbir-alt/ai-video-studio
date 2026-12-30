import type { PictureMeasures, SoundEvent } from '../core/analysis.ts';
import type { Source } from './source.ts';

/** Measured facts about a part of a source, in the short words that go to the model. */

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

/** What can be heard in a range, the most certain first. */
export function eventsIn({ listening }: Source, from: number, to: number): SoundEvent[] {
  const best = new Map<string, SoundEvent>();
  for (const event of listening?.events ?? []) {
    if (event.end <= from || event.start >= to) continue;
    const known = best.get(event.name);
    if (!known || known.certainty < event.certainty) best.set(event.name, event);
  }
  return [...best.values()].toSorted((a, b) => b.certainty - a.certainty);
}
