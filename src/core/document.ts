import { z } from 'zod';
import { createId } from './ids.ts';

/**
 * The project document is the single source of truth for an edit. The AI writes
 * it, the timeline can change it, the server stores it, and the Remotion
 * composition draws it both in the preview and in the export.
 *
 * Fields that came later have defaults, so older documents stay readable.
 */

export const DOCUMENT_VERSION = 1;

export const FRAME_RATES = [24, 25, 30, 50, 60] as const;
export type FrameRate = (typeof FRAME_RATES)[number];

export const ASPECT_RATIOS = {
  '16:9': { width: 1920, height: 1080 },
  '9:16': { width: 1080, height: 1920 },
  '1:1': { width: 1080, height: 1080 },
  '4:5': { width: 1080, height: 1350 },
  '4:3': { width: 1440, height: 1080 },
} as const;
export type AspectRatio = keyof typeof ASPECT_RATIOS;
export const ASPECT_RATIO_IDS = Object.keys(ASPECT_RATIOS) as AspectRatio[];

/** A gain of 9 is +19 dB, enough to bring up a whisper. */
export const MAX_VOLUME = 9;

export const MIN_SPEED = 0.25;
export const MAX_SPEED = 4;

/** Enough to bring any corner of a wide picture that is enlarged a lot into an upright frame. */
export const MAX_OFFSET = 20;
export const MIN_SCALE = 0.1;
export const MAX_SCALE = 5;

/** Ten hours at 60 fps. Anything beyond this is a corrupt document. */
const MAX_FRAME = 60 * 60 * 60 * 10;

