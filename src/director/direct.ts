import type { BetaMessage, BetaToolResultBlockParam, BetaToolUseBlockParam } from '@anthropic-ai/sdk/resources/beta/messages/messages';
import { z } from 'zod';
import { ASPECT_RATIOS } from '../core/document.ts';
import type { Brief, Effort } from '../core/edit.ts';
import type { Composition } from '../music/compose.ts';
import { ScoreProblems } from '../music/perform.ts';
import { COMPOSING, scoreSchema, type Score } from '../music/score.ts';
import { changedItems, changePlan, changeSchema } from './changes.ts';
import { ClaudeError, echoOf, type Claude, type Content, type Message, type Tool } from './claude.ts';
import type { Sighting } from './camera.ts';
import { compilePlan, PlanProblems, type Compiled } from './compile.ts';
import type { ByHand } from './describe.ts';
import { describeFootage, overviewFrames } from './dossier.ts';
import { Exhausted } from './errors.ts';
import { cutsIn, describeLines, describeLoudness, describePicture, describeSounds, hearingNote, pictureFacts } from './facts.ts';
import type { SubjectFinder } from './follow.ts';
import type { Footage } from './footage.ts';
import { roomFor, sheetsFor, sheetsOf, type FrameOptions, type Sheet, type WantedFrame } from './frames.ts';
import { LIMITS } from './limits.ts';
import { pictureOf } from './observe.ts';
import { describeIssues, planSchema, withoutNulls, type Plan } from './plan.ts';
import { directingPrompt } from './prompts.ts';
import { filmReport } from './report.ts';
import { describeReview, reviewFilm } from './review.ts';
import type { Source, SourceMap } from './source.ts';
import { cutFrames, drawStory, onScreen, storyFrames, type DrawStills, type StoryFrame } from './storyboard.ts';

/**
 * The director: a conversation in which the model looks at footage, writes the
 * plan of the film, sees how it turned out and improves it until it is done.
 */

/** A film that exists already, and that the request is about. */
export interface EarlierEdit {
  plan: Plan;
  /** What was asked for before, the oldest first. Empty when the person put the film together by hand. */
  requests: string[];
  /** What the person changed since then. The plan contains it. */
  byHand: ByHand;
}

export interface Edit {
  plan: Plan;
  compiled: Compiled;
  summary: string;
  decisions: string[];
  /** What of the request could not be done. */
  missing: string | null;
  /** Music that was written for the film and plays in it. */
  compositions: Composition[];
  /** Names of the sound effects that play in it. */
  effects: string[];
}

export interface DirectOptions extends FrameOptions {
  claude: Claude;
  effort: Effort;
  /** Name of the language that the person reads, in English. */
  language: string;
  footage: Footage[];
  brief: Brief;
  earlier: EarlierEdit | null;
  /** Music that was written for this film before. */
  compositions: Composition[];
  finder: SubjectFinder;
  drawStills: DrawStills;
  /** Plays a score and records it. */
  compose: (score: Score, label: string) => Promise<Composition>;
  /** What the director is doing, in its own words. */
  onNote: (note: string) => void;
  /** Shots of the plan that is being written. */
  onWriting: (shots: number) => void;
  /** A new version of the film that can be shown. */
  onVersion: (plan: Plan, compiled: Compiled) => void;
  /** Somebody else is watching the film before it is handed over. */
  onReview: () => void;
}

const MOST_TOKENS = 64_000;
/** Fewer pictures than this are shown large. */
const FEW = 9;

const note = z.string().min(1).max(400).describe('What you are doing and why, in one sentence for the person who is waiting.');
const second = z.number().min(0).max(36_000);

