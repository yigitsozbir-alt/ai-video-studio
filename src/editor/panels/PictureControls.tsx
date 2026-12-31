import type { ReactNode } from 'react';
import { ASPECT_RATIOS, DEFAULT_LAYOUT, type ClipLayout, type ImageClip, type Pane, type VideoClip } from '@/core/document';
import { panRange } from '@/core/framing';
import { CAMERA_MOVES, framingOf, MOVE_AMOUNT, setFraming } from '@/core/slow-move';
import { Segmented } from '@/ui/Segmented';
import { Select } from '@/ui/Select';
import { Slider } from '@/ui/Slider';
import { useDocument, useEditor, useEditorState } from '../context';
import { degrees, percent } from './formats';
import { FIT_NAMES, MOVE_NAMES } from './names';
import { useClipChange } from './useClipPatch';

type PictureClip = VideoClip | ImageClip;
type FramingChange = Parameters<typeof setFraming>[2];

/** Where the picture is and how the camera moves belong together, so they are changed together. */
function useFraming(clip: PictureClip) {
  const editor = useEditor();
  return useClipChange<FramingChange>(clip, (document, change) => setFraming(document, clip.id, change, editor.media));
}

export function PictureControls({ clip }: { clip: PictureClip }) {
  const { show, commit, apply } = useFraming(clip);
  const { layout, move, isFree } = framingOf(clip);
  const range = useOffsetRange(clip, layout);
  const slider = (key: Exclude<keyof ClipLayout, 'fit'>, label: string, [min, max]: [number, number], format: (value: number) => string) => (
    <Slider
      label={label}
      value={layout[key]}
      min={min}
      max={max}
      step={key === 'rotation' ? 1 : 0.01}
      initial={DEFAULT_LAYOUT[key]}
      format={format}
      onChange={(value) => show({ layout: { [key]: value } })}
      onCommit={commit}
    />
  );
  return (
    <>
      <Segmented
        label="Kadraj"
        value={layout.fit}
        options={[
          { value: 'contain', label: FIT_NAMES.contain },
          { value: 'cover', label: FIT_NAMES.cover },
          { value: 'blur', label: FIT_NAMES.blur, name: 'Sığdır, boş kalan yer bulanık' },
        ]}
        onChange={(fit) => apply({ layout: { fit } })}
      />
      <Select
        label="Kamera"
        value={isFree ? 'free' : (move?.kind ?? 'still')}
        options={(['still', ...CAMERA_MOVES, ...(isFree ? (['free'] as const) : [])] as const).map((value) => ({
          value,
          label: MOVE_NAMES[value],
        }))}
        onChange={(kind) => {
          if (kind === 'free') return;
          apply({ move: kind === 'still' ? null : { kind, amount: move?.amount ?? MOVE_AMOUNT } });
        }}
        className="my-1"
      />
      {move && (
        <Slider
          label="Hareket miktarı"
          value={move.amount}
          min={0.02}
          max={0.5}
          step={0.01}
          initial={MOVE_AMOUNT}
          format={percent}
          onChange={(amount) => show({ move: { ...move, amount } })}
          onCommit={commit}
        />
      )}
      {slider('scale', 'Boyut', [0.1, Math.max(3, layout.scale)], percent)}
      {slider('x', 'Yatay konum', [-range.x, range.x], percent)}
      {slider('y', 'Dikey konum', [-range.y, range.y], percent)}
      {slider('rotation', 'Döndürme', [-180, 180], degrees)}
      {slider('opacity', 'Opaklık', [0, 1], percent)}
    </>
  );
}

