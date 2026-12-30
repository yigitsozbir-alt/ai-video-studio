import { Video } from '@remotion/media';
import { blur } from '@remotion/effects/blur';
import { glow } from '@remotion/effects/glow';
import { zoomBlur } from '@remotion/effects/zoom-blur';
import type { CSSProperties } from 'react';
import { AbsoluteFill, Img, useCurrentFrame, useVideoConfig, type EffectDescriptor } from 'remotion';
import type { ImageClip, Look, VideoClip } from '../core/document.ts';
import { fittedSize, type Size } from '../core/framing.ts';
import { effectLevel, motionAt } from '../core/motion.ts';
import { fadeLevel } from '../core/sound.ts';
import { sourceFrameAt } from '../core/source-time.ts';
import type { Piece } from '../core/transition.ts';
import { glitchEffect } from './glitch-effect.ts';
import { gradeEffect, type CanvasMap } from './grade-effect.ts';
import { pieceStyle } from './piece-style.ts';
import type { ClipSource } from './props.ts';

export interface PictureLayerProps {
  piece: Piece<VideoClip | ImageClip>;
  source: ClipSource;
  look: Look | null;
  /** Frame of the clip at which this layer starts. */
  offset: number;
  /** Colour behind the picture. The main track has one, so its transitions cover what is below. */
  background: string | null;
}

export function PictureLayer({ piece, source, look, offset, background }: PictureLayerProps) {
  const { clip } = piece;
  const frame = useCurrentFrame() + offset;
  const { width, height, fps } = useVideoConfig();
  const canUseEffects = useWebGl2();
  if (!source.picture) return null;

  const { layout, pane } = clip;
  const shortSide = Math.min(width, height);
  const area: Size = { width: width * (pane?.width ?? 1), height: height * (pane?.height ?? 1) };
  const corner = { x: width * (pane?.x ?? 0), y: height * (pane?.y ?? 0) };
  const natural: Size = source.media.width > 0 ? source.media : area;

  const transition = pieceStyle(piece, clip.start + frame);
  const move = motionAt(clip.motion, frame);
  const impact = clip.effects.map((effect) => ({ effect, level: effectLevel(effect, clip.duration, frame) }));
  const jolt = impact
    .filter(({ effect }) => effect.kind === 'shake')
    .reduce((sum, { level }) => sum + level, 0);
  const shake = shakeAt(jolt, frame / fps, seedOf(clip.id));

  const placed: Placement = {
    size: fittedSize(natural, area, layout.fit),
    scale: layout.scale * move.scale * shake.scale,
    x: area.width * (layout.x + move.x) + shake.x * shortSide,
    y: area.height * (layout.y + move.y) + shake.y * shortSide,
    rotation: layout.rotation + shake.rotation,
  };
  const zoom = Math.max(1, ...(clip.motion?.keys.map((key) => key.scale) ?? []));

  /** Colour, then light, then everything that smears the picture. */
  const effectsFor = (place: Placement, resolution: Size, softness: number): EffectDescriptor<unknown>[] => {
    if (!canUseEffects) return [];
    // Pixels of the effect canvas for one pixel on the screen.
    const density = resolution.width / (place.size.width * place.scale);
    const chain: (EffectDescriptor<unknown> | null)[] = [
      gradeEffect(clip.color, source.media.isTransparent ? null : look, {
        canvas: canvasMap(place, area, corner, { width, height }),
        grains: [(width / shortSide) * 900, (height / shortSide) * 900],
        frame: clip.start + frame,
      }),
    ];
    for (const { effect, level } of impact) {
      if (level <= 0) continue;
      if (effect.kind === 'glow') {
        chain.push(glow({ radius: shortSide * 0.045 * density, intensity: level * 1.1, threshold: 0.5, color: '#fff1dc' }));
      }
      // Holds each pattern for two frames, so the eye has a chance to see it.
      if (effect.kind === 'glitch') chain.push(glitchEffect({ amount: level, seed: (seedOf(clip.id) + (frame >> 1)) % 977 }));
    }
    const [blurX, blurY] = [Math.max(softness, transition.blurX), Math.max(softness, transition.blurY)];
    if (blurX > 0) chain.push(blur({ radius: blurX * shortSide * density, horizontal: true, vertical: false }));
    if (blurY > 0) chain.push(blur({ radius: blurY * shortSide * density, horizontal: false, vertical: true }));
    if (transition.zoomBlur > 0) {
      chain.push(zoomBlur({ amount: transition.zoomBlur * Math.min(resolution.width, resolution.height), samples: 24 }));
    }
    return chain.filter((effect) => effect !== null);
  };

  const position = clip.kind === 'video' ? sourceFrameAt(clip, offset) : 0;
  const picture = (place: Placement, resolution: Size, softness = 0) => (
    <Picture
      clip={clip}
      src={source.picture!}
      position={Math.max(0, position)}
      effects={effectsFor(place, resolution, softness)}
      resolution={resolution}
      style={placementStyle(place)}
    />
  );
  const [cropLeft, cropTop, cropRight, cropBottom] = transition.crop.map((part) => `${part * 100}%`);

  return (
    <div
      style={{
        position: 'absolute',
        left: corner.x,
        top: corner.y,
        width: area.width,
        height: area.height,
        overflow: 'hidden',
        borderRadius: pane ? pane.radius * shortSide : undefined,
      }}
    >
      <AbsoluteFill
        style={{
          backgroundColor: background ?? undefined,
          opacity: layout.opacity * fadeLevel(clip, frame) * transition.opacity,
          transform:
            transition.x !== 0 || transition.y !== 0 || transition.scale !== 1
              ? `translate(${transition.x * 100}%, ${transition.y * 100}%) scale(${transition.scale})`
              : undefined,
          clipPath: transition.crop.some((part) => part > 0)
            ? `inset(${cropTop} ${cropRight} ${cropBottom} ${cropLeft})`
            : undefined,
        }}
      >
        {layout.fit === 'blur' && picture(...blurredCopy(natural, area))}
        {picture(placed, neededResolution(natural, placed, layout.scale * zoom))}
        {clip.effects
          .filter((effect) => effect.kind === 'leak')
          .map((effect, index) => (
            <LightLeak
              key={index}
              amount={effect.amount}
              progress={(frame - effect.at) / (effect.duration ?? clip.duration)}
              seed={seedOf(clip.id) + index}
            />
          ))}
        {transition.cover && transition.cover.opacity > 0 && (
          <AbsoluteFill style={{ backgroundColor: transition.cover.color, opacity: transition.cover.opacity }} />
        )}
      </AbsoluteFill>
    </div>
  );
}

