import { ASPECT_RATIO_IDS, ASPECT_RATIOS, FRAME_RATES, type AspectRatio } from '@/core/document';
import { setFrameRate, updateSettings } from '@/core/timeline';
import { ColorField } from '@/ui/ColorField';
import { Segmented } from '@/ui/Segmented';
import { useDocument, useEditor } from '../context';

const BACKGROUNDS = ['#000000', '#ffffff', '#2b2b2e', '#7a7a80'];

/** The format of the video. */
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
      <ColorField
        label="Arka plan"
        value={settings.background}
        swatches={BACKGROUNDS}
        onChange={(background) => editor.preview((document) => updateSettings(document, { background }))}
        onCommit={() => editor.commitPreview()}
      />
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
