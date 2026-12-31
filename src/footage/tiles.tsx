import { CircleAlert, Film, Image as ImageIcon, Music2, RotateCw, RotateCwSquare, Upload as UploadIcon, X } from 'lucide-react';
import type { CSSProperties, ReactNode } from 'react';
import { formatPercent } from '@/client/files';
import type { Upload } from '@/client/uploads';
import { isPending, type Asset } from '@/core/asset';
import { formatBytes } from '@/core/size';
import { formatDuration } from '@/core/time';
import { cx } from '@/ui/cx';
import { Progress } from '@/ui/Progress';

/** How the files of a project look, wherever they are listed. */

const KIND_ICONS = { video: Film, audio: Music2, image: ImageIcon };

/** The picture of a file with what is known about it. `children` lie on top. */
export function AssetPicture({ asset, children }: { asset: Asset; children?: ReactNode }) {
  const Icon = KIND_ICONS[asset.kind];
  return (
    <TileFrame>
      {asset.coverUrl ? (
        // eslint-disable-next-line @next/next/no-img-element -- served by our own API in the right size
        <img src={asset.coverUrl} alt="" draggable={false} loading="lazy" className="size-full object-contain" style={turnedCover(asset)} />
      ) : (
        <Icon size={22} strokeWidth={1.5} className={asset.kind === 'audio' ? 'text-sound' : 'text-faint'} aria-hidden />
      )}
      {asset.status === 'ready' && asset.media && asset.kind !== 'image' && (
        <span className="absolute right-1 bottom-1 rounded-sm bg-black/70 px-1 text-[11px] leading-4 tabular-nums">
          {formatDuration(asset.media.duration)}
        </span>
      )}
      {isPending(asset) && (
        <div className={cx('absolute right-2 bottom-2', asset.coverUrl ? 'left-11' : 'left-2')}>
          <Progress
            value={asset.progress}
            label={`${asset.name} ${asset.status === 'importing' ? 'aktarılıyor' : 'hazırlanıyor'}`}
          />
        </div>
      )}
      {children}
    </TileFrame>
  );
}

/** Shows the picture turned as somebody just asked for, long before the files are. */
function turnedCover({ missingTurn, media }: Asset): CSSProperties | undefined {
  if (missingTurn === 0 || !media) return undefined;
  // Lying on its side, it fits into the frame in another size.
  const fit = (width: number, height: number) => Math.min(16 / width, 9 / height);
  const scale = missingTurn % 2 === 0 ? 1 : fit(media.height, media.width) / fit(media.width, media.height);
  return { transform: `rotate(${missingTurn * 90}deg) scale(${scale})` };
}

/** For pictures that lie on their side. Pressed several times, it turns further. */
export function TurnButton({ asset, onTurn }: { asset: Asset; onTurn: () => void }) {
  if (!asset.coverUrl) return null;
  return (
    <TileButton
      label={`${asset.name}: döndür`}
      title="Sağa döndür"
      onClick={onTurn}
      className="absolute bottom-1 left-1 bg-black/70 text-ink transition-opacity group-hover:opacity-100 focus-visible:opacity-100 md:pointer-fine:opacity-0"
    >
      <RotateCwSquare size={15} strokeWidth={1.75} aria-hidden />
    </TileButton>
  );
}

/** Name and state of a file, below its picture. */
export function AssetCaption({ asset, onRetry }: { asset: Asset; onRetry: () => void }) {
  return (
    <>
      <TileName name={asset.name} />
      {isPending(asset) && (
        <p className="text-xs text-faint tabular-nums">
          {asset.status === 'importing' ? 'Drive’dan alınıyor' : 'Hazırlanıyor'} {formatPercent(asset.progress)}
        </p>
      )}
      {asset.status === 'failed' && <TileFailure message={asset.error ?? 'Dosya hazırlanamadı.'} onRetry={onRetry} />}
    </>
  );
}

interface UploadTileProps {
  upload: Upload;
  onRetry: () => void;
  onRemove: () => void;
}

export function UploadTile({ upload, onRetry, onRemove }: UploadTileProps) {
  const fraction = upload.size > 0 ? upload.sent / upload.size : 0;
  return (
    <li className="min-w-0">
      <TileFrame>
        <UploadIcon size={20} strokeWidth={1.5} className="text-faint" aria-hidden />
        <div className="absolute inset-x-2 bottom-2">
          <Progress value={fraction} label={`${upload.name} yükleniyor`} />
        </div>
        <TileButton
          label={`${upload.name}: yüklemeyi iptal et`}
          title="İptal et"
          onClick={onRemove}
          className="absolute top-1 right-1 bg-black/70 text-ink"
        >
          <X size={15} strokeWidth={1.75} aria-hidden />
        </TileButton>
      </TileFrame>
      <TileName name={upload.name} />
      {upload.status === 'failed' ? (
        <TileFailure message={upload.error ?? 'Yüklenemedi.'} onRetry={onRetry} />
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

function TileFrame({ children }: { children: ReactNode }) {
  return (
    <div className="relative grid aspect-video place-items-center overflow-hidden rounded-lg bg-bench ring-1 ring-line ring-inset">
      {children}
    </div>
  );
}

function TileName({ name }: { name: string }) {
  return (
    <p className="mt-1 truncate text-xs text-soft" title={name}>
      {name}
    </p>
  );
}

interface TileButtonProps {
  label: string;
  title: string;
  onClick: () => void;
  className: string;
  children: ReactNode;
}

export function TileButton({ label, title, onClick, className, children }: TileButtonProps) {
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

function TileFailure({ message, onRetry }: { message: string; onRetry: () => void }) {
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