/** Warm light that gets into the camera on one side, drifts inwards and goes again. */
function LightLeak({ amount, progress, seed }: { amount: number; progress: number; seed: number }) {
  if (progress <= 0 || progress >= 1) return null;
  const [side, height, warmth] = [noise(1, seed), noise(2, seed), noise(3, seed)];
  const near = -8 + 34 * progress;
  const far = -14 + 62 * progress;
  const at = (distance: number) => `${side < 0.5 ? distance : 100 - distance}%`;
  const glowAt = (x: string, y: number, width: number, tall: number, inner: string, outer: string) =>
    `radial-gradient(ellipse ${width}% ${tall}% at ${x} ${y}%, ${inner}, ${outer} 42%, transparent 74%)`;
  return (
    <AbsoluteFill
      style={{
        mixBlendMode: 'screen',
        opacity: amount * Math.sin(Math.PI * progress),
        backgroundImage: [
          glowAt(at(near), 20 + 60 * height, 26, 75, 'rgb(255 226 168 / 0.95)', 'rgb(255 150 62 / 0.5)'),
          glowAt(at(near + 6), 50, 58, 130, 'rgb(255 112 38 / 0.85)', `rgb(${200 + 40 * warmth} 42 28 / 0.42)`),
          glowAt(at(far), 80 - 60 * height, 40, 60, 'rgb(255 92 70 / 0.45)', 'rgb(190 40 90 / 0.18)'),
        ].join(', '),
      }}
    />
  );
}

/** Size and position of the whole source picture. The middle of the area is 0. */
interface Placement {
  size: Size;
  scale: number;
  x: number;
  y: number;
  rotation: number;
}

