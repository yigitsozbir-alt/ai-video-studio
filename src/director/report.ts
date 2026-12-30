import { captionCues } from '../core/captions.ts';
import { ASPECT_RATIOS, isVisualClip, type Clip, type TextClip } from '../core/document.ts';
import { soundPieces } from '../core/sound.ts';
import { handlesOf } from '../core/source-time.ts';
import { transitionWindow } from '../core/transition.ts';
import { nameOfBeat } from './beats.ts';
import { mediaOf, type Compiled, type PlacedShot } from './compile.ts';
import { cutsIn, describePicture, pictureFacts } from './facts.ts';
import type { Plan } from './plan.ts';
import type { SourceMap } from './source.ts';
import { saidIn } from './speech-cuts.ts';

/** Tells the director how the plan turned out: where every shot lies, and what does not look intended. */

export interface ReportContext {
  sources: SourceMap;
  /** Length somebody asked for, in seconds. */
  wanted?: number | null;
}

/** Fewer different pictures per second than this look like a slide show. */
const SMOOTH = 20;
/** Letters per second that most people can still read. */
const READABLE = 25;
/** Words of a shot that are repeated in the report. */
const QUOTED = 14;

export function filmReport(plan: Plan, compiled: Compiled, context: ReportContext): string {
  const { shots, notes, document } = compiled;
  const { fps } = document.settings;
  const total = shots.at(-1)!.end / fps;
  const wanted = context.wanted ? `, asked for: ${round(context.wanted)} s` : '';
  const lines = [
    `The film is ${round(total)} s long${wanted}. ${shots.length} shots, ${round(total / shots.length)} s on average.`,
    '',
    'Shots, as film seconds | source seconds | what was measured there:',
    ...shots.map((shot) => shotLine(shot, compiled)),
  ];
  const warnings = [...notes, ...findWarnings(plan, compiled, context.sources)];
  if (warnings.length > 0) lines.push('', 'Worth a look:', ...warnings.map((text) => `- ${text}`));
  return lines.join('\n');
}

function shotLine(placed: PlacedShot, { sounds, document }: Compiled): string {
  const { shot, source, speed, pieces, start, end, beat, notes } = placed;
  const { fps } = document.settings;
  const [first, last] = [pieces[0]!, pieces.at(-1)!];
  const parts = [`${shot.id}: ${round(start / fps)}–${round(end / fps)}`];
  if (!source) parts.push('empty screen');
  else if (source.kind === 'image') parts.push(source.label);
  else parts.push(`${source.label} ${first.from.toFixed(2)}–${last.to.toFixed(2)}${speed === 1 ? '' : ` at speed ${speed}`}`);

  const facts: string[] = [];
  if (source?.analysis?.picture) facts.push(describePicture(pictureFacts(source.analysis.picture, first.from, last.to)));
  if (source?.kind === 'video') {
    const cuts = pieces.flatMap((piece) => cutsIn(source, piece.from, piece.to));
    if (cuts.length > 0) facts.push(`the source itself cuts at ${cuts.map((cut) => cut.toFixed(2)).join(', ')}`);
  }
  const grid = sounds.findLast(({ grid: beats, start: from }) => beats && from <= start)?.grid;
  if (grid && beat !== null) facts.push(`starts on ${beat % 1 === 0 ? nameOfBeat(grid, beat) : `beat ${beat % 1} after ${nameOfBeat(grid, Math.floor(beat))}`}`);
  if (facts.length > 0) parts.push(facts.join('; '));

  const isAudible = document.tracks.some((track) =>
    track.clips.some((clip) => clip.kind === 'video' && clip.start === start && clip.assetId === source?.assetId && !clip.muted),
  );
  const said = isAudible && source ? pieces.map((piece) => saidIn(source, [piece.from, piece.to])).filter(Boolean).join(' ') : '';
  return [parts.join(' | '), ...(said ? [`    says: "${shorten(said)}"`] : []), ...notes.map((note) => `    ${note}`)].join('\n');
}

/* ------------------------------------------------------------------ */
/* What does not look intended                                         */
/* ------------------------------------------------------------------ */

function findWarnings(plan: Plan, compiled: Compiled, sources: SourceMap): string[] {
  return [
    ...transitionWarnings(compiled, sources),
    ...shotWarnings(compiled),
    ...repeatWarnings(compiled),
    ...titleWarnings(compiled),
    ...soundWarnings(plan, compiled, sources),
    ...captionWarnings(compiled),
  ];
}

function transitionWarnings({ document, items }: Compiled, sources: SourceMap): string[] {
  const { fps } = document.settings;
  const media = mediaOf(sources);
  const main = document.tracks.findLast((track) => track.kind === 'video')!.clips;
  return main.flatMap((clip, index) => {
    if (!isVisualClip(clip) || !clip.transition || index === 0) return [];
    const window = transitionWindow(main[index - 1], clip, (one: Clip) => handlesOf(one, media, fps));
    const id = items[clip.id]!;
    const cause = 'both sides of the cut need unused footage that the transition can show';
    if (!window) return [`${id}: the ${clip.transition.kind} is not possible here and became a plain cut, because ${cause}`];
    const length = window.before + window.after;
    if (length >= clip.transition.duration * 0.7) return [];
    return [`${id}: the ${clip.transition.kind} only lasts ${(length / fps).toFixed(2)} s, because ${cause}`];
  });
}

