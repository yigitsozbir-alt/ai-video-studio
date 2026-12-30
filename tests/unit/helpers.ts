import type { MediaInfo, MediaMap } from '../../src/core/asset.ts';
import {
  createDocument,
  isPlayingClip,
  type Clip,
  type ProjectDocument,
  type Track,
  type VideoClip,
} from '../../src/core/document.ts';
import { sourceFrameAt } from '../../src/core/source-time.ts';
import { createClip } from '../../src/core/timeline.ts';

export const VIDEO = 'videoasset0001';
export const SHORT_VIDEO = 'videoasset0002';
export const MUSIC = 'audioasset0001';
export const PHOTO = 'imageasset0001';

const base: MediaInfo = { kind: 'video', duration: 10, hasAudio: true, width: 1920, height: 1080, fps: 30 };

export const media = {
  [VIDEO]: base,
  [SHORT_VIDEO]: { ...base, duration: 4, hasAudio: false },
  [MUSIC]: { ...base, kind: 'audio', duration: 60, width: 0, height: 0, fps: 0 },
  [PHOTO]: { ...base, kind: 'image', duration: 0, hasAudio: false, width: 800, height: 600, fps: 0 },
} satisfies MediaMap;

/** Video clips have every field that the other clips with media have. */
type ClipInput = { asset: keyof typeof media | string } & Partial<Omit<VideoClip, 'kind' | 'assetId'>>;

export function clip({ asset, ...overrides }: ClipInput): Clip {
  const info = media[asset as keyof typeof media];
  return { ...createClip(asset, info, 30), ...overrides } as Clip;
}

/** Document with the given tracks, main track last among the video tracks. */
export function documentWith(
  tracks: Array<{ kind: Track['kind']; clips: Clip[] }>,
  settings: Partial<ProjectDocument['settings']> = {},
): ProjectDocument {
  const empty = createDocument('Test');
  return {
    ...empty,
    settings: { ...empty.settings, autoFormat: false, ...settings },
    tracks: tracks.map((track, index) => ({
      id: `track00${index}x`,
      muted: false,
      hidden: false,
      ...track,
    })),
  };
}

/** What a track shows at each frame: "asset@sourceFrame", the text of a title, or "-" for a gap. */
export function frameMap(track: Track): string[] {
  const frames: string[] = [];
  for (const item of track.clips) {
    while (frames.length < item.start) frames.push('-');
    for (let offset = 0; offset < item.duration; offset += 1) {
      if (item.kind === 'text') frames.push(item.text);
      else frames.push(`${item.assetId}@${isPlayingClip(item) ? sourceFrameAt(item, offset) : 'still'}`);
    }
  }
  return frames;
}