function placementStyle({ size, scale, x, y, rotation }: Placement): CSSProperties {
  return {
    position: 'absolute',
    left: '50%',
    top: '50%',
    width: size.width,
    height: size.height,
    maxWidth: 'none',
    transform: `translate(-50%, -50%) translate(${x}px, ${y}px) rotate(${rotation}deg) scale(${scale})`,
  };
}

function canvasMap(place: Placement, area: Size, corner: { x: number; y: number }, canvas: Size): CanvasMap {
  const angle = (place.rotation * Math.PI) / 180;
  const [w, h] = [place.size.width * place.scale, place.size.height * place.scale];
  const [cos, sin] = [Math.cos(angle), Math.sin(angle)];
  const [xx, xy, yx, yy] = [
    (cos * w) / canvas.width,
    (-sin * h) / canvas.width,
    (sin * w) / canvas.height,
    (cos * h) / canvas.height,
  ];
  const middle = {
    x: (corner.x + area.width / 2 + place.x) / canvas.width,
    y: (corner.y + area.height / 2 + place.y) / canvas.height,
  };
  return [xx, xy, yx, yy, middle.x - (xx + xy) / 2, middle.y - (yx + yy) / 2];
}

/** The filling behind a picture of another shape: enlarged, soft and slightly darker. */
function blurredCopy(natural: Size, area: Size): [Placement, Size, number] {
  const size = fittedSize(natural, area, 'cover');
  const small = 240 / Math.max(natural.width, natural.height);
  return [
    { size, scale: 1.12, x: 0, y: 0, rotation: 0 },
    // Few pixels are enough for something this soft, and cost next to nothing.
    { width: even(natural.width * small), height: even(natural.height * small) },
    0.045,
  ];
}

const even = (value: number) => Math.max(2, Math.round(value / 2) * 2);

/** Effects run on as many pixels as the picture fills on the screen, and never on more than it has. */
function neededResolution(natural: Size, { size }: Placement, scale: number): Size {
  const ratio = Math.min(1, (size.width * scale) / natural.width);
  return { width: even(natural.width * ratio), height: even(natural.height * ratio) };
}

interface PictureProps {
  clip: VideoClip | ImageClip;
  src: string;
  position: number;
  effects: EffectDescriptor<unknown>[];
  resolution: Size;
  style: CSSProperties;
}

function Picture({ clip, src, position, effects, resolution, style }: PictureProps) {
  if (clip.kind === 'image') return <Img src={src} pauseWhenLoading effects={effects} style={style} />;
  return (
    <Video
      src={src}
      trimBefore={position}
      playbackRate={clip.speed}
      muted
      objectFit="fill"
      effects={effects}
      effectsOutputSize={effects.length > 0 ? resolution : undefined}
      style={style}
    />
  );
}

let webGl2: boolean | undefined;

/** Without it the picture is shown as it is. An error would leave the preview empty. */
function useWebGl2(): boolean {
  webGl2 ??= typeof document !== 'undefined' && document.createElement('canvas').getContext('webgl2') !== null;
  return webGl2;
}

/** The same number for the same text, so every render of a frame looks the same. */
function seedOf(text: string): number {
  let hash = 7;
  for (const character of text) hash = (hash * 31 + character.charCodeAt(0)) % 100_003;
  return hash;
}

function noise(step: number, seed: number): number {
  const value = Math.sin(step * 127.1 + seed * 0.317) * 43758.5453;
  return value - Math.floor(value);
}

/** A hand-held jolt: a few waves of unrelated speeds. The picture grows a little to hide its edges. */
function shakeAt(level: number, seconds: number, seed: number): { x: number; y: number; rotation: number; scale: number } {
  if (level <= 0) return { x: 0, y: 0, rotation: 0, scale: 1 };
  const wave = (speed: number, phase: number) => Math.sin(seconds * speed + phase + seed);
  return {
    x: 0.022 * level * (0.6 * wave(47, 0) + 0.4 * wave(71, 1.7)),
    y: 0.022 * level * (0.6 * wave(53, 2.9) + 0.4 * wave(83, 0.6)),
    rotation: 0.7 * level * wave(37, 4.1),
    scale: 1 + 0.07 * level,
  };
}
