import { ArrowDown, ArrowLeft, ArrowRight, ArrowUp, type LucideIcon } from 'lucide-react';
import type { MediaMap } from '@/core/asset';
import {
  clipEnd,
  DIRECTIONS,
  TRANSITION_KINDS,
  type Clip,
  type ProjectDocument,
  type Transition,
  type VisualClip,
} from '@/core/document';
import { handlesOf } from '@/core/source-time';
import { locateClip, mainTrack } from '@/core/timeline';
import { transitionWindow } from '@/core/transition';
import { Segmented } from '@/ui/Segmented';
import { Select } from '@/ui/Select';
import { Slider } from '@/ui/Slider';
import { useDocument, useEditorState } from '../context';
import { seconds } from './formats';
import { TRANSITION_NAMES } from './names';
import { useClipPatch } from './useClipPatch';

/** Longest fade offered, in seconds. */
const LONGEST_FADE = 10;
/** Longest transition offered, and the one that is made first. */
const LONGEST = 3;
const USUAL = 0.5;

/** The clip that ends where this one begins, on the main track. Elsewhere clips come and go on their own. */
export function clipBefore(document: ProjectDocument, clip: Clip): Clip | undefined {
  const located = locateClip(document, clip.id);
  if (!located || located.track.id !== mainTrack(document).id) return undefined;
  const previous = located.track.clips[located.clipIndex - 1];
  return previous && clipEnd(previous) === clip.start ? previous : undefined;
}

export const isDirected = ({ kind }: Transition): boolean => kind === 'push' || kind === 'wipe' || kind === 'whip';

/** Frames that a transition really lasts, which is less than wished where the footage ends. */
export function transitionLength(document: ProjectDocument, clip: VisualClip, media: MediaMap): number {
  const window = transitionWindow(clipBefore(document, clip), clip, (other) => handlesOf(other, media, document.settings.fps));
  return window ? window.before + window.after : 0;
}

export function TransitionControls({ clip }: { clip: VisualClip }) {
  const document = useDocument();
  return (
    <>
      {clipBefore(document, clip) && <CutControls clip={clip} />}
      <FadeControls clip={clip} />
    </>
  );
}

const ARROWS: Record<Transition['direction'], { name: string; Icon: LucideIcon }> = {
  left: { name: 'Sola', Icon: ArrowLeft },
  right: { name: 'Sağa', Icon: ArrowRight },
  up: { name: 'Yukarı', Icon: ArrowUp },
  down: { name: 'Aşağı', Icon: ArrowDown },
};

function CutControls({ clip }: { clip: VisualClip }) {
  const document = useDocument();
  const media = useEditorState((state) => state.media);
  const { show, commit, apply } = useClipPatch(clip, 'cut');
  const { fps } = document.settings;
  const { transition } = clip;
  const real = transitionLength(document, clip, media);
  return (
    <div className="flex flex-col gap-2 pb-2">
      <Select
        label="Önceki klipten geçiş"
        value={transition?.kind ?? 'cut'}
        options={[
          { value: 'cut', label: 'Düz kesme' },
          ...TRANSITION_KINDS.map((value) => ({ value, label: TRANSITION_NAMES[value] })),
        ]}
        onChange={(kind) => {
          const { duration = Math.round(USUAL * fps), direction = 'left' as const } = transition ?? {};
          apply({ transition: kind === 'cut' ? null : { kind, duration, direction } });
        }}
      />
      {transition && (
        <Slider
          label="Süresi"
          value={transition.duration / fps}
          min={0.1}
          max={Math.max(LONGEST, transition.duration / fps)}
          step={0.1}
          format={seconds}
          onChange={(value) => show({ transition: { ...transition, duration: Math.max(2, Math.round(value * fps)) } })}
          onCommit={commit}
        />
      )}
      {transition && isDirected(transition) && (
        <Segmented
          label="Yönü"
          value={transition.direction}
          options={DIRECTIONS.map((value) => {
            const { name, Icon } = ARROWS[value];
            return { value, name, label: <Icon size={16} strokeWidth={1.75} aria-hidden /> };
          })}
          onChange={(direction) => apply({ transition: { ...transition, direction } })}
        />
      )}
      {transition && real < transition.duration && (
        <p className="text-sm text-faint">
          {real === 0
            ? 'Bu kesmede geçişe yetecek boş görüntü yok. Kliplerden birini biraz kısaltın ya da siyah üzerinden geçin.'
            : `Kliplerin ucunda daha fazla görüntü olmadığı için ${seconds(real / fps)} sürüyor.`}
        </p>
      )}
    </div>
  );
}

export function FadeControls({ clip }: { clip: Clip }) {
  const { fps } = useDocument().settings;
  const { show, commit } = useClipPatch(clip);
  const longest = Math.max(0.1, Math.floor((Math.min(LONGEST_FADE * fps, clip.duration) / fps) * 10) / 10);
  const [appear, vanish] = clip.kind === 'audio' ? ['Yükselerek başlar', 'Azalarak biter'] : ['Belirerek başlar', 'Solarak biter'];
  const slider = (key: 'fadeIn' | 'fadeOut', label: string) => (
    <Slider
      label={label}
      value={clip[key] / fps}
      min={0}
      max={longest}
      step={0.1}
      initial={0}
      format={seconds}
      onChange={(value) => show({ [key]: value * fps })}
      onCommit={commit}
    />
  );
  return (
    <>
      {slider('fadeIn', appear)}
      {slider('fadeOut', vanish)}
    </>
  );
}
