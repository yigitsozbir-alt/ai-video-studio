import { X } from 'lucide-react';
import { useCallback, useEffect, useState } from 'react';
import { ACCEPT_ALL, pickFiles } from '@/client/files';
import { cx } from '@/ui/cx';
import { Dialog } from '@/ui/Dialog';
import { useIsCompact } from '@/ui/useMediaQuery';
import { useEditor, useEditorState } from './context';
import { SaveProblems, ShortcutsDialog } from './dialogs';
import { MobileSheet, MobileToolbar, type SheetId } from './MobileToolbar';
import { ExportDialog } from './panels/ExportDialog';
import { Inspector } from './panels/Inspector';
import { MediaPanel } from './panels/MediaPanel';
import { Preview } from './Preview';
import { Timeline } from './timeline/Timeline';
import { TimelineToolbar } from './TimelineToolbar';
import { TopBar } from './TopBar';
import { useFullscreen } from './useFullscreen';
import { useShortcuts } from './useShortcuts';

type OpenDialog = 'export' | 'shortcuts' | 'media' | null;

/** Lays out the editor: panels around the preview, or a single column on phones. */
export function Studio() {
  const editor = useEditor();
  const isCompact = useIsCompact();
  const [dialog, setDialog] = useState<OpenDialog>(null);
  const [sheet, setSheet] = useState<SheetId | null>(null);
  const [isFullscreen, toggleFullscreen] = useFullscreen();
  const [isDropping, setIsDropping] = useState(false);
  const selectedId = useEditorState((state) => state.selectedId);

  const showHelp = useCallback(() => setDialog('shortcuts'), []);
  useShortcuts(editor, { toggleFullscreen, showHelp });

  // A sheet belongs to what was selected when it was opened.
  const [sheetClip, setSheetClip] = useState<string | null>(null);
  const openSheet = sheet && (sheet === 'project') === (selectedId === null) && sheetClip === selectedId ? sheet : null;

  useEffect(() => {
    // The page itself never scrolls, only the panels in it do.
    const { style } = document.body;
    style.overflow = 'hidden';
    return () => {
      style.overflow = '';
    };
  }, []);

  const pickAndAdd = async () => editor.upload(await pickFiles(ACCEPT_ALL), { at: editor.playback.frame });

  return (
    <div
      className={cx('bg-bench text-sm', isCompact ? 'studio-grid-compact' : 'studio-grid')}
      onMouseDown={(event) => {
        // Clicking a button leaves the focus where it is, so the space bar keeps playing.
        const button = event.target instanceof Element && event.target.closest('button');
        if (!button || button.closest('dialog')) return;
        event.preventDefault();
        if (document.activeElement instanceof HTMLInputElement) document.activeElement.blur();
      }}
      onDragOver={(event) => {
        event.preventDefault();
        const hasFiles = event.dataTransfer.types.includes('Files');
        event.dataTransfer.dropEffect = hasFiles ? 'copy' : 'none';
        setIsDropping(hasFiles);
      }}
      onDragLeave={(event) => {
        if (!(event.relatedTarget instanceof Node) || !event.currentTarget.contains(event.relatedTarget)) {
          setIsDropping(false);
        }
      }}
      onDrop={(event) => {
        event.preventDefault();
        setIsDropping(false);
        editor.upload([...event.dataTransfer.files]);
      }}
    >
      <div className="grid min-w-0 grid-cols-[minmax(0,1fr)]" style={{ gridArea: 'top' }}>
        <TopBar isCompact={isCompact} onExport={() => setDialog('export')} onShowShortcuts={showHelp} />
      </div>
      {!isCompact && (
        <aside
          aria-label="Medya"
          className={cx('min-h-0 min-w-0 border-r border-line bg-panel', isDropping && 'ring-2 ring-mark ring-inset')}
          style={{ gridArea: 'media' }}
        >
          <MediaPanel />
        </aside>
      )}
      <div className="min-h-0 min-w-0" style={{ gridArea: 'preview' }}>
        <Preview isCompact={isCompact} isFullscreen={isFullscreen} onToggleFullscreen={toggleFullscreen} />
      </div>
      {!isCompact && (
        <aside aria-label="Özellikler" className="min-h-0 min-w-0 border-l border-line bg-panel" style={{ gridArea: 'inspector' }}>
          <Inspector />
        </aside>
      )}
      <div className="grid min-h-0 min-w-0 grid-cols-[minmax(0,1fr)]" style={{ gridArea: 'tools' }}>
        {isCompact ? (
          <MobileToolbar
            sheet={openSheet}
            onSheet={(next) => {
              setSheet(next === openSheet ? null : next);
              setSheetClip(selectedId);
            }}
            onOpenMedia={() => setDialog('media')}
          />
        ) : (
          <TimelineToolbar />
        )}
      </div>
      <div className="min-h-0 min-w-0" style={{ gridArea: 'timeline' }}>
        <Timeline isCompact={isCompact} onPickFiles={() => void pickAndAdd()} />
      </div>
      {isCompact && openSheet && <MobileSheet sheet={openSheet} onClose={() => setSheet(null)} />}

      <Notice />
      <SaveProblems />
      {dialog === 'export' && <ExportDialog onClose={() => setDialog(null)} />}
      {dialog === 'shortcuts' && <ShortcutsDialog onClose={() => setDialog(null)} />}
      {dialog === 'media' && isCompact && (
        <Dialog title="Medya" onClose={() => setDialog(null)}>
          <div className="h-[60dvh]">
            <MediaPanel isCompact onAdded={() => setDialog(null)} />
          </div>
        </Dialog>
      )}
    </div>
  );
}

const NOTICE_MS = 6000;

function Notice() {
  const editor = useEditor();
  const notice = useEditorState((state) => state.notice);
  useEffect(() => {
    if (!notice) return;
    const timer = setTimeout(() => editor.dismissNotice(), NOTICE_MS);
    return () => clearTimeout(timer);
  }, [editor, notice]);
  if (!notice) return null;
  return (
    <div
      key={notice.id}
      role="alert"
      className="fixed inset-x-3 top-14 z-50 mx-auto flex max-w-md items-center gap-2 rounded-xl border border-line bg-raised py-1 pr-1 pl-4 shadow-lg shadow-black/40 transition-[opacity,transform] duration-200 starting:-translate-y-2 starting:opacity-0"
    >
      <p className="min-w-0 flex-1 py-2 text-sm">{notice.text}</p>
      <button
        type="button"
        aria-label="Bildirimi kapat"
        onClick={() => editor.dismissNotice()}
        className="grid size-10 shrink-0 place-items-center rounded-lg text-soft hover:bg-lifted hover:text-ink"
      >
        <X size={16} strokeWidth={1.75} aria-hidden />
      </button>
    </div>
  );
}
