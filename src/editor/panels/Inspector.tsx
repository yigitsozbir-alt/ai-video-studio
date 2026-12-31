import { useState, type ReactNode } from 'react';
import { assetOf, type Clip } from '@/core/document';
import { formatTimecode } from '@/core/time';
import { locateClip } from '@/core/timeline';
import { Disclosure } from '@/ui/Disclosure';
import { useDocument, useEditorState } from '../context';
import { documentOf } from '../editor';
import { useClipPanels, type PanelId } from './clip-panels';
import { LookControls } from './ColorControls';
import { lookName } from './looks';
import { ProjectControls } from './ProjectControls';

export function useSelectedClip(): Clip | null {
  return useEditorState((state) => (state.selectedId && locateClip(documentOf(state), state.selectedId)?.clip) || null);
}

/** What people reach for first. */
const FIRST: Record<Clip['kind'], PanelId> = { text: 'text', video: 'picture', image: 'picture', audio: 'sound' };

/** What can be changed about the selected clip, or about the whole video when nothing is selected. */
export function Inspector() {
  const clip = useSelectedClip();
  const panels = useClipPanels(clip);
  /** Panels somebody opened or closed. They stay like that for the next clip of the same kind. */
  const [choices, setChoices] = useState<Record<string, boolean>>({});

  const section = (key: string, title: string, note: string | null, isOpenAtFirst: boolean, children: ReactNode) => (
    <Disclosure
      key={key}
      title={title}
      note={note}
      isOpen={choices[key] ?? isOpenAtFirst}
      onToggle={(isOpen) => setChoices((current) => ({ ...current, [key]: isOpen }))}
      className="px-4"
    >
      <div className="flex flex-col gap-2">{children}</div>
    </Disclosure>
  );

  return (
    <div className="scrollbar-quiet h-full overflow-y-auto">
      {clip ? (
        <>
          <ClipTitle clip={clip} />
          <div key={clip.id}>
            {panels.map(({ id, title, current, render }) =>
              section(`${clip.kind === 'image' ? 'video' : clip.kind}/${id}`, title, current, id === FIRST[clip.kind], render(clip)),
            )}
          </div>
        </>
      ) : (
        <ProjectPanels section={section} />
      )}
    </div>
  );
}

function ClipTitle({ clip }: { clip: Clip }) {
  const { fps } = useDocument().settings;
  const asset = useEditorState((state) => state.assets.find(({ id }) => id === assetOf(clip)));
  return (
    <header className="flex h-14 flex-col justify-center px-4">
      <h2 className="truncate text-sm font-medium">
        {clip.kind === 'text' ? clip.text.trim() || 'Boş ekran' : (asset?.name ?? 'Medya bulunamadı')}
      </h2>
      <p className="text-xs text-faint tabular-nums">{formatTimecode(clip.duration, fps)}</p>
    </header>
  );
}

type SectionOf = (key: string, title: string, note: string | null, isOpenAtFirst: boolean, children: ReactNode) => ReactNode;

function ProjectPanels({ section }: { section: SectionOf }) {
  const { settings, look } = useDocument();
  return (
    <>
      <header className="flex h-14 flex-col justify-center px-4">
        <h2 className="text-sm font-medium">Tüm video</h2>
        <p className="text-xs text-faint">Bir klip seçince onun ayarları açılır</p>
      </header>
      {section('project', 'Biçim', `${settings.aspect}, ${settings.fps} kare`, true, <ProjectControls />)}
      {section('look', 'Genel görünüm', lookName(look), false, <LookControls />)}
    </>
  );
}
