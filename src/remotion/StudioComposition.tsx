import { Audio } from '@remotion/media';
import { useMemo } from 'react';
import { Sequence, useVideoConfig } from 'remotion';
import type { MediaInfo } from '../core/asset.ts';
import type { ProjectDocument } from '../core/document.ts';
import { sceneOf } from '../core/scene.ts';
import { soundLevel, soundPieces, speechIntervals, type Interval, type SoundPiece } from '../core/sound.ts';
import { sourceFrameAt } from '../core/source-time.ts';
import type { ClipSource } from './props.ts';
import { SceneView } from './SceneView.tsx';

/** Remotion requires props to be a plain object type, which an interface is not. */
export type StudioProps = {
  document: ProjectDocument;
  sources: Record<string, ClipSource | undefined>;
};

/** Plays a project document in the browser, with its sound. */
export function StudioComposition({ document, sources }: StudioProps) {
  const { scene, sounds, speech } = useMemo(() => {
    const entries = Object.entries(sources);
    const media = Object.fromEntries(entries.map(([id, source]): [string, MediaInfo | undefined] => [id, source?.media]));
    const heard = Object.fromEntries(entries.map(([id, source]) => [id, source?.speech ?? undefined]));
    return {
      scene: sceneOf(document, media),
      sounds: soundPieces(document, media),
      speech: speechIntervals(document, heard),
    };
  }, [document, sources]);

  return (
    <>
      <SceneView scene={scene} sources={sources} />
      {sounds.map((piece) => (
        <SoundSequence key={piece.clip.id} piece={piece} source={sources[piece.clip.assetId]} speech={speech} />
      ))}
    </>
  );
}

function SoundSequence({ piece, source, speech }: { piece: SoundPiece; source: ClipSource | undefined; speech: Interval[] }) {
  const { fps } = useVideoConfig();
  const { clip, from, until } = piece;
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
