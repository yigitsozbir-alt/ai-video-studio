import { useId } from 'react';
import type { CaptionStyle, FontId, TextStyle } from '@/core/document';
import { FONT_IDS } from '@/core/document';
import { fontFace, hasOnlyCapitals, weightsOf } from '@/remotion/fonts';
import { ColorField } from '@/ui/ColorField';
import { cx } from '@/ui/cx';
import { Segmented } from '@/ui/Segmented';
import { Slider } from '@/ui/Slider';
import { Switch } from '@/ui/Switch';
import { BACKING_NAMES, FONT_NAMES } from './names';

/** What titles and captions have in common. */

type TypeStyle = Pick<TextStyle, keyof TextStyle & keyof CaptionStyle>;

interface TypeControlsProps {
  style: TypeStyle;
  onShow: (change: Partial<TypeStyle>) => void;
  onCommit: () => void;
  onApply: (change: Partial<TypeStyle>) => void;
}

interface LetterControlsProps extends TypeControlsProps {
  usualSize: number;
  largestSize: number;
}

export function LetterControls({ style, onShow, onCommit, onApply, usualSize, largestSize }: LetterControlsProps) {
  const { lightest, heaviest, step } = weightsOf(style.font);
  return (
    <>
      <FontPicker value={style.font} onChange={(font) => onApply({ font })} />
      <Slider
        label="Boyut"
        value={style.size}
        min={0.02}
        max={Math.max(largestSize, style.size)}
        step={0.002}
        initial={usualSize}
        format={(value) => `%${(value * 100).toLocaleString('tr-TR', { maximumFractionDigits: 1 })}`}
        onChange={(size) => onShow({ size })}
        onCommit={onCommit}
      />
      {heaviest > lightest && (
        <Slider
          label="Kalınlık"
          value={fontFace(style.font, style.weight).fontWeight}
          min={lightest}
          max={heaviest}
          step={step}
          format={String}
          onChange={(weight) => onShow({ weight })}
          onCommit={onCommit}
        />
      )}
      {!hasOnlyCapitals(style.font) && (
        <Switch label="Büyük harf" isOn={style.uppercase} onChange={(uppercase) => onApply({ uppercase })} />
      )}
    </>
  );
}

const TEXT_COLORS = ['#ffffff', '#111111', '#ffd23f', '#ff6b57'];
const BACKING_COLORS = ['#000000', '#ffffff', '#f2b93b', '#1f3a5f'];

const BACKINGS = ['none', 'shadow', 'outline', 'box'] as const;

export function InkControls({ style, onShow, onCommit, onApply }: TypeControlsProps) {
  return (
    <div className="flex flex-col gap-5">
      <ColorField label="Yazı rengi" value={style.color} swatches={TEXT_COLORS} onChange={(color) => onShow({ color })} onCommit={onCommit} />
      <Segmented
        label="Zemin"
        value={style.backing}
        options={BACKINGS.map((value) => ({ value, label: BACKING_NAMES[value] }))}
        onChange={(backing) => onApply({ backing })}
      />
      {style.backing !== 'none' && (
        <ColorField
          label={`${BACKING_NAMES[style.backing]} rengi`}
          value={style.backingColor}
          swatches={BACKING_COLORS}
          onChange={(backingColor) => onShow({ backingColor })}
          onCommit={onCommit}
        />
      )}
    </div>
  );
}

/** Every font is shown in its own letters. */
function FontPicker({ value, onChange }: { value: FontId; onChange: (font: FontId) => void }) {
  const name = useId();
  return (
    <fieldset className="pb-2">
      <legend className="mb-2 text-sm text-soft">Yazı tipi</legend>
      <div className="grid grid-cols-2 gap-1">
        {FONT_IDS.map((font) => (
          <label
            key={font}
            className={cx(
              'relative flex h-11 min-w-0 cursor-pointer items-center rounded-lg px-2.5 text-base transition-colors md:h-9',
              'has-focus-visible:outline-2 has-focus-visible:outline-mark',
              font === value ? 'bg-lifted text-ink ring-1 ring-mark ring-inset' : 'bg-raised text-soft hover:text-ink',
            )}
            style={fontFace(font, 500)}
          >
            <input type="radio" name={name} className="sr-only" checked={font === value} onChange={() => onChange(font)} />
            <span className="truncate">{FONT_NAMES[font]}</span>
          </label>
        ))}
      </div>
    </fieldset>
  );
}
