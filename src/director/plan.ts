import { z } from 'zod';
import {
  ASPECT_RATIO_IDS,
  DIRECTIONS,
  EFFECT_KINDS,
  FONT_IDS,
  FRAME_RATES,
  layoutSchema,
  MAX_SPEED,
  MAX_VOLUME,
  MIN_SPEED,
  motionSchema,
  TEXT_ANIMATIONS,
  TRANSITION_KINDS,
  type AspectRatio,
} from '../core/document.ts';
import { describeSoundEffects } from '../music/sound-effects.ts';

/**
 * The edit as the director writes it: in seconds and names instead of frames and
 * ids, and only with what is special about each shot. compile.ts turns a plan
 * into a document, describe.ts turns a document back into a plan.
 *
 * The descriptions are read by the model that writes the plan.
 */

/** A shot without footage. */
export const BLANK = 'blank';

/** Quiet recordings can be made louder than by the most that a clip allows, because loud ones are turned down first. */
export const MOST_VOLUME = MAX_VOLUME * 10;

const second = z.number().min(0).max(36_000);
const part = z.number().min(0).max(1);
const signed = z.number().min(-1).max(1);
const hex = z.string().regex(/^#[0-9a-fA-F]{6}$/, 'write colours as #rrggbb');
const itemId = z
  .string()
  .regex(/^[A-Za-z][\w-]{0,31}$/, 'use a letter first, then letters, digits, - and _')
  .describe('Short name of your choice, unique in the whole plan.');
const sourceLabel = z.string().min(1).max(16);

const shotId = z.string().describe('Id of a shot.');
const anchor = z
  .strictObject({
    shot: shotId,
    second: second
      .optional()
      .describe("A second in that shot's own source, on the same clock as its in and out. Left out: where the shot starts."),
  })
  .describe('A moment in the film, tied to a shot, so it stays right when other shots change.');
export type Anchor = z.infer<typeof anchor>;

const ending = z
  .strictObject({
    shot: shotId,
    second: second.optional().describe("A second in that shot's own source. Left out: where the shot ends."),
  })
  .describe('Where it ends, tied to a shot. Without a second it ends exactly with that shot.');
export type Ending = z.infer<typeof ending>;

/* ------------------------------------------------------------------ */
/* Pictures                                                            */
/* ------------------------------------------------------------------ */

const colorFields = {
  exposure: z.number().min(-3).max(3).optional().describe('In stops. 0.5 is clearly brighter.'),
  contrast: signed.optional(),
  highlights: signed.optional(),
  shadows: signed.optional(),
  temperature: signed.optional().describe('Negative is blue, positive is amber.'),
  tint: signed.optional().describe('Negative is green, positive is magenta.'),
  saturation: signed.optional().describe('-1 is black and white.'),
};

const colorSchema = z.strictObject(colorFields);

const effectSchema = z.strictObject({
  kind: z.enum(EFFECT_KINDS).describe('leak is a warm light leak from an old camera.'),
  amount: part,
  second: second.optional().describe('Second in the source at which it starts. Left out: with the shot.'),
  seconds: z.number().min(0.01).max(600).optional().describe('A short one dies away like an impact. Left out: until the shot ends.'),
});

export const MOVES = ['in', 'out', 'left', 'right', 'up', 'down'] as const;

const pictureFields = {
  fit: z
    .enum(['fill', 'whole', 'blur'])
    .optional()
    .describe(
      'fill (default) crops the picture to the frame around the subject. whole shows all of it with bars. blur shows all of it in front of a blurred copy.',
    ),
  subject: z
    .string()
    .max(160)
    .optional()
    .describe(
      'What has to stay in the frame when the picture is cropped, in words, such as "the woman in the red coat". It is looked for in the pictures of exactly this shot and followed, which is more reliable than points that are set by hand. Name the thing itself and not what flies around it. Left out: the subject from the notes.',
    ),
  zoom: z.number().min(1).max(5).optional().describe('Closer crop: 1.3 shows about three quarters of the width.'),
  focus: z
    .strictObject({ x: part, y: part })
    .optional()
    .describe(
      'Crops by hand instead of following the subject, for shots in which subject has not found the right thing: the point of the source picture that goes to the middle of the frame. 0, 0 is its top left corner, 1, 1 its bottom right corner.',
    ),
  rotate: z.number().min(-180).max(180).optional().describe('Degrees, to level a horizon. Needs some zoom to hide the corners.'),
  move: z
    .strictObject({
      kind: z.enum(MOVES).describe('Where the camera goes. in and out are slow zooms.'),
      amount: z.number().min(0.01).max(1).optional().describe('Part of the frame, 0.08 by default.'),
    })
    .optional()
    .describe('A slow camera move over the whole shot.'),
  path: z
    .array(
      z.strictObject({
        second: second.describe('Second in the source.'),
        x: part,
        y: part,
        zoom: z.number().min(1).max(5).optional().describe('Left out: the zoom of the whole shot.'),
      }),
    )
    .min(1)
    .max(200)
    .optional()
    .describe('A camera that goes by hand from point to point, instead of subject, focus and move. x and y as in focus.'),
  placed: z
    .strictObject({ layout: layoutSchema, motion: motionSchema.optional() })
    .optional()
    .describe(
      'Only where the person has placed the picture on the timeline themselves. It wins over fit, subject, zoom, focus, rotate, move and path. Keep it as it is, unless they ask for another view: then set placed to null and use the other fields.',
    ),
  color: colorSchema
    .optional()
    .describe('Correction of this picture alone, so it matches its neighbours. 0 changes nothing, 0.2 is visible, 0.6 is extreme.'),
  effects: z.array(effectSchema).max(20).optional(),
  box: z
    .strictObject({
      x: part,
      y: part,
      width: z.number().min(0.05).max(1),
      height: z.number().min(0.05).max(1),
      radius: z.number().min(0).max(0.5).optional().describe('Round corners, as a part of the short side of the frame.'),
    })
    .optional()
    .describe('Part of the frame the picture is drawn in, for split screens and insets. x and y are its top left corner.'),
};

const soundFields = {
  volume: z
    .number()
    .min(0)
    .max(MOST_VOLUME)
    .optional()
    .describe(
      '1 is normal, 0.5 clearly quieter, 2 clearly louder and 0 silent. Before that, music and speech that is in the transcript are brought to the same loudness, and everything else to about half of it.',
    ),
  duck: part
    .optional()
    .describe(
      'Volume that is left while somebody speaks in another part of the edit. 1 does not go down. It is down when the voice begins, comes back within a second after it and stays down in pauses of up to 1.4 seconds.',
    ),
};

const soundFades = {
  fadeIn: second.optional().describe('Seconds in which it swells up from silence.'),
  fadeOut: second.optional().describe('Seconds in which it dies away.'),
};

const layer = z
  .number()
  .int()
  .min(0)
  .max(99)
  .optional()
  .describe('Which of several lies in front while they are on screen together: the higher number. Left out: titles in front of pictures, and what starts later in front.');
/** Titles lie in front of pictures, unless the plan says otherwise. */
export const USUAL_LAYER = { overlays: 0, titles: 50 } as const;

const rangeFields = {
  source: sourceLabel.describe('Label of the footage, such as V3 or P1.'),
  in: second.optional().describe('First second used from the source. Leave it out for photos.'),
  out: second.optional().describe('Second at which the source is left. For photos: how long it stays on screen.'),
  speed: z.number().min(MIN_SPEED).max(MAX_SPEED).optional().describe('2 is twice as fast, 0.5 is slow motion. Voices keep their pitch.'),
};

const shotSchema = z.strictObject({
  id: itemId,
  ...rangeFields,
  source: sourceLabel.describe(
    `Label of the footage, such as V3 or P1. "${BLANK}" is an empty screen in the background colour, for title cards and pauses.`,
  ),
  beats: z
    .number()
    .min(0.25)
    .max(512)
    .optional()
    .describe(
      'Instead of out: lasts this many beats of the music that is playing and ends exactly on a beat. Lengths in seconds are rounded to whole pictures and drift away from the beat after a few shots, so use this wherever cuts follow music.',
    ),
  why: z.string().max(400).describe('Why this moment is in the film. The person reads it.'),
  transition: z
    .strictObject({
      kind: z.enum(TRANSITION_KINDS).describe('black and white dip to that colour.'),
      seconds: z.number().min(0.03).max(25).optional().describe('0.5 by default.'),
      direction: z.enum(DIRECTIONS).optional().describe('Where the pictures move to with push, wipe and whip.'),
    })
    .optional()
    .describe(
      'How the shot before turns into this one. Left out: a plain cut. All but black and white need unused footage on both sides of the cut.',
    ),
  tighten: z
    .number()
    .min(0.05)
    .max(5)
    .optional()
    .describe('For people who talk: cuts every pause and hesitation between words down to this many seconds.'),
  punch: z
    .number()
    .min(0)
    .max(0.5)
    .optional()
    .describe('Every other piece that tighten makes is this much closer, which hides the jumps. 0.12 is common.'),
  exact: z
    .boolean()
    .optional()
    .describe('True keeps in and out as they are. Otherwise a cut inside of a spoken word moves to the edge of that word.'),
  soundLead: z.number().min(0).max(10).optional().describe('Seconds its sound starts before its picture. A voice is there at once, everything else swells up.'),
  soundTail: z
    .number()
    .min(0)
    .max(10)
    .optional()
    .describe('Seconds its sound goes on after its picture. A voice stays as it is, everything else dies away. Neither is needed at a transition, which blends the sound already.'),
  naturalSound: z
    .boolean()
    .optional()
    .describe(
      'True plays the sound at its own speed although the picture is faster or slower. That is what happens anyway below 0.8 and above 1.5, unless somebody speaks.',
    ),
  ...pictureFields,
  ...soundFields,
  fadeIn: second
    .optional()
    .describe('Seconds in which the picture comes out of the background colour, together with its sound. For the start of the film or of a chapter. soundLead lets the sound alone swell up.'),
  fadeOut: second
    .optional()
    .describe('Seconds in which the picture goes into the background colour, together with its sound. For the end of the film or of a chapter. soundTail lets the sound alone die away.'),
});
export type Shot = z.infer<typeof shotSchema>;

const overlaySchema = z.strictObject({
  id: itemId,
  ...rangeFields,
  out: rangeFields.out.describe('Second at which the source is left. Give either out or until. For photos: how long it stays on screen.'),
  start: anchor,
  until: ending.optional().describe('Instead of out: it stays exactly until this shot ends. The best choice for split screens.'),
  why: z.string().max(400).describe('Why it is there. The person reads it.'),
  opacity: part.optional(),
  layer,
  ...pictureFields,
  ...soundFields,
  volume: soundFields.volume.describe('0 by default: the sound of the shots below goes on.'),
  fadeIn: second.optional().describe('Seconds in which it appears in front of the shots.'),
  fadeOut: second.optional().describe('Seconds in which it disappears and shows the shots again.'),
});
export type Overlay = z.infer<typeof overlaySchema>;

/* ------------------------------------------------------------------ */
/* Text                                                                */
/* ------------------------------------------------------------------ */

const typeFields = {
  font: z
    .enum(FONT_IDS)
    .optional()
    .describe(
      'plex: neutral sans. montserrat: wide geometric sans. oswald: narrow sans. bebas: tall capitals. playfair: elegant serif. caveat: handwriting. mono: typewriter.',
    ),
  size: z.number().min(0.015).max(0.6).optional().describe('Height of the letters as a part of the short side of the frame. 0.05 is a caption, 0.15 a big title.'),
  weight: z.number().int().min(100).max(900).optional(),
  color: hex.optional(),
  uppercase: z.boolean().optional(),
  backing: z.enum(['none', 'shadow', 'outline', 'box']).optional().describe('Keeps the letters readable in front of a picture.'),
  backingColor: hex.optional(),
};

/** A text may be moved out of the picture by hand. */
const place = z.number().min(-1).max(2);

const titleSchema = z.strictObject({
  id: itemId,
  text: z.string().min(1).max(500).describe('Line breaks are kept.'),
  start: anchor,
  seconds: z.number().min(0.01).max(36_000).optional().describe('How long it stays. Give either seconds or until.'),
  until: ending.optional(),
  x: place.optional().describe('Place in the visible picture from 0 to 1, 0.5 by default. Belongs to the edge or the middle that align names.'),
  y: place.optional().describe('Height of the middle of the text, 0 is the top and 1 the bottom. 0.5 by default.'),
  align: z.enum(['left', 'center', 'right']).optional(),
  ...typeFields,
  spacing: z.number().min(-0.1).max(1).optional().describe('Space between letters, in em.'),
  lineHeight: z.number().min(0.7).max(2.5).optional(),
  animation: z
    .enum(TEXT_ANIMATIONS)
    .optional()
    .describe('How it comes. fade by default. none for text that changes in place, such as a score: one title right after the other.'),
  opacity: part.optional(),
  rotate: z.number().min(-180).max(180).optional(),
  layer,
  fadeIn: second.optional().describe('Seconds, in addition to the animation. 0 by default.'),
  fadeOut: second.optional().describe('Seconds. 0.3 by default, 0 with animation none and for titles that stay until the film ends.'),
});
export type Title = z.infer<typeof titleSchema>;

const captionsSchema = z.strictObject({
  style: z
    .strictObject({
      ...typeFields,
      y: part.optional().describe('Height of the middle of the text.'),
      wordsAtOnce: z.number().int().min(1).max(20).optional().describe('Shows this many words at a time. Left out: whole phrases.'),
      highlight: hex.optional().describe('Colour of the word that is being spoken.'),
    })
    .optional(),
  lines: z
    .array(z.strictObject({ source: sourceLabel, line: z.number().int().min(1), text: z.string().max(500) }))
    .max(5000)
    .optional()
    .describe(
      'Your own wording for lines of the transcript, by their number: to correct what was misheard, to translate, or to show a line that is marked as uncertain. An empty text leaves the line out.',
    ),
  translated: z.boolean().optional().describe('True when lines holds a translation. Lines without one are left out.'),
});
export type PlanCaptions = z.infer<typeof captionsSchema>;

/* ------------------------------------------------------------------ */
/* Sound                                                               */
/* ------------------------------------------------------------------ */

const soundSchema = z.strictObject({
  id: itemId,
  source: sourceLabel.describe('Anything with sound: S1, V3, music you composed or the name of a sound effect.'),
  in: second.optional().describe('Second in the source at which it starts, 0 by default.'),
  seconds: z.number().min(0.01).max(36_000).optional().describe('How long it plays. Without seconds and until: to the end of the source or the film.'),
  until: ending.optional(),
  start: anchor.optional().describe('Left out: with the film. The hit of a sound effect falls on this moment, and what leads up to it comes before.'),
  speed: z.number().min(MIN_SPEED).max(MAX_SPEED).optional(),
  ...soundFields,
  ...soundFades,
});
export type PlanSound = z.infer<typeof soundSchema>;

/* ------------------------------------------------------------------ */
/* The whole plan                                                      */
/* ------------------------------------------------------------------ */

const lookSchema = z.strictObject({
  ...colorFields,
  fade: part.optional().describe('Raises the blacks, like faded film.'),
  shadowHue: z.number().min(0).max(360).optional(),
  shadowTone: part.optional().describe('How much of shadowHue is mixed into the dark parts. 0.15 is visible.'),
  highlightHue: z.number().min(0).max(360).optional(),
  highlightTone: part.optional(),
  vignette: part.optional(),
  grain: part.optional(),
  letterbox: z.number().min(0.4).max(4).optional().describe('Shape of the visible picture between black bars, such as 2.39.'),
});
export type PlanLook = z.infer<typeof lookSchema>;

export const planSchema = z.strictObject({
  title: z.string().trim().min(1).max(120).describe('Name of the film. It is not shown in the picture.'),
  story: z.string().max(2000).describe('The idea of the edit and how it develops, in a few sentences. The person reads it.'),
  format: z.strictObject({
    aspect: z.enum(ASPECT_RATIO_IDS as [AspectRatio, ...AspectRatio[]]),
    fps: z.union(FRAME_RATES.map((rate) => z.literal(rate))),
  }),
  language: z
    .string()
    .regex(/^[a-z]{2,3}$/)
    .describe('Language of titles and captions as an ISO 639 code. Capital letters depend on it.'),
  background: hex.optional().describe('Behind pictures that do not fill the frame. Black by default.'),
  shotVolume: z.number().min(0).max(MOST_VOLUME).optional().describe('Volume of every shot that does not name its own. 1 by default.'),
  shots: z.array(shotSchema).min(1).max(1000).describe('The film, shot after shot without gaps.'),
  overlays: z.array(overlaySchema).max(1000).optional().describe('Pictures in front of the shots.'),
  titles: z.array(titleSchema).max(500).optional(),
  music: z
    .array(soundSchema)
    .max(50)
    .optional()
    .describe('Goes down to 0.3 while somebody speaks, unless duck says otherwise, and dies away in 1.5 s where it is cut off, unless fadeOut does.'),
  sounds: z
    .array(soundSchema)
    .max(500)
    .optional()
    .describe(`Voice-over, sound taken from other footage, and sound effects. These effects are there, by their names:\n${describeSoundEffects()}`),
  captions: captionsSchema.optional().describe('Subtitles for everything that is said. Left out: none.'),
  look: lookSchema.optional().describe('The colours of the whole film. 0 changes nothing, 0.2 is visible, 0.6 is extreme.'),
});
export type Plan = z.infer<typeof planSchema>;

/** Lists of the plan that hold items with an id. */
export const PLAN_LISTS = ['shots', 'overlays', 'titles', 'music', 'sounds'] as const;
export type PlanList = (typeof PLAN_LISTS)[number];

/** Everything that shows a picture. */
export type PictureItem = Shot | Overlay;

/** Models like to write null for what they leave out. */
export function withoutNulls(value: unknown): unknown {
  if (Array.isArray(value)) return value.filter((item) => item !== null).map(withoutNulls);
  if (typeof value !== 'object' || value === null) return value;
  return Object.fromEntries(
    Object.entries(value)
      .filter(([, item]) => item !== null)
      .map(([key, item]) => [key, withoutNulls(item)]),
  );
}

/** Problems of an input in words, with the id of the item where there is one. */
export function describeIssues(error: z.ZodError, input: unknown): string[] {
  return error.issues.slice(0, 40).map((issue) => {
    let value = input;
    const place = issue.path.map((key) => {
      value = typeof value === 'object' && value !== null ? (value as Record<PropertyKey, unknown>)[key] : undefined;
      const id = typeof value === 'object' && value !== null ? (value as { id?: unknown }).id : undefined;
      return typeof key === 'number' ? `[${typeof id === 'string' ? id : key}]` : `.${String(key)}`;
    });
    return `${place.join('').replace(/^\./, '') || 'plan'}: ${issue.message}`;
  });
}
