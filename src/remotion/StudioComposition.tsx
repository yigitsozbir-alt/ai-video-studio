import { Audio, Video } from '@remotion/media';
import { AbsoluteFill, Img, Sequence, useCurrentFrame, useVideoConfig } from 'remotion';
import type { Clip, Track, VisualClip } from '../core/document.ts';
import { fadeLevel } from '../core/envelope.ts';
import type { StudioProps } from './props.ts';

/**
 * Draws the project document. The preview player and the export both use this
 * component, so what you see while editing is what you get.
 *
 * Pictures and sound are separate: every sound comes from the audio file that
 * was prepared for the source, also when it belongs to a video clip. Layout
 * values are fractions of the canvas, so any output size gives the same picture.
 */
export function StudioComposition({ document, sources }: StudioProps) {
  return (
    <AbsoluteFill style={{ backgroundColor: document.settings.background }}>
      {/* The document lists tracks from top to bottom, painting goes the other way. */}
      {document.tracks.toReversed().map((track) =>
        track.clips.map((clip) => <ClipLayers key={clip.id} track={track} clip={clip} source={sources[clip.assetId]} />),
      )}
    </AbsoluteFill>
  );
}

function ClipLayers({
  track,
  clip,
  source,
}: {
  track: Track;
  clip: Clip;
  source: StudioProps['sources'][string];
}) {
  const { fps } = useVideoConfig();
  if (!source) return null;
  const isAudible = clip.kind !== 'image' && !track.muted && !clip.muted && clip.volume > 0;
  return (
    <>
      {clip.kind !== 'audio' && source.picture !== null && !track.hidden && (
        <Sequence from={clip.start} durationInFrames={clip.duration} premountFor={fps} name={clip.kind}>
          <Picture clip={clip} src={source.picture} />
        </Sequence>
      )}
      {isAudible && source.audio !== null && (
        <Audio
          src={source.audio}
          from={clip.start}
          durationInFrames={clip.duration}
          premountFor={fps}
          trimBefore={clip.sourceStart}
          volume={(frame) => clip.volume * fadeLevel(clip, frame)}
          fallbackHtml5AudioProps={{ useWebAudioApi: true, pauseWhenBuffering: true }}
        />
      )}
    </>
  );
}

function Picture({ clip, src }: { clip: VisualClip; src: string }) {
  const frame = useCurrentFrame();
  const { fit, scale, x, y, rotation, opacity } = clip.layout;
  const fill = { width: '100%', height: '100%' };
  return (
    <AbsoluteFill
      style={{
        opacity: opacity * fadeLevel(clip, frame),
        transform: `translate(${x * 100}%, ${y * 100}%) rotate(${rotation}deg) scale(${scale})`,
      }}
    >
      {clip.kind === 'video' ? (
        <Video src={src} trimBefore={clip.sourceStart} muted objectFit={fit} style={fill} />
      ) : (
        <Img src={src} pauseWhenLoading style={{ ...fill, objectFit: fit }} />
      )}
    </AbsoluteFill>
  );
}
