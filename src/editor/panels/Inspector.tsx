import { AudioLines, Volume2, VolumeX } from 'lucide-react';
import { useEffect, useRef, type ReactNode } from 'react';
import {
  ASPECT_RATIO_IDS,
  ASPECT_RATIOS,
  assetOf,
  DEFAULT_LAYOUT,
  FRAME_RATES,
  isMediaClip,
  MAX_VOLUME,
  type AspectRatio,
  type Clip,
  type ClipLayout,
  type MediaClip,
  type VisualClip,
} from '@/core/document';
import { formatTimecode } from '@/core/time';
import { locateClip, setFrameRate, updateClip, updateSettings, type ClipPatch } from '@/core/timeline';
import { Button } from '@/ui/Button';
import { cx } from '@/ui/cx';
import { Segmented } from '@/ui/Segmented';
import { Slider } from '@/ui/Slider';
import { runCommand } from '../commands';
import { documentOf } from '../editor';
import { useDocument, useEditor, useEditorState } from '../context';

const percent = (value: number) => `%${Math.round(value * 100)}`;
const seconds = (value: number) => `${value.toLocaleString('tr-TR', { minimumFractionDigits: 1, maximumFractionDigits: 1 })} sn`;
const degrees = (value: number) => `${Math.round(value)}°`;

/** Longest fade offered, in seconds. */
const LONGEST_FADE = 10;

export function useSelectedClip(): Clip | null {
  return useEditorState((state) => (state.selectedId && locateClip(documentOf(state), state.selectedId)?.clip) || null);
}

/** Properties of the selected clip, or of the project when nothing is selected. */
export function Inspector() {
  const clip = useSelectedClip();
  const asset = useEditorState((state) => (clip ? state.assets.find(({ id }) => id === assetOf(clip)) : undefined));
  const title = clip?.kind === 'text' ? clip.text : (asset?.name ?? 'Medya bulunamadı');
  const { fps } = useDocument().settings;
  return (
    <div className="scrollbar-quiet h-full overflow-y-auto">
      <header className="flex h-14 flex-col justify-center px-4">
        <h2 className="truncate text-sm font-medium">{clip ? title : 'Proje ayarları'}</h2>
        {clip && <p className="text-xs text-faint tabular-nums">{formatTimecode(clip.duration, fps)}</p>}
      </header>
      {clip ? (
        <div key={clip.id}>
          {clip.kind !== 'audio' && (
            <Section title="Görüntü">
              <PictureControls clip={clip} />
            </Section>
          )}
          {isMediaClip(clip) && hasSound(clip, asset?.media?.hasAudio) && (
            <Section title="Ses">
              <SoundControls clip={clip} />
            </Section>
          )}
          <Section title="Geçiş">
            <FadeControls clip={clip} />
          </Section>
        </div>
      ) : (
        <Section>
          <ProjectControls />
        </Section>
      )}
    </div>
  );
}

export const hasSound = (clip: Clip, sourceHasAudio: boolean | undefined) =>
  clip.kind === 'audio' || (clip.kind === 'video' && sourceHasAudio === true);

function Section({ title, children }: { title?: string; children: ReactNode }) {
  return (
    <section className="border-t border-line px-4 py-4">
      {title && <h3 className="mb-2 text-sm font-medium">{title}</h3>}
      <div className="flex flex-col gap-2">{children}</div>
    </section>
  );
}

function useClipPatch(clip: Clip) {
  const editor = useEditor();
  return {
    /** Shows a value while the slider moves. */
    show: (patch: ClipPatch) => editor.preview((document) => updateClip(document, clip.id, patch)),
    /** Makes what is shown one undo step. */
    commit: () => editor.commitPreview(),
    apply: (patch: ClipPatch) => editor.edit((document) => updateClip(document, clip.id, patch)),
  };
}

export function SoundControls({ clip }: { clip: MediaClip }) {
  const editor = useEditor();
  const { show, commit, apply } = useClipPatch(clip);
  return (
    <>
      <Slider
        label="Ses düzeyi"
        value={clip.volume}
        min={0}
        max={MAX_VOLUME}
        step={0.01}
        initial={1}
        format={percent}
        disabled={clip.muted}
        onChange={(volume) => show({ volume })}
        onCommit={commit}
      />
      <div className="flex flex-wrap gap-2 pt-1">
        <Button
          icon={clip.muted ? VolumeX : Volume2}
          aria-pressed={clip.muted}
          onClick={() => apply({ muted: !clip.muted })}
          className="flex-1"
        >
          {clip.muted ? 'Sesi aç' : 'Sesi kapat'}
        </Button>
        {clip.kind === 'video' && !clip.muted && (
          <Button icon={AudioLines} onClick={() => runCommand(editor, 'detachAudio')} className="flex-1">
            Sesi ayır
          </Button>
        )}
      </div>
    </>
  );
}

