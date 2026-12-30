import { Composition, registerRoot } from 'remotion';
import { createDocument, documentDuration } from '../core/document.ts';
import { COMPOSITION_ID, outputSize, type StudioProps } from './props.ts';
import { StudioComposition } from './StudioComposition.tsx';

/** Entry point of the export bundle. Size, rate and length come from the document. */
function Root() {
  const defaultProps: StudioProps = {
    document: createDocument('Studio'),
    sources: {},
    shortSide: 1080,
    silent: false,
  };
  return (
    <Composition
      id={COMPOSITION_ID}
      component={StudioComposition}
      defaultProps={defaultProps}
      calculateMetadata={({ props }) => ({
        ...outputSize(props.document.settings.aspect, props.shortSide),
        fps: props.document.settings.fps,
        durationInFrames: Math.max(1, documentDuration(props.document)),
      })}
    />
  );
}

registerRoot(Root);
