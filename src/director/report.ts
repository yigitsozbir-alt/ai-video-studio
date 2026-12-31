import { captionCues } from '../core/captions.ts';
import { ASPECT_RATIOS, isVisualClip, type Clip, type FontId, type ImageClip, type TextClip, type TextStyle, type VideoClip } from '../core/document.ts';
import { fittedSize } from '../core/framing.ts';
import { handlesOf } from '../core/source-time.ts';
import { transitionWindow } from '../core/transition.ts';
import { beatAt, nameOfBeat, timeOfBeat, type BeatGrid } from './beats.ts';
import { mediaOf, type Compiled, type Piece, type PlacedShot } from './compile.ts';
import { cutsIn, describePicture, pictureFacts } from './facts.ts';
import { Mix } from './mix.ts';
import type { Plan } from './plan.ts';
import { wordsOf, type Source } from './source.ts';
import { saidIn } from './speech-cuts.ts';

/** Tells the director how the plan turned out: where every shot lies, and what does not look intended. */

export interface ReportOptions {
  /** Length somebody asked for, in seconds. */
  wanted?: number | null;
  /** Remarks that were made before. They are only named again. */
  known?: ReadonlySet<string>;
}

/** Fewer different pictures per second than this look like a slide show. */
const SMOOTH = 20;
/** Letters per second that most people can still read. */
const READABLE = 25;
/** Words of a shot that are repeated in the report. */
const QUOTED = 14;
/** Pictures that are enlarged more than this look soft. */
const SOFT = 2.5;
/** Closer than this is a crop that somebody chose. Below it, small footage is only as soft as it has to be. */
const CLOSER = 1.1;
/** Seconds beside a beat that look like a miss. */
const MISSED = 0.12;
/** Captions that are written down one by one. */
const MOST_CAPTIONS = 60;
/** Letters of a remark that is only repeated. */
const REPEATED = 110;
/** Decibels that a voice needs above everything else to be understood without effort. */
const CLEAR = 6;
/** A change of loudness at a cut, in decibels, that is heard as a mistake. The seconds on both sides are compared. */
const JUMP = 12;
const JUMP_SECONDS = 0.6;

export function filmReport(plan: Plan, compiled: Compiled, { wanted, known }: ReportOptions = {}): { text: string; remarks: string[] } {
  const { shots, notes, document } = compiled;
  const { fps, aspect } = document.settings;
  const { width, height } = ASPECT_RATIOS[aspect];
  const mix = new Mix(compiled);
  const total = shots.at(-1)!.end / fps;
  const others = otherLines(compiled);
  const lines = [
    `The film is ${round(total)} s long${wanted ? `, asked for: ${round(wanted)} s` : ''}. ${shots.length} shots, ${round(total / shots.length)} s on average. It is drawn in ${width}×${height}.`,
    '',
    'Shots, as film seconds | source seconds | what was measured there. "heard" is how loud everything is in the mix:',
    ...shots.map((shot) => shotLine(shot, compiled, mix)),
    ...(others.length > 0 ? ['', 'Everything else, as film seconds:', ...others] : []),
  ];
  const remarks = [...notes, ...remarksOn(plan, compiled, mix)];
  const fresh = remarks.filter((text) => !known?.has(text));
  const old = remarks.filter((text) => known?.has(text));
  if (fresh.length > 0) lines.push('', 'Worth a look:', ...fresh.map((text) => `- ${text}`));
  if (old.length > 0) lines.push('', `Said before and still so: ${old.map(brief).join('; ')}`);
  return { text: lines.join('\n'), remarks };
}

/** The first sentence of a remark, which says what it is about. */
function brief(text: string): string {
  const first = text.split('. ')[0]!;
  return first.length <= REPEATED ? first : `${first.slice(0, first.lastIndexOf(' ', REPEATED))} …`;
}

