import { useLayoutEffect, useMemo, useState } from 'react';
import { AbsoluteFill, getRemotionEnvironment, Sequence, useDelayRender, useVideoConfig } from 'remotion';
import type { Look, TextClip } from '../core/document.ts';
import { letterboxBars } from '../core/framing.ts';
import type { Scene, ScenePiece } from '../core/scene.ts';
import { CaptionLayer } from './CaptionLayer.tsx';
import { loadFonts, usedFonts } from './fonts.ts';
import { PictureLayer, type PictureLayerProps } from './PictureLayer.tsx';
import type { PictureSource, SceneProps } from './props.ts';
import { TextLayer } from './TextLayer.tsx';

/** Draws a scene. The preview and the export use this same component. */
export function SceneView({ scene, sources }: Pick<SceneProps, 'scene' | 'sources'>) {
  useSceneFonts(scene);
  const { background, language, look, pieces } = scene;
  return (
    <AbsoluteFill style={{ backgroundColor: background }}>
      {pieces.map((piece) => (
        <PictureSequence key={piece.clip.id} piece={piece} sources={sources} look={look} background={background} />
      ))}
      <Letterbox ratio={look?.letterbox ?? null} />
      {/* Titles stay above every picture and above the bars. */}
      {pieces
        .filter((piece): piece is ScenePiece<TextClip> => piece.clip.kind === 'text')
        .map((piece) => (
          <Sequence key={piece.clip.id} from={piece.from} durationInFrames={piece.until - piece.from} layout="none">
            <TextLayer piece={piece} offset={piece.from - piece.clip.start} language={language} />
          </Sequence>
        ))}
      <CaptionLayer scene={scene} />
    </AbsoluteFill>
  );
}

interface PictureSequenceProps {
  piece: ScenePiece;
  sources: Record<string, PictureSource | undefined>;
  look: Look | null;
  background: string;
}

function PictureSequence({ piece, sources, look, background }: PictureSequenceProps) {
  const { fps } = useVideoConfig();
  const { clip, from, until, isMain } = piece;
  if (clip.kind === 'text') return null;
  // A clip whose media is missing or still loading leaves a hole, not an error.
  const source = sources[clip.assetId];
  if (!source) return null;
  return (
    <Sequence from={from} durationInFrames={until - from} premountFor={fps}>
      <PictureLayer
        piece={piece as PictureLayerProps['piece']}
        source={source}
        look={look}
        offset={from - clip.start}
        background={isMain ? background : null}
      />
    </Sequence>
  );
}

/** Black bars that give the picture another shape. */
function Letterbox({ ratio }: { ratio: number | null }) {
  const { width, height } = useVideoConfig();
  const { across, down } = letterboxBars(ratio, width, height);
  if (across < 1 && down < 1) return null;
  return (
    <AbsoluteFill
      style={{ borderStyle: 'solid', borderColor: 'black', borderWidth: `${down}px ${across}px`, boxSizing: 'border-box' }}
    />
  );
}

/** The export waits for the fonts. The preview draws right away and corrects itself. */
function useSceneFonts(scene: Scene): void {
  const { delayRender, continueRender, cancelRender } = useDelayRender();
  const [, redraw] = useState(0);
  const needed = useMemo(() => JSON.stringify(usedFonts(scene)), [scene]);
  // Before the first paint, so the export cannot take a picture without the fonts.
  useLayoutEffect(() => {
    let isCurrent = true;
    const { isRendering } = getRemotionEnvironment();
    const handle = isRendering ? delayRender('Loading fonts') : null;
    loadFonts(JSON.parse(needed) as ReturnType<typeof usedFonts>)
      // Text was measured with a stand-in until now.
      .then(() => {
        if (isCurrent) redraw((count) => count + 1);
        if (handle !== null) requestAnimationFrame(() => continueRender(handle));
      })
      .catch((error: unknown) => {
        if (handle !== null) cancelRender(error);
        else console.warn('A font could not be loaded:', error);
      });
    return () => {
      isCurrent = false;
    };
  }, [needed, delayRender, continueRender, cancelRender]);
}
