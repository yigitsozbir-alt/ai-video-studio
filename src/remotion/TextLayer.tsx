import type { CSSProperties, ReactNode } from 'react';
import { AbsoluteFill, useCurrentFrame, useVideoConfig } from 'remotion';
import type { TextClip, TextStyle } from '../core/document.ts';
import { motionAt } from '../core/motion.ts';
import { fadeLevel } from '../core/sound.ts';
import type { Piece } from '../core/transition.ts';
import { backgroundHeight, fitText } from './fit-text.ts';
import { fontFace, toDisplay } from './fonts.ts';
import { pieceStyle } from './piece-style.ts';

/** Free space between a text and the edge of the canvas. */
const MARGIN = 0.05;

const clamp01 = (value: number) => Math.min(1, Math.max(0, value));
const easeOut = (t: number) => 1 - (1 - clamp01(t)) ** 3;

interface TextLayerProps {
  piece: Piece<TextClip>;
  /** Frame of the clip at which this layer starts. */
  offset: number;
  language: string;
}

/** A title. */
export function TextLayer({ piece, offset, language }: TextLayerProps) {
  const { clip } = piece;
  const frame = useCurrentFrame() + offset;
  const { width, height, fps } = useVideoConfig();
  const { layout, style } = clip;
  const move = motionAt(clip.motion, frame);
  const transition = pieceStyle(piece, clip.start + frame);

  // The text grows from its anchor: the left edge, the middle or the right edge.
  const anchor = { x: width * (0.5 + layout.x), y: height * (0.5 + layout.y) };
  const free = { left: anchor.x - width * MARGIN, right: width * (1 - MARGIN) - anchor.x };
  const room =
    style.align === 'left' ? free.right : style.align === 'right' ? free.left : 2 * Math.min(free.left, free.right);
  const maxWidth = Math.max(width * 0.2, room / Math.max(1, layout.scale));
  const lineHeight = lineHeightOf(style, style.lineHeight, 1.4);
  const block = fitText(
    { ...style, lineHeight, text: toDisplay(clip.text, style, language), size: style.size * Math.min(width, height) },
    maxWidth,
    (height * (1 - 2 * MARGIN)) / Math.max(1, layout.scale),
  );

  const transform = [
    `translate(${(move.x + transition.x) * width}px, ${(move.y + transition.y) * height}px)`,
    `rotate(${layout.rotation}deg)`,
    `scale(${layout.scale * move.scale * transition.scale})`,
  ].join(' ');
  const [toX, justifyContent] = (
    { left: ['0%', 'flex-start'], center: ['-50%', 'center'], right: ['-100%', 'flex-end'] } as const
  )[style.align];
  const [cropLeft, cropTop, cropRight, cropBottom] = transition.crop.map((part) => `${part * 100}%`);
  const covered = transition.cover?.opacity ?? 0;

  return (
    <AbsoluteFill
      lang={language}
      style={{
        opacity: layout.opacity * fadeLevel(clip, frame) * transition.opacity * (1 - covered),
        clipPath: transition.crop.some((part) => part > 0)
          ? `inset(${cropTop} ${cropRight} ${cropBottom} ${cropLeft})`
          : undefined,
      }}
    >
      <div style={{ position: 'absolute', left: anchor.x, top: anchor.y, transform, transformOrigin: '0 0' }}>
        <div
          style={{
            position: 'absolute',
            width: 'max-content',
            transform: `translate(${toX}, -50%)`,
            display: 'flex',
            justifyContent,
          }}
        >
          <AnimatedText
            text={block.text}
            style={style}
            size={block.size}
            lineHeight={lineHeight}
            // Letters that move apart must not leave the picture.
            freeWidth={width * 0.96 - block.width}
            animation={clip.animation}
            seconds={frame / fps}
            length={clip.duration / fps}
          />
        </div>
      </div>
    </AbsoluteFill>
  );
}

/** Boxes behind lines need more room than letters alone, `least` or more. */
export function lineHeightOf({ font, weight, backing }: Pick<TextStyle, 'font' | 'weight' | 'backing'>, wished: number, least: number): number {
  return backing === 'box' ? Math.max(wished, least, backgroundHeight(font, weight) + 0.06) : wished;
}

/** Room above and below the letters in pixels, with which the boxes of two lines meet. Lines that are far apart have boxes of their own. */
function boxRoom({ font, weight }: Pick<TextStyle, 'font' | 'weight'>, size: number, lineHeight: number): number {
  const half = ((lineHeight - backgroundHeight(font, weight)) * size) / 2;
  // One pixel more, because browsers round the height of the letters.
  return half > size * 0.2 ? size * 0.12 : half + 1;
}

