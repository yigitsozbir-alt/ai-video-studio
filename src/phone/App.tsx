import { useEffect, useState, type ReactNode } from 'react';
import NotFound from '@/app/not-found';
import { api, ApiError, messageOf } from '@/client/api';
import type { ProjectSummary } from '@/core/project';
import { EditorLoader } from '@/editor/EditorLoader';
import { LoadingScreen } from '@/editor/LoadingScreen';
import { FilmPage } from '@/film/FilmPage';
import { HomePage } from '@/home/HomePage';
import { Button } from '@/ui/Button';
import { LogoMark } from '@/ui/Logo';
import { Notice } from '@/ui/Notice';
import { useAddress } from './next/navigation.ts';
import { start, type Start } from './start.ts';

declare const VERSION: string;

const TITLE = 'AI Video Studio';

export function App() {
  const [app, setApp] = useState<Start>({ state: 'starting' });
  useEffect(() => {
    void start(false).then(setApp);
  }, []);

  if (app.state === 'starting') return null;
  if (app.state === 'unsupported') {
    return (
      <Message title="Bu tarayıcı videoları işleyemiyor">
        iPhone ve iPad’de iOS 26 ya da daha yenisi gerekir. Bilgisayarda ve Android’de güncel bir Chrome, Edge ya da Safari kullanın.
      </Message>
    );
  }
  if (app.state === 'elsewhere') {
    return (
      <Message title="Uygulama başka bir sekmede açık" action={<Button onClick={() => void start(true).then(setApp)}>Burada kullan</Button>}>
        Dosyalar karışmasın diye aynı anda tek sekmede çalışır.
      </Message>
    );
  }
  return (
    <>
      {!app.isLasting() && (
        <div className="mx-auto max-w-6xl px-4 pt-3 sm:px-8">
          <Notice message="Bu tarayıcı dosyaları saklamıyor. Bitmiş videoyu sayfayı kapatmadan kaydedin." />
        </div>
      )}
      <Page />
    </>
  );
}

function Page() {
  const address = useAddress();
  const [, kind, id = '', part] = address.split('/');
  if (address === '/') return <Loaded key="home" load={api.listProjects} show={(projects) => <Home projects={projects} />} />;
  if (kind === 'projects' && part === undefined) {
    return (
      <Loaded
        key={address}
        load={async () => {
          const [list, assets] = await Promise.all([api.listEdits(id), api.listMedia(id)]);
          return { projectId: id, list, assets };
        }}
        titleOf={({ list }) => list.name}
        show={(record) => <FilmPage record={record} />}
      />
    );
  }
  if (kind === 'projects' && part === 'edit') return <Loaded key={address} load={async () => id} titleOf={() => 'Timeline'} show={(projectId) => <EditorLoader projectId={projectId} />} />;
  return <NotFound />;
}

function Home({ projects }: { projects: ProjectSummary[] }) {
  return (
    <>
      <HomePage projects={projects} />
      <p className="pb-[max(1.5rem,env(safe-area-inset-bottom))] text-center text-xs text-faint">Sürüm {VERSION}</p>
    </>
  );
}

interface LoadedProps<Data> {
  load: () => Promise<Data>;
  show: (data: Data) => ReactNode;
  titleOf?: (data: Data) => string;
}

/** A page that needs something before it can be drawn. */
function Loaded<Data>({ load, show, titleOf }: LoadedProps<Data>) {
  const [result, setResult] = useState<{ data: Data } | { error: unknown } | null>(null);
  useEffect(() => {
    let isOpen = true;
    load().then(
      (data) => isOpen && setResult({ data }),
      (error: unknown) => isOpen && setResult({ error }),
    );
    return () => {
      isOpen = false;
    };
    // The page with another address is another one.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  useEffect(() => {
    document.title = result && 'data' in result && titleOf ? `${titleOf(result.data)} · ${TITLE}` : TITLE;
  }, [result, titleOf]);

  if (!result) return <LoadingScreen />;
  if ('data' in result) return show(result.data);
  if (result.error instanceof ApiError && result.error.status === 404) return <NotFound />;
  return (
    <Message title="Sayfa açılamadı" action={<Button onClick={() => window.location.reload()}>Yenile</Button>}>
      {messageOf(result.error)}
    </Message>
  );
}

function Message({ title, action, children }: { title: string; action?: ReactNode; children: ReactNode }) {
  return (
    <main className="grid min-h-dvh place-content-center justify-items-center gap-2 px-6 text-center">
      <LogoMark />
      <h1 className="mt-3 text-lg font-medium text-balance">{title}</h1>
      <p className="max-w-sm text-sm leading-6 text-pretty text-soft">{children}</p>
      {action && <div className="mt-4">{action}</div>}
    </main>
  );
}
