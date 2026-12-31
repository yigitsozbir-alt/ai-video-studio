import { AlignCenter, AlignLeft, AlignRight, type LucideIcon } from 'lucide-react';
import { useEffect, useRef } from 'react';
import { DEFAULT_LAYOUT, DEFAULT_TEXT_STYLE, TEXT_ANIMATIONS, type TextClip, type TextStyle } from '@/core/document';
import { Segmented } from '@/ui/Segmented';
import { Select } from '@/ui/Select';
import { Slider } from '@/ui/Slider';
import { useEditor } from '../context';
import { degrees, percent } from './formats';
import { ANIMATION_NAMES } from './names';
import { FadeControls } from './TransitionControls';
import { InkControls, LetterControls } from './TypeControls';
import { useClipPatch } from './useClipPatch';
import { useLiveText } from './useLiveText';

function useStylePatch(clip: TextClip) {
  const { show, commit, apply } = useClipPatch(clip);
  return {
    onShow: (style: Partial<TextStyle>) => show({ style }),
    onCommit: commit,
    onApply: (style: Partial<TextStyle>) => apply({ style }),
  };
}

const ALIGNMENTS: Array<{ value: TextStyle['align']; name: string; Icon: LucideIcon }> = [
  { value: 'left', name: 'Sola yaslı', Icon: AlignLeft },
  { value: 'center', name: 'Ortalı', Icon: AlignCenter },
  { value: 'right', name: 'Sağa yaslı', Icon: AlignRight },
];

export function TextControls({ clip }: { clip: TextClip }) {
  const patch = useStylePatch(clip);
  const { style } = clip;
  return (
    <>
      <TextField clip={clip} />
      <LetterControls style={style} usualSize={DEFAULT_TEXT_STYLE.size} largestSize={0.4} {...patch} />
      <Segmented
        label="Hizalama"
        value={style.align}
        options={ALIGNMENTS.map(({ value, name, Icon }) => ({ value, name, label: <Icon size={16} strokeWidth={1.75} aria-hidden /> }))}
        onChange={(align) => patch.onApply({ align })}
      />
      <Slider
        label="Harf aralığı"
        value={style.spacing}
        min={-0.1}
        max={Math.max(0.6, style.spacing)}
        step={0.01}
        initial={DEFAULT_TEXT_STYLE.spacing}
        format={percent}
        onChange={(spacing) => patch.onShow({ spacing })}
        onCommit={patch.onCommit}
      />
      <Slider
        label="Satır aralığı"
        value={style.lineHeight}
        min={0.7}
        max={2.5}
        step={0.05}
        initial={DEFAULT_TEXT_STYLE.lineHeight}
        format={percent}
        onChange={(lineHeight) => patch.onShow({ lineHeight })}
        onCommit={patch.onCommit}
      />
    </>
  );
}

export function TextInkControls({ clip }: { clip: TextClip }) {
  return <InkControls style={clip.style} {...useStylePatch(clip)} />;
}

/** A break in writing this long makes what was written one undo step. */
const PAUSE_MS = 800;

function TextField({ clip }: { clip: TextClip }) {
  const editor = useEditor();
  const { show, commit } = useClipPatch(clip);
  const field = useRef<HTMLTextAreaElement>(null);
  // A title is never empty: what stood there before is shown again until something is written.
  const { draft, write, finish } = useLiveText({
    ...{ onShow: (text) => show({ text }), onCommit: commit, onCancel: commit, pause: PAUSE_MS },
  });

  useEffect(() => {
    if (!editor.takeUnwrittenTitle(clip.id)) return;
    field.current?.focus();
    field.current?.select();
  }, [editor, clip.id]);

  return (
    <textarea
      ref={field}
      aria-label="Yazı"
      rows={3}
      maxLength={500}
      value={draft ?? clip.text}
      onChange={(event) => write(event.target.value)}
      onBlur={finish}
      onKeyDown={(event) => {
        if (event.key === 'Escape') event.currentTarget.blur();
      }}
      // At least 16px on phones, or Safari zooms in when the field is focused.
      className="scrollbar-quiet w-full resize-none rounded-lg bg-raised px-3 py-2 text-base md:text-sm"
    />
  );
}

export function PlaceControls({ clip }: { clip: TextClip }) {
  const { show, commit } = useClipPatch(clip);
  const { layout } = clip;
  const slider = (key: 'x' | 'y' | 'rotation' | 'opacity', label: string, range: [number, number], format: (value: number) => string) => (
    <Slider
      label={label}
      value={layout[key]}
      min={range[0]}
      max={range[1]}
      step={key === 'rotation' ? 1 : 0.005}
      initial={DEFAULT_LAYOUT[key]}
      format={format}
      onChange={(value) => show({ layout: { [key]: value } })}
      onCommit={commit}
    />
  );
  return (
    <>
      {slider('x', 'Yatay konum', [-0.5, 0.5], percent)}
      {slider('y', 'Dikey konum', [-0.5, 0.5], percent)}
      {slider('rotation', 'Döndürme', [-180, 180], degrees)}
      {slider('opacity', 'Opaklık', [0, 1], percent)}
    </>
  );
}

export function AnimationControls({ clip }: { clip: TextClip }) {
  const { apply } = useClipPatch(clip);
  return (
    <>
      <Select
        label="Yazının gelişi"
        value={clip.animation}
        options={TEXT_ANIMATIONS.map((value) => ({ value, label: ANIMATION_NAMES[value] }))}
        onChange={(animation) => apply({ animation })}
      />
      <FadeControls clip={clip} />
    </>
  );
}
