import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import type { PlayingClip } from '@/core/document';
import { fadeLevel } from '@/core/sound';
import { sourceFrameAt } from '@/core/source-time';
import type { Waveform as WaveformSource } from '@/core/asset';

const BAR = 2;
const PITCH = 3;

const cache = new Map<string, Promise<Uint8Array>>();

function loadPeaks(url: string): Promise<Uint8Array> {
  const known = cache.get(url);
  if (known) return known;
  const loading = fetch(url).then(async (response) => {
    if (!response.ok) throw new Error(`Waveform answered ${response.status}`);
    return new Uint8Array(await response.arrayBuffer());
  });
  cache.set(url, loading);
  // A failed download may work the next time the clip appears.
  loading.catch(() => cache.delete(url));
  return loading;
}

interface WaveformProps {
  clip: PlayingClip;
  source: WaveformSource;
  fps: number;
  /** Pixels per frame. */
  scale: number;
  /** Visible part of the clip in pixels. */
  from: number;
  to: number;
  height: number;
  isSilent: boolean;
}

/** Loudness of the visible part, with volume and fades applied. */
export function Waveform({ clip, source, fps, scale, from, to, height, isSilent }: WaveformProps) {
  const canvas = useRef<HTMLCanvasElement>(null);
  const [peaks, setPeaks] = useState<Uint8Array | null>(null);
  const width = Math.max(0, Math.ceil(to - from));

  useEffect(() => {
    let isCurrent = true;
    loadPeaks(source.url).then(
      (loaded) => isCurrent && setPeaks(loaded),
      () => {},
    );
    return () => {
      isCurrent = false;
    };
  }, [source.url]);

  useLayoutEffect(() => {
    const element = canvas.current;
    const context = element?.getContext('2d');
    if (!element || !context || !peaks || width === 0) return;
    const ratio = Math.min(window.devicePixelRatio || 1, 2);
    element.width = Math.round(width * ratio);
    element.height = Math.round(height * ratio);
    context.scale(ratio, ratio);
    context.fillStyle = getComputedStyle(element).color;

    const peaksPerFrame = source.peaksPerSecond / fps;
    // Bars are fixed to the source, so they do not flicker while scrolling or trimming.
    const offset = (clip.sourceStart / clip.speed) * scale;
    const firstBar = Math.floor((from + offset) / PITCH);
    const lastBar = Math.ceil((to + offset) / PITCH);
    for (let bar = firstBar; bar < lastBar; bar += 1) {
      const x = bar * PITCH - offset;
      const frame = x / scale;
      const start = Math.max(0, Math.floor(sourceFrameAt(clip, frame) * peaksPerFrame));
      const end = Math.max(start + 1, Math.floor(sourceFrameAt(clip, frame + PITCH / scale) * peaksPerFrame));
      let loudest = 0;
      for (let index = start; index < end && index < peaks.length; index += 1) {
        loudest = Math.max(loudest, peaks[index]!);
      }
      const level = Math.min(1, (loudest / 255) * clip.volume * fadeLevel(clip, frame));
      const size = Math.max(1, level ** 0.75 * (height - 2));
      context.fillRect(x - from, (height - size) / 2, BAR, size);
    }
  }, [peaks, clip, source.peaksPerSecond, fps, scale, from, to, width, height]);

  return (
    <canvas
      ref={canvas}
      aria-hidden
      className={isSilent ? 'text-faint/50' : 'text-sound'}
      style={{ position: 'absolute', left: from, width, height }}
    />
  );
}