const lookSchema = z.strictObject({
  note,
  views: z
    .array(
      z.strictObject({
        source: z.string(),
        from: second.optional().describe('Leave from and to out for photos.'),
        to: second.optional(),
        pictures: z.number().int().min(1).max(18).optional().describe('How many, evenly spread from the first to the last second. 6 by default.'),
      }),
    )
    .min(1)
    .max(6),
});
const lookAtEditSchema = z.strictObject({
  note,
  seconds: z.array(second).max(18).optional().describe('Seconds of the film.'),
  cuts: z.array(z.string()).max(6).optional().describe('Ids of shots: shows the last picture before each of them and the first one of it, and the middle of its transition.'),
});
const wordsSchema = z.strictObject({ note, source: z.string(), from: second, to: second });
const composeSchema = z.strictObject({
  note,
  replaces: z.string().optional().describe('Label of an earlier piece that this one takes the place of, such as M1. Left out: it is an additional piece.'),
  score: scoreSchema,
});
const submitSchema = z.strictObject({ note, plan: planSchema });
const changesSchema = z.strictObject({ note, changes: z.array(changeSchema).min(1).max(200) });
const finishSchema = z.strictObject({
  summary: z.string().min(1).max(1500).describe('What the film shows and how it tells it, in two to four sentences.'),
  decisions: z.array(z.string().min(1).max(400)).min(1).max(8).describe('The choices that shape the film most, each with its reason.'),
  missing: z.string().max(800).optional().describe('What of the request could not be done, and why. Leave it out when everything was.'),
});

const TOOLS = {
  look_at_footage: {
    description:
      `Shows large pictures from the footage, up to ${LIMITS.look} at a time over all views, together with what was measured there, how loud it is from second to second and what is said.`,
    schema: lookSchema,
  },
  read_words: {
    description: 'Lists every spoken word of a stretch with the second at which it starts and ends.',
    schema: wordsSchema,
  },
  compose_music: {
    description: COMPOSING,
    schema: composeSchema,
  },
  submit_plan: {
    description:
      'Builds the film from a complete plan, and answers with the timing of every shot, remarks and pictures of the result. Leave out every field that you do not need. Seconds with two decimals are exact enough.',
    schema: submitSchema,
  },
  change_plan: {
    description:
      'Changes the plan that was submitted last and builds the film again. Several changes can go into one call and are made one after the other. A field gets its whole new value: with a new color, the parts of the old one that are left out are gone.',
    schema: changesSchema,
  },
  look_at_edit: {
    description: 'Shows larger pictures of the film as it is now, at any second and on both sides of cuts. Good for titles, crops, transitions and effects.',
    schema: lookAtEditSchema,
  },
  finish: {
    description: 'Hands over the film as it is now, to be rendered. The first call may come back with what a new viewer noticed.',
    schema: finishSchema,
  },
} as const;
type ToolName = keyof typeof TOOLS;

const definitions = (): Tool[] =>
  Object.entries(TOOLS).map(([name, { description, schema }]) => {
    const { $schema: _, ...shape } = z.toJSONSchema(schema, { io: 'input' });
    return { name, description, input_schema: shape as Tool['input_schema'], eager_input_streaming: true };
  });

/** Something the model has to correct. */
class Mistake extends Error {}

export function direct(options: DirectOptions): Promise<Edit> {
  return new Director(options).run();
}

class Director {
  readonly #options: DirectOptions;
  readonly #footage: ReadonlyMap<string, Footage>;
  readonly #music: Map<string, Composition>;
  /** The plan as it was written last. It may still have problems. */
  #draft: Record<string, unknown> | null = null;
  /** The last plan that became a film, with the music as it was then. */
  #version: { plan: Plan; compiled: Compiled; music: ReadonlyMap<string, Composition> } | null = null;
  #isBroken = false;
  #versions = 0;
  /** What was said about the version before. */
  #remarks: ReadonlySet<string> = new Set();
  #isReviewed = false;
  #finished: z.infer<typeof finishSchema> | null = null;

  constructor(options: DirectOptions) {
    this.#options = options;
    this.#footage = new Map(options.footage.map((item) => [item.label, item]));
    this.#music = new Map(options.compositions.map((item) => [item.label, item]));
  }

