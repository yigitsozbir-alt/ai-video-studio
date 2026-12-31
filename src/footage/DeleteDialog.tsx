import { useEffect, useState } from 'react';
import { api } from '@/client/api';
import type { Asset } from '@/core/asset';
import type { AssetUses } from '@/core/edit';
import { Button } from '@/ui/Button';
import { Dialog, DialogActions } from '@/ui/Dialog';
import { usesText } from './words';

interface DeleteDialogProps {
  projectId: string;
  asset: Asset;
  /** Whether the timeline plays the file, for a page that knows this better than the server. */
  isOnTimeline?: boolean;
  onDelete: () => void;
  onClose: () => void;
}

/** Asks before a file is deleted, and says where it is used. */
export function DeleteDialog({ projectId, asset, isOnTimeline, onDelete, onClose }: DeleteDialogProps) {
  /** Null while the server is being asked. */
  const [uses, setUses] = useState<AssetUses | 'unknown' | null>(null);
  useEffect(() => {
    let isOpen = true;
    api.usesOfMedia(projectId, asset.id).then(
      (found) => isOpen && setUses(found),
      () => isOpen && setUses('unknown'),
    );
    return () => {
      isOpen = false;
    };
  }, [projectId, asset.id]);

  const places = uses && uses !== 'unknown' ? usesText({ ...uses, timeline: isOnTimeline ?? uses.timeline }) : null;
  return (
    <Dialog title="Dosyayı sil" onClose={onClose}>
      <p role="status" className="min-h-15 text-sm text-soft">
        <span className="font-medium break-words text-ink">{asset.name}</span>{' '}
        {uses === null && 'dosyasının nerede kullanıldığına bakılıyor.'}
        {uses === 'unknown' && 'dosyasının nerede kullanıldığı öğrenilemedi. Silerseniz kullanıldığı yerlerden de kalkar ve geri getirilemez.'}
        {places === '' && 'hiçbir kurguda kullanılmıyor. Silerseniz geri getirilemez.'}
        {places &&
          `${places} kullanılıyor. Silerseniz kullanıldığı yerlerden de kalkar ve geri getirilemez. Daha önce oluşturulan videolar değişmez.`}
      </p>
      <DialogActions>
        <Button
          tone="danger"
          disabled={uses === null}
          onClick={() => {
            onDelete();
            onClose();
          }}
        >
          {uses === null || places === '' ? 'Sil' : 'Her yerden sil'}
        </Button>
        <Button onClick={onClose}>Vazgeç</Button>
      </DialogActions>
    </Dialog>
  );
}
