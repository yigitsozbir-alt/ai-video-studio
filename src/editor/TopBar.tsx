import { ChevronLeft, CircleAlert, CircleCheck, Keyboard, LoaderCircle, Share } from 'lucide-react';
import Link from 'next/link';
import { formatPercent } from '@/client/files';
import { isRunning } from '@/core/export';
import { Button, IconButton } from '@/ui/Button';
import { EditableName } from '@/ui/EditableName';
import { LogoMark } from '@/ui/Logo';
import { CommandButton } from './CommandButton';
import { useDocument, useEditor, useEditorState } from './context';

interface TopBarProps {
  isCompact: boolean;
  onExport: () => void;
  onShowShortcuts: () => void;
}

export function TopBar({ isCompact, onExport, onShowShortcuts }: TopBarProps) {
  const editor = useEditor();
  const { name } = useDocument();
  return (
    <header className="flex min-w-0 items-center gap-1 border-b border-line bg-panel px-1 md:gap-2 md:px-3">
      <Link
        href={`/projects/${editor.projectId}`}
        aria-label="Videoya dön"
        title="Videoya dön"
        className="flex h-11 shrink-0 items-center gap-1 rounded-lg px-1.5 text-soft transition-colors hover:bg-raised hover:text-ink md:h-9"
      >
        <ChevronLeft size={18} strokeWidth={1.75} aria-hidden />
        {!isCompact && <LogoMark />}
      </Link>
      <EditableName label="Videonun adı" name={name} onRename={(next) => editor.rename(next)} />
      <SaveState isCompact={isCompact} />
      <div className="flex-1" />
      {isCompact ? (
        <>
          <CommandButton id="undo" className="w-10!" />
          <CommandButton id="redo" className="w-10!" />
        </>
      ) : (
        <IconButton icon={Keyboard} label="Klavye kısayolları" shortcut="?" onClick={onShowShortcuts} />
      )}
      <ExportButton onClick={onExport} />
    </header>
  );
}

function SaveState({ isCompact }: { isCompact: boolean }) {
  const save = useEditorState((state) => state.save);
  const [Icon, text, tone] = {
    saved: [CircleCheck, 'Kaydedildi', 'text-faint'],
    saving: [LoaderCircle, 'Kaydediliyor', 'text-faint'],
    retrying: [CircleAlert, 'Kaydedilemedi, yeniden denenecek', 'text-bad'],
    conflict: [CircleAlert, 'Kaydedilmedi', 'text-bad'],
    deleted: [CircleAlert, 'Kaydedilmedi', 'text-bad'],
  }[save.type] as [typeof CircleCheck, string, string];
  return (
    <p
      role="status"
      data-testid="save-state"
      data-state={save.type}
      title={save.type === 'retrying' ? save.message : text}
      className={`flex min-w-0 shrink items-center gap-1.5 text-xs ${tone}`}
    >
      <Icon size={14} strokeWidth={1.75} className={save.type === 'saving' ? 'shrink-0 animate-spin' : 'shrink-0'} aria-hidden />
      <span className={isCompact ? 'sr-only' : 'truncate'}>{text}</span>
    </p>
  );
}

function ExportButton({ onClick }: { onClick: () => void }) {
  const running = useEditorState((state) => state.exports?.find(isRunning) ?? null);
  return (
    <Button tone="primary" icon={running ? undefined : Share} onClick={onClick} className="h-9! px-3! md:h-8!">
      {running ? (
        <>
          <LoaderCircle size={16} strokeWidth={1.75} className="animate-spin" aria-hidden />
          <span className="tabular-nums">{formatPercent(running.progress)}</span>
        </>
      ) : (
        'Dışa aktar'
      )}
    </Button>
  );
}
