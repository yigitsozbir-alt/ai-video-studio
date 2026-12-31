import type { MediaMap } from '../core/asset.ts';
import {
  ASPECT_RATIOS,
  DEFAULT_LAYOUT,
  DEFAULT_TEXT_STYLE,
  DOCUMENT_VERSION,
  documentSchema,
  MAX_SCALE,
  MAX_VOLUME,
  NEUTRAL_COLOR,
  NEUTRAL_LOOK,
  type AudioClip,
  type Clip,
  type ClipEffect,
  type ImageClip,
  type ProjectDocument,
  type TextClip,
  type Track,
  type VideoClip,
  type VisualClip,
} from '../core/document.ts';
import { letterboxBars, type Size } from '../core/framing.ts';
import { stableId } from '../core/ids.ts';
import { shiftMotion } from '../core/motion.ts';
import { clamp, sourceFrameCount } from '../core/time.ts';
import { overlaps } from '../core/transition.ts';
import { isSoundEffect, soundEffectSource } from '../music/sound-effects.ts';
import { beatAt, gridOf, timeOfBeat, type BeatGrid } from './beats.ts';
import { cameraFor, type Sighting } from './camera.ts';
import { captionsFor, withWordings } from './caption-lines.ts';
import { cutsIn } from './facts.ts';
import { levelGain, roleOf } from './levels.ts';
import {
  BLANK,
  USUAL_LAYER,
  type Anchor,
  type Ending,
  type Overlay,
  type PictureItem,
  type Plan,
  type PlanSound,
  type Shot,
  type Title,
} from './plan.ts';
import { hasPicture, hasSound, wordsOf, type Source, type SourceMap } from './source.ts';
import { snapIn, snapOut, tighten, wordAt, type Span } from './speech-cuts.ts';

/** Turns a plan into the document that is drawn and rendered. Pure, so the same plan always gives the same film. */

/** Loudness of the finished film, as video platforms expect it. */
const LOUDNESS = -14;
const TRANSITION_SECONDS = 0.5;
const MUSIC_DUCK = 0.3;
/** Music that is still going when the film ends fades away. */
const MUSIC_ENDING = 1.5;
const TITLE_FADE = 0.3;
/** Two shots this close to each other in the same source play on without a cut. */
const CONTINUES = 0.06;
/** An end beyond the source that is taken for a rounding error. */
const OVERSHOOT = 0.5;
/** Seconds of a source that can still be shown. It is less than a frame, because slow motion shows a frame for long. */
const LEAST = 0.004;
/** Outside of these speeds a sound that is not speech plays at its own pace. */
const NATURAL_SPEEDS = { from: 0.8, to: 1.5 };
/** Seconds in which a sound without a cut of its own comes and goes. */
const SOFT = 0.08;

export interface CompileContext {
  sources: SourceMap;
  /** Where the subjects of cropped pictures are, by the id of the item. An empty list where the subject was not found. */
  sightings?: ReadonlyMap<string, readonly Sighting[]>;
}

/** A part of the source in the film. Seconds in the source, frames on the timeline. */
export interface Piece {
  from: number;
  to: number;
  start: number;
  frames: number;
}

export interface PlacedShot {
  shot: Shot;
  /** Null for an empty screen. */
  source: Source | null;
  speed: number;
  pieces: Piece[];
  /** Frames on the timeline. */
  start: number;
  end: number;
  /** Position among the beats when it starts on one. */
  beat: number | null;
  notes: string[];
}

export interface PlacedOverlay {
  overlay: Overlay;
  source: Source;
  /** Seconds in the source. */
  from: number;
  to: number;
  /** Frames on the timeline. */
  start: number;
  end: number;
}

export interface PlacedSound {
  sound: PlanSound;
  source: Source;
  isMusic: boolean;
  /** Second in the source at which it starts. */
  from: number;
  start: number;
  end: number;
  /** True when the plan says where it ends. */
  isEnded: boolean;
  grid: BeatGrid | null;
}

export interface Compiled {
  document: ProjectDocument;
  /** The item of the plan that each clip belongs to. */
  items: Record<string, string>;
  shots: PlacedShot[];
  overlays: PlacedOverlay[];
  sounds: PlacedSound[];
  /** Everything the film is made of, with the sound effects it uses. */
  sources: SourceMap;
  /** Remarks about everything but the shots, which have their own. */
  notes: string[];
}

/** How a picture runs through its source. */
interface PictureTime {
  /** Second of the source with which it starts. */
  from: number;
  speed: number;
  /** Frames that can be seen before and after it, because of transitions. */
  before: number;
  after: number;
  frameAt: (second: number) => number;
  /** Frames at which the source changes to another view. */
  cuts: number[];
}

/** Everything that keeps a plan from becoming a film, in words the director can act on. */
export class PlanProblems extends Error {
  readonly problems: string[];

  constructor(problems: string[]) {
    super(problems.join('\n'));
    this.problems = problems;
  }
}

export function compilePlan(plan: Plan, context: CompileContext): Compiled {
  return new Compiler(plan, context).run();
}

/** The shots of a plan alone. Those with a known start are laid there, so that one wrong length does not move all others. */
export function placeShots(plan: Plan, context: CompileContext, starts: ReadonlyMap<string, number>): PlacedShot[] {
  return new Compiler(plan, context).placeShots(starts);
}

