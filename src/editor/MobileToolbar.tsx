import { Captions, ChevronLeft, FolderOpen, Music2, SlidersHorizontal, SwatchBook } from 'lucide-react';
import type { ComponentType, ReactNode } from 'react';
import { ACCEPT_AUDIO, pickFiles } from '@/client/files';
import { HOST } from '@/core/host';
import { Button } from '@/ui/Button';
import { cx } from '@/ui/cx';
import { CommandTile, Tile } from './CommandButton';
import { useEditor } from './context';
import { CaptionPanel } from './panels/CaptionPanel';
import { useClipPanels, type PanelId } from './panels/clip-panels';
import { LookControls } from './panels/ColorControls';
import { useSelectedClip } from './panels/Inspector';
import { ProjectControls } from './panels/ProjectControls';

/** Panels about the whole video. */
const PROJECT_SHEETS = {
  captions: { title: 'Altyazı', Content: CaptionPanel },
  look: { title: 'Genel görünüm', Content: LookControls },
  project: { title: 'Biçim', Content: ProjectControls },
} satisfies Record<string, { title: string; Content: ComponentType }>;

type ProjectSheetId = keyof typeof PROJECT_SHEETS;
export type SheetId = PanelId | ProjectSheetId;

export const isProjectSheet = (sheet: SheetId): sheet is ProjectSheetId => Object.hasOwn(PROJECT_SHEETS, sheet);

interface MobileToolbarProps {
  sheet: SheetId | null;
  onSheet: (sheet: SheetId) => void;
  onOpenMedia: () => void;
}

/** Bottom bar on phones. Shows the tools for the selected clip, or for the whole video. */
export function MobileToolbar({ sheet, onSheet, onOpenMedia }: MobileToolbarProps) {
  const editor = useEditor();
  const clip = useSelectedClip();
  const panels = useClipPanels(clip);

  const addSound = async () => {
    const { frame } = editor.playback;
    const files = await pickFiles(ACCEPT_AUDIO);
    editor.upload(files, { at: frame });
  };

  const tiles = panels.map(({ id, title, icon }) => (
    <Tile
      key={id}
      icon={icon}
      label={title}
      isActive={sheet === id}
      onClick={() => {
        // The sheet covers the timeline, so the clip has to be in the picture.
        if (id !== 'sound') editor.lookAt(clip!.id, 'clip');
        onSheet(id);
      }}
    />
  ));
  const cutting = (
    <>
      <CommandTile id="split" />
      <CommandTile id="remove" />
    </>
  );

  return (
    <div
      role="toolbar"
      aria-label="Araçlar"
      className="flex border-t border-line bg-panel pr-[env(safe-area-inset-right)] pb-[env(safe-area-inset-bottom)] pl-[env(safe-area-inset-left)]"
    >
      {clip ? (
        <>
          <button
            type="button"
            aria-label="Seçimi kaldır"
            onClick={() => editor.select(null)}
            className="my-1 ml-1 grid w-10 shrink-0 place-items-center rounded-lg text-soft active:bg-raised"
          >
            <ChevronLeft size={20} strokeWidth={1.75} aria-hidden />
          </button>
          <Tools key={clip.kind}>
            {/* Titles are there to be written, footage is there to be cut. */}
            {clip.kind !== 'text' && cutting}
            {tiles}
            {clip.kind === 'text' && cutting}
            <CommandTile id="trimStart" />
            <CommandTile id="trimEnd" />
            <CommandTile id="duplicate" />
            {clip.kind === 'video' && <CommandTile id="detachAudio" />}
          </Tools>
        </>
      ) : (
        <Tools key="project">
          <Tile icon={FolderOpen} label="Medya" onClick={onOpenMedia} />
          <CommandTile id="split" />
          <CommandTile id="addTitle" onRun={() => onSheet('text')} />
          <Tile icon={Music2} label="Ses ekle" onClick={() => void addSound()} />
          {HOST.hearsWords && <Tile icon={Captions} label="Altyazı" isActive={sheet === 'captions'} onClick={() => onSheet('captions')} />}
          <Tile icon={SwatchBook} label="Görünüm" isActive={sheet === 'look'} onClick={() => onSheet('look')} />
          <Tile icon={SlidersHorizontal} label="Biçim" isActive={sheet === 'project'} onClick={() => onSheet('project')} />
        </Tools>
      )}
    </div>
  );
}

function Tools({ children }: { children: ReactNode }) {
  return <div className="scrollbar-none flex flex-1 overflow-x-auto overscroll-x-contain p-1">{children}</div>;
}

/** Covers the timeline but not the preview, so every change can be seen. */
export function MobileSheet({ sheet, onClose }: { sheet: SheetId; onClose: () => void }) {
  const clip = useSelectedClip();
  const panels = useClipPanels(clip);
  let title: string;
  let content: ReactNode;
  if (isProjectSheet(sheet)) {
    const { title: name, Content } = PROJECT_SHEETS[sheet];
    [title, content] = [name, <Content key={sheet} />];
  } else {
    const panel = panels.find(({ id }) => id === sheet);
    if (!clip || !panel) return null;
    [title, content] = [panel.title, panel.render(clip)];
  }
  return (
    <section
      aria-label={title}
      className={cx(
        'studio-sheet z-30 flex min-h-0 flex-col rounded-t-2xl border-t border-line bg-panel',
        'transition-[opacity,transform] duration-300 starting:translate-y-4 starting:opacity-0',
      )}
    >
      <header className="flex shrink-0 items-center justify-between pt-2 pr-2 pb-1 pl-5">
        <h2 className="text-base font-medium">{title}</h2>
        <Button tone="quiet" onClick={onClose} className="text-ink!">
          Bitti
        </Button>
      </header>
      <div
        key={`${sheet}/${clip?.id}`}
        className="scrollbar-quiet flex flex-col gap-2 overflow-y-auto overscroll-contain px-5 pt-1 pb-[max(16px,env(safe-area-inset-bottom))] *:shrink-0"
      >
        {content}
      </div>
    </section>
  );
}
