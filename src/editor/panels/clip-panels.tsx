import {
  Aperture,
  ArrowUpFromLine,
  Blend,
  Columns2,
  Frame,
  Gauge,
  Move,
  Palette,
  SunMedium,
  Type,
  Volume2,
  type LucideIcon,
} from 'lucide-react';
import type { ComponentType, ReactNode } from 'react';
import type { MediaMap } from '@/core/asset';
import {
  isPlayingClip,
  type Clip,
  type ImageClip,
  type MediaClip,
  type ProjectDocument,
  type TextClip,
  type VideoClip,
} from '@/core/document';
import { framingOf } from '@/core/slow-move';
import { useDocument, useEditorState } from '../context';
import { ColorControls } from './ColorControls';
import { EffectControls } from './EffectControls';
import { percent, seconds, times } from './formats';
import { ANIMATION_NAMES, BACKING_NAMES, EFFECT_NAMES, FIT_NAMES, FONT_NAMES, MOVE_NAMES, TRANSITION_NAMES } from './names';
import { PaneControls, paneName, PictureControls } from './PictureControls';
import { SoundControls, SpeedControls } from './SoundControls';
import { AnimationControls, PlaceControls, TextControls, TextInkControls } from './TextControls';
import { clipBefore, TransitionControls } from './TransitionControls';

/** Everything that can be changed about a clip. Large and small screens show the same panels. */

export type PanelId =
  | ('text' | 'ink' | 'place' | 'animation')
  | ('picture' | 'sound' | 'speed' | 'transition' | 'color' | 'effects' | 'pane');

interface PanelContext {
  document: ProjectDocument;
  media: MediaMap;
}

export interface ClipPanel {
  id: PanelId;
  title: string;
  icon: LucideIcon;
  fits: (clip: Clip, context: PanelContext) => boolean;
  /** What is set right now, in a few words. */
  note: (clip: Clip, context: PanelContext) => string | null;
  render: (clip: Clip) => ReactNode;
}

interface PanelParts<C extends Clip> {
  id: PanelId;
  title: string;
  icon: LucideIcon;
  fits: (clip: Clip, context: PanelContext) => clip is C;
  note?: (clip: C, context: PanelContext) => string | null;
  Controls: ComponentType<{ clip: C }>;
}

function panel<C extends Clip>({ note, Controls, ...parts }: PanelParts<C>): ClipPanel {
  return {
    ...parts,
    note: (clip, context) => (note && parts.fits(clip, context) ? note(clip, context) : null),
    render: (clip) => <Controls clip={clip as C} />,
  };
}

const isTitle = (clip: Clip): clip is TextClip => clip.kind === 'text';
const isPicture = (clip: Clip): clip is VideoClip | ImageClip => clip.kind === 'video' || clip.kind === 'image';
const isSounding = (clip: Clip, { media }: PanelContext): clip is MediaClip =>
  clip.kind === 'audio' || (clip.kind === 'video' && media[clip.assetId]?.hasAudio === true);

const CLIP_PANELS: ClipPanel[] = [
  panel({
    ...{ id: 'text', title: 'Yazı', icon: Type, fits: isTitle, Controls: TextControls },
    note: ({ style }) => FONT_NAMES[style.font],
  }),
  panel({
    ...{ id: 'ink', title: 'Yazı rengi', icon: Palette, fits: isTitle, Controls: TextInkControls },
    note: ({ style }) => (style.backing === 'none' ? null : BACKING_NAMES[style.backing]),
  }),
  panel({ id: 'place', title: 'Konum', icon: Move, fits: isTitle, Controls: PlaceControls }),
  panel({
    ...{ id: 'animation', title: 'Hareket', icon: ArrowUpFromLine, fits: isTitle, Controls: AnimationControls },
    note: ({ animation }) => ANIMATION_NAMES[animation],
  }),
  panel({
    ...{ id: 'picture', title: 'Görüntü', icon: Frame, fits: isPicture, Controls: PictureControls },
    note: (clip) => {
      const { layout, move, isFree } = framingOf(clip);
      return isFree ? MOVE_NAMES.free : move ? MOVE_NAMES[move.kind] : FIT_NAMES[layout.fit];
    },
  }),
  panel({
    ...{ id: 'sound', title: 'Ses', icon: Volume2, fits: isSounding, Controls: SoundControls },
    note: ({ muted, volume }) => (muted ? 'Kapalı' : percent(volume)),
  }),
  panel({
    ...{ id: 'speed', title: 'Hız', icon: Gauge, fits: isPlayingClip, Controls: SpeedControls },
    note: ({ speed }) => times(speed),
  }),
  panel({
    ...{ id: 'transition', title: 'Geçiş', icon: Blend, fits: isPicture, Controls: TransitionControls },
    note: (clip, { document }) => {
      const { transition, fadeIn, fadeOut } = clip;
      const isCut = clipBefore(document, clip) !== undefined;
      const parts = [
        isCut && transition && `${TRANSITION_NAMES[transition.kind]}, ${seconds(transition.duration / document.settings.fps)}`,
        fadeIn > 0 && 'Belirir',
        fadeOut > 0 && 'Solar',
      ].filter(Boolean);
      return parts.join(', ') || (isCut ? 'Düz kesme' : null);
    },
  }),
  panel({
    ...{ id: 'color', title: 'Renk', icon: SunMedium, fits: isPicture, Controls: ColorControls },
    note: ({ color }) => (color ? 'Ayarlı' : null),
  }),
  panel({
    ...{ id: 'effects', title: 'Efekt', icon: Aperture, fits: isPicture, Controls: EffectControls },
    note: ({ effects }) => [...new Set(effects.map(({ kind }) => EFFECT_NAMES[kind]))].join(', ') || null,
  }),
  panel({
    ...{ id: 'pane', title: 'Ekran bölme', icon: Columns2, fits: isPicture, Controls: PaneControls },
    note: ({ pane }) => (pane ? (paneName(pane) ?? 'Kendi yeri') : null),
  }),
];

export const panelTitle = (id: PanelId): string => CLIP_PANELS.find((one) => one.id === id)!.title;

/** The panels for a clip, with what is set in each of them. */
export function useClipPanels(clip: Clip | null): Array<ClipPanel & { current: string | null }> {
  const document = useDocument();
  const media = useEditorState((state) => state.media);
  if (!clip) return [];
  const context = { document, media };
  return CLIP_PANELS.filter(({ fits }) => fits(clip, context)).map((one) => ({ ...one, current: one.note(clip, context) }));
}
