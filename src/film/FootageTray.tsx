import { CloudDownload, Plus, RotateCw, Trash2 } from 'lucide-react';
import { useState } from 'react';
import { useStore } from 'zustand';
import { ACCEPT_ALL, pickFiles } from '@/client/files';
import type { Library } from '@/client/library';
import type { Asset } from '@/core/asset';
import { HOST } from '@/core/host';
import { DeleteDialog } from '@/footage/DeleteDialog';
import { AssetCaption, AssetPicture, TileButton, TurnButton, UploadTile } from '@/footage/tiles';
import { Button } from '@/ui/Button';
import { cx } from '@/ui/cx';
import type { Production } from './production';
import { Splice } from './Splice';

export interface FootageActions {
  onFiles: (files: File[]) => void;
  onOpenDrive: () => void;
}

/** The files that somebody gave to the AI. Sounds that the AI made itself are not among them. */
export function useFootage(library: Library): Asset[] {
  const assets = useStore(library.store, (state) => state.assets);
  return assets.filter(({ made }) => made === null);
}

/** The footage of a project, with everything that can be done with it. */
export function FootageTray({ production, onFiles, onOpenDrive }: FootageActions & { production: Production }) {
  const { library } = production;
  const uploads = useStore(library.store, (state) => state.uploads);
  const footage = useFootage(library);
  const [doomed, setDoomed] = useState<Asset | null>(null);

  const remove = (asset: Asset) => {
    // One that was never ready is in no film.
    if (asset.media) setDoomed(asset);
    else void production.removeAsset(asset.id);
  };

  const count = footage.length + uploads.length;
  const failed = footage.filter(({ status }) => status === 'failed').map(({ id }) => id);
  return (
    <section aria-label="Çekimler" className="flex min-h-0 min-w-0 flex-col">
      <header className="flex min-h-9 flex-wrap items-center justify-between gap-2">
        <h2 className="text-sm font-medium">
          Çekimler <span className="ml-1 text-faint tabular-nums">{count}</span>
        </h2>
        <div className="flex gap-2">
          {HOST.hasDrive && (
            <Button icon={CloudDownload} onClick={onOpenDrive} className="h-9! px-3! md:h-8!">
              Google Drive
            </Button>
          )}
          <Button icon={Plus} onClick={() => void pickFiles(ACCEPT_ALL).then(onFiles)} className="h-9! px-3! md:h-8!">
            Dosya ekle
          </Button>
        </div>
      </header>
      {failed.length > 1 && (
        <div className="mt-3 flex items-center justify-between gap-2 text-sm">
          <p className="min-w-0 text-bad tabular-nums">{failed.length} dosya eklenemedi</p>
          <Button icon={RotateCw} onClick={() => void production.retryAssets(failed)} className="h-9! px-3! md:h-8!">
            Hepsini yeniden dene
          </Button>
        </div>
      )}
      <ul className="scrollbar-quiet mt-3 grid max-h-[46dvh] grid-cols-[repeat(auto-fill,minmax(104px,1fr))] gap-x-2 gap-y-3 overflow-y-auto overscroll-contain lg:max-h-none">
        {footage.map((asset) => (
          <li key={asset.id} data-asset={asset.id} className="group min-w-0">
            <AssetPicture asset={asset}>
              <TileButton
                label={`${asset.name}: sil`}
                title="Sil"
                onClick={() => remove(asset)}
                className="absolute top-1 right-1 bg-black/70 text-ink transition-opacity group-hover:opacity-100 focus-visible:opacity-100 md:pointer-fine:opacity-0"
              >
                <Trash2 size={14} strokeWidth={1.75} aria-hidden />
              </TileButton>
              <TurnButton asset={asset} onTurn={() => void production.turnAsset(asset)} />
            </AssetPicture>
            <AssetCaption asset={asset} onRetry={() => void production.retryAssets([asset.id])} />
          </li>
        ))}
        {uploads.map((upload) => (
          <UploadTile
            key={upload.id}
            upload={upload}
            onRetry={() => library.retryUpload(upload.id)}
            onRemove={() => library.removeUpload(upload.id)}
          />
        ))}
      </ul>
      {doomed && (
        <DeleteDialog
          projectId={production.projectId}
          asset={doomed}
          onDelete={() => void production.removeAsset(doomed.id)}
          onClose={() => setDoomed(null)}
        />
      )}
    </section>
  );
}

/** Where footage goes as long as there is none. */
export function EmptyTray({ onFiles, onOpenDrive, isBusy }: FootageActions & { isBusy?: boolean }) {
  return (
    <section
      aria-label="Çekimler"
      className={cx('grid h-full place-content-center justify-items-center text-center', isBusy && 'pointer-events-none opacity-40')}
    >
      <Splice />
      <p className="mt-6 text-base font-medium">Video ve fotoğraflarınızı ekleyin</p>
      <p className="mt-1 max-w-72 text-sm text-soft">
        <span className="hidden md:pointer-fine:inline">Buraya bırakın ya da seçin. </span>
        Kendi müziğinizi de ekleyebilirsiniz.
      </p>
      <div className="mt-5 flex flex-wrap justify-center gap-2">
        <Button icon={Plus} onClick={() => void pickFiles(ACCEPT_ALL).then(onFiles)} className="h-11! md:h-9!">
          Dosya seç
        </Button>
        {HOST.hasDrive && (
          <Button icon={CloudDownload} onClick={onOpenDrive} className="h-11! md:h-9!">
            Google Drive
          </Button>
        )}
      </div>
    </section>
  );
}
