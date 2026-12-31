import Link from 'next/link';
import { useEffect, useState, type ReactNode } from 'react';
import { api, ApiError, offlineError } from '@/client/api';
import { libraryOf } from '@/client/library';
import { readUnsaved } from '@/client/unsaved';
import { Button, buttonClass } from '@/ui/Button';
import { EditorContext, useDocument } from './context';
import { Editor } from './editor';
import { LoadingScreen } from './LoadingScreen';
import { Studio } from './Studio';

export default function EditorPage({ projectId }: { projectId: string }) {
  const [editor, setEditor] = useState<Editor | null>(null);
  const [error, setError] = useState<ApiError | null>(null);
  /** The AI would replace whatever somebody does here in the meantime. */
  const [isTaken, setIsTaken] = useState(false);
  const [attempt, setAttempt] = useState(0);

  useEffect(() => {
    let isCurrent = true;
    let stop: (() => void) | undefined;
    api.openProject(projectId).then(
      ({ project, assets, isEditing }) => {
        if (!isCurrent) return;
        if (isEditing) return setIsTaken(true);
        const created = new Editor(project, libraryOf(projectId, assets), readUnsaved(project));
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

  if (isTaken) {
    return (
      <Message title="Kurgu hazırlanıyor" text="Yapay zekâ şu anda bu videoda çalışıyor. Bitince timeline’ı açabilirsiniz.">
        <Link href={`/projects/${projectId}`} className={buttonClass('primary')}>
          İlerlemeyi gör
        </Link>
      </Message>
    );
  }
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
    <Message
      title={isMissing ? 'Bu video bulunamadı' : 'Timeline açılamadı'}
      text={isMissing ? 'Silinmiş ya da adresi yanlış yazılmış olabilir' : error.message}
    >
      {!isMissing && (
        <Button tone="primary" onClick={onRetry}>
          Yeniden dene
        </Button>
      )}
      <Link href="/" className={buttonClass()}>
        Videolarınıza dönün
      </Link>
    </Message>
  );
}

function Message({ title, text, children }: { title: string; text: string; children: ReactNode }) {
  return (
    <main className="grid h-dvh place-content-center justify-items-center gap-2 bg-bench px-6 text-center">
      <h1 className="text-lg font-medium">{title}</h1>
      <p className="max-w-sm text-sm text-soft">{text}</p>
      <div className="mt-4 flex gap-2">{children}</div>
    </main>
  );
}