const seconds = (value: number) => value.toFixed(2);

class Compiler {
  readonly #plan: Plan;
  /** As they were heard. */
  readonly #heard: SourceMap;
  readonly #sources: Map<string, Source>;
  readonly #sightings: ReadonlyMap<string, readonly Sighting[]>;
  readonly #fps: number;
  readonly #canvas: Size;
  readonly #problems: string[] = [];
  readonly #notes: string[] = [];
  readonly #items: Record<string, string> = {};
  readonly #shots: PlacedShot[] = [];
  readonly #overlays: PlacedOverlay[] = [];
  readonly #sounds: PlacedSound[] = [];
  /** Frames laid so far. */
  #cursor = 0;
  /** Exact position in the beats after a shot that was measured in beats. */
  #beat: { grid: BeatGrid; at: number } | null = null;

  constructor(plan: Plan, { sources, sightings }: CompileContext) {
    this.#plan = plan;
    this.#heard = sources;
    this.#sources = withWordings(sources, plan.captions);
    this.#sightings = sightings ?? new Map();
    this.#fps = plan.format.fps;
    this.#canvas = ASPECT_RATIOS[plan.format.aspect];
  }

  placeShots(starts: ReadonlyMap<string, number>): PlacedShot[] {
    this.#checkIds();
    this.#startSounds(null);
    for (const shot of this.#plan.shots) {
      const start = starts.get(shot.id) ?? this.#cursor;
      if (start !== this.#cursor) this.#beat = null;
      this.#cursor = start;
      this.#placeShot(shot);
    }
    this.#fail();
    return this.#shots;
  }

  run(): Compiled {
    const { title, format, background, language } = this.#plan;
    this.placeShots(new Map());

    const main = this.#shots.flatMap((placed, index) => this.#shotClips(placed, index));
    const overlays = this.#overlayClips();
    const titles = this.#titleClips();
    const spokenOver = this.#shots.flatMap((placed, index) => this.#soundOutsideOfPicture(placed, index));
    const [music, sounds] = [this.#soundClips(true), this.#soundClips(false)];
    this.#fail();

    const document: ProjectDocument = {
      version: DOCUMENT_VERSION,
      name: title,
      settings: {
        aspect: format.aspect,
        fps: format.fps,
        background: background ?? '#000000',
        magnet: true,
        autoFormat: false,
        loudness: LOUDNESS,
        language,
      },
      look: this.#plan.look ? { ...NEUTRAL_LOOK, ...this.#plan.look } : null,
      captions: null,
      tracks: [
        // The first track is the topmost one.
        ...this.#layers(overlays, titles).toReversed(),
        track('main', main),
        ...lanes('voice', spokenOver),
        ...lanes('sound', sounds),
        ...lanes('music', music),
      ],
    };
    const { captions, notes, problems } = captionsFor(this.#plan, document, this.#heard);
    document.captions = captions;
    this.#notes.push(...notes);
    this.#problems.push(...problems);
    this.#fail();

    const checked = documentSchema.safeParse(document);
    if (!checked.success) throw new Error(`The plan became an invalid document: ${checked.error.message}`);
    return {
      ...{ document: checked.data, items: this.#items, notes: this.#notes },
      ...{ shots: this.#shots, overlays: this.#overlays, sounds: this.#sounds, sources: this.#sources },
    };
  }

  /** The tracks in front of the shots, from the back to the front. */
  #layers(overlays: VisualClip[], titles: TextClip[]): Track[] {
    const { overlays: pictures = [], titles: texts = [] } = this.#plan;
    const wished = new Map([...pictures, ...texts].map(({ id, layer }) => [id, layer]));
    const stacks = ([['overlay', overlays, USUAL_LAYER.overlays], ['title', titles, USUAL_LAYER.titles]] as const).flatMap(([name, clips, usual]) => {
      const layerOf = (clip: Clip) => wished.get(this.#items[clip.id]!) ?? usual;
      return [...new Set(clips.map(layerOf))].map((layer) => ({
        layer,
        tracks: lanes(layer === usual ? name : `${name}/layer-${layer}`, clips.filter((clip) => layerOf(clip) === layer)),
      }));
    });
    return stacks.toSorted((a, b) => a.layer - b.layer).flatMap(({ tracks }) => tracks);
  }

  #fail(): void {
    if (this.#problems.length > 0) throw new PlanProblems(this.#problems);
  }

  #checkIds(): void {
    const seen = new Set<string>();
    const { shots, overlays = [], titles = [], music = [], sounds = [] } = this.#plan;
    for (const { id } of [...shots, ...overlays, ...titles, ...music, ...sounds]) {
      if (seen.has(id)) this.#problems.push(`${id}: this id is used twice`);
      seen.add(id);
    }
    const isShot = (id: string) => shots.some((shot) => shot.id === id);
    for (const { id, start, until, seconds: length } of [...music, ...sounds]) {
      if (start && !isShot(start.shot)) this.#problems.push(`${id}: there is no shot "${start.shot}" to start with`);
      if (until && !isShot(until.shot)) this.#problems.push(`${id}: there is no shot "${until.shot}" to end with`);
      if (until && length !== undefined) this.#problems.push(`${id}: give either seconds or until, and not both`);
    }
  }

  #source(itemId: string, label: string, use: 'picture' | 'sound'): Source | null {
    if (isSoundEffect(label) && !this.#sources.has(label)) this.#sources.set(label, soundEffectSource(label));
    const source = this.#sources.get(label);
    if (!source) {
      this.#problems.push(`${itemId}: there is no source "${label}"`);
      return null;
    }
    if (use === 'picture' ? !hasPicture(source) : !hasSound(source)) {
      this.#problems.push(`${itemId}: ${label} has no ${use}`);
      return null;
    }
    return source;
  }

  /* ---------------------------------------------------------------- */
  /* Where everything goes                                             */
  /* ---------------------------------------------------------------- */

  #placeShot(shot: Shot): void {
    const isBlank = shot.source === BLANK;
    const source = isBlank ? null : this.#source(shot.id, shot.source, 'picture');
    this.#startSounds({ shot: shot.id });
    if (!isBlank && !source) return;

    const placed: PlacedShot = {
      ...{ shot, source, speed: 1, pieces: [], start: this.#cursor, end: this.#cursor },
      beat: this.#beatHere(),
      notes: [],
    };
    const isStill = source === null || source.kind === 'image';
    placed.speed = isStill ? 1 : (shot.speed ?? 1);
    const spans = this.#spansOf(placed, isStill ? Number.POSITIVE_INFINITY : source.media.duration);
    if (!spans) return;

    for (const [from, to] of spans) {
      const frames = this.#framesOf(isStill ? null : source, [from, to], placed.speed);
      placed.pieces.push({ from, to, start: placed.end, frames });
      placed.end += frames;
    }
    this.#shots.push(placed);
    this.#cursor = placed.end;
    this.#startSounds({ shot: shot.id, inside: placed });
    this.#endSounds(placed);
  }

  /** Length on the timeline. Rounding never reaches beyond the last frame of the source. */
  #framesOf(source: Source | null, [from, to]: Span, speed: number): number {
    const frames = Math.round(((to - from) / speed) * this.#fps);
    if (!source) return Math.max(1, frames);
    const left = sourceFrameCount(source.media.duration, this.#fps) - this.#sourceStart(from, speed);
    return Math.max(1, Math.min(frames, Math.floor(left / speed + 1e-6)));
  }

  /** The parts of its source that a shot plays, or null when that is impossible. */
  #spansOf(placed: PlacedShot, limit: number): Span[] | null {
    const { shot, source, speed, notes } = placed;
    const from = shot.in ?? 0;
    const problem = (text: string) => {
      this.#problems.push(`${shot.id}: ${text}`);
      return null;
    };
    if ((shot.out === undefined) === (shot.beats === undefined)) return problem('give either out or beats, and not both');
    if (from >= limit - LEAST) return problem(`starts at ${seconds(from)}, but ${shot.source} is only ${seconds(limit)} s long`);

    if (shot.beats !== undefined) {
      if (shot.tighten !== undefined) return problem('tighten changes the length, so it needs out instead of beats');
      const frames = this.#framesForBeats(shot.beats);
      if (frames === null) {
        return problem('no music with a steady beat is playing here yet, so give out instead of beats');
      }
      const to = from + (frames / this.#fps) * speed;
      if (frames < 2) return problem(`${shot.beats} beats are too short`);
      if (to > limit + 0.04) {
        const wanted = `needs ${seconds(to - from)} s of ${shot.source} from ${seconds(from)} on`;
        return problem(`${wanted}, but it ends at ${seconds(limit)}`);
      }
      const next = this.#plan.shots[this.#plan.shots.indexOf(shot) + 1];
      const goesOn = next && ((shot.soundTail && !next.transition) || (next.source === shot.source && Math.abs((next.in ?? 0) - to) < CONTINUES));
      const word = this.#volumeOf(shot) > 0 && source && !goesOn ? wordAt(wordsOf(source), to) : undefined;
      if (word) notes.push(`the word "${word.text}" is cut off at ${seconds(to)}`);
      return [[from, Math.min(to, limit)]];
    }

    this.#beat = null;
    const out = shot.out!;
    if (out - from < LEAST) return problem(`out (${seconds(out)}) has to be later than in (${seconds(from)})`);
    if (out > limit + OVERSHOOT) return problem(`ends at ${seconds(out)}, but ${shot.source} is only ${seconds(limit)} s long`);
    let span: Span = [from, Math.min(out, limit)];
    if (source?.kind === 'video' && this.#volumeOf(shot) > 0 && !shot.exact) span = this.#keepWords(placed, span, limit);
    if (shot.tighten === undefined || !source) return [span];

    const spans = tighten(source, span, shot.tighten);
    const saved = spans.reduce((left, [a, b]) => left - (b - a), span[1] - span[0]);
    if (wordsOf(source).length === 0) notes.push('nothing to tighten, because no speech was written down here');
    else notes.push(`${spans.length} pieces after tightening, ${saved.toFixed(1)} s of pauses are gone`);
    return spans;
  }

  /** Moves the ends of a shot out of words. Where it plays on in the next shot there is no cut to hear. */
  #keepWords({ shot, source, notes }: PlacedShot, [from, to]: Span, limit: number): Span {
    const words = wordsOf(source!);
    const previous = this.#shots.at(-1);
    const next = this.#plan.shots[this.#plan.shots.indexOf(shot) + 1];
    const previousEnd = previous?.source === source ? previous?.pieces.at(-1)?.to : undefined;
    const goesOnFrom = previousEnd !== undefined && Math.abs(previousEnd - from) < CONTINUES;
    const goesOnTo = next?.source === shot.source && Math.abs((next.in ?? 0) - to) < CONTINUES;

    const start = goesOnFrom ? previousEnd : Math.max(0, snapIn(words, from));
    const end = goesOnTo ? to : Math.min(limit, snapOut(words, to));
    if (end - start < 0.1) return [from, to];
    if (Math.abs(start - from) > 0.05) notes.push(`in moved from ${seconds(from)} to ${seconds(start)}, to the edge of a word`);
    if (Math.abs(end - to) > 0.05) notes.push(`out moved from ${seconds(to)} to ${seconds(end)}, to the edge of a word`);
    return [start, end];
  }

  /** Starts what is tied to a shot: with its first frame, or once the shot itself has its place. */
  #startSounds(at: { shot: string; inside?: PlacedShot } | null): void {
    const { music = [], sounds = [] } = this.#plan;
    for (const [list, isMusic] of [[music, true], [sounds, false]] as const) {
      for (const sound of list) {
        const anchor = sound.start;
        if (at === null ? anchor !== undefined : anchor?.shot !== at.shot) continue;
        if (at !== null && (anchor?.second === undefined) !== (at.inside === undefined)) continue;
        const source = this.#source(sound.id, sound.source, 'sound');
        if (!source) continue;
        const moment = at?.inside ? this.#frameAt(sound.id, at.inside, anchor!.second!) : this.#cursor;
        const speed = sound.speed ?? 1;
        let from = sound.in ?? 0;
        // What leads up to the hit of a sound effect comes before the moment it belongs to.
        const wished = moment - Math.max(0, Math.round((((source.hit ?? from) - from) / speed) * this.#fps));
        const start = Math.max(0, wished);
        from += ((start - wished) / this.#fps) * speed;
        if (from >= source.media.duration) {
          this.#problems.push(`${sound.id}: starts at ${seconds(from)}, but ${sound.source} is only ${seconds(source.media.duration)} s long`);
          continue;
        }
        const longest = (source.media.duration - from) / speed;
        const length = Math.min(sound.seconds ?? longest, longest);
        const grid = isMusic ? gridOf(sound.id, source.analysis?.music, start / this.#fps, from, speed) : null;
        const end = start + Math.max(1, Math.round(length * this.#fps));
        this.#sounds.push({ sound, source, isMusic, from, start, end, isEnded: sound.seconds !== undefined, grid });
      }
    }
  }

  /** Ends what is tied to the end of a shot or to a moment in it. */
  #endSounds(placed: PlacedShot): void {
    const { music = [], sounds = [] } = this.#plan;
    for (const { id, until } of [...music, ...sounds]) {
      if (until?.shot !== placed.shot.id) continue;
      const playing = this.#sounds.find(({ sound }) => sound.id === id);
      const end = until.second === undefined ? placed.end : this.#frameAt(id, placed, until.second);
      if (!playing || end <= playing.start) {
        this.#problems.push(`${id}: ends before it starts`);
        continue;
      }
      playing.isEnded = end < playing.end;
      playing.end = Math.min(playing.end, end);
    }
  }

  /** The beats of the music that started last. */
  #gridHere(): BeatGrid | null {
    const playing = this.#sounds.filter(({ grid, start, end }) => grid && start <= this.#cursor && end > this.#cursor);
    return playing.toSorted((a, b) => b.start - a.start)[0]?.grid ?? null;
  }

  /** Smaller parts of a beat only count when they were asked for, because every cut is near one by chance. */
  #beatHere(): number | null {
    const grid = this.#gridHere();
    if (!grid) return null;
    if (this.#beat?.grid === grid) return this.#beat.at;
    const at = beatAt(grid, this.#cursor / this.#fps);
    const nearest = Math.round(at * 2) / 2;
    return Math.abs(at - nearest) * (60 / grid.tempo) <= 1 / this.#fps ? nearest : null;
  }

  #framesForBeats(beats: number): number | null {
    const grid = this.#gridHere();
    if (!grid) return null;
    // After a shot that was not measured in beats, the next one gets back to them.
    const first = this.#beat?.grid === grid ? this.#beat.at : Math.round(beatAt(grid, this.#cursor / this.#fps));
    this.#beat = { grid, at: first + beats };
    return Math.round(timeOfBeat(grid, first + beats) * this.#fps) - this.#cursor;
  }

  /** Frame of the timeline at which a shot shows a second of its source. */
  #frameAt(itemId: string, { shot, source, pieces, end, speed }: PlacedShot, second: number, rounding = Math.round): number {
    const [first, last] = [pieces[0]!, pieces.at(-1)!];
    if (second < first.from - 0.3 || second > last.to + 0.3) {
      const clock = source ? `plays ${seconds(first.from)} to ${seconds(last.to)} of ${shot.source}` : `lasts from ${seconds(first.from)} to ${seconds(last.to)}`;
      this.#problems.push(`${itemId}: second ${seconds(second)} is not in ${shot.id}, which ${clock}`);
    }
    for (const piece of pieces) {
      if (second <= piece.from) return piece.start;
      if (second <= piece.to) return piece.start + Math.min(piece.frames, rounding(((second - piece.from) / speed) * this.#fps));
    }
    return end;
  }

  /** Frames from the start of a title or an overlay until the moment it is tied to. */
  #framesUntil(itemId: string, start: number, { shot: id, second }: Ending): number | null {
    const placed = this.#shots.find(({ shot }) => shot.id === id);
    if (!placed) {
      this.#problems.push(`${itemId}: there is no shot "${id}" to end with`);
      return null;
    }
    const end = second === undefined ? placed.end : this.#frameAt(itemId, placed, second);
    if (end > start) return end - start;
    this.#problems.push(`${itemId}: ends before it starts`);
    return null;
  }

  #resolve(itemId: string, { shot: id, second }: Anchor): number | null {
    const placed = this.#shots.find(({ shot }) => shot.id === id);
    if (!placed) {
      this.#problems.push(`${itemId}: there is no shot "${id}" to start with`);
      return null;
    }
    return second === undefined ? placed.start : this.#frameAt(itemId, placed, second);
  }

  /* ---------------------------------------------------------------- */
  /* Clips                                                             */
  /* ---------------------------------------------------------------- */

  /** Whole frames, except where the speed leaves a fraction. */
  #sourceStart(from: number, speed: number): number {
    return speed === 1 ? Math.round(from * this.#fps) : Math.round(from * this.#fps * 1000) / 1000;
  }

  #volumeOf(shot: Shot): number {
    return shot.volume ?? this.#plan.shotVolume ?? 1;
  }

  #sound(source: Source, range: Span, volume: number): Pick<VideoClip, 'volume' | 'muted'> {
    const gain = hasSound(source) ? levelGain(source, range) : 1;
    // A silent clip keeps its usual level, for whoever turns it on again.
    return { volume: clamp(round(gain * (volume === 0 ? 1 : volume)), 0, MAX_VOLUME), muted: volume === 0 };
  }

  #clipId(itemId: string, part: number | string = 0): string {
    const id = stableId(`${itemId}/${part}`);
    this.#items[id] = itemId;
    return id;
  }

  #shotClips(placed: PlacedShot, index: number): VisualClip[] {
    const { shot, source, speed, pieces, start, end, notes } = placed;
    const length = end - start;
    const fades = this.#fades(shot, length);
    const next = this.#plan.shots[index + 1];
    let transition: VisualClip['transition'] = null;
    if (shot.transition && index === 0) notes.push('the first shot has nothing to come from; fadeIn starts the film softly');
    else if (shot.transition) {
      const { kind, seconds: wished = TRANSITION_SECONDS, direction = 'left' } = shot.transition;
      transition = { kind, direction, duration: Math.max(2, Math.round(wished * this.#fps)) };
    }
    const range: Span = [pieces[0]!.from, pieces.at(-1)!.to];
    const timing = (piece: Piece, part: number) => ({
      id: this.#clipId(shot.id, part),
      start: piece.start,
      duration: piece.frames,
      fadeIn: part === 0 ? Math.min(fades.in, piece.frames) : 0,
      fadeOut: part === pieces.length - 1 ? Math.min(fades.out, piece.frames - (part === 0 ? Math.min(fades.in, piece.frames) : 0)) : 0,
      transition: part === 0 ? transition : null,
    });

    if (!source) {
      return pieces.map((piece, part): TextClip => ({
        kind: 'text',
        ...timing(piece, part),
        layout: { ...DEFAULT_LAYOUT },
        motion: null,
        text: ' ',
        style: { ...DEFAULT_TEXT_STYLE },
        animation: 'none',
      }));
    }

    const picture = this.#picture(shot, source, length, {
      ...{ from: range[0], speed },
      before: this.#handle(shot),
      after: this.#handle(next),
      frameAt: (second) => this.#frameAt(shot.id, placed, clamp(second, ...range)) - start,
      // The first frame that shows the other side of the cut, and never the one before it.
      cuts: cutsIn(source, ...range).map((cut) => this.#frameAt(shot.id, placed, cut, (frame) => Math.ceil(frame - 0.05)) - start),
    });
    notes.push(...picture.notes);
    const sound = { ...this.#sound(source, range, this.#volumeOf(shot)), duck: shot.duck ?? 1, speed };
    if (this.#isNatural(placed)) sound.muted = true;
    return pieces.map((piece, part): VideoClip | ImageClip => {
      const offset = piece.start - start;
      const closer = part % 2 === 1 ? 1 + (shot.punch ?? 0) : 1;
      const shared = {
        ...timing(piece, part),
        assetId: source.assetId,
        layout: { ...picture.layout, scale: Math.min(MAX_SCALE, round(picture.layout.scale * closer)) },
        motion: shiftMotion(picture.motion, offset),
        pane: picture.pane,
        color: picture.color,
        effects: effectsFor(picture.effects, offset, piece.frames, pieces.length > 1),
      };
      if (source.kind === 'image') return { kind: 'image', ...shared, sourceStart: 0, volume: 1, muted: false };
      return { kind: 'video', ...shared, ...sound, sourceStart: this.#sourceStart(piece.from, speed) };
    });
  }

  /** Frames of a transition on one side of the cut. */
  #handle(shot: Shot | undefined): number {
    if (!shot?.transition || !overlaps(shot.transition.kind)) return 0;
    return Math.ceil(((shot.transition.seconds ?? TRANSITION_SECONDS) * this.#fps) / 2);
  }

  #fades({ fadeIn = 0, fadeOut = 0 }: { fadeIn?: number; fadeOut?: number }, frames: number): { in: number; out: number } {
    const start = Math.min(frames, Math.round(fadeIn * this.#fps));
    return { in: start, out: Math.min(frames - start, Math.round(fadeOut * this.#fps)) };
  }

  #picture(
    item: PictureItem,
    source: Source,
    frames: number,
    { from, speed, before, after, frameAt, cuts }: PictureTime,
  ) {
    const { box, color, effects = [] } = item;
    const { width, height } = source.media;
    const area = { width: this.#canvas.width * (box?.width ?? 1), height: this.#canvas.height * (box?.height ?? 1) };
    const sightings = this.#sightings.get(item.id);
    const camera = cameraFor(item, {
      ...{ source: { width, height }, area, fps: this.#fps, frames, before, after, frameAt, cuts },
      sightings: sightings ?? [],
    });
    if (sightings?.length === 0) camera.notes.push('the subject was not found in this part of the source, so the crop shows the middle; focus places it by hand');
    return {
      ...camera,
      pane: box ? { ...box, radius: box.radius ?? 0 } : null,
      color: color ? { ...NEUTRAL_COLOR, ...color } : null,
      effects: effects.map(
        ({ kind, amount, second, seconds: length }): ClipEffect => ({
          // One that began before the picture is on its way already.
          ...{ kind, amount, at: second === undefined ? 0 : second < from ? Math.round(((second - from) / speed) * this.#fps) : frameAt(second) },
          duration: length === undefined ? null : Math.max(1, Math.round(length * this.#fps)),
        }),
      ),
    };
  }

  #overlayClips(): VisualClip[] {
    return (this.#plan.overlays ?? []).flatMap((overlay): VisualClip[] => {
      const source = this.#source(overlay.id, overlay.source, 'picture');
      const start = this.#resolve(overlay.id, overlay.start);
      if (!source || start === null) return [];
      const isStill = source.kind === 'image';
      const speed = isStill ? 1 : (overlay.speed ?? 1);
      const span = this.#overlaySpan(overlay, source, start, speed);
      if (!span) return [];
      const duration = this.#untilTheEnd(overlay.id, start, this.#framesOf(isStill ? null : source, span, speed));
      if (duration === null) return [];
      const [from, to] = [span[0], span[0] + (duration / this.#fps) * speed];
      this.#overlays.push({ overlay, source, from, to, start, end: start + duration });
      const frameOf = (second: number, rounding = Math.round) => clamp(rounding(((second - from) / speed) * this.#fps), 0, duration);
      const picture = this.#picture(overlay, source, duration, {
        ...{ from, speed, before: 0, after: 0, frameAt: (second) => frameOf(second) },
        cuts: cutsIn(source, from, to).map((cut) => frameOf(cut, (frame) => Math.ceil(frame - 0.05))),
      });
      this.#notes.push(...picture.notes.map((note) => `${overlay.id}: ${note}`));
      const fades = this.#fades(overlay, duration);
      const shared = {
        ...{ id: this.#clipId(overlay.id), assetId: source.assetId, start, duration, fadeIn: fades.in, fadeOut: fades.out },
        ...{ layout: picture.layout, motion: picture.motion, transition: null },
        ...{ pane: picture.pane, color: picture.color, effects: picture.effects },
      };
      if (isStill) return [{ kind: 'image', ...shared, sourceStart: 0, volume: 1, muted: false }];
      const sound = this.#sound(source, span, overlay.volume ?? 0);
      return [
        { kind: 'video', ...shared, ...sound, speed, duck: overlay.duck ?? 1, sourceStart: this.#sourceStart(from, speed) },
      ];
    });
  }

  #overlaySpan({ id, source: label, in: from = 0, out, until }: Overlay, source: Source, start: number, speed: number): Span | null {
    const limit = source.kind === 'image' ? Number.POSITIVE_INFINITY : source.media.duration;
    const problem = (text: string) => {
      this.#problems.push(`${id}: ${text}`);
      return null;
    };
    if ((out === undefined) === (until === undefined)) return problem('give either out or until, and not both');
    if (from >= limit) return problem(`starts at ${seconds(from)}, but ${label} is only ${seconds(limit)} s long`);
    if (until) {
      const frames = this.#framesUntil(id, start, until);
      if (frames === null) return null;
      const span: Span = [from, from + (frames / this.#fps) * speed];
      // Even one frame less would let the background flash up.
      if (source.kind === 'image' || this.#framesOf(source, span, speed) >= frames) return span;
      return problem(`needs ${seconds(span[1] - from)} s of ${label} from ${seconds(from)} on to stay until then, but it ends at ${seconds(limit)}`);
    }
    if (out! - from < LEAST) return problem(`out (${seconds(out!)}) has to be later than in (${seconds(from)})`);
    if (out! > limit + OVERSHOOT) return problem(`ends at ${seconds(out!)}, but ${label} is only ${seconds(limit)} s long`);
    return [from, Math.min(out!, limit)];
  }

  /** Length that fits before the end of the film. */
  #untilTheEnd(itemId: string, start: number, wished: number): number | null {
    const left = this.#cursor - start;
    if (left < 1) {
      this.#problems.push(`${itemId}: starts when the film is over`);
      return null;
    }
    if (wished > left + 1) this.#notes.push(`${itemId}: is ${seconds((wished - left) / this.#fps)} s shorter than planned, because the film ends`);
    return Math.min(wished, left);
  }

  #titleClips(): TextClip[] {
    const { titles = [], look } = this.#plan;
    const { width, height } = this.#canvas;
    const { across, down } = letterboxBars(look?.letterbox ?? null, width, height);
    return titles.flatMap((title): TextClip[] => {
      const start = this.#resolve(title.id, title.start);
      const frames = start === null ? null : this.#titleFrames(title, start);
      const duration = start === null || frames === null ? null : this.#untilTheEnd(title.id, start, frames);
      if (start === null || duration === null) return [];
      const { x = 0.5, y = 0.5, animation = 'fade', opacity = 1, rotate = 0 } = title;
      const { font, size, weight, color, uppercase, backing, backingColor, align, spacing, lineHeight } = title;
      const fades = this.#fades({ fadeIn: title.fadeIn, fadeOut: title.fadeOut ?? this.#titleFade(animation, start, duration) }, duration);
      return [
        {
          kind: 'text',
          ...{ id: this.#clipId(title.id), start, duration, fadeIn: fades.in, fadeOut: fades.out },
          layout: {
            ...DEFAULT_LAYOUT,
            // Counted in the visible picture, not in the bars around it.
            x: round((across + x * (width - 2 * across)) / width - 0.5),
            y: round((down + y * (height - 2 * down)) / height - 0.5),
            ...{ opacity, rotation: rotate },
          },
          ...{ motion: null, transition: null, text: title.text, animation },
          style: {
            ...DEFAULT_TEXT_STYLE,
            ...defined({ font, size, weight, color, uppercase, backing, backingColor, align, spacing, lineHeight }),
          },
        },
      ];
    });
  }

  #titleFrames({ id, seconds: length, until }: Title, start: number): number | null {
    if ((length === undefined) === (until === undefined)) {
      this.#problems.push(`${id}: give either seconds or until, and not both`);
      return null;
    }
    return until ? this.#framesUntil(id, start, until) : Math.max(1, Math.round(length! * this.#fps));
  }

  /** Seconds in which a title goes when the plan does not say so. */
  #titleFade(animation: Title['animation'], start: number, duration: number): number {
    // What stays until the end goes together with the last picture.
    if (start + duration >= this.#cursor - 1) return this.#plan.shots.at(-1)!.fadeOut ?? 0;
    return animation === 'none' ? 0 : Math.min(TITLE_FADE, duration / this.#fps / 3);
  }

  /** True when the sound of a shot plays at its own pace, although the picture does not. */
  #isNatural({ shot, source, speed, pieces }: PlacedShot): boolean {
    if (!source || source.kind === 'image' || !hasSound(source) || speed === 1 || pieces.length > 1 || this.#volumeOf(shot) === 0) return false;
    const { from, to } = pieces[0]!;
    const isUnusual = speed < NATURAL_SPEEDS.from || speed > NATURAL_SPEEDS.to;
    return shot.naturalSound ?? (isUnusual && roleOf(source, [from, to]) !== 'speech');
  }

  /** The sound around the middle of a shot, as long as the shot lasts on the timeline. */
  #naturalSound({ shot, source, pieces, start, end }: PlacedShot, index: number): AudioClip {
    const { duration } = source!.media;
    const first = Math.max(0, start - (index === 0 ? 0 : Math.round((shot.soundLead ?? 0) * this.#fps)));
    const last = Math.min(this.#cursor, end + Math.round((shot.soundTail ?? 0) * this.#fps));
    const available = sourceFrameCount(duration, this.#fps);
    const frames = Math.min(last - first, available);
    const middle = ((pieces[0]!.from + pieces[0]!.to) / 2) * this.#fps - ((start + end) / 2 - first);
    const sourceStart = Math.round(clamp(middle, 0, available - frames));
    const range: Span = [sourceStart / this.#fps, (sourceStart + frames) / this.#fps];
    const soft = Math.min(Math.floor(frames / 2), Math.max(Math.round(SOFT * this.#fps), this.#handle(shot)));
    return {
      kind: 'audio',
      ...{ id: this.#clipId(shot.id, 'natural'), assetId: source!.assetId, start: first, duration: frames, sourceStart, speed: 1 },
      ...{ ...this.#sound(source!, range, this.#volumeOf(shot)), duck: shot.duck ?? 1, fadeIn: soft, fadeOut: soft },
    };
  }

  /** Sound that does not run together with the picture of its shot: ahead of it, after it, or at another speed. */
  #soundOutsideOfPicture(placed: PlacedShot, index: number): AudioClip[] {
    if (this.#isNatural(placed)) return [this.#naturalSound(placed, index)];
    const { shot, source, speed, pieces, start, end, notes } = placed;
    const { soundLead = 0, soundTail = 0 } = shot;
    const volume = this.#volumeOf(shot);
    if (!source || !hasSound(source) || volume === 0 || source.kind === 'image') return [];
    const words = wordsOf(source);
    const range: Span = [pieces[0]!.from, pieces.at(-1)!.to];
    const base = { ...this.#sound(source, range, volume), assetId: source.assetId, speed, duck: shot.duck ?? 1 };
    const clips: AudioClip[] = [];
    // A voice is there at once. Everything else swells up to the picture and dies away after it.
    const softly = (frames: number, span: Span) => (roleOf(source, span) === 'speech' ? Math.min(frames, Math.round(this.#fps * SOFT)) : frames);
    const blends = 'is left out, because the transition blends the sound already';

    if (soundLead > 0 && index > 0) {
      const wished = snapIn(words, Math.max(0, range[0] - soundLead * speed));
      const frames = Math.min(start, Math.round(((range[0] - wished) / speed) * this.#fps));
      if (shot.transition) notes.push(`soundLead ${blends}`);
      else if (frames > 0) {
        const sourceStart = this.#sourceStart(range[0], speed) - frames * speed;
        clips.push({
          kind: 'audio',
          ...{ id: this.#clipId(shot.id, 'lead'), ...base, start: start - frames, duration: frames },
          ...{ sourceStart: Math.max(0, sourceStart), fadeIn: softly(frames, [wished, range[0]]), fadeOut: 0 },
        });
      }
    }
    if (soundTail > 0 && end < this.#cursor) {
      const last = pieces.at(-1)!;
      const wished = snapOut(words, Math.min(source.media.duration, last.to + soundTail * speed));
      const sourceStart = this.#sourceStart(last.from, speed) + last.frames * speed;
      const left = Math.floor((sourceFrameCount(source.media.duration, this.#fps) - sourceStart) / speed);
      const frames = Math.min(this.#cursor - end, left, Math.round(((wished - last.to) / speed) * this.#fps));
      if (this.#plan.shots[index + 1]?.transition) notes.push(`soundTail ${blends}`);
      else if (frames > 0) {
        clips.push({
          kind: 'audio',
          ...{ id: this.#clipId(shot.id, 'tail'), ...base, start: end, duration: frames },
          ...{ sourceStart, fadeIn: 0, fadeOut: softly(frames, [last.to, wished]) },
        });
      }
    }
    return clips;
  }

  #soundClips(isMusic: boolean): AudioClip[] {
    return this.#sounds
      .filter((placed) => placed.isMusic === isMusic)
      .flatMap((placed): AudioClip[] => {
        const { sound, source, start, from } = placed;
        const natural = placed.end - start;
        const left = this.#cursor - start;
        if (left < 1) {
          this.#problems.push(`${sound.id}: starts when the film is over`);
          return [];
        }
        const duration = Math.min(natural, left);
        placed.end = start + duration;
        const isCutOff = duration < natural || (placed.isEnded && natural < this.#framesLeft(placed));
        const { fadeIn, fadeOut = isCutOff ? (isMusic ? MUSIC_ENDING : SOFT) : 0, duck = isMusic ? MUSIC_DUCK : 1, volume = 1, speed = 1 } = sound;
        const fades = this.#fades({ fadeIn, fadeOut }, duration);
        const range: Span = [from, from + (duration / this.#fps) * speed];
        return [
          {
            kind: 'audio',
            ...{ id: this.#clipId(sound.id), assetId: source.assetId, start, duration, fadeIn: fades.in, fadeOut: fades.out },
            ...{ ...this.#sound(source, range, volume), speed, duck, sourceStart: this.#sourceStart(from, speed) },
          },
        ];
      });
  }

  /** Frames the source of a sound could go on from where it starts. */
  #framesLeft({ sound, source, from }: PlacedSound): number {
    return Math.floor(((source.media.duration - from) / (sound.speed ?? 1)) * this.#fps) - 1;
  }
}

/* ------------------------------------------------------------------ */
/* Helpers                                                             */
/* ------------------------------------------------------------------ */

/** The effects of a shot that can be seen in one of its pieces. */
function effectsFor(effects: ClipEffect[], offset: number, frames: number, isDivided: boolean): ClipEffect[] {
  if (!isDivided) return effects;
  return effects.flatMap((effect): ClipEffect[] => {
    if (effect.duration === null) return effect.at < offset + frames ? [{ ...effect, at: Math.max(0, effect.at - offset) }] : [];
    const isInside = effect.at < offset + frames && effect.at + effect.duration > offset;
    return isInside ? [{ ...effect, at: effect.at - offset }] : [];
  });
}

function track(name: string, clips: Clip[]): Track {
  return {
    id: stableId(`track/${name}`),
    kind: clips[0]?.kind === 'audio' ? 'audio' : 'video',
    ...{ muted: false, hidden: false },
    clips: clips.toSorted((a, b) => a.start - b.start),
  };
}

/** Spreads clips over as few tracks as possible, so none of them overlap. */
function lanes(name: string, clips: readonly Clip[]): Track[] {
  const rows: Clip[][] = [];
  for (const clip of clips.toSorted((a, b) => a.start - b.start)) {
    const row = rows.find((others) => others.at(-1)!.start + others.at(-1)!.duration <= clip.start);
    if (row) row.push(clip);
    else rows.push([clip]);
  }
  return rows.map((row, index) => track(`${name}/${index}`, row));
}

function defined<T extends object>(values: T): { [K in keyof T]?: Exclude<T[K], undefined> } {
  return Object.fromEntries(Object.entries(values).filter(([, value]) => value !== undefined)) as {
    [K in keyof T]?: Exclude<T[K], undefined>;
  };
}

const round = (value: number) => Math.round(value * 10_000) / 10_000;

/** The sources of a document as the timeline needs them. */
export const mediaOf = (sources: SourceMap): MediaMap =>
  Object.fromEntries([...sources.values()].map(({ assetId, media }) => [assetId, media]));
