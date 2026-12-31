import { AudioLines, Volume2, VolumeX } from 'lucide-react';
import { isPlayingClip, MAX_VOLUME, type MediaClip, type PlayingClip, type ProjectDocument } from '@/core/document';
import { setClipSpeed, updateClip, type ClipPatch } from '@/core/timeline';
import { Button } from '@/ui/Button';
import { Slider } from '@/ui/Slider';
import { runCommand } from '../commands';
import { useEditor } from '../context';
import { percent, times } from './formats';
import { FadeControls } from './TransitionControls';

export function SoundControls({ clip }: { clip: MediaClip }) {
  const editor = useEditor();
  // Sound has nothing to see, so the playhead stays where it is.
  const change = (patch: ClipPatch) => (document: ProjectDocument) => updateClip(document, clip.id, patch);
  const show = (patch: ClipPatch) => editor.preview(change(patch));
  const commit = () => editor.commitPreview();
  return (
    <>
      <Slider
        label="Ses düzeyi"
        // The usual volumes get more room than the ones for whispers.
        value={Math.sqrt(clip.volume)}
        min={0}
        max={Math.sqrt(MAX_VOLUME)}
        step={0.01}
        initial={1}
        format={(root) => percent(root ** 2)}
        disabled={clip.muted}
        onChange={(root) => show({ volume: root ** 2 })}
        onCommit={commit}
      />
      {isPlayingClip(clip) && (
        <Slider
          label="Biri konuşurken"
          value={clip.duck}
          min={0}
          max={1}
          step={0.01}
          initial={1}
          format={(value) => (value === 1 ? 'Kısılmaz' : percent(value))}
          disabled={clip.muted}
          onChange={(duck) => show({ duck })}
          onCommit={commit}
        />
      )}
      {clip.kind === 'audio' && <FadeControls clip={clip} />}
      <div className="flex flex-wrap gap-2 pt-1">
        <Button
          icon={clip.muted ? VolumeX : Volume2}
          aria-pressed={clip.muted}
          onClick={() => editor.edit(change({ muted: !clip.muted }))}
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

/** As many steps below normal speed as above it, so 1× is in the middle. */
const SPEEDS = [0.25, 0.3, 0.4, 0.5, 0.6, 0.7, 0.75, 0.8, 0.9, 1, 1.1, 1.25, 1.5, 1.75, 2, 2.5, 3, 3.5, 4];

/** Place of a speed among the steps, also between two of them. */
function stepOf(speed: number): number {
  const next = SPEEDS.findIndex((step) => step >= speed);
  if (next <= 0) return next === 0 ? 0 : SPEEDS.length - 1;
  const [below, above] = [SPEEDS[next - 1]!, SPEEDS[next]!];
  return next - 1 + (speed - below) / (above - below);
}

export function SpeedControls({ clip }: { clip: PlayingClip }) {
  const editor = useEditor();
  return (
    <Slider
      label="Oynatma hızı"
      value={stepOf(clip.speed)}
      min={0}
      max={SPEEDS.length - 1}
      step={1}
      initial={SPEEDS.indexOf(1)}
      format={() => times(clip.speed)}
      onChange={(step) => editor.preview((document) => setClipSpeed(document, clip.id, SPEEDS[step]!, editor.media))}
      onCommit={() => editor.commitPreview()}
    />
  );
}
