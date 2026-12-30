import { Plus } from 'lucide-react';
import { isPending } from '@/core/asset';
import { Button } from '@/ui/Button';
import { useEditorState } from '../context';

/** Covers the timeline until there is something on it. Lets drops through to it. */
export function EmptyTimeline({ isCompact, onPickFiles }: { isCompact: boolean; onPickFiles: () => void }) {
  const isBusy = useEditorState(
    (state) =>
      state.uploads.some((upload) => upload.status !== 'failed') ||
      state.assets.some(isPending),
  );
  return (
    <div className="pointer-events-none absolute inset-0 z-30 grid place-content-center justify-items-center gap-3 px-6 text-center">
      {isBusy ? (
        <p role="status" className="text-sm text-soft">
          Medya hazırlanıyor, bitince buraya eklenecek
        </p>
      ) : (
        <>
          <Button tone="primary" icon={Plus} onClick={onPickFiles} className="pointer-events-auto">
            Video ekle
          </Button>
          <p className="text-sm text-soft">
            {isCompact ? 'Video, fotoğraf veya ses seçin' : 'Dosyaları buraya da sürükleyebilirsiniz'}
          </p>
        </>
      )}
    </div>
  );
}