function shotLine(placed: PlacedShot, { sounds, document }: Compiled, mix: Mix): string {
  const { shot, source, speed, pieces, start, end, beat, notes } = placed;
  const { fps } = document.settings;
  const [first, last] = [pieces[0]!, pieces.at(-1)!];
  const parts = [`${shot.id}: ${exact(start / fps)}–${exact(end / fps)}`];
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
  if (grid) facts.push(...beatWords(grid, beat, start / fps));
  if (facts.length > 0) parts.push(facts.join('; '));

  const layers = mix.layers(start, end);
  const heard = layers.map(({ id, level }) => `${id === shot.id ? 'its own sound' : id} ${Math.round(level)} dB`);
  const said = source && layers.some(({ id }) => id === shot.id) ? pieces.map((piece) => saidIn(source, [piece.from, piece.to])).filter(Boolean).join(' ') : '';
  return [
    parts.join(' | '),
    ...(heard.length > 0 ? [`    heard: ${heard.join(', ')}`] : []),
    ...(said ? [`    says: "${shorten(said)}"`] : []),
    ...notes.map((note) => `    ${note}`),
  ].join('\n');
}

function beatWords(grid: BeatGrid, beat: number | null, second: number): string[] {
  if (beat !== null) {
    const whole = Math.floor(beat);
    const rest = beat - whole;
    return [`starts ${rest === 0 ? 'on' : rest === 0.5 ? 'half a beat after' : `${exact(rest)} beats after`} ${nameOfBeat(grid, whole)}`];
  }
  const nearest = Math.round(beatAt(grid, second));
  const late = second - timeOfBeat(grid, nearest);
  return Math.abs(late) > MISSED ? [] : [`starts ${Math.abs(late).toFixed(2)} s ${late > 0 ? 'after' : 'before'} ${nameOfBeat(grid, nearest)}`];
}

/** When everything comes and goes that is not a shot. */
function otherLines({ document, items, shots, overlays, sounds }: Compiled): string[] {
  const { fps } = document.settings;
  const when = (from: number, until: number) => `${exact(from / fps)}–${exact(until / fps)}`;
  const titles = document.tracks.flatMap((track) => track.clips).flatMap((clip) => (clip.kind === 'text' && clip.text.trim() !== '' ? [clip] : []));
  const lines = [
    ...overlays.map(({ overlay, source, from, to, start, end }) => {
      const below = shots.filter((shot) => shot.start < end && shot.end > start).map(({ shot }) => shot.id);
      const range = source.kind === 'image' ? '' : ` ${from.toFixed(2)}–${to.toFixed(2)}`;
      return { at: start, text: `${overlay.id}: ${when(start, end)} | ${source.label}${range} | in front of ${below.join(', ')}` };
    }),
    ...titles.map(({ id, text, start, duration }) => ({ at: start, text: `${items[id]!}: ${when(start, start + duration)} | "${text.replaceAll('\n', ' / ')}"` })),
    ...sounds.map(({ sound, source, from, start, end }) => {
      const hit = source.hit === undefined || source.hit <= from ? '' : `, hits at ${exact(start / fps + (source.hit - from) / (sound.speed ?? 1))}`;
      return { at: start, text: `${sound.id}: ${when(start, end)} | ${source.label}${from > 0 ? ` from ${from.toFixed(2)} on` : ''}${hit}` };
    }),
  ];
  return [...lines.toSorted((a, b) => a.at - b.at).map(({ text }) => text), ...captionTimes(document)];
}

/** When every caption comes, or only how many there are when there are too many. */
export function captionTimes(document: Compiled['document']): string[] {
  const { settings, captions } = document;
  if (!captions || captions.hidden) return [];
  const cues = captionCues(document);
  const [first, last] = [cues[0], cues.at(-1)];
  if (!first || !last) return ['captions: none, because no words of the transcript can be heard'];
  const time = (frame: number) => exact(frame / settings.fps);
  if (captions.style.wordsAtOnce !== null || cues.length > MOST_CAPTIONS) return [`captions: ${cues.length} of them from ${time(first.from)} to ${time(last.to)}`];
  return [`captions: ${cues.map(({ from, words }) => `${time(from)} "${words.map(({ text }) => text).join(' ')}"`).join(' | ')}`];
}

/* ------------------------------------------------------------------ */
/* What does not look intended                                         */
/* ------------------------------------------------------------------ */

