import Link from 'next/link';
import { useEffect, useState } from 'react';
import { api, ApiError, offlineError } from '@/client/api';
import { Button } from '@/ui/Button';
import { EditorContext, useDocument } from './context';
import { Editor } from './editor';
import { LoadingScreen } from './LoadingScreen';
import { Studio } from './Studio';

export default function EditorPage({ projectId }: { projectId: string }) {
  const [editor, setEditor] = useState<Editor | null>(null);
  const [error, setError] = useState<ApiError | null>(null);
  const [attempt, setAttempt] = useState(0);

  useEffect(() => {
    let isCurrent = true;
    let stop: (() => void) | undefined;
    api.openProject(projectId).then(
      ({ project, assets }) => {
        if (!isCurrent) return;
        const created = new Editor(project, assets);
        stop = created.start();
        setEditor(created);
      },
      (failure) => {
        if (isCurrent) setError(failure instanceof ApiError ? failure : offlineError());
      },
    );
    return () => {
      isCurrent = false;
      stop?.();
      setEditor(null);
    };
  }, [projectId, attempt]);

  if (error) {
    return (
      <LoadFailure
        error={error}
        onRetry={() => {
          setError(null);
          setAttempt((count) => count + 1);
        }}
      />
    );
  }
  if (!editor) return <LoadingScreen />;
  return (
    <EditorContext value={editor}>
      <PageTitle />
      <Studio />
    </EditorContext>
  );
}

function PageTitle() {
  const { name } = useDocument();
  useEffect(() => {
    document.title = `${name} · AI Video Studio`;
  }, [name]);
  return null;
}

function LoadFailure({ error, onRetry }: { error: ApiError; onRetry: () => void }) {
  const isMissing = error.status === 404;
  return (
    <main className="grid h-dvh place-content-center justify-items-center gap-2 bg-bench px-6 text-center">
      <h1 className="text-lg font-medium">{isMissing ? 'Proje bulunamadı' : 'Proje açılamadı'}</h1>
      <p className="max-w-sm text-sm text-soft">{isMissing ? 'Silinmiş ya da adresi yanlış yazılmış olabilir.' : error.message}</p>
      <div className="mt-4 flex gap-2">
        {!isMissing && (
          <Button tone="primary" onClick={onRetry}>
            Yeniden dene
          </Button>
        )}
        <Link
          href="/"
          className="inline-flex h-10 items-center rounded-lg bg-raised px-4 text-sm font-medium hover:bg-lifted md:h-9"
        >
          Projelere dön
        </Link>
      </div>
    </main>
  );
}
