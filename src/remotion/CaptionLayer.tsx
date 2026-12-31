import { useMemo, type CSSProperties } from 'react';
import { AbsoluteFill, useCurrentFrame, useVideoConfig } from 'remotion';
import { activeWord, captionCues, type Cue } from '../core/captions.ts';
import type { CaptionStyle, ProjectDocument } from '../core/document.ts';
import { letterboxBars } from '../core/framing.ts';
import { fitText } from './fit-text.ts';
import { fontFace, toDisplay } from './fonts.ts';
import { letterStyle, lineHeightOf } from './TextLayer.tsx';

export function CaptionLayer({ document }: { document: ProjectDocument }) {
  const frame = useCurrentFrame();
  const cues = useMemo(() => captionCues(document), [document]);
  const { captions } = document;
  const cue = findCue(cues, frame);
  if (!captions || captions.hidden || !cue) return null;
  return (
    <Caption
      cue={cue}
      style={captions.style}
      frame={frame}
      letterbox={document.look?.letterbox ?? null}
      language={document.settings.language}
    />
  );
}

/** Cues are in order and do not overlap. */
function findCue(cues: Cue[], frame: number): Cue | undefined {
  let [low, high] = [0, cues.length];
  while (low < high) {
    const middle = (low + high) >> 1;
    if (cues[middle]!.to > frame) high = middle;
    else low = middle + 1;
  }
  const cue = cues[low];
  return cue && cue.from <= frame ? cue : undefined;
}

interface CaptionProps {
  cue: Cue;
  style: CaptionStyle;
  frame: number;
  letterbox: number | null;
  language: string;
}

function Caption({ cue, style, frame, letterbox, language }: CaptionProps) {
  const { width, height, fps } = useVideoConfig();
  // The position counts from the edge of the picture, not from the bars around it.
  const { down } = letterboxBars(letterbox, width, height);
  const y = (down + style.y * (height - 2 * down)) / height;
  const lineHeight = lineHeightOf(style, 1.25, 1.5);
  const isShort = style.wordsAtOnce !== null && style.wordsAtOnce <= 5;
  // Long lines of text are hard to follow, so wide pictures do not use their whole width.
  const maxWidth = Math.min(width * 0.86, height * (isShort ? 1.5 : 1.25));
  const { size, text } = fitText(
    {
      text: cue.words.map((word) => toDisplay(word.text, style, language)).join(' '),
      font: style.font,
      weight: style.weight,
      size: style.size * Math.min(width, height),
      spacing: 0,
      lineHeight,
    },
    maxWidth,
    height * 0.4,
  );
  const active = style.highlight === null || !cue.isTimed ? -1 : activeWord(cue, frame);
  // Words that change quickly arrive with a small movement. Whole lines would only distract with it.
  const enter = isShort ? Math.min(1, (frame - cue.from + 1) / (fps * 0.12)) : 1;

  return (
    <AbsoluteFill lang={language}>
      <div
        style={{
          position: 'absolute',
          left: 0,
          right: 0,
          ...place(y, height, size * lineHeight),
          display: 'flex',
          justifyContent: 'center',
          scale: 0.9 + 0.1 * enter,
        }}
      >
        <div style={{ whiteSpace: 'pre', textAlign: 'center', lineHeight, fontSize: size, ...fontFace(style.font, style.weight) }}>
          <span style={letterStyle(style, size, lineHeight)}>
            {/* Every second part is the space or the line break between two words. */}
            {text.split(/(\s)/).map((part, index) => (
              <span key={index} style={index === active * 2 ? { color: style.highlight! } : undefined}>
                {part}
              </span>
            ))}
          </span>
        </div>
      </div>
    </AbsoluteFill>
  );
}

/** Near an edge the nearest line keeps its place and more lines grow away from the edge. */
function place(y: number, height: number, line: number): CSSProperties {
  if (y > 0.7) return { bottom: height * (1 - y) - line / 2 };
  if (y < 0.3) return { top: height * y - line / 2 };
  return { top: height * y, translate: '0 -50%' };
}
