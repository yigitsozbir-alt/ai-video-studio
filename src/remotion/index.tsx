import type { ComponentType } from 'react';
import { Composition, registerRoot } from 'remotion';
import { createDocument } from '../core/document.ts';
import { sceneOf } from '../core/scene.ts';
import { outputSize, SCENE_ID, type SceneProps } from './props.ts';
import { SceneView } from './SceneView.tsx';

const View: ComponentType<SceneProps> = SceneView;

/** Entry point of the export bundle. Size, rate and length come from the scene. */
function Root() {
  const defaultProps: SceneProps = { scene: sceneOf(createDocument('Studio'), {}), sources: {}, shortSide: 1080 };
  return (
    <Composition
      id={SCENE_ID}
      component={View}
      defaultProps={defaultProps}
      calculateMetadata={({ props: { scene, shortSide } }) => ({
        ...outputSize(scene.aspect, shortSide),
        fps: scene.fps,
        durationInFrames: Math.max(1, scene.length),
      })}
    />
  );
}

registerRoot(Root);
