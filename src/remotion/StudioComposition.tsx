import { Audio } from '@remotion/media';
import { useLayoutEffect, useMemo, useState } from 'react';
import { AbsoluteFill, getRemotionEnvironment, Sequence, useDelayRender, useVideoConfig } from 'remotion';
import type { MediaInfo } from '../core/asset.ts';
import type { Clip, Look, ProjectDocument, TextClip, Track } from '../core/document.ts';
import { letterboxBars } from '../core/framing.ts';
import { soundLevel, soundPieces, speechIntervals, type Interval, type SoundPiece } from '../core/sound.ts';
import { handlesOf, sourceFrameAt } from '../core/source-time.ts';
import { piecesOf, type Piece } from '../core/transition.ts';
import { CaptionLayer } from './CaptionLayer.tsx';
import { loadFonts, usedFonts } from './fonts.ts';
import { PictureLayer, type PictureLayerProps } from './PictureLayer.tsx';
import type { StudioProps } from './props.ts';
import { TextLayer } from './TextLayer.tsx';

type Sources = StudioProps['sources'];

/** Draws a project document. The preview player and the export use this same component. */
export function StudioComposition({ document, sources, silent }: StudioProps) {
  useDocumentFonts(document);
  const { background, fps } = document.settings;
  const scene = useMemo(() => {
    const media = Object.fromEntries(
      Object.entries(sources).map(([id, source]): [string, MediaInfo | undefined] => [id, source?.media]),
    );
    const handles = (clip: Clip) => handlesOf(clip, media, fps);
    const main = document.tracks.findLast((track) => track.kind === 'video');
    // Tracks are listed from top to bottom, so the ones below are painted first.
    const visible = document.tracks.filter((track) => track.kind === 'video' && !track.hidden).toReversed();
    const layers = visible.map((track): { track: Track; pieces: Piece[]; isMain: boolean } => ({
      track,
      pieces: piecesOf(track.clips, handles),
      isMain: track === main,
    }));
    const speech = Object.fromEntries(
      Object.entries(sources).map(([id, source]) => [id, source?.speech ?? undefined]),
    );
    return {
      layers,
      sounds: soundPieces(document, media),
      speech: speechIntervals(document, speech),
    };
  }, [document, sources, fps]);

  return (
    <AbsoluteFill style={{ backgroundColor: background }}>
      {scene.layers.map(({ track, pieces, isMain }) =>
        pieces.map((piece) => (
          <PictureSequence
            key={`${track.id}/${piece.clip.id}`}
            piece={piece}
            sources={sources}
            look={document.look}
            background={isMain ? background : null}
          />
        )),
      )}
      <Letterbox ratio={document.look?.letterbox ?? null} />
      {/* Titles stay above every picture and above the bars. */}
      {scene.layers.map(({ pieces }) =>
        pieces
          .filter((piece): piece is Piece<TextClip> => piece.clip.kind === 'text')
          .map((piece) => (
            <Sequence key={piece.clip.id} from={piece.from} durationInFrames={piece.until - piece.from} layout="none">
              <TextLayer piece={piece} offset={piece.from - piece.clip.start} language={document.settings.language} />
            </Sequence>
          )),
      )}
      <CaptionLayer document={document} />
      {!silent &&
        scene.sounds.map((piece) => (
          <SoundSequence key={piece.clip.id} piece={piece} sources={sources} speech={scene.speech} />
        ))}
    </AbsoluteFill>
  );
}

function PictureSequence({
  piece,
  sources,
  ...rest
}: { piece: Piece; sources: Sources; look: Look | null; background: string | null }) {
  const { fps } = useVideoConfig();
  const { clip, from, until } = piece;
  if (clip.kind !== 'video' && clip.kind !== 'image') return null;
  // A clip whose media is missing or still loading leaves a hole, not an error.
  const source = sources[clip.assetId];
  if (!source) return null;
  return (
    <Sequence from={from} durationInFrames={until - from} premountFor={fps}>
      <PictureLayer piece={piece as PictureLayerProps['piece']} source={source} offset={from - clip.start} {...rest} />
    </Sequence>
  );
}

function SoundSequence({ piece, sources, speech }: { piece: SoundPiece; sources: Sources; speech: Interval[] }) {
  const { fps } = useVideoConfig();
  const { clip, from, until } = piece;
  const source = sources[clip.assetId];
  if (!source?.audio) return null;
  return (
    <Sequence from={from} durationInFrames={until - from} premountFor={fps}>
      <Audio
        src={source.audio}
        trimBefore={Math.max(0, sourceFrameAt(clip, from - clip.start))}
        playbackRate={clip.speed}
        preservePitch
        volume={(frame) => soundLevel(piece, from + frame, speech, fps)}
        // Only used by browsers without WebCodecs audio, such as Safari before 26.
        fallbackHtml5AudioProps={{ useWebAudioApi: true, pauseWhenBuffering: true }}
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
function useDocumentFonts(document: ProjectDocument): void {
  const { delayRender, continueRender, cancelRender } = useDelayRender();
  const [, redraw] = useState(0);
  const needed = useMemo(() => JSON.stringify(usedFonts(document)), [document]);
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
