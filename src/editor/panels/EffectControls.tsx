import { EFFECT_KINDS, type ImageClip, type VideoClip } from '@/core/document';
import { effectAmount } from '@/core/motion';
import { Slider } from '@/ui/Slider';
import { useDocument } from '../context';
import { percent, seconds } from './formats';
import { EFFECT_NAMES } from './names';
import { useClipPatch } from './useClipPatch';

export function EffectControls({ clip }: { clip: VideoClip | ImageClip }) {
  const { fps } = useDocument().settings;
  const { show, commit } = useClipPatch(clip);
  return EFFECT_KINDS.map((kind) => {
    const moments = clip.effects.filter((effect) => effect.kind === kind && effect.duration !== null);
    return (
      <div key={kind}>
        <Slider
          label={EFFECT_NAMES[kind]}
          value={effectAmount(clip.effects, kind)}
          min={0}
          max={1}
          step={0.01}
          initial={0}
          format={percent}
          onChange={(amount) => show({ effect: { kind, amount } })}
          onCommit={commit}
        />
        {moments.length > 0 && (
          <p className="text-xs text-faint tabular-nums">
            Klibin {moments.map(({ at }) => seconds(Math.max(0, at) / fps)).join(', ')} anında
          </p>
        )}
      </div>
    );
  });
}
