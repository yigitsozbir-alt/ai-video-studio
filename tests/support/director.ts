import type { Analysis, Listening, SpokenLine } from '../../src/core/analysis.ts';
import type { MediaInfo } from '../../src/core/asset.ts';
import type { Plan, Shot } from '../../src/director/plan.ts';
import type { Source, SourceMap } from '../../src/director/source.ts';

/** Footage that only exists as numbers, for tests of what the director decides with. */

interface VideoOptions {
  duration?: number;
  width?: number;
  height?: number;
  fps?: number;
  hasAudio?: boolean;
  lines?: SpokenLine[];
  /** Loudness in dB while somebody speaks, and the rest of the time. */
  speech?: number;
  room?: number;
  /** Loudness at a second, instead of speech and room. */
  level?: (second: number) => number;
  cuts?: number[];
  /** How fast the camera turns to the right, in percent of the picture per second. */
  pan?: number;
}

export function video(label: string, options: VideoOptions = {}): Source {
  const { duration = 20, width = 1920, height = 1080, fps = 30, hasAudio = true, lines = [] } = options;
  const samples = Math.ceil(duration / 0.25);
  const flat = (value: number) => Array.from({ length: samples }, () => value);
  const analysis: Analysis = {
    version: 1,
    picture: {
      ...{ step: 0.25, cuts: options.cuts ?? [], dark: flat(12), middle: flat(110), bright: flat(230) },
      ...{ u: flat(0), v: flat(0), action: flat(0.5), panX: flat(options.pan ?? 0), panY: flat(0), zoom: flat(0), shake: flat(0.05) },
      sharpness: flat(60),
    },
    sound: hasAudio ? soundOf(duration, lines, options.speech ?? -20, options.room ?? -50, options.level) : null,
    music: null,
  };
  return {
    ...{ label, assetId: idOf(label), name: `${label}.mp4`, kind: 'video' },
    media: { kind: 'video', duration, hasAudio, width, height, fps },
    analysis,
    listening: hasAudio ? listeningOf(lines) : null,
  };
}

export function photo(label: string, width = 3000, height = 2000): Source {
  const media: MediaInfo = { kind: 'image', duration: 0, hasAudio: false, width, height, fps: 0 };
  return { label, assetId: idOf(label), name: `${label}.jpg`, kind: 'image', media, analysis: null, listening: null };
}

/** Music with an even beat that starts at `first`. */
export function music(label: string, { tempo = 120, duration = 60, first = 0, confidence = 0.9 } = {}): Source {
  const beats: number[] = [];
  for (let at = first; at < duration; at += 60 / tempo) beats.push(Math.round(at * 1000) / 1000);
  return {
    ...{ label, assetId: idOf(label), name: `${label}.mp3`, kind: 'audio' },
    media: { kind: 'audio', duration, hasAudio: true, width: 0, height: 0, fps: 0 },
    analysis: {
      ...{ version: 1, picture: null, sound: soundOf(duration, [], -12, -12) },
      music: { tempo, confidence, beats, firstDownbeat: 0, sections: [{ start: 0, end: duration, energy: 0.5 }] },
    },
    listening: { ...listeningOf([]), events: [{ name: 'Music', start: 0, end: duration, certainty: 0.9 }] },
  };
}

/** A line whose words last 0.3 s each, with 0.1 s between them. */
export function line(start: number, text: string, certainty = 0.95): SpokenLine {
  const words = text.split(' ').map((word, index) => {
    const from = start + index * 0.4;
    return { text: word, start: Math.round(from * 1000) / 1000, end: Math.round((from + 0.3) * 1000) / 1000 };
  });
  return { start: words[0]!.start, end: words.at(-1)!.end, words, certainty };
}

export const mapOf = (...sources: Source[]): SourceMap => new Map(sources.map((source) => [source.label, source]));

export function planOf(shots: Array<Partial<Shot> & Pick<Shot, 'source'>>, change: Partial<Plan> = {}): Plan {
  return {
    ...{ title: 'Deneme', story: 'Bir deneme.', format: { aspect: '16:9', fps: 25 }, language: 'tr' },
    shots: shots.map((shot, index) => ({ id: `s${index + 1}`, why: 'Deneme.', ...shot })),
    ...change,
  };
}

const idOf = (label: string) => `asset${label.toLowerCase()}`.padEnd(12, '0');

const listeningOf = (lines: SpokenLine[]): Listening => ({
  ...{ version: 1, model: 'turbo', language: 'tr', lines },
  events: lines.map(({ start, end }) => ({ name: 'Speech', start, end, certainty: 0.9 })),
});

function soundOf(duration: number, lines: SpokenLine[], speech: number, room: number, levelAt?: (second: number) => number): Analysis['sound'] {
  const level = Array.from({ length: Math.ceil(duration / 0.1) }, (_, index) => {
    const at = index * 0.1 + 0.05;
    if (levelAt) return levelAt(at);
    return lines.some((spoken) => spoken.words.some((word) => word.start - 0.05 <= at && word.end + 0.05 >= at)) ? speech : room;
  });
  return { step: 0.1, level, floor: Math.min(...level), peaks: [] };
}
