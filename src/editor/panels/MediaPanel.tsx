import {
  CircleAlert,
  CloudDownload,
  Film,
  Image as ImageIcon,
  Layers2,
  Music2,
  Plus,
  RotateCw,
  Trash2,
  Upload as UploadIcon,
  X,
} from 'lucide-react';
import { useState, type ReactNode } from 'react';
import { ACCEPT_ALL, formatPercent, pickFiles } from '@/client/files';
import type { Upload } from '@/client/uploads';
import { isPending, type Asset } from '@/core/asset';
import { formatBytes } from '@/core/size';
import { formatDuration } from '@/core/time';
import { usesAsset } from '@/core/timeline';
import { DriveDialog } from '@/drive/DriveDialog';
import { Button, IconButton } from '@/ui/Button';
import { cx } from '@/ui/cx';
import { Dialog, DialogActions } from '@/ui/Dialog';
import { Progress } from '@/ui/Progress';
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
            <h2 className="min-w-0 flex-1 truncate text-sm font-medium">Medya</h2>
            <IconButton
              icon={CloudDownload}
              label="Google Drive’dan ekle"
              onClick={() => setIsDriveOpen(true)}
              className="size-8!"
            />
            <Button icon={UploadIcon} onClick={upload} className="h-8!">
              Dosya yükle
            </Button>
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
              <UploadTile key={item.id} upload={item} />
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

const KIND_ICONS = { video: Film, audio: Music2, image: ImageIcon };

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
  const Icon = KIND_ICONS[asset.kind];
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
      <Frame>
        {asset.coverUrl ? (
          // eslint-disable-next-line @next/next/no-img-element -- served by our own API in the right size
          <img src={asset.coverUrl} alt="" draggable={false} loading="lazy" className="size-full object-contain" />
        ) : (
          <Icon size={22} strokeWidth={1.5} className={asset.kind === 'audio' ? 'text-sound' : 'text-faint'} aria-hidden />
        )}
        {isReady && asset.media && asset.kind !== 'image' && (
          <span className="absolute right-1 bottom-1 rounded-sm bg-black/70 px-1 text-[11px] leading-4 tabular-nums">
            {formatDuration(asset.media.duration)}
          </span>
        )}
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
        {isPending(asset) && (
          <div className="absolute inset-x-2 bottom-2">
            <Progress
              value={asset.progress}
              label={`${asset.name} ${asset.status === 'importing' ? 'aktarılıyor' : 'hazırlanıyor'}`}
            />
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
      </Frame>
      <p className="mt-1 truncate text-xs text-soft" title={asset.name}>
        {asset.name}
      </p>
      {isPending(asset) && (
        <p className="text-xs text-faint tabular-nums">
          {asset.status === 'importing' ? 'Drive’dan alınıyor' : 'Hazırlanıyor'} {formatPercent(asset.progress)}
        </p>
      )}
      {asset.status === 'failed' && (
        <Failure message={asset.error ?? 'Dosya hazırlanamadı.'} onRetry={() => void editor.retryAsset(asset.id)} />
      )}
    </li>
  );
}

function UploadTile({ upload }: { upload: Upload }) {
  const editor = useEditor();
  const fraction = upload.size > 0 ? upload.sent / upload.size : 0;
  return (
    <li className="min-w-0">
      <Frame>
        <UploadIcon size={20} strokeWidth={1.5} className="text-faint" aria-hidden />
        <div className="absolute inset-x-2 bottom-2">
          <Progress value={fraction} label={`${upload.name} yükleniyor`} />
        </div>
        <TileButton
          label={`${upload.name}: yüklemeyi iptal et`}
          title="İptal et"
          onClick={() => editor.removeUpload(upload.id)}
          className="absolute top-1 right-1 bg-black/70 text-ink"
        >
          <X size={15} strokeWidth={1.75} aria-hidden />
        </TileButton>
      </Frame>
      <p className="mt-1 truncate text-xs text-soft" title={upload.name}>
        {upload.name}
      </p>
      {upload.status === 'failed' ? (
        <Failure message={upload.error ?? 'Yüklenemedi.'} onRetry={() => editor.retryUpload(upload.id)} />
      ) : (
        <p className="truncate text-xs text-faint tabular-nums">
          {upload.status === 'waiting' && 'Sırada'}
          {upload.status === 'retrying' && 'Bağlantı bekleniyor'}
          {upload.status === 'sending' && `${formatPercent(fraction)} / ${formatBytes(upload.size)}`}
        </p>
      )}
    </li>
  );
}

function Frame({ children }: { children: ReactNode }) {
  return (
    <div className="relative grid aspect-video place-items-center overflow-hidden rounded-lg bg-bench ring-1 ring-line ring-inset">
      {children}
    </div>
  );
}

function TileButton({
  label,
  title,
  onClick,
  className,
  children,
}: {
  label: string;
  title: string;
  onClick: () => void;
  className: string;
  children: ReactNode;
}) {
  return (
    <button
      type="button"
      aria-label={label}
      title={title}
      onClick={(event) => {
        event.stopPropagation();
        onClick();
      }}
      className={cx('grid size-8 place-items-center rounded-md active:scale-95 md:size-7', className)}
    >
      {children}
    </button>
  );
}

function Failure({ message, onRetry }: { message: string; onRetry: () => void }) {
  return (
    <div role="alert" className="mt-0.5 text-xs">
      <p className="flex gap-1 text-bad">
        <CircleAlert size={13} strokeWidth={1.75} className="mt-px shrink-0" aria-hidden />
        <span className="min-w-0 break-words">{message}</span>
      </p>
      <button
        type="button"
        onClick={onRetry}
        className="mt-1 flex h-8 items-center gap-1 rounded-md text-soft hover:text-ink md:h-6"
      >
        <RotateCw size={13} strokeWidth={1.75} aria-hidden />
        Yeniden dene
      </button>
    </div>
  );
}
