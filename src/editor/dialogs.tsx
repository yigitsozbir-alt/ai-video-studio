import { useRouter } from 'next/navigation';
import { useState } from 'react';
import { messageOf } from '@/client/api';
import type { StoredProject } from '@/core/project';
import { Button } from '@/ui/Button';
import { Dialog, DialogActions } from '@/ui/Dialog';
import { useEditor, useEditorState } from './context';
import { SHORTCUTS } from './useShortcuts';

/** Problems with saving that only the user can decide about. */
export function SaveProblems() {
  const save = useEditorState((state) => state.save);
  if (save.type === 'conflict') return <ConflictDialog theirs={save.theirs} />;
  if (save.type === 'deleted') return <DeletedDialog />;
  return null;
}

function ConflictDialog({ theirs }: { theirs: StoredProject }) {
  const editor = useEditor();
  const router = useRouter();
  const [isCopying, setIsCopying] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const keepMine = async () => {
    setIsCopying(true);
    setError(null);
    try {
      router.push(`/projects/${await editor.copyMine()}/edit`);
    } catch (failure) {
      setError(messageOf(failure));
      setIsCopying(false);
    }
  };
  return (
    <Dialog title="Proje başka bir yerde değişti">
      <p className="text-sm text-soft">
        Siz düzenlerken bu proje başka bir sekmede ya da cihazda kaydedildi. Hangi sürümle devam etmek istersiniz? Diğerini
        açarsanız kendi değişikliklerinize “Geri al” ile dönebilirsiniz.
      </p>
      {error && (
        <p role="alert" className="mt-3 text-sm text-bad">
          {error}
        </p>
      )}
      <DialogActions>
        <Button tone="primary" disabled={isCopying} onClick={() => void keepMine()}>
          Benimkini ayrı proje olarak kaydet
        </Button>
        <Button disabled={isCopying} onClick={() => editor.openTheirs(theirs)}>
          Diğer sürümü aç
        </Button>
      </DialogActions>
    </Dialog>
  );
}

function DeletedDialog() {
  const router = useRouter();
  return (
    <Dialog title="Bu proje silinmiş">
      <p className="text-sm text-soft">Proje başka bir sekmede ya da cihazda silindi, bu yüzden değişiklikler kaydedilemiyor.</p>
      <DialogActions>
        <Button tone="primary" onClick={() => router.push('/')}>
          Videolarınıza dönün
        </Button>
      </DialogActions>
    </Dialog>
  );
}

export function ShortcutsDialog({ onClose }: { onClose: () => void }) {
  return (
    <Dialog title="Klavye kısayolları" onClose={onClose}>
      <dl className="divide-y divide-line text-sm">
        {SHORTCUTS.map(({ keys, label }) => (
          <div key={keys} className="flex items-center justify-between gap-4 py-2">
            <dt className="text-soft">{label}</dt>
            <dd className="shrink-0 rounded-md bg-raised px-2 py-0.5 text-xs">{keys}</dd>
          </div>
        ))}
      </dl>
    </Dialog>
  );
}
