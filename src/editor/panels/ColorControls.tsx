import { RotateCcw } from 'lucide-react';
import {
  ASPECT_RATIOS,
  NEUTRAL_COLOR,
  NEUTRAL_LOOK,
  type ColorCorrection,
  type ImageClip,
  type Look,
  type VideoClip,
} from '@/core/document';
import { isSameJson } from '@/core/equal';
import { updateLook } from '@/core/timeline';
import { Button } from '@/ui/Button';
import { cx } from '@/ui/cx';
import { Select } from '@/ui/Select';
import { Slider } from '@/ui/Slider';
import { useDocument, useEditor } from '../context';
import { hueName, percent, signed } from './formats';
import { lookName, LOOKS } from './looks';
import { useClipPatch } from './useClipPatch';

const FIELDS: Array<{ key: keyof ColorCorrection; label: string; most?: number }> = [
  { key: 'exposure', label: 'Pozlama', most: 3 },
  { key: 'contrast', label: 'Kontrast' },
  { key: 'highlights', label: 'Parlak yerler' },
  { key: 'shadows', label: 'Gölgeler' },
  { key: 'temperature', label: 'Sıcaklık' },
  { key: 'tint', label: 'Yeşil ve pembe' },
  { key: 'saturation', label: 'Doygunluk' },
];

function ColorSliders({ color, onShow, onCommit }: { color: ColorCorrection; onShow: (change: Partial<ColorCorrection>) => void; onCommit: () => void }) {
  return FIELDS.map(({ key, label, most = 1 }) => (
    <Slider
      key={key}
      label={label}
      value={color[key]}
      min={-most}
      max={most}
      step={0.01}
      initial={0}
      format={(value) => signed(value / most)}
      onChange={(value) => onShow({ [key]: value })}
      onCommit={onCommit}
    />
  ));
}

export function ColorControls({ clip }: { clip: VideoClip | ImageClip }) {
  const { show, commit, apply } = useClipPatch(clip);
  return (
    <>
      <ColorSliders color={clip.color ?? NEUTRAL_COLOR} onShow={(color) => show({ color })} onCommit={commit} />
      {clip.color && (
        <Button tone="quiet" icon={RotateCcw} onClick={() => apply({ color: null })} className="self-start">
          Renkleri sıfırla
        </Button>
      )}
    </>
  );
}

/** Shapes of the picture that films use. */
const SHAPES: Array<{ ratio: number; name: string }> = [
  { ratio: 4 / 5, name: '4:5' },
  { ratio: 1, name: '1:1' },
  { ratio: 4 / 3, name: '4:3' },
  { ratio: 1.85, name: '1,85:1' },
  { ratio: 2, name: '2:1' },
  { ratio: 2.39, name: '2,39:1' },
];

/** Shapes that take some of the picture away above and below, but not most of it. */
function shapesFor({ width, height }: { width: number; height: number }, current: number | null) {
  const canvas = width / height;
  const offered = SHAPES.filter(({ ratio }) => ratio > canvas * 1.02 && ratio < canvas * 2.4);
  if (current === null || offered.some(({ ratio }) => ratio === current)) return offered;
  return [...offered, { ratio: current, name: `${current.toLocaleString('tr-TR', { maximumFractionDigits: 2 })}:1` }];
}

const HUE_COLORS = Array.from({ length: 13 }, (_, step) => `hsl(${step * 30} 65% 55%)`).join(', ');

/** Lies over the whole video, on top of the colours of single clips. */
export function LookControls() {
  const editor = useEditor();
  const { look, settings } = useDocument();
  const current = look ?? NEUTRAL_LOOK;
  const show = (change: Partial<Look>) => editor.preview((document) => updateLook(document, change));
  const commit = () => editor.commitPreview();
  const part = (key: 'fade' | 'vignette' | 'grain' | 'shadowTone' | 'highlightTone', label: string) => (
    <Slider
      label={label}
      value={current[key]}
      min={0}
      max={1}
      step={0.01}
      initial={0}
      format={percent}
      onChange={(value) => show({ [key]: value })}
      onCommit={commit}
    />
  );
  const hue = (key: 'shadowHue' | 'highlightHue', label: string) => (
    <Slider
      label={label}
      value={current[key]}
      min={0}
      max={360}
      step={5}
      colors={HUE_COLORS}
      format={hueName}
      onChange={(value) => show({ [key]: value })}
      onCommit={commit}
    />
  );
  return (
    <>
      <LookPicker look={look} />
      <Select
        label="Sinema bandı"
        value={String(current.letterbox)}
        options={[
          { value: 'null', label: 'Yok' },
          ...shapesFor(ASPECT_RATIOS[settings.aspect], current.letterbox).map(({ ratio, name }) => ({ value: String(ratio), label: name })),
        ]}
        onChange={(value) => editor.edit((document) => updateLook(document, { letterbox: value === 'null' ? null : Number(value) }))}
        className="mb-1"
      />
      <ColorSliders color={current} onShow={show} onCommit={commit} />
      {part('fade', 'Soluk siyahlar')}
      {part('vignette', 'Karanlık kenarlar')}
      {part('grain', 'Film greni')}
      {part('shadowTone', 'Gölgelere renk')}
      {current.shadowTone > 0 && hue('shadowHue', 'Gölge rengi')}
      {part('highlightTone', 'Parlak yerlere renk')}
      {current.highlightTone > 0 && hue('highlightHue', 'Parlak yerlerin rengi')}
    </>
  );
}

function LookPicker({ look }: { look: Look | null }) {
  const editor = useEditor();
  const choose = (offered: Look) => {
    const next = { ...offered, letterbox: look?.letterbox ?? null };
    editor.edit((document) => ({ ...document, look: isSameJson(next, NEUTRAL_LOOK) ? null : next }));
  };
  return (
    <div role="group" aria-label="Hazır görünümler" className="flex flex-wrap gap-1.5 pb-3">
      {LOOKS.map(({ name, look: offered }) => {
        const isOn = lookName(look) === name;
        return (
          <button
            key={name}
            type="button"
            aria-pressed={isOn}
            onClick={() => choose(offered)}
            className={cx(
              'h-10 rounded-lg px-3 text-sm transition-colors md:h-8 md:px-2.5',
              isOn ? 'bg-lifted text-ink ring-1 ring-mark ring-inset' : 'bg-raised text-soft hover:bg-lifted hover:text-ink',
            )}
          >
            {name}
          </button>
        );
      })}
    </div>
  );
}