export function FadeControls({ clip }: { clip: Clip }) {
  const { fps } = useDocument().settings;
  const { show, commit } = useClipPatch(clip);
  const longest = Math.max(0.1, Math.floor((Math.min(LONGEST_FADE * fps, clip.duration) / fps) * 10) / 10);
  const [appear, vanish] = clip.kind === 'audio' ? ['Ses yükselerek başlar', 'Ses azalarak biter'] : ['Belirerek başlar', 'Solarak biter'];
  return (
    <>
      <Slider
        label={appear}
        value={clip.fadeIn / fps}
        min={0}
        max={longest}
        step={0.1}
        initial={0}
        format={seconds}
        onChange={(value) => show({ fadeIn: value * fps })}
        onCommit={commit}
      />
      <Slider
        label={vanish}
        value={clip.fadeOut / fps}
        min={0}
        max={longest}
        step={0.1}
        initial={0}
        format={seconds}
        onChange={(value) => show({ fadeOut: value * fps })}
        onCommit={commit}
      />
    </>
  );
}

export function PictureControls({ clip }: { clip: VisualClip }) {
  const { show, commit, apply } = useClipPatch(clip);
  const { layout } = clip;
  const slider = (key: Exclude<keyof ClipLayout, 'fit'>, label: string, range: [number, number], format: (value: number) => string) => (
    <Slider
      label={label}
      value={layout[key]}
      min={range[0]}
      max={range[1]}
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
          { value: 'contain', label: 'Sığdır' },
          { value: 'cover', label: 'Doldur' },
        ]}
        onChange={(fit) => apply({ layout: { fit } })}
      />
      {slider('scale', 'Boyut', [0.1, 3], percent)}
      {slider('x', 'Yatay konum', [-1, 1], percent)}
      {slider('y', 'Dikey konum', [-1, 1], percent)}
      {slider('rotation', 'Döndürme', [-180, 180], degrees)}
      {slider('opacity', 'Opaklık', [0, 1], percent)}
    </>
  );
}

export function ProjectControls() {
  const editor = useEditor();
  const { settings } = useDocument();
  return (
    <div className="flex flex-col gap-5">
      <Segmented
        label="En boy oranı"
        value={settings.aspect}
        options={ASPECT_RATIO_IDS.map((id) => ({
          value: id,
          name: id,
          label: (
            <span className="flex flex-col items-center gap-1.5 py-1.5">
              <AspectShape aspect={id} />
              <span className="text-xs tabular-nums">{id}</span>
            </span>
          ),
        }))}
        onChange={(aspect) => editor.edit((document) => updateSettings(document, { aspect }))}
      />
      <Segmented
        label="Saniyedeki kare sayısı"
        value={settings.fps}
        options={FRAME_RATES.map((rate) => ({ value: rate, label: <span className="tabular-nums">{rate}</span> }))}
        onChange={(fps) => editor.edit((document) => setFrameRate(document, fps, editor.media))}
      />
      <BackgroundPicker value={settings.background} />
    </div>
  );
}

function AspectShape({ aspect }: { aspect: AspectRatio }) {
  const { width, height } = ASPECT_RATIOS[aspect];
  const scale = 18 / Math.max(width, height);
  return (
    <span className="grid size-5 place-items-center" aria-hidden>
      <span className="rounded-xs border-[1.5px] border-current" style={{ width: width * scale, height: height * scale }} />
    </span>
  );
}

const BACKGROUNDS = ['#000000', '#ffffff', '#2b2b2e', '#7a7a80'];

function BackgroundPicker({ value }: { value: string }) {
  const editor = useEditor();
  const input = useRef<HTMLInputElement>(null);
  const isCustom = !BACKGROUNDS.includes(value);

  // The native change event marks the end of a choice, React's version every step of it.
  useEffect(() => {
    const element = input.current;
    const commit = () => editor.commitPreview();
    element?.addEventListener('change', commit);
    return () => element?.removeEventListener('change', commit);
  }, [editor]);

  const ring = (isActive: boolean) =>
    cx('size-10 rounded-lg ring-inset md:size-8', isActive ? 'ring-2 ring-mark' : 'ring-1 ring-ink/20');
  return (
    <fieldset>
      <legend className="mb-2 text-sm text-soft">Arka plan</legend>
      <div className="flex gap-2">
        {BACKGROUNDS.map((color) => (
          <button
            key={color}
            type="button"
            aria-label={`Arka plan ${color}`}
            aria-pressed={color === value}
            onClick={() => editor.edit((document) => updateSettings(document, { background: color }))}
            className={ring(color === value)}
            style={{ backgroundColor: color }}
          />
        ))}
        <label
          className={cx(
            ring(isCustom),
            'relative grid cursor-pointer place-items-center text-xs text-soft has-focus-visible:outline-2 has-focus-visible:outline-mark',
          )}
          style={isCustom ? { backgroundColor: value } : undefined}
          title="Başka renk"
        >
          {!isCustom && <span aria-hidden className="size-4 rounded-full bg-[conic-gradient(#d9534f,#f2b93b,#63b59d,#4a80c4,#a05cb0,#d9534f)]" />}
          <input
            ref={input}
            type="color"
            aria-label="Başka renk seç"
            value={value}
            onChange={(event) => {
              const background = event.target.value;
              editor.preview((document) => updateSettings(document, { background }));
            }}
            className="absolute inset-0 size-full cursor-pointer opacity-0"
          />
        </label>
      </div>
    </fieldset>
  );
}