/** A picture that is much wider than the frame can go further than its edges. */
function useOffsetRange(clip: PictureClip, { fit, scale }: ClipLayout): { x: number; y: number } {
  const { aspect } = useDocument().settings;
  const info = useEditorState((state) => state.media[clip.assetId]);
  const canvas = ASPECT_RATIOS[aspect];
  const area = { width: canvas.width * (clip.pane?.width ?? 1), height: canvas.height * (clip.pane?.height ?? 1) };
  const range = info ? panRange(info, area, fit, scale) : { x: 0, y: 0 };
  const rounded = (value: number) => Math.max(1, Math.ceil(value * 10) / 10);
  return { x: rounded(range.x), y: rounded(range.y) };
}

const PANES = {
  whole: { name: 'Tüm ekran', pane: null },
  left: { name: 'Sol yarı', pane: { x: 0, y: 0, width: 0.5, height: 1, radius: 0 } },
  right: { name: 'Sağ yarı', pane: { x: 0.5, y: 0, width: 0.5, height: 1, radius: 0 } },
  top: { name: 'Üst yarı', pane: { x: 0, y: 0, width: 1, height: 0.5, radius: 0 } },
  bottom: { name: 'Alt yarı', pane: { x: 0, y: 0.5, width: 1, height: 0.5, radius: 0 } },
  corner: { name: 'Köşede küçük', pane: { x: 0.62, y: 0.62, width: 0.34, height: 0.34, radius: 0.02 } },
} satisfies Record<string, { name: string; pane: Pane | null }>;

type PaneId = keyof typeof PANES;
const PANE_IDS = Object.keys(PANES) as PaneId[];

const isSamePlace = (a: Pane | null, b: Pane | null): boolean =>
  a === b || (a !== null && b !== null && a.x === b.x && a.y === b.y && a.width === b.width && a.height === b.height);

/** The name of the part of the screen that a clip fills. Null for a place of its own. */
export const paneName = (pane: Pane | null): string | null =>
  Object.values(PANES).find((one) => isSamePlace(one.pane, pane))?.name ?? null;

export function PaneControls({ clip }: { clip: PictureClip }) {
  const { show, commit, apply } = useFraming(clip);
  const { pane } = clip;
  const current = PANE_IDS.find((id) => isSamePlace(PANES[id].pane, pane)) ?? 'own';
  const slider = (key: keyof Pane, label: string, [min, max]: [number, number]) =>
    pane && (
      <Slider
        label={label}
        value={pane[key]}
        min={min}
        max={Math.max(min + 0.01, max)}
        step={0.01}
        format={percent}
        disabled={max <= min}
        onChange={(value) => show({ pane: { [key]: value } })}
        onCommit={commit}
      />
    );
  return (
    <>
      <Segmented<PaneId | 'own'>
        label="Ekrandaki yeri"
        value={current}
        options={PANE_IDS.map((value) => ({ value, name: PANES[value].name, label: <PaneShape pane={PANES[value].pane} /> }))}
        onChange={(id) => {
          if (id === 'own') return;
          const chosen: Pane | null = PANES[id].pane;
          // Filling the area is what a split screen is for.
          apply({ pane: chosen, ...(chosen && !pane && { layout: { fit: 'cover' } }) });
        }}
      />
      {pane && (
        <div className="flex flex-col gap-2 pt-1">
          {slider('x', 'Soldan uzaklık', [0, 1 - pane.width])}
          {slider('y', 'Üstten uzaklık', [0, 1 - pane.height])}
          {slider('width', 'Genişlik', [0.05, 1])}
          {slider('height', 'Yükseklik', [0.05, 1])}
          {slider('radius', 'Köşe yuvarlaklığı', [0, 0.25])}
        </div>
      )}
    </>
  );
}

function PaneShape({ pane }: { pane: Pane | null }): ReactNode {
  const { x, y, width, height } = pane ?? { x: 0, y: 0, width: 1, height: 1 };
  return (
    <span aria-hidden className="relative block h-3.5 w-5 overflow-hidden rounded-xs ring-1 ring-current">
      <span
        className="absolute bg-current"
        style={{ left: `${x * 100}%`, top: `${y * 100}%`, width: `${width * 100}%`, height: `${height * 100}%` }}
      />
    </span>
  );
}