function remarksOn(plan: Plan, compiled: Compiled, mix: Mix): string[] {
  return [
    ...transitionRemarks(compiled),
    ...shotRemarks(compiled),
    ...fadeRemarks(compiled),
    ...repeatRemarks(compiled),
    ...backgroundRemarks(compiled),
    ...sharpnessRemarks(compiled),
    ...titleRemarks(compiled),
    ...musicRemarks(plan, compiled),
    ...voiceRemarks(compiled, mix),
    ...loudnessRemarks(compiled, mix),
    ...captionRemarks(compiled),
  ];
}

const mainTrack = ({ document }: Compiled) => document.tracks.findLast((track) => track.kind === 'video')!;

function transitionRemarks(compiled: Compiled): string[] {
  const { document, items, sources } = compiled;
  const { fps } = document.settings;
  const media = mediaOf(sources);
  const main = mainTrack(compiled).clips;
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

function shotRemarks({ shots, document }: Compiled): string[] {
  const { fps } = document.settings;
  return shots.flatMap(({ shot, source, speed, start, end }) => {
    const remarks: string[] = [];
    const length = (end - start) / fps;
    if (length < 0.3) remarks.push(`${shot.id}: is only ${length.toFixed(2)} s long, which is a flash and not a shot`);
    const pictures = (source?.media.fps ?? 0) * speed;
    if (source?.kind === 'video' && speed < 1 && pictures > 0 && pictures < SMOOTH) {
      remarks.push(
        `${shot.id}: ${source.label} was recorded with ${round(source.media.fps)} pictures per second, so speed ${speed} leaves ${round(pictures)} and stutters`,
      );
    }
    return remarks;
  });
}

/** Fades between two pictures. Many think of the sound when they write them. */
function fadeRemarks({ shots }: Compiled): string[] {
  return shots.slice(1).flatMap(({ shot, source }, index) => {
    const before = shots[index]!;
    const [isRising, isFalling] = [(shot.fadeIn ?? 0) > 0, (before.shot.fadeOut ?? 0) > 0];
    if (!source || !before.source || isRising === isFalling) return [];
    return isRising
      ? [`${shot.id}: fadeIn lets the picture come out of the dark, not only the sound. soundLead lets the sound alone swell up`]
      : [`${before.shot.id}: fadeOut makes the picture go dark, not only the sound. soundTail lets the sound alone die away`];
  });
}

function repeatRemarks({ shots }: Compiled): string[] {
  const used: Array<{ id: string; label: string; from: number; to: number }> = [];
  const remarks: string[] = [];
  for (const { shot, source, pieces } of shots) {
    if (source?.kind !== 'video') continue;
    const [from, to] = [pieces[0]!.from, pieces.at(-1)!.to];
    for (const other of used) {
      const shared = Math.min(to, other.to) - Math.max(from, other.from);
      if (other.label === source.label && shared > 0.3) {
        remarks.push(`${shot.id} repeats ${round(shared)} s of ${source.label} that ${other.id} shows already`);
      }
    }
    used.push({ id: shot.id, label: source.label, from, to });
  }
  return remarks;
}

/* ------------------------------------------------------------------ */
/* Pictures                                                            */
/* ------------------------------------------------------------------ */

type PictureClip = VideoClip | ImageClip;
const isPicture = (clip: Clip): clip is PictureClip => clip.kind === 'video' || clip.kind === 'image';

/** Points of the frame, in rows and columns, at which it is checked whether something covers the background. */
const POINTS = 20;

/**
 * Shots that only fill a part of the frame leave the rest to the pictures in
 * front of them. Where those come late, fade or leave early, the background
 * flashes up. A background that is seen all the time is taken for intended.
 */
function backgroundRemarks(compiled: Compiled): string[] {
  const { document, items } = compiled;
  const { fps } = document.settings;
  const main = mainTrack(compiled);
  const above = document.tracks
    .filter((track) => track.kind === 'video' && track !== main)
    .flatMap((track) => track.clips)
    .filter(isPicture);
  const solid = (clip: PictureClip) => ({ from: clip.start + clip.fadeIn, until: clip.start + clip.duration - clip.fadeOut });

  return main.clips.flatMap((shot): string[] => {
    if (!isPicture(shot) || !shot.pane) return [];
    const [start, end] = [shot.start, shot.start + shot.duration];
    const near = above.filter((clip) => clip.layout.opacity === 1 && clip.start < end && clip.start + clip.duration > start);
    if (near.length === 0) return [];
    const borders = [...new Set([start, end, ...near.flatMap((clip) => Object.values(solid(clip)))])].filter((at) => at >= start && at <= end).toSorted((a, b) => a - b);
    const stretches = borders.slice(0, -1).map((from, index) => {
      const until = borders[index + 1]!;
      const covering = near.filter((clip) => solid(clip).from <= from && solid(clip).until >= until);
      return { from, until, open: openPart([shot, ...covering]) };
    });
    const usual = Math.min(...stretches.map(({ open }) => open));
    return stretches.flatMap(({ from, until, open }) => {
      if (open < usual + 0.04) return [];
      const [name, when] = [items[shot.id]!, `${(from / fps).toFixed(2)} to ${(until / fps).toFixed(2)}`];
      const cause = near.flatMap((clip) => {
        const { from: full, until: over } = solid(clip);
        if (full <= from && over >= until) return [];
        if (full >= until) return clip.start < until ? [`${items[clip.id]!} is still fading in`] : [`${items[clip.id]!} comes later`];
        return clip.start + clip.duration > from ? [`${items[clip.id]!} is fading out`] : [`${items[clip.id]!} is over`];
      });
      return [`${name}: the background can be seen from ${when}, because ${[...new Set(cause)].join(' and ') || 'nothing covers that part of the frame'}`];
    });
  });
}

/** Part of the frame that none of the pictures covers. */
function openPart(clips: readonly PictureClip[]): number {
  let open = 0;
  for (let row = 0; row < POINTS; row += 1) {
    for (let column = 0; column < POINTS; column += 1) {
      const [x, y] = [(column + 0.5) / POINTS, (row + 0.5) / POINTS];
      const isCovered = clips.some(({ pane }) => !pane || (x >= pane.x && x <= pane.x + pane.width && y >= pane.y && y <= pane.y + pane.height));
      if (!isCovered) open += 1;
    }
  }
  return open / POINTS ** 2;
}

/** Crops that enlarge a picture too much. One line for all of them. */
function sharpnessRemarks({ document, items, sources }: Compiled): string[] {
  const canvas = ASPECT_RATIOS[document.settings.aspect];
  const media = mediaOf(sources);
  const enlarged = new Map<string, number>();
  for (const clip of document.tracks.flatMap((track) => track.clips)) {
    if (!isPicture(clip)) continue;
    const source = media[clip.assetId];
    if (!source || source.width === 0) continue;
    const area = { width: canvas.width * (clip.pane?.width ?? 1), height: canvas.height * (clip.pane?.height ?? 1) };
    const closer = clip.layout.scale * Math.max(1, ...(clip.motion?.keys ?? []).map(({ scale }) => scale));
    const times = (fittedSize(source, area, clip.layout.fit).width * closer) / source.width;
    if (times > SOFT && closer > CLOSER) enlarged.set(items[clip.id]!, Math.max(enlarged.get(items[clip.id]!) ?? 0, times));
  }
  if (enlarged.size === 0) return [];
  const worst = [...enlarged].toSorted((a, b) => b[1] - a[1]).slice(0, 6);
  return [`soft because of the zoom, which enlarges the recorded picture this many times: ${worst.map(([id, times]) => `${id} ${round(times)}`).join(', ')}`];
}

/* ------------------------------------------------------------------ */
/* Text                                                                */
/* ------------------------------------------------------------------ */

function titleRemarks({ document, items, shots }: Compiled): string[] {
  const { fps, aspect } = document.settings;
  const total = shots.at(-1)!.end;
  const titles = document.tracks.flatMap((track) => track.clips).filter((clip): clip is TextClip => clip.kind === 'text' && clip.text.trim() !== '');
  const cues = captionCues(document);
  const remarks: string[] = [];
  for (const [index, title] of titles.entries()) {
    const id = items[title.id]!;
    const end = title.start + title.duration;
    const words = title.text.split(/\s+/).filter((word) => /[\p{L}\p{N}]/u.test(word)).length;
    const needed = Math.max(0.8, 0.4 + words * 0.28);
    if (title.duration / fps < needed) remarks.push(`${id}: ${round(title.duration / fps)} s are too short to read ${words} ${words === 1 ? 'word' : 'words'}`);
    if (total - end > 1 && total - end < fps / 2) {
      remarks.push(`${id}: goes ${((total - end) / fps).toFixed(2)} s before the film ends, which looks like a mistake; until the last shot keeps it to the end`);
    }
    const box = titleBox(title, aspect);
    for (const other of titles.slice(index + 1)) {
      const shared = Math.min(end, other.start + other.duration) - Math.max(title.start, other.start);
      if (shared < fps * 0.3) continue;
      const second = titleBox(other, aspect);
      const touches = box.left < second.right && box.right > second.left && box.top < second.bottom && box.bottom > second.top;
      if (touches) remarks.push(`${id} and ${items[other.id]!} are on screen together and probably overlap`);
    }
    const style = document.captions?.hidden === false ? document.captions.style : null;
    if (style && cues.some((cue) => Math.min(cue.to, end) - Math.max(cue.from, title.start) > fps * 0.2)) {
      if (box.bottom > style.y - style.size && box.top < style.y + style.size) remarks.push(`${id} probably overlaps the captions`);
    }
  }
  return remarks;
}

/** Width of the letters of a font next to an ordinary one. */
const WIDTHS: Record<FontId, number> = { plex: 1, montserrat: 1.12, oswald: 0.78, bebas: 0.64, playfair: 0.96, caveat: 0.76, mono: 1 };

/** Roughly the width of a line, as a multiple of its size. */
function lengthOf(line: string, { font, uppercase, spacing }: TextStyle): number {
  const letters = [...(uppercase || font === 'bebas' ? line.toUpperCase() : line)];
  const widths = letters.map((letter): number => {
    if (font === 'mono') return 0.6;
    if (/[iıljtfrI.,:;!'’|()\s]/.test(letter)) return 0.3;
    if (/[mwMW@%—]/.test(letter)) return 0.87;
    return /[\p{Lu}\p{N}]/u.test(letter) ? 0.64 : 0.54;
  });
  return widths.reduce((sum, width) => sum + width * WIDTHS[font] + spacing, 0);
}

/** Roughly the space a title takes, as parts of the frame. The real letters are only measured when it is drawn. */
function titleBox({ text, style, layout }: TextClip, aspect: keyof typeof ASPECT_RATIOS) {
  const { width, height } = ASPECT_RATIOS[aspect];
  const size = style.size * Math.min(width, height);
  const lines = text.split('\n').map((line) => (lengthOf(line, style) * size) / width);
  const wide = Math.min(0.9, Math.max(...lines));
  const count = lines.reduce((sum, line) => sum + Math.max(1, Math.ceil(line / 0.9)), 0);
  // Letters do not fill their lines from top to bottom.
  const tall = ((count - 1) * style.lineHeight + 0.8) * (size / height);
  const [x, y] = [0.5 + layout.x, 0.5 + layout.y];
  const left = style.align === 'left' ? x : style.align === 'right' ? x - wide : x - wide / 2;
  return { left, right: left + wide, top: y - tall / 2, bottom: y + tall / 2 };
}

function captionRemarks({ document }: Compiled): string[] {
  const { fps } = document.settings;
  const fast = captionCues(document).filter(({ words, from, to }) => {
    const letters = words.reduce((sum, word) => sum + word.text.length + 1, -1);
    return letters / ((to - from) / fps) > READABLE;
  });
  if (fast.length === 0) return [];
  const places = fast.slice(0, 5).map(({ from }) => round(from / fps));
  return [`captions: ${fast.length} of them change too fast to read, for example at ${places.join(', ')}`];
}

/* ------------------------------------------------------------------ */
/* Sound                                                               */
/* ------------------------------------------------------------------ */

function musicRemarks(plan: Plan, { document, sounds, shots }: Compiled): string[] {
  const { fps } = document.settings;
  const total = shots.at(-1)!.end;
  const remarks: string[] = [];
  const music = sounds.filter(({ isMusic }) => isMusic);
  const lastMusic = Math.max(0, ...music.map(({ end }) => end));
  if (music.length > 0 && total - lastMusic > fps) {
    remarks.push(`the music is over at ${round(lastMusic / fps)}, ${round((total - lastMusic) / fps)} s before the film`);
  }
  for (const { sound, source, grid } of music) {
    if (!grid && plan.shots.length > 1) {
      remarks.push(`${sound.id}: ${source.label} has no steady beat that was found, so nothing can be cut to its beats`);
    }
  }
  return remarks;
}

/** Voices that are drowned by something else. */
function voiceRemarks({ document, shots, sounds }: Compiled, mix: Mix): string[] {
  const { fps } = document.settings;
  const voices: Array<{ id: string; source: Source; speed: number; pieces: Piece[] }> = [
    ...shots.flatMap(({ shot, source, speed, pieces }) => (source ? [{ id: shot.id, source, speed, pieces }] : [])),
    ...sounds.map(({ sound, source, from, start, end }) => {
      const speed = sound.speed ?? 1;
      return { id: sound.id, source, speed, pieces: [{ from, to: from + ((end - start) / fps) * speed, start, frames: end - start }] };
    }),
  ];
  return voices.flatMap(({ id, source, speed, pieces }) => {
    let [own, others, length] = [0, 0, 0];
    const louder = new Map<string, number>();
    for (const piece of pieces) {
      for (const word of wordsOf(source)) {
        if (word.end <= piece.from || word.start >= piece.to) continue;
        const [from, until] = [word.start, word.end].map((second) => piece.start + ((second - piece.from) / speed) * fps);
        const weight = until! - from!;
        length += weight;
        for (const layer of mix.layers(from!, until!)) {
          const power = 10 ** (layer.level / 10) * weight;
          if (layer.id === id) own += power;
          else {
            others += power;
            louder.set(layer.id, (louder.get(layer.id) ?? 0) + power);
          }
        }
      }
    }
    // A voice that was turned off on purpose has nothing to be heard over.
    if (length < fps * 0.4 || own === 0 || others === 0) return [];
    const above = 10 * Math.log10(own / others);
    if (above >= CLEAR) return [];
    const [main] = [...louder].toSorted((a, b) => b[1] - a[1])[0]!;
    const compared = above < -0.5 ? `${Math.round(-above)} dB quieter than` : above < 0.5 ? 'only as loud as' : `only ${Math.round(above)} dB louder than`;
    return [`${id}: the voice is ${compared} the rest, mostly ${main}, so it is hard to understand`];
  });
}

/** Silence that nobody planned, and cuts at which the sound jumps. */
function loudnessRemarks({ document, shots }: Compiled, mix: Mix): string[] {
  const { fps } = document.settings;
  const total = shots.at(-1)!.end;
  const silences = mix.silences(total, fps * 0.6);
  const remarks = silences.map(({ from, until }) => `nothing can be heard from ${round(from / fps)} to ${round(until / fps)}`);
  for (const { shot, start } of shots.slice(1)) {
    if (shot.transition || silences.some(({ from, until }) => start >= from - fps && start <= until + fps)) continue;
    const [before, after] = [mix.total(start - JUMP_SECONDS * fps, start), mix.total(start, start + JUMP_SECONDS * fps)];
    if (Math.abs(after - before) > JUMP) {
      remarks.push(`${shot.id}: the sound gets ${Math.round(Math.abs(after - before))} dB ${after > before ? 'louder' : 'quieter'} at this cut, from one frame to the next`);
    }
  }
  return remarks;
}

/** Beginning and end of what is said. Whether a sentence is complete can be seen there. */
function shorten(text: string): string {
  const words = text.split(' ');
  if (words.length <= QUOTED * 2 + 2) return text;
  return `${words.slice(0, QUOTED).join(' ')} … ${words.slice(-QUOTED).join(' ')}`;
}

const round = (value: number) => String(Math.round(value * 10) / 10);
const exact = (value: number) => String(Math.round(value * 100) / 100);
