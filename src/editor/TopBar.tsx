import { ChevronLeft, CircleAlert, CircleCheck, Keyboard, LoaderCircle, Share } from 'lucide-react';
import Link from 'next/link';
import { useState } from 'react';
import { formatPercent } from '@/client/files';
import { Button, IconButton } from '@/ui/Button';
import { LogoMark } from '@/ui/Logo';
import { CommandButton } from './CommandButton';
import { useDocument, useEditor, useEditorState } from './context';
import { isRunning } from './editor';

interface TopBarProps {
  isCompact: boolean;
  onExport: () => void;
  onShowShortcuts: () => void;
}

export function TopBar({ isCompact, onExport, onShowShortcuts }: TopBarProps) {
  return (
    <header className="flex min-w-0 items-center gap-1 border-b border-line bg-panel px-1 md:gap-2 md:px-3">
      <Link
        href="/"
        aria-label="Projelere dön"
        title="Projelere dön"
        className="flex h-11 shrink-0 items-center gap-1 rounded-lg px-1.5 text-soft transition-colors hover:bg-raised hover:text-ink md:h-9"
      >
        <ChevronLeft size={18} strokeWidth={1.75} aria-hidden />
        {!isCompact && <LogoMark />}
      </Link>
      <ProjectName />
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

function ProjectName() {
  const editor = useEditor();
  const { name } = useDocument();
  const [draft, setDraft] = useState<string | null>(null);
  return (
    <input
      aria-label="Proje adı"
      value={draft ?? name}
      maxLength={120}
      spellCheck={false}
      onFocus={() => setDraft(name)}
      onChange={(event) => setDraft(event.target.value)}
      onBlur={() => {
        if (draft !== null) editor.rename(draft);
        setDraft(null);
      }}
      onKeyDown={(event) => {
        if (event.key === 'Enter') event.currentTarget.blur();
        if (event.key === 'Escape') {
          setDraft(name);
          // The blur handler runs before the next render, so give it nothing to save.
          event.currentTarget.value = name;
          requestAnimationFrame(() => (document.activeElement as HTMLElement | null)?.blur());
        }
      }}
      // At least 16px on phones, or Safari zooms in when the field is focused.
      className="h-9 max-w-72 min-w-0 flex-[0_1_auto] truncate rounded-lg bg-transparent px-2 text-base font-medium hover:bg-raised focus:bg-raised md:text-sm"
      style={{ fieldSizing: 'content' } as React.CSSProperties}
    />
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