export const idSchema = z.string().regex(/^[a-z0-9]{8,32}$/);
const frameSchema = z.number().int().min(0).max(MAX_FRAME);
/** Counted from the start of a clip. Trimming can move it outside of the clip. */
const offsetSchema = z.number().int().min(-MAX_FRAME).max(MAX_FRAME);
const hexSchema = z.string().regex(/^#[0-9a-f]{6}$/i);
const fraction = z.number().min(0).max(1);
const positionSchema = z.number().min(-MAX_OFFSET).max(MAX_OFFSET);
/** 0 changes nothing, so two settings can be added up. */
const signed = z.number().min(-1).max(1);

/* ------------------------------------------------------------------ */
/* Pictures                                                            */
/* ------------------------------------------------------------------ */

export const layoutSchema = z.object({
  /**
   * contain: show the whole picture. cover: fill the canvas and crop.
   * blur: show the whole picture in front of a blurred copy that fills the canvas.
   */
  fit: z.enum(['contain', 'cover', 'blur']),
  scale: z.number().min(MIN_SCALE).max(MAX_SCALE),
  /** Offset of the centre, as a fraction of the canvas width / height. */
  x: positionSchema,
  y: positionSchema,
  rotation: z.number().min(-180).max(180),
  opacity: fraction,
});
export type ClipLayout = z.infer<typeof layoutSchema>;

/** A camera move on top of the layout: x and y are added to it, scale multiplies it. */
export const motionSchema = z.object({
  /** smooth starts and ends gently and passes through the keys without stopping. */
  easing: z.enum(['linear', 'smooth']),
  keys: z
    .array(
      z.object({
        at: offsetSchema,
        x: positionSchema,
        y: positionSchema,
        scale: z.number().min(0.1).max(10),
      }),
    )
    .min(1)
    .max(200),
});
export type Motion = z.infer<typeof motionSchema>;
export type MotionKey = Motion['keys'][number];

/** Part of the canvas that the clip is drawn in, for split screens and insets. */
const paneSchema = z.object({
  x: fraction,
  y: fraction,
  width: z.number().min(0.05).max(1),
  height: z.number().min(0.05).max(1),
  /** Corner radius as a fraction of the short side of the canvas. */
  radius: z.number().min(0).max(0.5),
});
export type Pane = z.infer<typeof paneSchema>;

const colorFields = {
  /** Stops. */
  exposure: z.number().min(-3).max(3),
  contrast: signed,
  highlights: signed,
  shadows: signed,
  /** Blue to amber. */
  temperature: signed,
  /** Green to magenta. */
  tint: signed,
  /** -1 is black and white. */
  saturation: signed,
};
const colorSchema = z.object(colorFields);
export type ColorCorrection = z.infer<typeof colorSchema>;

/** The look of the whole film, on top of the corrections of single clips. */
const lookSchema = z.object({
  ...colorFields,
  /** Raises the blacks, like faded film. */
  fade: fraction,
  /** A colour mixed into the dark and into the bright parts. */
  shadowHue: z.number().min(0).max(360),
  shadowTone: fraction,
  highlightHue: z.number().min(0).max(360),
  highlightTone: fraction,
  vignette: fraction,
  grain: fraction,
  /** Shape of the visible picture, such as 2.39. Null shows all of it. */
  letterbox: z.number().min(0.4).max(4).nullable(),
});
export type Look = z.infer<typeof lookSchema>;

export const TRANSITION_KINDS = ['dissolve', 'black', 'white', 'push', 'wipe', 'zoom', 'whip', 'blur'] as const;
export const DIRECTIONS = ['left', 'right', 'up', 'down'] as const;

/** How the picture changes from the clip before it on the same track. Null is a plain cut. */
const transitionSchema = z.object({
  kind: z.enum(TRANSITION_KINDS),
  /** Wished length. It gets shorter where the sources have too little to spare. */
  duration: z.number().int().min(2).max(600),
  /** Where the picture moves to. Only push, wipe and whip have a direction. */
  direction: z.enum(DIRECTIONS),
});
export type Transition = z.infer<typeof transitionSchema>;

export const EFFECT_KINDS = ['shake', 'glitch', 'glow', 'leak'] as const;

const effectSchema = z.object({
  kind: z.enum(EFFECT_KINDS),
  amount: fraction,
  at: offsetSchema,
  /** Null lasts until the clip ends. */
  duration: frameSchema.min(1).nullable(),
});
export type ClipEffect = z.infer<typeof effectSchema>;

/* ------------------------------------------------------------------ */
/* Text                                                                */
/* ------------------------------------------------------------------ */

export const FONT_IDS = ['plex', 'montserrat', 'oswald', 'bebas', 'playfair', 'caveat', 'mono'] as const;
export type FontId = (typeof FONT_IDS)[number];

const typeFields = {
  font: z.enum(FONT_IDS),
  /** Font size as a fraction of the short side of the canvas. */
  size: z.number().min(0.015).max(0.6),
  weight: z.number().int().min(100).max(900),
  color: hexSchema,
  uppercase: z.boolean(),
  /** What keeps the letters readable in front of a picture. */
  backing: z.enum(['none', 'shadow', 'outline', 'box']),
  backingColor: hexSchema,
};

const textStyleSchema = z.object({
  ...typeFields,
  align: z.enum(['left', 'center', 'right']),
  /** Space between letters, in em. */
  spacing: z.number().min(-0.1).max(1),
  lineHeight: z.number().min(0.7).max(2.5),
});
export type TextStyle = z.infer<typeof textStyleSchema>;

export const TEXT_ANIMATIONS = ['none', 'fade', 'rise', 'words', 'typing', 'wipe', 'pop', 'tracking'] as const;
export type TextAnimation = (typeof TEXT_ANIMATIONS)[number];

const captionStyleSchema = z.object({
  ...typeFields,
  /** Height of the middle of the text, from the top of the canvas. */
  y: fraction,
  /** Shows this many words at a time. Null shows whole lines. */
  wordsAtOnce: z.number().int().min(1).max(20).nullable(),
  /** Colour of the word being spoken. Null leaves it as it is. */
  highlight: hexSchema.nullable(),
});
export type CaptionStyle = z.infer<typeof captionStyleSchema>;

const captionLineSchema = z.object({
  id: idSchema,
  assetId: idSchema,
  /** Seconds in the source, so a line follows the clips that use this part of it. */
  start: z.number().min(0),
  end: z.number().min(0),
  text: z.string().max(500),
  /** Start and end of every word in seconds. Empty when unknown, as in translations. */
  times: z.array(z.number().min(0)).max(400),
});
export type CaptionLine = z.infer<typeof captionLineSchema>;

const captionsSchema = z.object({
  hidden: z.boolean(),
  style: captionStyleSchema,
  lines: z.array(captionLineSchema).max(20_000),
});
export type Captions = z.infer<typeof captionsSchema>;

/* ------------------------------------------------------------------ */
/* Clips                                                               */
/* ------------------------------------------------------------------ */

const timingFields = {
  id: idSchema,
  /** First frame on the timeline. */
  start: frameSchema,
  duration: frameSchema.min(1),
  /** Fades apply to the sound, and to the picture of visual clips. */
  fadeIn: frameSchema,
  fadeOut: frameSchema,
};

const sourceFields = {
  assetId: idSchema,
  /**
   * First frame used from the source, counted at the project frame rate. Always 0
   * for images. Cutting a clip that is sped up or slowed down can leave a fraction.
   */
  sourceStart: z.number().min(0).max(MAX_FRAME),
  volume: z.number().min(0).max(MAX_VOLUME),
  muted: z.boolean(),
};

const playbackFields = {
  /** 2 plays twice as fast. A clip uses `duration * speed` frames of its source. */
  speed: z.number().min(MIN_SPEED).max(MAX_SPEED).default(1),
  /** Gain while somebody speaks in another clip. 1 leaves the sound alone, music goes lower. */
  duck: fraction.default(1),
};

const visualFields = {
  layout: layoutSchema,
  motion: motionSchema.nullable().default(null),
  transition: transitionSchema.nullable().default(null),
};

const pictureFields = {
  pane: paneSchema.nullable().default(null),
  color: colorSchema.nullable().default(null),
  effects: z.array(effectSchema).max(20).default([]),
};

const videoClipSchema = z.object({
  kind: z.literal('video'),
  ...timingFields,
  ...sourceFields,
  ...playbackFields,
  ...visualFields,
  ...pictureFields,
});
const imageClipSchema = z.object({
  kind: z.literal('image'),
  ...timingFields,
  ...sourceFields,
  ...visualFields,
  ...pictureFields,
});
const textClipSchema = z.object({
  kind: z.literal('text'),
  ...timingFields,
  ...visualFields,
  text: z.string().min(1).max(500),
  style: textStyleSchema,
  animation: z.enum(TEXT_ANIMATIONS),
});
/** An audio clip may point at a video asset: that is what detached audio is. */
const audioClipSchema = z.object({ kind: z.literal('audio'), ...timingFields, ...sourceFields, ...playbackFields });

export const clipSchema = z.discriminatedUnion('kind', [
  videoClipSchema,
  imageClipSchema,
  textClipSchema,
  audioClipSchema,
]);
export type Clip = z.infer<typeof clipSchema>;
export type ClipKind = Clip['kind'];
export type VideoClip = Extract<Clip, { kind: 'video' }>;
export type ImageClip = Extract<Clip, { kind: 'image' }>;
export type TextClip = Extract<Clip, { kind: 'text' }>;
export type AudioClip = Extract<Clip, { kind: 'audio' }>;
/** Everything with a place on the canvas. */
export type VisualClip = VideoClip | ImageClip | TextClip;
/** Everything that shows or plays an asset. */
export type MediaClip = VideoClip | ImageClip | AudioClip;
/** Clips that move through their source. */
export type PlayingClip = VideoClip | AudioClip;

export const isMediaClip = (clip: Clip): clip is MediaClip => clip.kind !== 'text';
export const isVisualClip = (clip: Clip): clip is VisualClip => clip.kind !== 'audio';
export const isPlayingClip = (clip: Clip): clip is PlayingClip => clip.kind === 'video' || clip.kind === 'audio';

/** The asset a clip uses. Titles use none. */
export const assetOf = (clip: Clip): string | null => (isMediaClip(clip) ? clip.assetId : null);

/* ------------------------------------------------------------------ */
/* Document                                                            */
/* ------------------------------------------------------------------ */

export const trackSchema = z.object({
  id: idSchema,
  kind: z.enum(['video', 'audio']),
  muted: z.boolean(),
  hidden: z.boolean(),
  clips: z.array(clipSchema).max(5000),
});
export type Track = z.infer<typeof trackSchema>;
export type TrackKind = Track['kind'];

export const settingsSchema = z.object({
  aspect: z.enum(ASPECT_RATIO_IDS as [AspectRatio, ...AspectRatio[]]),
  fps: z.union(FRAME_RATES.map((rate) => z.literal(rate))),
  background: hexSchema,
  /** Keeps the main video track free of gaps, like CapCut's main track magnet. */
  magnet: z.boolean(),
  /** While true, the first visual clip decides aspect ratio and frame rate. */
  autoFormat: z.boolean(),
  /** Loudness of the exported sound in LUFS. Null leaves the mix as it is. */
  loudness: z.number().min(-30).max(-8).nullable().default(null),
  /** Language of the titles and captions. Capital letters depend on it: i becomes İ in Turkish. */
  language: z.string().regex(/^[a-z]{2,3}$/).default('tr'),
});
export type ProjectSettings = z.infer<typeof settingsSchema>;

export const documentSchema = z
  .object({
    version: z.literal(DOCUMENT_VERSION),
    name: z.string().trim().min(1).max(120),
    settings: settingsSchema,
    look: lookSchema.nullable().default(null),
    captions: captionsSchema.nullable().default(null),
    /**
     * Display order, top to bottom: overlay tracks, the main video track (the
     * last video track), then the audio tracks.
     */
    tracks: z.array(trackSchema).min(1).max(100),
  })
  .superRefine((document, context) => {
    const problem = findDocumentProblem(document);
    if (problem) context.addIssue({ code: 'custom', message: problem });
  });
export type ProjectDocument = z.infer<typeof documentSchema>;

export function clipEnd(clip: Pick<Clip, 'start' | 'duration'>): number {
  return clip.start + clip.duration;
}

/** Audio clips live on audio tracks, everything visual on video tracks. */
export function laneOf(clip: Pick<Clip, 'kind'>): TrackKind {
  return clip.kind === 'audio' ? 'audio' : 'video';
}

/** Structural rules that the field types alone cannot express. */
export function findDocumentProblem(document: Pick<ProjectDocument, 'tracks'>): string | null {
  const ids = new Set<string>();
  let seenAudio = false;
  let videoTracks = 0;
  for (const track of document.tracks) {
    if (track.kind === 'audio') seenAudio = true;
    else {
      videoTracks += 1;
      if (seenAudio) return 'video tracks must come before audio tracks';
    }
    if (ids.has(track.id)) return `duplicate id ${track.id}`;
    ids.add(track.id);
    let previousEnd = 0;
    for (const clip of track.clips) {
      if (ids.has(clip.id)) return `duplicate id ${clip.id}`;
      ids.add(clip.id);
      if (laneOf(clip) !== track.kind) return `clip ${clip.id} is on the wrong kind of track`;
      if (clip.start < previousEnd) return `clip ${clip.id} overlaps the previous clip`;
      if (clip.fadeIn + clip.fadeOut > clip.duration) return `fades of clip ${clip.id} exceed its length`;
      if (isVisualClip(clip) && clip.motion?.keys.some((key, index, keys) => index > 0 && key.at <= keys[index - 1]!.at)) {
        return `motion keys of clip ${clip.id} are not in order`;
      }
      previousEnd = clipEnd(clip);
    }
  }
  return videoTracks === 0 ? 'at least one video track is required' : null;
}

export function createTrack(kind: TrackKind): Track {
  return { id: createId(), kind, muted: false, hidden: false, clips: [] };
}

export function createDocument(name: string): ProjectDocument {
  return {
    version: DOCUMENT_VERSION,
    name,
    settings: {
      aspect: '16:9',
      fps: 30,
      background: '#000000',
      magnet: true,
      autoFormat: true,
      loudness: null,
      language: 'tr',
    },
    look: null,
    captions: null,
    tracks: [createTrack('video')],
  };
}

export function documentDuration(document: Pick<ProjectDocument, 'tracks'>): number {
  let end = 0;
  for (const track of document.tracks) {
    const last = track.clips.at(-1);
    if (last) end = Math.max(end, clipEnd(last));
  }
  return end;
}

/* ------------------------------------------------------------------ */
/* Neutral values                                                      */
/* ------------------------------------------------------------------ */

export const DEFAULT_LAYOUT: ClipLayout = { fit: 'contain', scale: 1, x: 0, y: 0, rotation: 0, opacity: 1 };

export const NEUTRAL_COLOR: ColorCorrection = {
  exposure: 0,
  contrast: 0,
  highlights: 0,
  shadows: 0,
  temperature: 0,
  tint: 0,
  saturation: 0,
};

export const NEUTRAL_LOOK: Look = {
  ...NEUTRAL_COLOR,
  fade: 0,
  shadowHue: 220,
  shadowTone: 0,
  highlightHue: 40,
  highlightTone: 0,
  vignette: 0,
  grain: 0,
  letterbox: null,
};

export const DEFAULT_TEXT_STYLE: TextStyle = {
  font: 'plex',
  size: 0.08,
  weight: 600,
  color: '#ffffff',
  uppercase: false,
  backing: 'shadow',
  backingColor: '#000000',
  align: 'center',
  spacing: 0,
  lineHeight: 1.15,
};

export const DEFAULT_CAPTION_STYLE: CaptionStyle = {
  font: 'plex',
  size: 0.05,
  weight: 600,
  color: '#ffffff',
  uppercase: false,
  backing: 'shadow',
  backingColor: '#000000',
  y: 0.86,
  wordsAtOnce: null,
  highlight: null,
};
