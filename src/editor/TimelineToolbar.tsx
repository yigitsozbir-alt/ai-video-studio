import { CommandButton } from './CommandButton';
import { useDocument, useEditor, useEditorState } from './context';
import type { CommandId } from './commands';
import { documentDuration } from '@/core/document';

const EDITING: CommandId[][] = [
  ['undo', 'redo'],
  ['split', 'trimStart', 'trimEnd', 'duplicate', 'detachAudio', 'remove'],
  ['addTitle'],
];

/** Editing tools above the timeline on larger screens. */
export function TimelineToolbar() {
  return (
    <div role="toolbar" aria-label="Timeline araçları" className="flex items-center gap-1 border-t border-b border-line bg-panel px-3">
      {EDITING.map((group, index) => (
        <div key={group[0]} className={index > 0 ? 'ml-1 flex gap-0.5 border-l border-line pl-2' : 'flex gap-0.5'}>
          {group.map((id) => (
            <CommandButton key={id} id={id} />
          ))}
        </div>
      ))}
      <div className="flex-1" />
      <CommandButton id="magnet" />
      <CommandButton id="snap" />
      <div className="ml-1 flex items-center gap-0.5 border-l border-line pl-2">
        <CommandButton id="zoomOut" />
        <ZoomSlider />
        <CommandButton id="zoomIn" />
        <CommandButton id="zoomToFit" />
      </div>
    </div>
  );
}

const STEPS = 100;

/** Moves in equal ratios, so every step feels the same at any scale. */
function ZoomSlider() {
  const editor = useEditor();
  const zoom = useEditorState((state) => state.zoom);
  // The range depends on the length of the project.
  documentDuration(useDocument());
  const { min, max } = editor.zoomRange();
  const position = (Math.log(zoom / min) / Math.log(max / min)) * STEPS;
  return (
    <input
      type="range"
      aria-label="Timeline yakınlığı"
      min={0}
      max={STEPS}
      step={0.5}
      value={position}
      onChange={(event) => editor.setZoom(min * (max / min) ** (event.target.valueAsNumber / STEPS))}
      className="slider w-28!"
      style={{ '--fill': `${position}%` } as React.CSSProperties}
    />
  );
}