function shotWarnings({ shots, document }: Compiled): string[] {
  const { fps } = document.settings;
  return shots.flatMap(({ shot, source, speed, start, end }) => {
    const warnings: string[] = [];
    const length = (end - start) / fps;
    if (length < 0.3) warnings.push(`${shot.id}: is only ${length.toFixed(2)} s long, which is a flash and not a shot`);
    const pictures = (source?.media.fps ?? 0) * speed;
    if (source?.kind === 'video' && speed < 1 && pictures > 0 && pictures < SMOOTH) {
      warnings.push(
        `${shot.id}: ${source.label} was recorded with ${round(source.media.fps)} pictures per second, so speed ${speed} leaves ${round(pictures)} and stutters`,
      );
    }
    return warnings;
  });
}

function repeatWarnings({ shots }: Compiled): string[] {
  const used: Array<{ id: string; label: string; from: number; to: number }> = [];
  const warnings: string[] = [];
  for (const { shot, source, pieces } of shots) {
    if (source?.kind !== 'video') continue;
    const [from, to] = [pieces[0]!.from, pieces.at(-1)!.to];
    for (const other of used) {
      const shared = Math.min(to, other.to) - Math.max(from, other.from);
      if (other.label === source.label && shared > 0.3) {
        warnings.push(`${shot.id} repeats ${round(shared)} s of ${source.label} that ${other.id} shows already`);
      }
    }
    used.push({ id: shot.id, label: source.label, from, to });
  }
  return warnings;
}

function titleWarnings({ document, items }: Compiled): string[] {
  const { fps } = document.settings;
  const titles = document.tracks.flatMap((track) => track.clips).filter((clip): clip is TextClip => clip.kind === 'text' && clip.text.trim() !== '');
  const cues = captionCues(document);
  const warnings: string[] = [];
  for (const [index, title] of titles.entries()) {
    const id = items[title.id]!;
    const words = title.text.trim().split(/\s+/).length;
    const needed = Math.max(0.8, 0.4 + words * 0.28);
    if (title.duration / fps < needed) warnings.push(`${id}: ${round(title.duration / fps)} s are too short to read ${words} words`);
    const box = titleBox(title, document.settings.aspect);
    for (const other of titles.slice(index + 1)) {
      if (!isTogether(title, other)) continue;
      const second = titleBox(other, document.settings.aspect);
      const touches = box.left < second.right && box.right > second.left && box.top < second.bottom && box.bottom > second.top;
      if (touches) warnings.push(`${id} and ${items[other.id]!} are on screen together and probably overlap`);
    }
    const style = document.captions?.style;
    if (style && cues.some((cue) => cue.from < title.start + title.duration && cue.to > title.start)) {
      if (box.bottom > style.y - style.size && box.top < style.y + style.size) warnings.push(`${id} probably overlaps the captions`);
    }
  }
  return warnings;
}

const isTogether = (a: Clip, b: Clip) => a.start < b.start + b.duration && b.start < a.start + a.duration;

/** Roughly the space a title takes, as parts of the frame. The real letters are only measured when it is drawn. */
function titleBox({ text, style, layout }: TextClip, aspect: keyof typeof ASPECT_RATIOS) {
  const { width, height } = ASPECT_RATIOS[aspect];
  const size = style.size * Math.min(width, height);
  const letter = size * (style.font === 'oswald' || style.font === 'bebas' ? 0.42 : 0.56) + style.spacing * size;
  const lines = text.split('\n').map((line) => (line.length * letter) / width);
  const wide = Math.min(0.9, Math.max(...lines));
  const count = lines.reduce((sum, line) => sum + Math.max(1, Math.ceil(line / 0.9)), 0);
  const tall = (count * size * style.lineHeight) / height;
  const [x, y] = [0.5 + layout.x, 0.5 + layout.y];
  const left = style.align === 'left' ? x : style.align === 'right' ? x - wide : x - wide / 2;
  return { left, right: left + wide, top: y - tall / 2, bottom: y + tall / 2 };
}

function soundWarnings(plan: Plan, { document, sounds, shots }: Compiled, sources: SourceMap): string[] {
  const { fps } = document.settings;
  const total = shots.at(-1)!.end;
  const warnings: string[] = [];
  const music = sounds.filter(({ isMusic }) => isMusic);
  const lastMusic = Math.max(0, ...music.map(({ end }) => end));
  if (music.length > 0 && total - lastMusic > fps) {
    warnings.push(`the music is over at ${round(lastMusic / fps)}, ${round((total - lastMusic) / fps)} s before the film`);
  }
  for (const { sound, source, grid } of music) {
    if (!grid && plan.shots.length > 1) {
      warnings.push(`${sound.id}: ${source.label} has no steady beat that was found, so nothing can be cut to its beats`);
    }
  }
  const heard = soundPieces(document, mediaOf(sources));
  let silentFrom = 0;
  for (const { from, until } of [...heard, { from: total, until: total }]) {
    if (from - silentFrom > fps * 0.6) warnings.push(`nothing can be heard from ${round(silentFrom / fps)} to ${round(from / fps)}`);
    silentFrom = Math.max(silentFrom, until);
  }
  return warnings;
}

function captionWarnings({ document }: Compiled): string[] {
  const { fps } = document.settings;
  const fast = captionCues(document).filter(({ words, from, to }) => {
    const letters = words.reduce((sum, word) => sum + word.text.length + 1, -1);
    return letters / ((to - from) / fps) > READABLE;
  });
  if (fast.length === 0) return [];
  const places = fast.slice(0, 5).map(({ from }) => round(from / fps));
  return [`captions: ${fast.length} of them change too fast to read, for example at ${places.join(', ')}`];
}

/** Beginning and end of what is said. Whether a sentence is complete can be seen there. */
function shorten(text: string): string {
  const words = text.split(' ');
  if (words.length <= QUOTED * 2 + 2) return text;
  return `${words.slice(0, QUOTED).join(' ')} … ${words.slice(-QUOTED).join(' ')}`;
}

const round = (value: number) => String(Math.round(value * 10) / 10);