  async run(): Promise<Edit> {
    const isWhole = await this.#work().then(
      () => true,
      (error: unknown) => {
        // A film that could be better is worth more than none for weeks.
        if (error instanceof Exhausted && this.#versions > 0) return false;
        throw error;
      },
    );
    if (!this.#version) throw new ClaudeError('Claude bu çekimlerden bir kurgu çıkaramadı.');
    const { plan, compiled, music } = this.#version;
    const { summary, decisions, missing } = this.#finished ?? { summary: plan.story, decisions: [] };
    const played = new Map(compiled.sounds.map(({ source }) => [source.label, source]));
    const compositions = [...music.values()].filter(({ label }) => played.has(label));
    const effects = [...played.values()].filter(({ hit }) => hit !== undefined).map(({ label }) => label);
    const unfinished = isWhole ? null : 'Claude için ayrılan bütçe doldu. Bu yüzden kurgu son denetimi yapılmadan teslim edildi.';
    return { plan, compiled, summary, decisions, missing: missing?.trim() || unfinished, compositions, effects };
  }

  /** The conversation. The film is what it leaves behind. */
  async #work(): Promise<void> {
    const { claude, effort, language, onWriting } = this.#options;
    const system = directingPrompt(language, LIMITS.versions);
    const tools = definitions();
    const messages: Message[] = [{ role: 'user', content: await this.#opening() }];
    let idle = 0;
    for (let turn = 0; turn < LIMITS.turns && !this.#finished; turn += 1) {
      const reply = await claude.turn({
        ...{ system, tools, messages, effort, maxTokens: MOST_TOKENS },
        onDraft: (tool, json) => {
          if (tool === 'submit_plan') onWriting(json.split('"why"').length - 1);
        },
      });
      const content = echoOf(reply);
      if (content.length > 0) messages.push({ role: 'assistant', content });
      const calls = content.filter((block) => block.type === 'tool_use');
      if (calls.length > 0) {
        idle = 0;
        messages.push({ role: 'user', content: await this.#runTools(calls, reply) });
        continue;
      }
      if (reply.stop_reason === 'model_context_window_exceeded' || (idle += 1) > 2) break;
      const text = this.#version ? 'Go on with the tools, or call finish when the film is done.' : 'Go on: the film only exists once you submit a plan.';
      if (content.length > 0) messages.push({ role: 'user', content: text });
    }
  }

  async #opening(): Promise<Content[]> {
    const { footage, brief, earlier, tools, signal } = this.#options;
    const overview = overviewFrames(footage, LIMITS.overview, earlier ? LIMITS.sheets / 2 : LIMITS.sheets);
    const sheets = await sheetsOf(overview, 'small', { tools, signal });
    const content: Content[] = [
      { type: 'text', text: `<footage>\n${describeFootage(footage)}\n</footage>` },
      ...(sheets.length > 0 ? [{ type: 'text', text: 'One picture of every moment. The labels give the source and the second.' } as const] : []),
      ...sheets.map(({ data }) => pictureOf(data)),
    ];
    for (const { label, report, score } of this.#music.values()) {
      content.push({ type: 'text', text: `Music that was written for this film before:\n${label} ${report}\nIts score:\n${JSON.stringify(score)}` });
    }
    if (earlier) {
      const film = await this.#build(earlier.plan, { isNew: false }).catch((error: unknown) => {
        // Footage it uses may be gone.
        if (error instanceof Mistake) return [{ type: 'text' as const, text: error.message }];
        throw error;
      });
      content.push({ type: 'text', text: historyOf(earlier) }, ...film, { type: 'text', text: wishFor(earlier) });
    }
    content.push({ type: 'text', text: [`<request>\n${brief.request}\n</request>`, '', ...settings(brief, earlier !== null)].join('\n') });
    return content;
  }

  async #runTools(calls: BetaToolUseBlockParam[], { stop_reason: reason }: BetaMessage): Promise<Content[]> {
    const results: BetaToolResultBlockParam[] = [];
    for (const [index, { id, name, input }] of calls.entries()) {
      const answer = (content: BetaToolResultBlockParam['content'], isError = false) =>
        results.push({ type: 'tool_result', tool_use_id: id, content, ...(isError && { is_error: true }) });
      if (reason !== 'tool_use') {
        // The end of the input is missing, even where it looks complete.
        answer('This call was cut off because the message became too long. Send it again in smaller parts: a shorter plan first, then change_plan.', true);
        continue;
      }
      const later = calls.slice(index + 1).map((call) => call.name);
      try {
        answer(await this.#call(name, input, later));
      } catch (error) {
        if (!(error instanceof Mistake)) throw error;
        answer(error.message, true);
      }
    }
    const { plan, compiled } = this.#version ?? {};
    const isOutdated = compiled?.sounds.some(({ source: { label, assetId } }) => this.#music.has(label) && this.#music.get(label)!.assetId !== assetId);
    if (!plan || !isOutdated || this.#isBroken || this.#versions >= LIMITS.versions) return results;
    // The plan that should have brought the new music into the film was not accepted.
    return [...results, { type: 'text', text: 'The film was built again with the new music:' }, ...(await this.#build(plan))];
  }

  /** `later` are the tools that are called after this one in the same message. */
  async #call(name: string, input: unknown, later: string[]): Promise<Array<Extract<Content, { type: 'text' | 'image' }>>> {
    const tool = Object.hasOwn(TOOLS, name) ? TOOLS[name as ToolName] : null;
    if (!tool) throw new Mistake(`There is no tool "${name}".`);
    const cleaned = withoutNullsExceptChanges(name, input);
    // A plan that is slightly wrong is kept, so only its mistakes have to be sent again.
    if (name === 'submit_plan' && this.#versions < LIMITS.versions) this.#keepDraft(cleaned);
    const parsed = tool.schema.safeParse(cleaned);
    if (!parsed.success) {
      const hint = name === 'submit_plan' && this.#draft ? '. Correct them with change_plan, the rest of the plan is kept' : '';
      throw new Mistake(listOf(`The input has problems${hint}`, describeIssues(parsed.error, cleaned)));
    }
    if ((name === 'submit_plan' || name === 'change_plan') && this.#versions >= LIMITS.versions) {
      throw new Mistake('No more versions can be built. Call finish: the film stays as it was built last.');
    }
    const data = parsed.data as { note?: string };
    if (data.note) this.#options.onNote(data.note);
    switch (name as ToolName) {
      case 'look_at_footage':
        return this.#lookAtFootage(parsed.data as z.infer<typeof lookSchema>);
      case 'read_words':
        return [this.#readWords(parsed.data as z.infer<typeof wordsSchema>)];
      case 'compose_music':
        return this.#compose(parsed.data as z.infer<typeof composeSchema>, { isFollowed: later.some((tool) => tool === 'submit_plan' || tool === 'change_plan') });
      case 'submit_plan':
        return this.#build((parsed.data as z.infer<typeof submitSchema>).plan);
      case 'change_plan':
        return this.#change((parsed.data as z.infer<typeof changesSchema>).changes);
      case 'look_at_edit':
        return this.#lookAtEdit(parsed.data as z.infer<typeof lookAtEditSchema>);
      case 'finish':
        return [{ type: 'text', text: await this.#finish(parsed.data as z.infer<typeof finishSchema>) }];
    }
  }

  async #finish(finished: z.infer<typeof finishSchema>): Promise<string> {
    if (!this.#version) throw new Mistake('There is no film yet. Submit a plan first.');
    const canChange = this.#versions < LIMITS.versions;
    if (this.#isBroken && canChange) {
      throw new Mistake('The last changes left problems in the plan, so the film does not show them. Fix or undo them before you finish.');
    }
    if (canChange && !this.#isReviewed) {
      this.#isReviewed = true;
      const complaints = await this.#review(this.#version.compiled);
      if (complaints) return complaints;
    }
    this.#finished = finished;
    return 'Done.';
  }

  /** What somebody noticed who sees the film for the first time, or null when it was nothing. */
  async #review(compiled: Compiled): Promise<string | null> {
    const { claude, drawStills, brief, earlier, onReview } = this.#options;
    onReview();
    try {
      const requests = [...(earlier?.requests ?? []), brief.request];
      const review = await reviewFilm({ claude, compiled, drawStills, requests, settings: wishes(brief) });
      return review.problems.length > 0 ? describeReview(review, compiled) : null;
    } catch (error) {
      // The film is ready, with or without a second opinion.
      if (error instanceof ClaudeError) return null;
      throw error;
    }
  }

  /* ---------------------------------------------------------------- */
  /* Looking                                                           */
  /* ---------------------------------------------------------------- */

  #source(label: string): Footage {
    const source = this.#footage.get(label);
    if (!source) throw new Mistake(`There is no source "${label}". The footage is ${[...this.#footage.keys()].join(', ')}.`);
    return source;
  }

  async #lookAtFootage({ views }: z.infer<typeof lookSchema>) {
    const facts: string[] = [];
    const wanted: WantedFrame[] = [];
    for (const { source: label, from = 0, to, pictures = 6 } of views) {
      const source = this.#source(label);
      if (!source.file) throw new Mistake(`${label} is only sound, so there is nothing to see.`);
      if (source.kind === 'image') {
        wanted.push({ footage: source.file, second: 0, label });
        continue;
      }
      const { duration } = source.media;
      const until = Math.min(to ?? duration, duration);
      if (from >= until) throw new Mistake(`${label} lasts ${duration.toFixed(1)} s, so nothing can be shown from ${from} to ${to ?? duration}.`);
      const count = Math.min(pictures, Math.max(1, Math.floor((until - from) * source.media.fps)));
      for (let index = 0; index < count; index += 1) {
        const at = count === 1 ? (from + until) / 2 : from + ((until - from) * index) / (count - 1);
        wanted.push({ footage: source.file, second: at, label: `${label} ${at.toFixed(2)}` });
      }
      facts.push(...factsAbout(source, from, until));
    }
    if (wanted.length > LIMITS.look) throw new Mistake(`That would be ${wanted.length} pictures. Ask for ${LIMITS.look} at most.`);
    const isMuch = sheetsFor(wanted.map((frame) => frame.footage), 'large') > LIMITS.sheets;
    const sheets = await sheetsOf(wanted, isMuch ? 'small' : 'large', this.#options);
    return [{ type: 'text' as const, text: facts.join('\n') || 'Photos have no measurements.' }, ...sheets.map(imageOf)];
  }

  #readWords({ source: label, from, to }: z.infer<typeof wordsSchema>) {
    const source = this.#source(label);
    const lines = (source.listening?.lines ?? []).flatMap((line, index) => {
      const words = line.words.filter((word) => word.end > from && word.start < to);
      if (words.length === 0) return [];
      return [`${index + 1}. ${words.map((word) => `${word.text} ${word.start.toFixed(2)}–${word.end.toFixed(2)}`).join(' | ')}`];
    });
    if (lines.length === 0) {
      const why = hearingNote(source).join(' ') || 'Nobody speaks there, as far as could be heard.';
      throw new Mistake(`No words were written down in ${label} from ${from} to ${to}. ${why}`);
    }
    return { type: 'text' as const, text: lines.join('\n').slice(0, 24_000) };
  }

  async #lookAtEdit({ seconds = [], cuts = [] }: z.infer<typeof lookAtEditSchema>) {
    if (!this.#version) throw new Mistake('There is no film yet. Submit a plan first.');
    if (seconds.length + cuts.length === 0) throw new Mistake('Name seconds of the film or cuts to look at.');
    const { compiled } = this.#version;
    const { fps } = compiled.document.settings;
    const last = compiled.shots.at(-1)!.end - 1;
    const moments = [...new Set(seconds.map((at) => Math.min(last, Math.round(at * fps))))].toSorted((a, b) => a - b);
    const frames: StoryFrame[] = moments.map((frame) => ({ frame, label: `${(frame / fps).toFixed(2)} ${onScreen(compiled, frame).join('+')}` }));
    for (const id of cuts) {
      const pair = cutFrames(compiled, id);
      if (!pair) throw new Mistake(`There is no cut before a shot "${id}".`);
      frames.push(...pair);
    }
    const isMuch = frames.length > roomFor(ASPECT_RATIOS[compiled.document.settings.aspect], 'large');
    const { sheets } = await drawStory(compiled.document, frames, this.#options.drawStills, isMuch ? 'story' : 'large');
    return [{ type: 'text' as const, text: 'The film at these seconds:' }, ...sheets.map(imageOf)];
  }

  /* ---------------------------------------------------------------- */
  /* Music                                                             */
  /* ---------------------------------------------------------------- */

  async #compose({ replaces, score }: z.infer<typeof composeSchema>, { isFollowed }: { isFollowed: boolean }): Promise<Array<Extract<Content, { type: 'text' | 'image' }>>> {
    if (replaces !== undefined && !this.#music.has(replaces)) throw new Mistake(`There is no piece "${replaces}" to replace.`);
    const label = replaces ?? `M${1 + Math.max(0, ...[...this.#music.keys()].map((name) => Number(name.slice(1))))}`;
    let composition: Composition;
    try {
      composition = await this.#options.compose(score, label);
    } catch (error) {
      if (!(error instanceof ScoreProblems)) throw error;
      throw new Mistake(listOf('The piece cannot be played yet. Correct this and send the whole score again', error.problems));
    }
    this.#music.set(label, composition);
    const use = `Play it in the film with music: [{"id": "music", "source": "${label}"}].`;
    const answer = { type: 'text' as const, text: `The piece is ready. ${label} ${composition.report}\n${use}` };
    // A film that plays the old version is built again with the new one, unless that happens anyway.
    const plan = this.#version?.plan;
    const isPlayed = [...(plan?.music ?? []), ...(plan?.sounds ?? [])].some(({ source }) => source === label);
    if (!plan || !isPlayed || isFollowed || this.#isBroken) return [answer];
    if (this.#versions >= LIMITS.versions) return [{ type: 'text', text: `The piece is ready, but no more versions can be built, so the film keeps the one from before.` }];
    return [answer, ...(await this.#build(plan))];
  }

  get #sources(): SourceMap {
    return new Map<string, Source>([...this.#footage, ...this.#music]);
  }

  /* ---------------------------------------------------------------- */
  /* The plan                                                          */
  /* ---------------------------------------------------------------- */

  #keepDraft(input: unknown): void {
    const plan = (input as { plan?: unknown } | null)?.plan;
    if (typeof plan !== 'object' || plan === null || !Array.isArray((plan as { shots?: unknown }).shots)) return;
    this.#draft = plan as Record<string, unknown>;
    this.#isBroken = true;
  }

  async #change(changes: z.infer<typeof changesSchema>['changes']) {
    if (!this.#draft) throw new Mistake('There is no plan yet. Submit one first.');
    const { plan, problems } = changePlan(this.#draft, changes);
    if (problems.length > 0) throw new Mistake(listOf('Nothing was changed, because', problems));
    const cleaned = withoutNulls(plan);
    this.#draft = cleaned as Record<string, unknown>;
    this.#isBroken = true;
    const parsed = planSchema.safeParse(cleaned);
    if (!parsed.success) throw new Mistake(listOf('The changes are in the plan, but it has problems now, so the film is still the one from before', describeIssues(parsed.error, cleaned)));
    return this.#build(parsed.data);
  }

  /** Turns a plan into a film and shows what became of it. */
  async #build(plan: Plan, { isNew = true } = {}) {
    const { finder, brief, drawStills, onVersion } = this.#options;
    const sources = this.#sources;
    this.#draft = plan;
    this.#isBroken = true;
    let compiled: Compiled;
    try {
      compiled = compilePlan(plan, { sources });
      const sightings: ReadonlyMap<string, Sighting[]> = await finder.find(plan, compiled, this.#footage);
      if (sightings.size > 0) compiled = compilePlan(plan, { sources, sightings });
    } catch (error) {
      if (!(error instanceof PlanProblems)) throw error;
      throw new Mistake(listOf('The film cannot be built from this plan yet. Correct it with change_plan', error.problems));
    }
    const before = this.#version?.plan;
    this.#version = { plan, compiled, music: new Map(this.#music) };
    this.#isBroken = false;
    if (isNew) {
      this.#versions += 1;
      onVersion(plan, compiled);
    }

    const isWhole = !before || JSON.stringify(framing(before)) !== JSON.stringify(framing(plan));
    // An earlier film is shown together with the footage.
    const room = roomFor(ASPECT_RATIOS[compiled.document.settings.aspect], 'story') / (isNew ? 1 : 2);
    const most = Math.min(isWhole ? LIMITS.story : LIMITS.changed, room);
    const frames = storyFrames(compiled, most, isWhole ? undefined : changedItems(before, plan));
    const { sheets, light } = await drawStory(compiled.document, frames, drawStills, frames.length < FEW ? 'large' : 'story');
    const { text, remarks } = filmReport(plan, compiled, { wanted: brief.seconds, known: this.#remarks });
    this.#remarks = new Set(remarks);
    const left = LIMITS.versions - this.#versions;
    const limit = left === 0 ? 'This was the last version that can be built.' : `${left} more ${left === 1 ? 'version' : 'versions'} can be built.`;
    const shown = [
      isWhole ? 'Pictures from the film. The labels give the second of the film and what is on screen.' : 'Pictures of what has changed:',
      `Their light with all colours applied, from 0 to 255: ${frames.map(({ label }, index) => `${label} = ${light[index]}`).join(', ')}`,
    ];
    return [
      { type: 'text' as const, text: `${text}\n\n${limit}` },
      ...(sheets.length > 0 ? [{ type: 'text' as const, text: shown.join('\n') }] : []),
      ...sheets.map(imageOf),
    ];
  }
}

const imageOf = ({ data }: Sheet) => pictureOf(data) as Extract<Content, { type: 'image' }>;

/** What changes the picture of every shot. */
const framing = ({ format, look, background, captions }: Plan) => ({ format, look, background, captions });

const listOf = (title: string, items: string[]) => `${title}:\n${items.map((item) => `- ${item}`).join('\n')}`;

/** In a change, null means that a field goes away. */
const withoutNullsExceptChanges = (name: string, input: unknown) => (name === 'change_plan' ? input : withoutNulls(input));

const quoted = (request: string) => `<request>\n${request}\n</request>`;

/** How the film that exists already came to be. */
function historyOf({ plan, requests, byHand: { changed, removed, isReordered, tail } }: EarlierEdit): string {
  const isMadeByHand = requests.length === 0;
  const changes = [
    ...(changed.length > 0 ? [`they changed or added ${changed.join(', ')}`] : []),
    ...(removed.length > 0 ? [`they took out ${removed.join(', ')}`] : []),
    ...(isReordered ? ['they changed the order'] : []),
  ];
  return [
    isMadeByHand ? 'The film exists already. The person put it together by hand.' : `The film exists already. This was asked for before:\n${requests.map(quoted).join('\n')}`,
    ...(changes.length > 0 && !isMadeByHand
      ? [`Afterwards the person corrected it by hand: ${changes.join('; ')}. That is how they want it, so it stays unless the request is about it.`]
      : []),
    ...(tail === null ? [] : [emptyEnd(plan, tail)]),
    `This is its plan${changes.length > 0 ? ', with everything they did by hand' : ''}:\n${JSON.stringify(plan)}`,
  ].join('\n\n');
}

/** Whoever makes the last shot shorter by hand seldom notices that the music goes on without it. */
function emptyEnd({ overlays = [], titles = [], music = [], sounds = [] }: Plan, tail: string): string {
  const tied = [...overlays, ...titles, ...music, ...sounds].filter(({ start, until }) => [start?.shot, until?.shot].includes(tail)).map(({ id }) => id);
  const others = tied.length > 0 ? ` and let ${tied.join(', ')} end with the last shot` : '';
  return `The screen is empty at the end (${tail}), only because something else goes on after the last shot. If that was hardly meant, take ${tail} out${others}. Music ends with the film by itself.`;
}

const wishFor = ({ requests }: EarlierEdit): string =>
  requests.length > 0
    ? 'The person has watched it and now wants a change. Use change_plan, and leave everything as it is that the change does not touch.'
    : 'The person now hands it over to you. Go on with their film: use change_plan, and leave everything as it is that the request does not touch. Only submit a new plan when they ask for another film.';

function settings({ aspect, seconds, captions, music }: Brief, isChange: boolean): string[] {
  const open = isChange ? 'as it is, unless the request says otherwise' : 'your decision';
  const wish = (value: boolean | null) => (value === null ? open : value ? 'yes' : 'no');
  return [
    `Format: ${aspect ?? (isChange ? open : `${open}. Vertical for phones and social media, otherwise the shape of most of the footage`)}`,
    `Length: ${seconds !== null ? `about ${seconds} seconds` : isChange ? open : `${open}, unless the request names one`}`,
    `Captions: ${wish(captions)}`,
    `Music: ${wish(music)}`,
  ];
}

/** What the person has fixed, for somebody who judges the result. */
const wishes = ({ seconds, captions, music }: Brief): string[] => [
  ...(seconds === null ? [] : [`It should be about ${seconds} seconds long.`]),
  ...(captions === null ? [] : [`It should have ${captions ? 'captions' : 'no captions'}.`]),
  ...(music === null ? [] : [`It should have ${music ? 'music' : 'no music'}.`]),
];

function factsAbout(source: Footage, from: number, to: number): string[] {
  const { picture, sound } = source.analysis ?? {};
  const cuts = cutsIn(source, from, to);
  const sounds = describeSounds(source, from, to);
  const lines = describeLines(source, from, to);
  return [
    `${source.label} ${from.toFixed(1)}–${to.toFixed(1)}: ${picture ? describePicture(pictureFacts(picture, from, to)) : 'nothing was measured'}`,
    ...(cuts.length > 0 ? [`  it cuts at ${cuts.map((cut) => cut.toFixed(2)).join(', ')}`] : []),
    ...(sounds.length > 0 ? [`  heard: ${sounds.join('; ')}`] : []),
    ...(sound ? [`  ${describeLoudness(sound, from, to)}`] : []),
    ...lines.map((line) => `  ${line}`),
  ];
}
