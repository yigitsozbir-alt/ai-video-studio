import { Download, LoaderCircle, Play, RotateCw, Trash2, X } from 'lucide-react';
import { useEffect, useState } from 'react';
import { messageOf } from '@/client/api';
import { formatPercent } from '@/client/files';
import { documentDuration } from '@/core/document';
import { isRunning, type ExportJob, type ExportQuality, type ExportResolution } from '@/core/export';
import { formatBytes } from '@/core/size';
import { formatDuration } from '@/core/time';
import { outputSize } from '@/remotion/props';
import { Button, IconButton } from '@/ui/Button';
import { Dialog } from '@/ui/Dialog';
import { Progress } from '@/ui/Progress';
import { Segmented } from '@/ui/Segmented';
import { useDocument, useEditor, useEditorState } from '../context';

const RESOLUTIONS: Array<{ value: ExportResolution; label: string }> = [
  { value: 720, label: '720p' },
  { value: 1080, label: '1080p' },
  { value: 2160, label: '4K' },
];
const QUALITIES: Array<{ value: ExportQuality; label: string }> = [
  { value: 'standard', label: 'Standart' },
  { value: 'high', label: 'Yüksek' },
];

export function ExportDialog({ onClose }: { onClose: () => void }) {
  const editor = useEditor();
  const document = useDocument();
  const jobs = useEditorState((state) => state.exports);
  const [resolution, setResolution] = useState<ExportResolution>(1080);
  const [quality, setQuality] = useState<ExportQuality>('standard');
  const [isStarting, setIsStarting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const { fps, aspect } = document.settings;
  const duration = documentDuration(document);
  const { width, height } = outputSize(aspect, resolution);

  useEffect(() => void editor.refreshExports(), [editor]);

  const start = async (options: { resolution: ExportResolution; quality: ExportQuality }) => {
    setIsStarting(true);
    setError(null);
    try {
      await editor.startExport(options);
    } catch (failure) {
      setError(messageOf(failure));
    } finally {
      setIsStarting(false);
    }
  };
  const remove = async (job: ExportJob) => {
    try {
      await editor.deleteExport(job.id);
    } catch (failure) {
      setError(messageOf(failure));
    }
  };

  return (
    <Dialog title="Dışa aktar" onClose={onClose}>
      <div className="flex flex-col gap-5">
        <Segmented label="Çözünürlük" value={resolution} options={RESOLUTIONS} onChange={setResolution} />
        <Segmented label="Görüntü kalitesi" value={quality} options={QUALITIES} onChange={setQuality} />
        <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-3">
          <p className="text-sm text-soft tabular-nums">
            {duration === 0
              ? 'Dışa aktarmak için timeline’a klip ekleyin'
              : `MP4, ${width} × ${height}, ${fps} kare/sn, ${formatDuration(duration / fps)}`}
          </p>
          <Button
            tone="primary"
            disabled={duration === 0 || isStarting}
            onClick={() => void start({ resolution, quality })}
            className="w-full sm:w-auto"
          >
            {isStarting ? 'Başlatılıyor' : 'Videoyu oluştur'}
          </Button>
        </div>
        {error && (
          <p role="alert" className="text-sm text-bad">
            {error}
          </p>
        )}
      </div>
      {jobs && jobs.length > 0 && (
        <section aria-label="Oluşturulan videolar" className="mt-6">
          <h3 className="mb-1 text-sm font-medium">Oluşturulan videolar</h3>
          <ul className="divide-y divide-line">
            {jobs.map((job) => (
              <JobRow
                key={job.id}
                job={job}
                onRemove={() => void remove(job)}
                onRetry={() => void start({ resolution: job.resolution, quality: job.quality })}
              />
            ))}
          </ul>
        </section>
      )}
    </Dialog>
  );
}

const createdAt = new Intl.DateTimeFormat('tr-TR', { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' });

export function progressText(job: ExportJob): string {
  if (job.status === 'queued') return 'Sırada bekliyor';
  if (job.stage === 'preparing') return 'Hazırlanıyor';
  if (job.stage === 'finishing') return 'Dosya tamamlanıyor';
  return `Oluşturuluyor ${formatPercent(job.progress)}`;
}

function JobRow({ job, onRemove, onRetry }: { job: ExportJob; onRemove: () => void; onRetry: () => void }) {
  const [isPlaying, setIsPlaying] = useState(false);
  const [isAsking, setIsAsking] = useState(false);
  const resolution = RESOLUTIONS.find(({ value }) => value === job.resolution)?.label;
  const isActive = isRunning(job);
  return (
    <li data-export={job.status} className="py-3">
      <div className="flex min-h-9 items-center gap-2">
        <div className="min-w-0 flex-1">
          <p className="truncate text-sm">{job.name}</p>
          <p className="truncate text-xs text-faint tabular-nums">
            {isActive ? (
              <span role="status">{progressText(job)}</span>
            ) : (
              [createdAt.format(new Date(job.createdAt)), resolution, job.size !== null && formatBytes(job.size)]
                .filter(Boolean)
                .join(', ')
            )}
          </p>
        </div>
        {isActive && (
          <>
            <LoaderCircle size={16} strokeWidth={1.75} className="animate-spin text-soft" aria-hidden />
            <IconButton icon={X} label="Dışa aktarmayı iptal et" onClick={onRemove} />
          </>
        )}
        {job.status === 'done' && job.url && (
          <>
            <IconButton icon={Play} label="Videoyu izle" pressed={isPlaying} onClick={() => setIsPlaying(!isPlaying)} />
            <a
              href={`${job.url}?download`}
              download
              className="inline-flex h-10 shrink-0 items-center gap-2 rounded-lg bg-raised px-3.5 text-sm font-medium transition-colors hover:bg-lifted md:h-9"
            >
              <Download size={16} strokeWidth={1.75} aria-hidden />
              İndir
            </a>
          </>
        )}
        {job.status === 'failed' && <IconButton icon={RotateCw} label="Yeniden dene" onClick={onRetry} />}
        {!isActive && (
          <IconButton
            icon={Trash2}
            label="Bu videoyu sil"
            aria-expanded={isAsking}
            // Making it again takes a while, so nobody should lose it by a slip.
            onClick={job.status === 'done' ? () => setIsAsking(!isAsking) : onRemove}
          />
        )}
      </div>
      {isAsking && (
        <div className="mt-2 flex items-center gap-2">
          <p role="status" className="min-w-0 flex-1 text-sm text-soft">
            Bu video silinsin mi?
          </p>
          <Button onClick={() => setIsAsking(false)}>Vazgeç</Button>
          <Button tone="danger" onClick={onRemove}>
            Sil
          </Button>
        </div>
      )}
      {isActive && (
        <div className="mt-2">
          <Progress value={job.progress} label={`${job.name} oluşturuluyor`} />
        </div>
      )}
      {job.status === 'failed' && (
        <p role="alert" className="mt-1 text-sm break-words text-bad">
          {job.error}
        </p>
      )}
      {isPlaying && job.url && (
        <video src={job.url} controls autoPlay playsInline className="mt-2 max-h-80 w-full rounded-lg bg-black" />
      )}
    </li>
  );
}
