import { CloudDownload, Layers2, Plus, Trash2, Upload as UploadIcon } from 'lucide-react';
import { useState } from 'react';
import { ACCEPT_ALL, pickFiles } from '@/client/files';
import type { Asset } from '@/core/asset';
import { usesAsset } from '@/core/timeline';
import { DriveDialog } from '@/drive/DriveDialog';
import { AssetCaption, AssetPicture, TileButton, TurnButton, UploadTile } from '@/footage/tiles';
import { Button, IconButton } from '@/ui/Button';
import { cx } from '@/ui/cx';
import { Dialog, DialogActions } from '@/ui/Dialog';
import { useEditor, useEditorState } from '../context';
import { ASSET_DRAG_TYPE } from '../timeline/gestures';

interface MediaPanelProps {
  isCompact?: boolean;
  /** Called after something was put on the timeline. */
  onAdded?: () => void;
}

export function MediaPanel({ isCompact = false, onAdded }: MediaPanelProps) {
  const editor = useEditor();
  const assets = useEditorState((state) => state.assets);
  const uploads = useEditorState((state) => state.uploads);
  const [doomed, setDoomed] = useState<Asset | null>(null);
  const [isDriveOpen, setIsDriveOpen] = useState(false);
  const isEmpty = assets.length === 0 && uploads.length === 0;

  const upload = async () => {
    const files = await pickFiles(ACCEPT_ALL);
    if (files.length === 0) return;
    // On phones this panel is opened to add something, so new files go straight in.
    editor.upload(files, isCompact ? { at: editor.playback.frame } : undefined);
    if (isCompact) onAdded?.();
  };

  const add = (asset: Asset, overlay: boolean) => {
    editor.addToTimeline(asset.id, { at: editor.playback.frame }, { overlay });
    onAdded?.();
  };

  const remove = (asset: Asset) => {
    if (usesAsset(editor.document, asset.id)) setDoomed(asset);
    else void editor.deleteAsset(asset.id);
  };

  return (
    <div className="flex h-full min-h-0 flex-col">
      <div className={cx('flex shrink-0 items-center justify-between gap-2', !isCompact && 'p-3')}>
        {isCompact ? (
          <>
            <Button icon={UploadIcon} onClick={upload} className="flex-1">
              Dosya yükle
            </Button>
            <Button icon={CloudDownload} onClick={() => setIsDriveOpen(true)} className="flex-1">
              Google Drive
            </Button>
          </>
        ) : (
          <>
            <Button icon={UploadIcon} onClick={upload} className="flex-1">
              Dosya yükle
            </Button>
            <IconButton
              icon={CloudDownload}
              label="Google Drive’dan ekle"
              onClick={() => setIsDriveOpen(true)}
              className="bg-raised hover:bg-lifted"
            />
          </>
        )}
      </div>
      <div className={cx('scrollbar-quiet min-h-0 flex-1 overflow-y-auto', isCompact ? 'pt-4' : 'px-3 pb-3')}>
        {isEmpty ? (
          <p className="px-4 pt-10 text-center text-sm text-faint">
            Yüklediğiniz video, ses ve fotoğraflar burada durur
          </p>
        ) : (
          <ul className="grid grid-cols-[repeat(auto-fill,minmax(112px,1fr))] gap-x-2 gap-y-3">
            {uploads.toReversed().map((item) => (
              <UploadTile
                key={item.id}
                upload={item}
                onRetry={() => editor.retryUpload(item.id)}
                onRemove={() => editor.removeUpload(item.id)}
              />
            ))}
            {assets.toReversed().map((asset) => (
              <AssetTile key={asset.id} asset={asset} isCompact={isCompact} onAdd={add} onRemove={remove} />
            ))}
          </ul>
        )}
      </div>
      {isDriveOpen && (
        <DriveDialog
          onImport={(items) => editor.importFromDrive(items, isCompact ? { at: editor.playback.frame } : undefined)}
          onClose={() => setIsDriveOpen(false)}
        />
      )}
      {doomed && (
        <Dialog title="Medyayı sil" onClose={() => setDoomed(null)}>
          <p className="text-sm text-soft">
            <span className="font-medium break-words text-ink">{doomed.name}</span> timeline’da kullanılıyor. Silerseniz ilgili
            klipler de kalkar ve bu işlem geri alınamaz.
          </p>
          <DialogActions>
            <Button
              tone="danger"
              onClick={() => {
                void editor.deleteAsset(doomed.id);
                setDoomed(null);
              }}
            >
              Klipleriyle birlikte sil
            </Button>
            <Button onClick={() => setDoomed(null)}>Vazgeç</Button>
          </DialogActions>
        </Dialog>
      )}
    </div>
  );
}

function AssetTile({
  asset,
  isCompact,
  onAdd,
  onRemove,
}: {
  asset: Asset;
  isCompact: boolean;
  onAdd: (asset: Asset, overlay: boolean) => void;
  onRemove: (asset: Asset) => void;
}) {
  const editor = useEditor();
  const canOverlay = useEditorState(
    (state) =>
      asset.kind !== 'audio' &&
      (state.draft ?? state.history.present).tracks.some((track) => track.kind === 'video' && track.clips.length > 0),
  );
  const isReady = asset.status === 'ready';
  return (
    <li
      data-asset={asset.id}
      draggable={isReady}
      onDragStart={(event) => {
        editor.setDraggedAsset(asset.id);
        event.dataTransfer.setData(ASSET_DRAG_TYPE, asset.id);
        event.dataTransfer.effectAllowed = 'copy';
      }}
      onDragEnd={() => editor.setDraggedAsset(null)}
      className={cx('group min-w-0', isReady && 'md:cursor-grab')}
    >
      <AssetPicture asset={asset}>
        {isReady && (
          <div
            // On phones the whole picture works like the plus button.
            onClick={isCompact ? () => onAdd(asset, false) : undefined}
            className="absolute inset-0 transition-opacity focus-within:opacity-100 group-hover:opacity-100 md:pointer-fine:opacity-0"
          >
            <TileButton
              label={`${asset.name}: timeline’a ekle`}
              title="Timeline’a ekle"
              onClick={() => onAdd(asset, false)}
              className="absolute top-1 left-1 bg-mark text-mark-ink"
            >
              <Plus size={16} strokeWidth={2} aria-hidden />
            </TileButton>
            {canOverlay && (
              <TileButton
                label={`${asset.name}: üst kanala ekle`}
                title="Görüntünün üstüne ekle"
                onClick={() => onAdd(asset, true)}
                className="absolute top-1 left-10 bg-black/70 text-ink"
              >
                <Layers2 size={15} strokeWidth={1.75} aria-hidden />
              </TileButton>
            )}
          </div>
        )}
        <TileButton
          label={`${asset.name}: sil`}
          title="Sil"
          onClick={() => onRemove(asset)}
          className="absolute top-1 right-1 bg-black/70 text-ink transition-opacity group-hover:opacity-100 focus-visible:opacity-100 md:pointer-fine:opacity-0"
        >
          <Trash2 size={14} strokeWidth={1.75} aria-hidden />
        </TileButton>
        <TurnButton asset={asset} onTurn={() => void editor.turnAsset(asset)} />
      </AssetPicture>
      <AssetCaption asset={asset} onRetry={() => void editor.retryAsset(asset.id)} />
    </li>
  );
}
