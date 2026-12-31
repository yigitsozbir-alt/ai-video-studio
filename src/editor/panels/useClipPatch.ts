import type { Clip, ProjectDocument } from '@/core/document';
import { updateClip, type ClipPatch } from '@/core/timeline';
import { useEditor } from '../context';

/** Ways to change a clip. The playhead goes to where the change can be seen. */
export function useClipChange<Change>(
  clip: Clip,
  change: (document: ProjectDocument, value: Change) => ProjectDocument,
  place: 'clip' | 'cut' = 'clip',
) {
  const editor = useEditor();
  return {
    /** Shows a value while the slider moves. */
    show: (value: Change) => {
      editor.lookAt(clip.id, place);
      editor.preview((document) => change(document, value));
    },
    /** Makes what is shown one undo step. */
    commit: () => editor.commitPreview(),
    apply: (value: Change) => {
      editor.lookAt(clip.id, place);
      editor.edit((document) => change(document, value));
    },
  };
}

export const useClipPatch = (clip: Clip, place?: 'clip' | 'cut') =>
  useClipChange<ClipPatch>(clip, (document, patch) => updateClip(document, clip.id, patch), place);