/** Look of the letters, shared by titles and captions. */
export function letterStyle(
  style: Pick<TextStyle, 'font' | 'weight' | 'color' | 'backing' | 'backingColor'>,
  size: number,
  lineHeight: number,
): CSSProperties {
  const base: CSSProperties = {
    ...fontFace(style.font, style.weight),
    // Weights a font does not have must not be drawn as blurred copies.
    fontSynthesis: 'none',
    fontSize: size,
    color: style.color,
    fontKerning: 'normal',
  };
  switch (style.backing) {
    case 'shadow':
      return {
        ...base,
        // A tight one draws the edge of the letters, a wide one darkens what is behind them.
        textShadow: `0 ${size * 0.02}px ${size * 0.05}px ${style.backingColor}cc, 0 ${size * 0.03}px ${size * 0.4}px ${style.backingColor}99`,
      };
    case 'outline':
      return { ...base, WebkitTextStroke: `${size * 0.16}px ${style.backingColor}`, paintOrder: 'stroke fill' };
    case 'box':
      return {
        ...base,
        backgroundColor: style.backingColor,
        padding: `${boxRoom(style, size, lineHeight)}px 0.36em`,
        borderRadius: '0.14em',
        boxDecorationBreak: 'clone',
        WebkitBoxDecorationBreak: 'clone',
      };
    case 'none':
      return base;
  }
}

interface AnimatedTextProps {
  text: string;
  style: TextStyle;
  size: number;
  lineHeight: number;
  freeWidth: number;
  animation: TextClip['animation'];
  /** Since the start of the clip. */
  seconds: number;
  length: number;
}

function AnimatedText({ text, style, size, lineHeight, freeWidth, animation, seconds, length }: AnimatedTextProps) {
  // Short clips animate faster, so the text can still be read.
  const enter = easeOut(seconds / Math.min(0.6, length * 0.3));
  const outer: CSSProperties = {
    lineHeight,
    textAlign: style.align,
    whiteSpace: 'pre',
  };
  let spacing = style.spacing;
  let content: ReactNode = text;

  switch (animation) {
    case 'none':
      break;
    case 'fade':
      outer.opacity = enter;
      break;
    case 'rise':
      outer.opacity = enter;
      outer.transform = `translateY(${(1 - enter) * 0.6 * size}px)`;
      break;
    case 'pop': {
      const t = clamp01(seconds / Math.min(0.45, length * 0.3));
      // Goes slightly beyond its size and settles.
      outer.transform = `scale(${1 - 0.45 * Math.exp(-6 * t) * Math.cos(9 * t) * (1 - t)})`;
      outer.opacity = clamp01(t * 4);
      break;
    }
    case 'tracking': {
      const letters = Math.max(...text.split('\n').map((line) => line.length));
      const reach = Math.max(0, Math.min(0.3, freeWidth / (letters * size)));
      outer.opacity = enter;
      spacing += (1 - easeOut(seconds / Math.min(1.6, length * 0.6))) * reach;
      break;
    }
    case 'wipe':
      // Room on all sides keeps shadows and the parts of letters that hang over.
      outer.clipPath = `inset(-0.5em ${(1 - easeOut(seconds / Math.min(0.9, length * 0.4))) * 105 - 5}% -0.5em -0.5em)`;
      break;
    case 'words':
      content = <Words text={text} size={size} seconds={seconds} length={length} />;
      break;
    case 'typing':
      content = <Typed text={text} seconds={seconds} length={length} />;
      break;
  }

  return (
    // The same font as the letters, because every line is at least as high as the one around them asks for.
    <div style={{ ...outer, ...fontFace(style.font, style.weight), fontSize: size }}>
      <span style={{ ...letterStyle(style, size, lineHeight), letterSpacing: `${spacing}em` }}>{content}</span>
    </div>
  );
}

function Words({ text, size, seconds, length }: { text: string; size: number; seconds: number; length: number }) {
  const parts = text.split(/(\s+)/);
  const count = Math.ceil(parts.length / 2);
  // The last word arrives before half of the time is over.
  const delay = Math.min(0.14, (length * 0.45) / count);
  return parts.map((part, index) => {
    if (index % 2 === 1) return part;
    const enter = easeOut((seconds - (index / 2) * delay) / 0.4);
    return (
      <span
        key={index}
        style={{ display: 'inline-block', opacity: enter, transform: `translateY(${(1 - enter) * 0.45 * size}px)` }}
      >
        {part}
      </span>
    );
  });
}

function Typed({ text, seconds, length }: { text: string; seconds: number; length: number }) {
  const letters = [...text];
  const perSecond = Math.max(22, letters.length / (length * 0.5));
  const shown = Math.floor(seconds * perSecond);
  // Hidden letters keep their place, so lines do not break anew while typing.
  return (
    <>
      {letters.slice(0, shown).join('')}
      <span style={{ visibility: 'hidden' }}>{letters.slice(shown).join('')}</span>
    </>
  );
}
