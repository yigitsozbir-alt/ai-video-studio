import {
  ASPECT_RATIOS,
  assetOf,
  clipEnd,
  DEFAULT_LAYOUT,
  DEFAULT_TEXT_STYLE,
  documentDuration,
  EFFECT_KINDS,
  isPlayingClip,
  isVisualClip,
  NEUTRAL_COLOR,
  NEUTRAL_LOOK,
  type AudioClip,
  type Clip,
  type ImageClip,
  type Motion,
  type ProjectDocument,
  type TextClip,
  type VideoClip,
  type VisualClip,
} from '../core/document.ts';
import { isSameJson } from '../core/equal.ts';
import { letterboxBars } from '../core/framing.ts';
import { effectLevel } from '../core/motion.ts';
import { soundEffectId } from '../core/sound-effects.ts';
import { speedOf } from '../core/source-time.ts';
import { soundOf } from '../core/timeline.ts';
import { SOUND_EFFECTS, soundEffectSource } from '../music/sound-effects.ts';
import { audibleLines, captionIdsOf, captionStyleOf, withWordings } from './caption-lines.ts';
import { compilePlan, placeShots, PlanProblems, type Compiled, type PlacedShot } from './compile.ts';
import { isMusic, levelGain } from './levels.ts';
import {
  BLANK,
  MOST_VOLUME,
  PLAN_LISTS,
  planSchema,
  type Anchor,
  type Overlay,
  type PictureItem,
  type Plan,
  type PlanCaptions,
  type PlanList,
  type PlanSound,
  type Shot,
  type Title,
} from './plan.ts';
import { hasSound, isSure, type Source, type SourceMap } from './source.ts';

/**
 * Writes a film down as a plan again, after somebody changed it by hand. What
 * was not touched stays in the words of the director, so its crops still follow
 * their subjects and its cuts stay on the beats. The compiler is the judge:
 * whatever would come out differently is written down more exactly.
 */

/** The film as the director left it. */
export interface MadeVersion {
  plan: Plan;
  document: ProjectDocument;
  /** The item of the plan that each clip belongs to. */
  items: Readonly<Record<string, string>>;
}

/** What somebody did to a film by hand. */
export interface ByHand {
  /** Ids of items that were changed or added. */
  changed: string[];
  /** Ids of items that were taken out. */
  removed: string[];
  isReordered: boolean;
  /** Id of an empty screen at the end that is only there because something else goes on after the last shot. */
  tail: string | null;
}

export interface Described extends ByHand {
  plan: Plan;
  /** Ids of what is on the timeline and cannot be written down. */
  lost: string[];
}

export function describeDocument(document: ProjectDocument, { sources, version }: { sources: SourceMap; version: MadeVersion | null }): Described {
  return new Describer(document, sources, version).run();
}

/**
 * How much of an item is read from its clips.
 * kept: nothing, it stays as the director wrote it. retouched: everything but its times. rewritten: everything.
 * apart: also the sounds beside the picture of a shot, which become items of their own.
 */
const LEVELS = ['kept', 'retouched', 'rewritten', 'apart'] as const;
type Level = (typeof LEVELS)[number];

type AnyItem = Shot | Overlay | Title | PlanSound;
type MediaPicture = VideoClip | ImageClip;

/** Attempts until what is still wrong is given up. */
const MOST_ROUNDS = 24;
/** Nobody hears less than this. */
const LEAST_VOLUME = 0.001;
const LARGEST_TITLE = 0.6;
const BY_HAND = 'Elle eklendi.';
const NO_PICTURE = 'Burada görüntü yok.';
const REST_GOES_ON = 'Son çekim bitti, gerisi sürüyor.';

const SHOT_TIMES = ['in', 'out', 'beats', 'speed', 'tighten', 'punch', 'exact', 'soundLead', 'soundTail', 'naturalSound'] as const;
const OVERLAY_TIMES = ['in', 'out', 'until', 'speed', 'start'] as const;
const SOUND_TIMES = ['in', 'seconds', 'until', 'speed', 'start'] as const;

/** What an item was, and which of its clips are still there. */
interface Made {
  item: AnyItem;
  list: PlanList;
  before: Placed[];
  now: Placed[];
}

/** What a clip was before. */
interface Trace {
  item: AnyItem;
  list: PlanList;
  clip: Clip;
}

class Describer {
  readonly #document: ProjectDocument;
  readonly #fps: number;
  readonly #version: MadeVersion | null;
  /** As they were heard. */
  readonly #heard: SourceMap;
  readonly #captions: PlanCaptions | null;
  /** With the words that the captions put right. */
  readonly #sources: Map<string, Source>;
  readonly #byAsset: ReadonlyMap<string, Source>;
  readonly #film: Film;
  readonly #made = new Map<string, Made>();
  readonly #traces = new Map<string, Trace>();
  /** Ids of the items that are written, by the id of their first clip. */
  readonly #names = new Map<string, string>();
  readonly #taken = new Set<string>();
  readonly #levels = new Map<string, Level>();
  readonly #dropped = new Set<string>();
  readonly #lost = new Set<string>();
  /** Empty screens where the main track shows nothing. */
  readonly #gaps = new Set<string>();
  #tail: string | null = null;
  /** True once the usual order of what lies in front of each other turned out to be wrong. */
  #isLayered = false;
  /** The clips of every item in the current attempt. */
  #clips = new Map<string, Clip[]>();
  /** Where the shots of the current attempt begin on the timeline, and where the last one ends. */
  #starts = new Map<string, number>();
  #end = 0;
  /** The same shots as they will lie. */
  #shots: PlacedShot[] = [];

