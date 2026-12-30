import { Blend, ChevronLeft, FolderOpen, Frame, Music2, SlidersHorizontal, Volume2 } from 'lucide-react';
import type { ReactNode } from 'react';
import { ACCEPT_AUDIO, pickFiles } from '@/client/files';
import { assetOf, isMediaClip } from '@/core/document';
import { Button } from '@/ui/Button';
import { cx } from '@/ui/cx';
import { CommandTile, Tile } from './CommandButton';
import { useEditor, useEditorState } from './context';
import { FadeControls, hasSound, PictureControls, ProjectControls, SoundControls, useSelectedClip } from './panels/Inspector';

export type SheetId = 'picture' | 'sound' | 'fade' | 'project';

interface MobileToolbarProps {
  sheet: SheetId | null;
  onSheet: (sheet: SheetId | null) => void;
  onOpenMedia: () => void;
}

/** Bottom bar on phones. Shows the tools for the selected clip, or for the project. */
export function MobileToolbar({ sheet, onSheet, onOpenMedia }: MobileToolbarProps) {
  const editor = useEditor();
  const clip = useSelectedClip();
  const asset = useEditorState((state) => (clip ? state.assets.find(({ id }) => id === assetOf(clip)) : undefined));

  const addSound = async () => {
    const { frame } = editor.playback;
    const files = await pickFiles(ACCEPT_AUDIO);
    editor.upload(files, { at: frame });
  };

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
          <div className="scrollbar-none flex flex-1 overflow-x-auto overscroll-x-contain p-1">
            <CommandTile id="split" />
            <CommandTile id="trimStart" />
            <CommandTile id="trimEnd" />
            <CommandTile id="remove" />
            {hasSound(clip, asset?.media?.hasAudio) && (
              <Tile icon={Volume2} label="Ses" isActive={sheet === 'sound'} onClick={() => onSheet('sound')} />
            )}
            {clip.kind !== 'audio' && (
              <Tile icon={Frame} label="Görüntü" isActive={sheet === 'picture'} onClick={() => onSheet('picture')} />
            )}
            <Tile icon={Blend} label="Geçiş" isActive={sheet === 'fade'} onClick={() => onSheet('fade')} />
            <CommandTile id="duplicate" />
            {clip.kind === 'video' && <CommandTile id="detachAudio" />}
          </div>
        </>
      ) : (
        <div className="flex flex-1 justify-around p-1">
          <Tile icon={FolderOpen} label="Medya" onClick={onOpenMedia} />
          <Tile icon={Music2} label="Ses ekle" onClick={() => void addSound()} />
          <CommandTile id="split" />
          <Tile icon={SlidersHorizontal} label="Ayarlar" isActive={sheet === 'project'} onClick={() => onSheet('project')} />
        </div>
      )}
    </div>
  );
}

const TITLES: Record<SheetId, string> = { picture: 'Görüntü', sound: 'Ses', fade: 'Geçiş', project: 'Proje ayarları' };

/** Covers the timeline but not the preview, so every change can be seen. */
export function MobileSheet({ sheet, onClose }: { sheet: SheetId; onClose: () => void }) {
  const clip = useSelectedClip();
  let content: ReactNode = null;
  if (sheet === 'project') content = <ProjectControls />;
  else if (clip && sheet === 'fade') content = <FadeControls clip={clip} />;
  else if (clip && isMediaClip(clip) && sheet === 'sound') content = <SoundControls clip={clip} />;
  else if (clip && clip.kind !== 'audio' && sheet === 'picture') content = <PictureControls clip={clip} />;
  if (!content) return null;
  return (
    <section
      aria-label={TITLES[sheet]}
      className={cx(
        'studio-sheet z-30 flex min-h-0 flex-col rounded-t-2xl border-t border-line bg-panel',
        'transition-[opacity,transform] duration-300 starting:translate-y-4 starting:opacity-0',
      )}
    >
      <header className="flex shrink-0 items-center justify-between py-2 pr-2 pl-5">
        <h2 className="text-base font-medium">{TITLES[sheet]}</h2>
        <Button tone="quiet" onClick={onClose} className="text-ink!">
          Bitti
        </Button>
      </header>
      <div className="scrollbar-quiet flex flex-col gap-2 overflow-y-auto overscroll-contain px-5 pb-[max(16px,env(safe-area-inset-bottom))]">
        {content}
      </div>
    </section>
  );
}
