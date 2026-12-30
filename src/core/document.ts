import { z } from 'zod';
import { createId } from './ids.ts';

/**
 * The project document is the single source of truth for an edit. The editor
 * changes it, the server stores it, and the Remotion composition draws it both
 * in the preview and in the export.
 */

export const DOCUMENT_VERSION = 1;

export const FRAME_RATES = [24, 25, 30, 50, 60] as const;
export type FrameRate = (typeof FRAME_RATES)[number];

export const ASPECT_RATIOS = {
  '16:9': { width: 1920, height: 1080 },
  '9:16': { width: 1080, height: 1920 },
  '1:1': { width: 1080, height: 1080 },
  '4:5': { width: 1080, height: 1350 },
} as const;
export type AspectRatio = keyof typeof ASPECT_RATIOS;
export const ASPECT_RATIO_IDS = Object.keys(ASPECT_RATIOS) as AspectRatio[];

/** Gain 2 is +6 dB, the usual ceiling of a consumer editor. */
export const MAX_VOLUME = 2;

/** Ten hours at 60 fps. Anything beyond this is a corrupt document. */
const MAX_FRAME = 60 * 60 * 60 * 10;

export const idSchema = z.string().regex(/^[a-z0-9]{8,32}$/);
const frameSchema = z.number().int().min(0).max(MAX_FRAME);

const layoutSchema = z.object({
  /** contain: show the whole picture. cover: fill the canvas and crop. */
  fit: z.enum(['contain', 'cover']),
  scale: z.number().min(0.1).max(5),
  /** Offset of the centre, as a fraction of the canvas width / height. */
  x: z.number().min(-2).max(2),
  y: z.number().min(-2).max(2),
  rotation: z.number().min(-180).max(180),
  opacity: z.number().min(0).max(1),
});
export type ClipLayout = z.infer<typeof layoutSchema>;

const clipBase = {
  id: idSchema,
  assetId: idSchema,
  /** First frame on the timeline. */
  start: frameSchema,
  duration: frameSchema.min(1),
  /** First frame used from the source. Always 0 for images. */
  sourceStart: frameSchema,
  volume: z.number().min(0).max(MAX_VOLUME),
  muted: z.boolean(),
  /** Fades apply to the sound, and to the picture of video and image clips. */
  fadeIn: frameSchema,
  fadeOut: frameSchema,
};

const videoClipSchema = z.object({ kind: z.literal('video'), ...clipBase, layout: layoutSchema });
const imageClipSchema = z.object({ kind: z.literal('image'), ...clipBase, layout: layoutSchema });
/** An audio clip may point at a video asset: that is what detached audio is. */
const audioClipSchema = z.object({ kind: z.literal('audio'), ...clipBase });

export const clipSchema = z.discriminatedUnion('kind', [videoClipSchema, imageClipSchema, audioClipSchema]);
export type Clip = z.infer<typeof clipSchema>;
export type VisualClip = Extract<Clip, { layout: ClipLayout }>;
export type AudioClip = Extract<Clip, { kind: 'audio' }>;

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
  background: z.string().regex(/^#[0-9a-f]{6}$/i),
  /** Keeps the main video track free of gaps, like CapCut's main track magnet. */
  magnet: z.boolean(),
  /** While true, the first visual clip decides aspect ratio and frame rate. */
  autoFormat: z.boolean(),
});
export type ProjectSettings = z.infer<typeof settingsSchema>;

export const documentSchema = z
  .object({
    version: z.literal(DOCUMENT_VERSION),
    name: z.string().trim().min(1).max(120),
    settings: settingsSchema,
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
export function findDocumentProblem(document: Pick<ProjectDocument, 'tracks' | 'settings'>): string | null {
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
    settings: { aspect: '16:9', fps: 30, background: '#000000', magnet: true, autoFormat: true },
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