  constructor(document: ProjectDocument, sources: SourceMap, version: MadeVersion | null) {
    this.#document = document;
    this.#fps = document.settings.fps;
    this.#version = version;
    this.#heard = sources;
    this.#captions = this.#captionsNow();
    this.#sources = withWordings(sources, this.#captions);
    const clips = document.tracks.flatMap((track) => track.clips);
    const used = new Set(clips.map(assetOf));
    for (const name of SOUND_EFFECTS) if (used.has(soundEffectId(name))) this.#sources.set(name, soundEffectSource(name));
    this.#byAsset = new Map([...this.#sources.values()].map((source) => [source.assetId, source]));

    this.#film = filmOf(document, this.#byAsset);
    for (const clip of clips) if (clip.kind !== 'text' && !this.#byAsset.has(clip.assetId)) this.#lost.add(version?.items[clip.id] ?? clip.id);
    if (version) this.#compare(version, filmOf(version.document, this.#byAsset));
  }

  run(): Described {
    for (let round = 1; ; round += 1) {
      const { plan, wrong } = this.#attempt();
      if (wrong.length === 0) return this.#result(plan);
      if (round === MOST_ROUNDS) {
        for (const id of wrong) this.#lost.add(id);
        return this.#result(plan);
      }
      for (const id of wrong) this.#raise(id);
    }
  }

  #result(plan: Plan): Described {
    const ids = plan.shots.map(({ id }) => id);
    const before = (this.#version?.plan.shots ?? []).map(({ id }) => id).filter((id) => ids.includes(id));
    const isChanged = (id: string) => {
      const made = this.#made.get(id);
      // Nobody put the gaps there on purpose, and whatever only followed a shot is still what the director wanted.
      return made ? !isUntouched(made) && this.#levelOf(id) !== 'kept' : !this.#gaps.has(id);
    };
    return {
      plan,
      changed: PLAN_LISTS.flatMap((list) => (plan[list] ?? []).map(({ id }) => id)).filter(isChanged),
      removed: [...this.#made].filter(([, { now }]) => now.length === 0).map(([id]) => id),
      isReordered: before.join() !== ids.filter((id) => before.includes(id)).join(),
      tail: this.#tail,
      lost: [...this.#lost],
    };
  }

  /* ---------------------------------------------------------------- */
  /* What was there before                                             */
  /* ---------------------------------------------------------------- */

  #compare({ plan, items }: MadeVersion, before: Film): void {
    for (const list of PLAN_LISTS) {
      for (const item of plan[list] ?? []) {
        this.#made.set(item.id, { list, item, before: [], now: [] });
        // Names of the director are not free for anything else.
        this.#taken.add(item.id);
      }
    }
    const old = clipsOf(before);
    for (const placed of old) this.#made.get(items[placed.clip.id] ?? '')?.before.push(placed);
    const known = new Map(old.map(({ clip }) => [clip.id, clip]));
    for (const placed of clipsOf(this.#film)) {
      const same = known.get(placed.clip.id);
      const partner = same ?? partnerOf(placed.clip, [...known.values()]);
      const made = partner && this.#made.get(items[partner.id] ?? '');
      if (!made) continue;
      this.#traces.set(placed.clip.id, { item: made.item, list: made.list, clip: partner });
      // A copy is something new, whatever it was copied from.
      if (same) made.now.push(placed);
    }
    for (const [id, made] of this.#made) {
      const [first] = made.now;
      if (!first) continue;
      this.#names.set(first.clip.id, id);
      if (isUntouched(made) || mayHaveFollowed(made)) this.#levels.set(id, 'kept');
      else if (picturesOf(made).length > 1) this.#levels.set(id, 'apart');
      else if (first.place === made.before[0]!.place && isSameTime(first.clip, made.before[0]!.clip)) this.#levels.set(id, 'retouched');
    }
  }

  #levelOf(id: string): Level {
    return this.#levels.get(id) ?? 'rewritten';
  }

  /** Writes an item down more exactly the next time, or gives it up. */
  #raise(id: string): void {
    const made = this.#made.get(id);
    const next = LEVELS[LEVELS.indexOf(this.#levelOf(id)) + 1];
    if (next) this.#levels.set(id, made && picturesOf(made).length > 1 ? 'apart' : next);
    else {
      this.#dropped.add(id);
      this.#lost.add(id);
    }
  }

  /** The id under which something is written. It stays the same from attempt to attempt. */
  #nameFor(key: string, wished: string): string {
    const known = this.#names.get(key);
    if (known) return known;
    let name = wished;
    for (let number = 2; this.#taken.has(name); number += 1) name = `${wished.slice(0, 28)}-${number}`;
    this.#names.set(key, name);
    this.#taken.add(name);
    return name;
  }

  #nameOf(clip: Clip, fallback: string): string {
    return this.#nameFor(clip.id, this.#traces.get(clip.id)?.item.id ?? fallback);
  }

  /* ---------------------------------------------------------------- */
  /* Writing and checking                                              */
  /* ---------------------------------------------------------------- */

  /** A plan, and the ids of what would come out differently from what is on the timeline. */
  #attempt(): { plan: Plan; wrong: string[] } {
    this.#clips = new Map();
    this.#starts = new Map();
    const { settings, name, look } = this.#document;
    const made = this.#version?.plan;
    const plan: Plan = {
      ...{ title: name, story: made?.story ?? '', format: { aspect: settings.aspect, fps: settings.fps }, language: settings.language },
      ...(settings.background !== '#000000' && { background: settings.background }),
      ...(made?.shotVolume !== undefined && { shotVolume: made.shotVolume }),
      shots: this.#mainTrack(),
      // Where words begin and end, and how loud a voice is, depends on them as well.
      ...(this.#captions && { captions: this.#captions }),
    };
    // The beats of music that stays where it is decide how long some shots are.
    const music = (made?.music ?? []).filter(({ id }) => ['kept', 'retouched'].includes(this.#levels.get(id) ?? ''));
    const misjudged = this.#place({ ...plan, music });
    if (misjudged.length > 0) return { plan, wrong: misjudged };

    const [overlays, titles] = [this.#overlays(), this.#titles()];
    const heard = this.#sounds();
    const outOfStep = this.#place({ ...plan, music: heard.music });
    if (outOfStep.length > 0) return { plan, wrong: outOfStep };
    if (overlays.length > 0) plan.overlays = overlays;
    if (titles.length > 0) plan.titles = titles;
    if (heard.music.length > 0) plan.music = heard.music;
    if (heard.others.length > 0) plan.sounds = heard.others;
    if (look) plan.look = changedFields({ ...look, letterbox: look.letterbox ?? undefined }, { ...NEUTRAL_LOOK, letterbox: undefined });

    const { result: compiled, wrong } = this.#check(plan, (parsed) => compilePlan(parsed, { sources: this.#sources }));
    if (!compiled) return { plan, wrong };
    const different = this.#differences(compiled);
    if (different.length === 0 && !this.#isLayered && this.#isStackedDifferently(compiled)) {
      this.#isLayered = true;
      return this.#attempt();
    }
    return { plan, wrong: different };
  }

  /** Finds out where the shots will lie. Returns the ids of those that would be shorter or longer than on the timeline. */
  #place(plan: Plan): string[] {
    const { result, wrong } = this.#check(plan, (parsed) => placeShots(parsed, { sources: this.#sources }, this.#starts));
    if (!result) return wrong;
    this.#shots = result;
    const ends = [...this.#starts.values(), this.#end].slice(1);
    return result.filter(({ end }, index) => end !== ends[index]).map(({ shot }) => shot.id);
  }

  /** What becomes of a plan, or the ids of the items that keep it from becoming anything. */
  #check<Result>(plan: Plan, work: (plan: Plan) => Result): { result: Result | null; wrong: string[] } {
    const parsed = planSchema.safeParse(plan);
    let named: string[] = [];
    let failure: Error | undefined;
    if (parsed.success) {
      try {
        return { result: work(plan), wrong: [] };
      } catch (error) {
        if (!(error instanceof PlanProblems)) throw error;
        failure = error;
        named = error.problems.map((problem) => problem.split(':')[0]!).filter((id) => this.#clips.has(id) || this.#made.has(id));
      }
    } else {
      failure = parsed.error;
      named = parsed.error.issues.flatMap(({ path: [list, index] }) => {
        const items = PLAN_LISTS.some((name) => name === list) ? plan[list as PlanList] : undefined;
        return items?.[Number(index)]?.id ?? [];
      });
    }
    if (named.length === 0) throw failure;
    return { result: null, wrong: [...new Set(named)] };
  }

  /** Ids of the items that would look, sound or lie differently. */
  #differences(compiled: Compiled): string[] {
    const made = new Map<string, Clip[]>();
    for (const { clip } of clipsOf(filmOf(compiled.document, this.#byAsset))) {
      const id = compiled.items[clip.id]!;
      made.set(id, [...(made.get(id) ?? []), clip]);
    }
    const wrong = [...this.#clips].filter(([id, clips]) => !areAlike(clips, made.get(id) ?? [])).map(([id]) => id);
    // Everything else hangs on the shots, so they have to be right first. One with a wrong length moves all others after it.
    const shots = wrong.filter((id) => this.#starts.has(id));
    const misjudged = shots.filter((id) => lengthOf(this.#clips.get(id)!) !== lengthOf(made.get(id) ?? []));
    return [misjudged, shots, wrong].find((ids) => ids.length > 0) ?? [];
  }

  #isStackedDifferently({ document, items }: Compiled): boolean {
    const height = new Map<string, number>();
    for (const [index, track] of document.tracks.filter(({ kind }) => kind === 'video').toReversed().entries()) {
      for (const clip of track.clips) height.set(items[clip.id]!, index);
    }
    const front = [...this.#titlesOnMain(), ...this.#film.front].flatMap(({ clip, layer }) => {
      const at = height.get(this.#names.get(this.#isScreen(clip) ? textOf(clip) : clip.id) ?? '');
      return at === undefined ? [] : [{ clip, layer, at }];
    });
    return front.some((a, index) =>
      front.slice(index + 1).some((b) => {
        const areTogether = a.clip.start < clipEnd(b.clip) && b.clip.start < clipEnd(a.clip);
        return areTogether && Math.sign(a.layer - b.layer) !== Math.sign(a.at - b.at);
      }),
    );
  }

  /* ---------------------------------------------------------------- */
  /* Shots                                                             */
  /* ---------------------------------------------------------------- */

  #mainTrack(): Shot[] {
    const shots: Shot[] = [];
    let cursor = 0;
    const add = (shot: Shot, end: number) => {
      shots.push(shot);
      this.#starts.set(shot.id, cursor);
      cursor = end;
    };
    const blank = (id: string, frames: number, change: Partial<Shot> = {}) => {
      add({ id, source: BLANK, out: this.#seconds(frames), why: BY_HAND, ...change }, cursor + frames);
    };
    const gap = (name: string, frames: number, why: string): string => {
      const id = this.#nameFor(`${name}/${cursor}`, name);
      this.#gaps.add(id);
      blank(id, frames, { why });
      return id;
    };
    const clips = this.#film.main;
    for (let index = 0; index < clips.length; ) {
      const clip = clips[index]!;
      if (clip.start > cursor) gap('gap', clip.start - cursor, NO_PICTURE);
      const isCut = index > 0 && clipEnd(clips[index - 1]!) === clip.start;
      const trace = this.#traces.get(clip.id);
      const made = trace?.list === 'shots' ? this.#made.get(trace.item.id)! : null;
      if (made && this.#names.get(clip.id) === made.item.id && this.#levelOf(made.item.id) === 'kept') {
        const { transition, ...shot } = made.item as Shot;
        index += picturesOf(made).length;
        add({ ...shot, ...(transition && isCut && clip.transition && { transition }) }, clipEnd(clips[index - 1]!));
        this.#clips.set(shot.id, made.now.map((placed) => placed.clip));
        continue;
      }
      index += 1;
      const edges = { ...this.#transitionOf(clip, isCut), ...this.#fadesOf(clip) };
      if (clip.kind === 'text' || this.#dropped.has(this.#nameOf(clip, 'shot'))) {
        // A text in this place is a title in front of an empty screen.
        const id = clip.kind !== 'text' || made ? this.#nameOf(clip, 'shot') : this.#nameFor(`${clip.id}/screen`, 'screen');
        blank(id, clip.duration, { ...(made && { why: (made.item as Shot).why }), ...edges });
        if (clip.kind === 'text' && !isTitle(clip)) this.#clips.set(id, [clip]);
        continue;
      }
      add({ ...this.#shot(clip), ...edges }, clipEnd(clip));
    }
    this.#tail = this.#film.length > cursor ? gap('end', this.#film.length - cursor, REST_GOES_ON) : null;
    if (shots.length === 0) gap('end', 2, NO_PICTURE);
    this.#end = cursor;
    return shots;
  }

  #shot(clip: MediaPicture): Shot {
    const trace = this.#traces.get(clip.id);
    const id = this.#nameOf(clip, 'shot');
    const level = this.#levelOf(id);
    const item = trace?.list === 'shots' ? (trace.item as Shot) : null;
    // As long as nothing speaks against it, the shot itself says how its sound goes on outside of the picture.
    const beside = item?.id === id && level !== 'apart' ? this.#made.get(id)!.now.filter(({ place }) => place === 'sound').map((placed) => placed.clip) : [];
    this.#clips.set(id, [clip, ...beside]);

    const speed = speedOf(clip);
    const isPaced = clip.kind === 'video' && speed !== 1;
    // The sound of a slow or fast shot can run beside it at its own speed. Then the picture itself is silent.
    const hasOwnPace = isPaced && isSilent(clip) && beside.some((sound) => speedOf(sound) !== speed);
    const isSameVolume = level === 'retouched' && isAsLoud(clip, trace!.clip);
    const volume = hasOwnPace || isSameVolume ? item?.volume : this.#volumeOf(clip);
    const times =
      level === 'retouched' && item
        ? pick(item, SHOT_TIMES)
        : {
            ...this.#range(clip),
            ...(isPaced && { speed }),
            ...(clip.kind === 'video' && { exact: true }),
            ...(beside.length > 0 && item ? pick(item, ['soundLead', 'soundTail', 'naturalSound']) : isPaced && !isSilent(clip) && { naturalSound: false }),
          };
    return {
      ...{ id, source: this.#label(clip), ...times, why: this.#whyOf(trace), ...this.#picture(clip, 'shots', trace, times) },
      ...(volume !== undefined && volume !== (this.#version?.plan.shotVolume ?? 1) && { volume }),
      ...(isPlayingClip(clip) && clip.duck !== 1 && { duck: clip.duck }),
    };
  }

  #whyOf(trace: Trace | undefined): string {
    return (trace && 'why' in trace.item && trace.item.why) || BY_HAND;
  }

  #transitionOf(clip: Clip, isCut: boolean): Pick<Shot, 'transition'> {
    if (!isCut || !isVisualClip(clip) || !clip.transition) return {};
    const { kind, duration, direction } = clip.transition;
    return { transition: { kind, seconds: this.#seconds(duration), direction } };
  }

  /* ---------------------------------------------------------------- */
  /* Everything else                                                   */
  /* ---------------------------------------------------------------- */

  /** Somebody wrote on an empty screen. The shot keeps its name, so the text needs another one. */
  #isScreen(clip: Clip): boolean {
    return clip.kind === 'text' && this.#traces.get(clip.id)?.list === 'shots';
  }

  /** The items of one list, those of the director first and in their order. */
  #items<C extends Clip, Item extends AnyItem>(
    clips: ReadonlyArray<{ clip: C; layer?: number }>,
    list: PlanList,
    fallback: string,
    write: (clip: C, context: { id: string; item: Item | null; before: Clip | null; level: Level }) => Item,
  ): Item[] {
    const written = clips.flatMap(({ clip, layer }): Item[] => {
      const trace = this.#traces.get(clip.id);
      const id = this.#isScreen(clip) ? this.#nameFor(textOf(clip), fallback) : this.#nameOf(clip, fallback);
      if (this.#dropped.has(id)) return [];
      this.#clips.set(id, [clip]);
      const level = this.#levelOf(id);
      const item = trace?.list === list ? (trace.item as Item) : null;
      const result = item?.id === id && level === 'kept' ? item : write(clip, { id, item, before: item && trace!.clip, level });
      return [this.#isLayered && layer !== undefined ? { ...result, layer } : result];
    });
    const order = new Map([...this.#made.keys()].map((id, index) => [id, index]));
    return written.toSorted((a, b) => (order.get(a.id) ?? order.size) - (order.get(b.id) ?? order.size));
  }

  #overlays(): Overlay[] {
    const clips = this.#film.front.flatMap(({ clip, layer }) => (clip.kind === 'text' ? [] : [{ clip, layer }]));
    return this.#items<MediaPicture, Overlay>(clips, 'overlays', 'overlay', (clip, { id, item, before, level }) => {
      const trace = this.#traces.get(clip.id);
      const { out, ...range } = this.#range(clip);
      const until = item?.until && level !== 'apart' && this.#endingAt(clipEnd(clip));
      const times =
        level === 'retouched' && item
          ? pick(item, OVERLAY_TIMES)
          : { ...range, ...(until ? { until } : { out }), ...(speedOf(clip) !== 1 && { speed: speedOf(clip) }), start: this.#anchorAt(clip.start) };
      const volume = (level === 'retouched' && isAsLoud(clip, before!) ? item?.volume : this.#volumeOf(clip)) ?? 0;
      const picture = this.#picture(clip, 'overlays', trace, times);
      return {
        ...{ id, source: this.#label(clip), ...(times as Pick<Overlay, 'start'>), why: this.#whyOf(trace), ...picture },
        ...(!picture.placed && clip.layout.opacity !== 1 && { opacity: clip.layout.opacity }),
        ...(item?.layer !== undefined && { layer: item.layer }),
        ...(volume !== 0 && { volume }),
        ...(isPlayingClip(clip) && clip.duck !== 1 && { duck: clip.duck }),
        ...this.#fadesOf(clip),
      };
    });
  }

  #titlesOnMain(): Array<{ clip: TextClip; layer: number }> {
    return this.#film.main.filter(isTitle).map((clip) => ({ clip, layer: 0 }));
  }

  #titles(): Title[] {
    const { width, height } = ASPECT_RATIOS[this.#document.settings.aspect];
    const { across, down } = letterboxBars(this.#document.look?.letterbox ?? null, width, height);
    const clips = [...this.#titlesOnMain(), ...this.#film.front.flatMap(({ clip, layer }) => (isTitle(clip) ? [{ clip, layer }] : []))];
    return this.#items<TextClip, Title>(clips, 'titles', 'title', (clip, { id, item, level }) => {
      const { layout, style, animation, text } = clip;
      const until = item?.until && level !== 'apart' && this.#endingAt(clipEnd(clip));
      const times =
        level === 'retouched' && item
          ? pick(item, ['start', 'seconds', 'until'])
          : { start: this.#anchorAt(clip.start), ...(until ? { until } : { seconds: this.#seconds(clip.duration) }) };
      const [x, y] = [((layout.x + 0.5) * width - across) / (width - 2 * across), ((layout.y + 0.5) * height - down) / (height - 2 * down)];
      return {
        ...{ id, text, ...times },
        ...changedFields({ x: round(x), y: round(y) }, { x: 0.5, y: 0.5 }),
        ...changedFields({ ...style, size: round(sizeOf(clip)) }, DEFAULT_TEXT_STYLE),
        ...changedFields({ animation, opacity: layout.opacity, rotate: layout.rotation }, { animation: 'fade', opacity: 1, rotate: 0 }),
        ...(item?.layer !== undefined && { layer: item.layer }),
        ...{ fadeIn: this.#seconds(clip.fadeIn), fadeOut: this.#seconds(clip.fadeOut) },
      };
    });
  }

  #sounds(): { music: PlanSound[]; others: PlanSound[] } {
    const listOf = (clip: AudioClip) => this.#traces.get(clip.id)?.list;
    // Some sounds are taken care of by the shot they belong to.
    const clips = this.#film.sounds.filter((clip) => {
      const trace = this.#traces.get(clip.id);
      return trace?.list !== 'shots' || !this.#clips.get(trace.item.id)?.includes(clip);
    });
    const isForMusic = (clip: AudioClip) => listOf(clip) === 'music' || (listOf(clip) === undefined && isMusic(this.#byAsset.get(clip.assetId)!));
    const write = (list: 'music' | 'sounds', wanted: AudioClip[]) =>
      this.#items<AudioClip, PlanSound>(wanted.map((clip) => ({ clip })), list, list === 'music' ? 'music' : 'sound', (clip, { id, item, before, level }) => {
        const volume = level === 'retouched' && item && isAsLoud(clip, before!) ? item.volume : this.#volumeOf(clip);
        return {
          ...{ id, source: this.#label(clip), ...(level === 'retouched' && item ? pick(item, SOUND_TIMES) : this.#soundTimes(clip)) },
          ...(volume !== undefined && volume !== 1 && { volume }),
          ...{ duck: clip.duck, fadeIn: this.#seconds(clip.fadeIn), fadeOut: this.#seconds(clip.fadeOut) },
        };
      });
    return { music: write('music', clips.filter(isForMusic)), others: write('sounds', clips.filter((clip) => !isForMusic(clip))) };
  }

  #soundTimes(clip: AudioClip): Pick<PlanSound, (typeof SOUND_TIMES)[number]> {
    const { hit } = this.#byAsset.get(clip.assetId)!;
    const from = clip.sourceStart / this.#fps;
    const lead = hit !== undefined && from < hit ? Math.round(((hit - from) / clip.speed) * this.#fps) : 0;
    return {
      ...(from > 0 && { in: round(from, 5) }),
      ...(clipEnd(clip) < this.#film.length && { seconds: this.#seconds(clip.duration) }),
      ...{ start: this.#anchorAt(clip.start + lead), ...(clip.speed !== 1 && { speed: clip.speed }) },
    };
  }

  #captionsNow(): PlanCaptions | null {
    const { captions, settings } = this.#document;
    if (!captions || captions.hidden) return null;
    const made = this.#version?.plan.captions;
    // Those that were switched off at that time are not in the plan.
    const before = made && this.#version?.document.captions;
    const isSameStyle = before && isSameJson(captions.style, before.style);
    const [now, usual] = [captions.style, captionStyleOf(settings.aspect)].map(({ wordsAtOnce, highlight, ...style }) => ({
      ...{ ...style, wordsAtOnce: wordsAtOnce ?? undefined, highlight: highlight ?? undefined },
    }));
    const style = isSameStyle ? made?.style : changedFields(now!, usual!);

    const wordings = new Map((made?.lines ?? []).map((line) => [`${line.source}/${line.line}`, line]));
    const [texts, old] = [captions.lines, before?.lines ?? []].map((lines) => new Map(lines.map(({ id, text }) => [id, text])));
    const spoken = new Set<string>();
    const isAudible = audibleLines(this.#document, this.#heard);
    for (const source of this.#heard.values()) {
      // The sound of other footage was switched on later, so what is said there still gets its captions.
      const isCaptioned = !before || captions.lines.some(({ assetId }) => assetId === source.assetId);
      for (const [index, line] of (source.listening?.lines ?? []).entries()) {
        const key = `${source.label}/${index + 1}`;
        spoken.add(key);
        const ids = captionIdsOf(source, index).filter((id) => texts!.has(id) || old!.has(id));
        if (ids.length === 0) {
          const isLeftOut = isCaptioned && !made?.translated && isSure(line) && isAudible(source, line);
          if (isLeftOut && !wordings.has(key)) wordings.set(key, { source: source.label, line: index + 1, text: '' });
          continue;
        }
        const textIn = (lines: ReadonlyMap<string, string>) => ids.flatMap((id) => lines.get(id) ?? []).join(' ');
        const heard = isSure(line) ? line.words.map((word) => word.text).join(' ') : '';
        const text = textIn(texts!);
        if (text !== (before ? textIn(old!) : heard)) wordings.set(key, { source: source.label, line: index + 1, text });
      }
    }
    // Footage can be gone, and its transcript with it.
    const lines = [...wordings].filter(([key]) => spoken.has(key)).map(([, line]) => line);
    return {
      ...(style && Object.keys(style).length > 0 && { style }),
      ...(lines.length > 0 && { lines }),
      ...(made?.translated !== undefined && { translated: made.translated }),
    };
  }

  /* ---------------------------------------------------------------- */
  /* Fields                                                            */
  /* ---------------------------------------------------------------- */

  #label(clip: MediaPicture | AudioClip): string {
    return this.#byAsset.get(clip.assetId)!.label;
  }

  #seconds(frames: number): number {
    return round(frames / this.#fps, 5);
  }

  /** Second of its source with which a picture starts. Photos have a clock too, and it begins early enough for everything that happens to them. */
  #clockOf(clip: MediaPicture, times?: { in?: number }): number {
    if (clip.kind === 'video') return clip.sourceStart / this.#fps;
    return times ? (times.in ?? 0) : Math.max(0, ...clip.effects.map(({ at }) => -at)) / this.#fps;
  }

  #range(clip: MediaPicture): { in?: number; out: number } {
    const from = this.#clockOf(clip);
    const range = { in: round(from, 5), out: round(from + (clip.duration * speedOf(clip)) / this.#fps, 5) };
    return clip.kind === 'image' && from === 0 ? { out: range.out } : range;
  }

  /** The shot that is on screen at a frame, and the second it shows. */
  #anchorAt(frame: number): Anchor {
    const { shot, pieces, start, speed } = this.#shots.find(({ end }) => frame < end) ?? this.#shots.at(-1)!;
    if (frame <= start) return { shot: shot.id };
    const piece = pieces.findLast((one) => one.start <= frame) ?? pieces[0]!;
    return { shot: shot.id, second: round(piece.from + ((frame - piece.start) * speed) / this.#fps) };
  }

  #endingAt(frame: number): Anchor | undefined {
    const placed = this.#shots.find(({ end }) => end === frame);
    return placed && { shot: placed.shot.id };
  }

  #fadesOf(clip: Clip): { fadeIn?: number; fadeOut?: number } {
    return {
      ...(clip.fadeIn > 0 && { fadeIn: this.#seconds(clip.fadeIn) }),
      ...(clip.fadeOut > 0 && { fadeOut: this.#seconds(clip.fadeOut) }),
    };
  }

  /** The volume before the level of the source is evened out. Nothing when there is no sound anyway. */
  #volumeOf(clip: MediaPicture | AudioClip): number | undefined {
    const source = this.#byAsset.get(clip.assetId)!;
    if (clip.kind === 'image' || !hasSound(source)) return undefined;
    if (isSilent(clip)) return 0;
    const range = [clip.sourceStart / this.#fps, (clip.sourceStart + clip.duration * clip.speed) / this.#fps] as const;
    const volume = Math.max(LEAST_VOLUME, round(clip.volume / levelGain(source, [...range]), 3));
    return Math.min(MOST_VOLUME, Math.abs(volume - 1) < 0.004 ? 1 : volume);
  }

  #picture(clip: MediaPicture, list: 'shots' | 'overlays', trace: Trace | undefined, times: { in?: number }): Partial<PictureItem> {
    const { pane, color, effects } = clip;
    const [from, speed] = [this.#clockOf(clip, times), speedOf(clip)];
    const lasting = effects.flatMap(({ kind, amount, at, duration }) => {
      // The clock of the source starts at 0, so what began before that is only written down for as long as it lasts.
      const second = Math.max(0, round(from + (at * speed) / this.#fps));
      const left = duration === null ? null : duration + Math.min(0, at + Math.round((from / speed) * this.#fps));
      if (left !== null && left < 1) return [];
      return [{ kind, amount, ...(at !== 0 && !(at < 0 && duration === null) && { second }), ...(left !== null && { seconds: this.#seconds(left) }) }];
    });
    return {
      ...this.#camera(clip, list, trace),
      ...(color && { color: changedFields(color, NEUTRAL_COLOR) }),
      ...(lasting.length > 0 && { effects: lasting }),
      ...(pane && { box: { x: pane.x, y: pane.y, width: pane.width, height: pane.height, ...(pane.radius > 0 && { radius: pane.radius }) } }),
    };
  }

  #camera(clip: MediaPicture, list: 'shots' | 'overlays', trace: Trace | undefined): Partial<PictureItem> {
    const { layout, motion } = clip;
    // Only overlays have words for a picture that shines through.
    const isSolid = list === 'overlays' || layout.opacity === 1;
    // In a frame of another shape the same words would show another part of the picture.
    const isSameFrame = trace && 'pane' in trace.clip && isSameJson(clip.pane, trace.clip.pane);
    if (isSameFrame && (trace.list === 'shots' || trace.list === 'overlays') && isSolid && isSameCamera(clip, trace.clip)) {
      const { zoom, path, placed, ...item } = trace.item as PictureItem;
      const made = this.#made.get(trace.item.id)!;
      const part = made.before.filter(({ clip: old }) => isVisualClip(old)).findIndex(({ clip: old }) => old.id === trace.clip.id);
      // Every other piece of a shot that was tightened can be closer.
      const punch = part % 2 === 1 && 'punch' in item ? (item.punch ?? 0) : 0;
      const closer = punch > 0 ? round((zoom ?? 1) * (1 + punch)) : zoom;
      if (punch === 0 || (!path && !placed && closer! <= 5)) {
        return { ...pick(item, ['fit', 'subject', 'focus', 'rotate', 'move']), ...defined({ zoom: closer, path, placed }) };
      }
    }
    const { opacity: _, fit, ...rest } = layout;
    const { opacity: __, fit: ___, ...usual } = DEFAULT_LAYOUT;
    if (motion === null && fit !== 'cover' && isSolid && isSameJson(rest, usual)) {
      return { fit: fit === 'blur' ? 'blur' : 'whole' };
    }
    return { placed: { layout, ...(motion && { motion }) } };
  }
}

/* ------------------------------------------------------------------ */
/* What there is to see and to hear                                    */
/* ------------------------------------------------------------------ */

/** A film without its tracks: what they switch off is gone, and what has no sound is silent. */
interface Film {
  main: VisualClip[];
  /** Everything in front of the main track. Higher layers lie in front. */
  front: Array<{ clip: VisualClip; layer: number }>;
  sounds: AudioClip[];
  length: number;
}

interface Placed {
  clip: Clip;
  place: 'main' | 'front' | 'sound';
}

function filmOf(document: ProjectDocument, sources: ReadonlyMap<string, Source>): Film {
  const film: Film = { main: [], front: [], sounds: [], length: documentDuration(document) };
  const isKnown = (clip: Clip) => clip.kind === 'text' || sources.has(clip.assetId);
  const silenced = <C extends Clip>(clip: C, isTrackMuted: boolean): C => {
    if (!isPlayingClip(clip) || !(isTrackMuted || !isKnown(clip) || !hasSound(sources.get(clip.assetId)!))) return clip;
    return { ...clip, muted: true };
  };
  const pictures = document.tracks.filter(({ kind }) => kind === 'video').toReversed();
  for (const [layer, { clips, hidden, muted }] of pictures.entries()) {
    for (const clip of clips) {
      if (clip.kind === 'audio') continue;
      const seen = silenced(clip, muted);
      const isSeen = isKnown(clip) && !hidden;
      if (layer === 0) film.main.push(isSeen ? seen : emptyScreen(clip));
      else if (isSeen) film.front.push({ clip: seen, layer });
      // A hidden track can still be heard.
      if (!isSeen && isKnown(clip) && seen.kind === 'video' && !isSilent(seen)) film.sounds.push({ ...soundOf(seen), id: `${clip.id}/sound` });
    }
  }
  for (const { clips, muted } of document.tracks.filter(({ kind }) => kind === 'audio')) {
    for (const clip of clips) if (clip.kind === 'audio' && isKnown(clip)) film.sounds.push(silenced(clip, muted));
  }
  return film;
}

const clipsOf = ({ main, front, sounds }: Film): Placed[] => [
  ...main.map((clip): Placed => ({ clip, place: 'main' })),
  ...front.map(({ clip }): Placed => ({ clip, place: 'front' })),
  ...sounds.map((clip): Placed => ({ clip, place: 'sound' })),
];

const picturesOf = ({ now }: Made) => now.filter(({ clip }) => isVisualClip(clip));

function emptyScreen({ id, start, duration }: Clip): TextClip {
  return {
    ...{ kind: 'text', id, start, duration, fadeIn: 0, fadeOut: 0, layout: DEFAULT_LAYOUT, motion: null, transition: null },
    ...{ text: ' ', style: DEFAULT_TEXT_STYLE, animation: 'none' },
  };
}

const isTitle = (clip: Clip): clip is TextClip => clip.kind === 'text' && clip.text.trim() !== '';
const textOf = ({ id }: Clip) => `${id}/text`;
/** Larger than this no title fits into the picture anyway. */
const sizeOf = ({ style, layout }: TextClip) => Math.min(LARGEST_TITLE, style.size * layout.scale);
const lengthOf = (clips: readonly Clip[]) => clips.filter(isVisualClip).reduce((sum, { duration }) => sum + duration, 0);
const isSilent = (clip: MediaPicture | AudioClip) => clip.muted || clip.volume < LEAST_VOLUME;

/* ------------------------------------------------------------------ */
/* Comparing                                                           */
/* ------------------------------------------------------------------ */

/** True when all clips of an item are as they were, even if they moved together. */
function isUntouched({ before, now }: Made): boolean {
  if (before.length !== now.length || now.length === 0) return false;
  const others = new Map(now.map((placed) => [placed.clip.id, placed]));
  const offset = (others.get(before[0]!.clip.id)?.clip.start ?? 0) - before[0]!.clip.start;
  return before.every(({ clip, place }) => {
    const other = others.get(clip.id);
    return other?.place === place && isSameJson(other.clip, { ...clip, start: clip.start + offset });
  });
}

/** True when only times differ, which can come from a change of the shot that it hangs on. Then the same words are still right. */
function mayHaveFollowed({ list, before, now }: Made): boolean {
  const others = new Map(now.map((placed) => [placed.clip.id, placed]));
  return (
    before.length === now.length &&
    before.every(({ clip, place }) => {
      const other = others.get(clip.id);
      if (other?.place !== place) return false;
      const { start, duration, fadeIn, fadeOut } = clip;
      const times = {
        ...{ duration, fadeIn, fadeOut },
        ...(isPlayingClip(clip) && { sourceStart: clip.sourceStart }),
      };
      const isShot = list === 'shots' && isVisualClip(clip);
      return isSameJson({ ...other.clip, start, ...(!isShot && times) }, clip);
    })
  );
}

/** Cutting a clip in two gives the second half a new id. It still shows the same shot. */
function partnerOf(clip: Clip, others: readonly Clip[]): Clip | undefined {
  if (clip.kind === 'text') return undefined;
  return others.find(
    (other) =>
      other.kind === clip.kind &&
      assetOf(other) === clip.assetId &&
      speedOf(other) === speedOf(clip) &&
      (clip.kind === 'audio' || isSameCamera(clip, other)) &&
      (clip.kind === 'image' || isSameStretch(clip, other)),
  );
}

function isSameStretch(a: Clip, b: Clip): boolean {
  if (!isPlayingClip(a) || !isPlayingClip(b)) return false;
  return a.sourceStart < b.sourceStart + b.duration * b.speed && b.sourceStart < a.sourceStart + a.duration * a.speed;
}

function isSameTime(a: Clip, b: Clip): boolean {
  if (a.kind !== b.kind || a.duration !== b.duration || speedOf(a) !== speedOf(b)) return false;
  return !isPlayingClip(a) || !isPlayingClip(b) || a.sourceStart === b.sourceStart;
}

const isAsLoud = (a: Clip, b: Clip) =>
  isPlayingClip(a) && isPlayingClip(b) && a.assetId === b.assetId && a.volume === b.volume && a.muted === b.muted;

/** The same crop and the same way of the camera. Trimming and other speeds move or stretch its times, and nothing else. */
function isSameCamera(a: MediaPicture, b: Clip): boolean {
  return isVisualClip(b) && isSameJson(a.layout, b.layout) && isSameWay(a.motion, b.motion);
}

function isSameWay(a: Motion | null, b: Motion | null): boolean {
  if (!a || !b) return a === b;
  if (a.easing !== b.easing || a.keys.length !== b.keys.length) return false;
  const [first, last] = [a.keys[0]!, a.keys.at(-1)!];
  const [from, to] = [b.keys[0]!, b.keys.at(-1)!];
  const stretch = to.at === from.at ? 1 : (last.at - first.at) / (to.at - from.at);
  return a.keys.every((key, index) => {
    const other = b.keys[index]!;
    const isThere = Math.abs(first.at + (other.at - from.at) * stretch - key.at) <= 1;
    return isThere && key.x === other.x && key.y === other.y && key.scale === other.scale;
  });
}

function areAlike(before: readonly Clip[], after: readonly Clip[]): boolean {
  const inOrder = (clips: readonly Clip[]) => clips.toSorted((a, b) => Number(a.kind === 'audio') - Number(b.kind === 'audio') || a.start - b.start);
  const others = inOrder(after);
  return before.length === after.length && inOrder(before).every((clip, index) => isAlike(clip, others[index]!));
}

/** True when nobody could tell the clips apart. Crops are left out, because they depend on where the subjects are found. */
function isAlike(a: Clip, b: Clip): boolean {
  if (a.kind !== b.kind || a.start !== b.start || a.duration !== b.duration || a.fadeIn !== b.fadeIn || a.fadeOut !== b.fadeOut) return false;
  if (assetOf(a) !== assetOf(b)) return false;
  if (isPlayingClip(a) && isPlayingClip(b)) {
    if (Math.abs(a.speed - b.speed) > 1e-3 || Math.abs(a.sourceStart - b.sourceStart) > (a.speed === 1 ? 0 : 0.02)) return false;
    if (isSilent(a) !== isSilent(b)) return false;
    if (!isSilent(a) && (Math.abs(a.volume - b.volume) > 0.01 + a.volume * 0.01 || Math.abs(a.duck - b.duck) > 1e-3)) return false;
  }
  if (a.kind === 'text' && b.kind === 'text') {
    if (!isTitle(a) && !isTitle(b)) return true;
    const isNear = Math.abs(a.layout.x - b.layout.x) < 1e-3 && Math.abs(a.layout.y - b.layout.y) < 1e-3;
    const isAsLarge = Math.abs(sizeOf(a) - sizeOf(b)) < 1e-3;
    const isTurned = a.layout.rotation === b.layout.rotation && a.layout.opacity === b.layout.opacity;
    const [look, other] = [a, b].map(({ style, text, animation }) => ({ ...style, size: 0, text, animation }));
    return isNear && isAsLarge && isTurned && isSameJson(look, other) && !a.motion;
  }
  if ((a.kind === 'video' || a.kind === 'image') && (b.kind === 'video' || b.kind === 'image')) {
    const strengthOf = (clip: MediaPicture, frame: number) =>
      EFFECT_KINDS.map((kind) => clip.effects.filter((effect) => effect.kind === kind).reduce((sum, effect) => sum + effectLevel(effect, clip.duration, frame), 0));
    const hasEffects = a.effects.length + b.effects.length > 0;
    const areAsStrong = (frame: number) => strengthOf(a, frame).every((value, index) => Math.abs(value - strengthOf(b, frame)[index]!) < 0.02);
    const isColoredAlike = isSameJson(a.color ?? NEUTRAL_COLOR, b.color ?? NEUTRAL_COLOR);
    return isSameJson(a.pane, b.pane) && isColoredAlike && (!hasEffects || Array.from({ length: a.duration }, (_, frame) => frame).every(areAsStrong));
  }
  return true;
}

/* ------------------------------------------------------------------ */
/* Helpers                                                             */
/* ------------------------------------------------------------------ */

const round = (value: number, digits = 4) => Math.round(value * 10 ** digits) / 10 ** digits;

type Present<T> = { [K in keyof T]?: Exclude<T[K], undefined> };

const defined = <T extends object>(values: T): Present<T> =>
  Object.fromEntries(Object.entries(values).filter(([, value]) => value !== undefined)) as Present<T>;

const pick = <T extends object, K extends keyof T>(values: T, keys: readonly K[]): Pick<T, K> =>
  Object.fromEntries(keys.filter((key) => values[key] !== undefined).map((key) => [key, values[key]])) as Pick<T, K>;

/** Only what differs from the usual values. */
const changedFields = <T extends object>(values: T, usual: { [K in keyof T]?: unknown }): Present<T> =>
  Object.fromEntries(Object.entries(values).filter(([key, value]) => value !== undefined && value !== usual[key as keyof T])) as Present<T>;
