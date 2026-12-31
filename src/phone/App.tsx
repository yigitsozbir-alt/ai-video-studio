import { useEffect, useState, type ReactNode } from 'react';
import NotFound from '@/app/not-found';
import { api, ApiError, messageOf } from '@/client/api';
import type { ProjectSummary } from '@/core/project';
import { EditorLoader } from '@/editor/EditorLoader';
import { LoadingScreen } from '@/editor/LoadingScreen';
import { FilmPage } from '@/film/FilmPage';
import { HomePage } from '@/home/HomePage';
import { Button } from '@/ui/Button';
import { Notice } from '@/ui/Notice';
import { isInClaude } from './capability.ts';
import { Door } from './Door.tsx';
import { Message } from './Message.tsx';
import { useAddress } from './next/navigation.ts';
import { useVisit } from './site/visit.ts';
import { start, type Start } from './start.ts';

declare const VERSION: string;

const TITLE = 'AI Video Studio';

export function App() {
  const [app, setApp] = useState<Start>({ state: 'starting' });
  useEffect(() => start(false, setApp), []);

  if (app.state === 'starting') return null;
  if (app.state === 'unsupported') {
    return (
      <Message title="Bu tarayıcı videoları işleyemiyor">
        iPhone ve iPad’de iOS 26 ya da daha yenisi gerekir. Bilgisayarda ve Android’de güncel bir Chrome, Edge ya da Safari kullanın.
      </Message>
    );
  }
  if (app.state === 'failed') {
    return (
      <Message title="Uygulama açılamadı" action={<Button onClick={() => window.location.reload()}>Yeniden dene</Button>}>
        Tarayıcı, dosyaların durduğu yeri açamadı. Yeniden deneyin. Olmazsa tarayıcıyı kapatıp açın.
        <span lang="en" className="mt-3 block text-xs break-words text-faint">
          {app.details}
        </span>
      </Message>
    );
  }
  if (app.state === 'elsewhere') {
    return (
      <Message title="Uygulama başka bir sekmede açık" action={<Button onClick={() => start(true, setApp)}>Burada kullan</Button>}>
        Dosyalar karışmasın diye aynı anda tek sekmede çalışır.
      </Message>
    );
  }
  const page = (
    <>
      {!app.isLasting() && (
        <div className="mx-auto max-w-6xl px-4 pt-3 sm:px-8">
          <Notice message="Bu tarayıcı dosyaları saklamıyor. Bitmiş videoyu sayfayı kapatmadan kaydedin." />
        </div>
      )}
      <Page />
    </>
  );
  return isInClaude() ? page : <Door>{page}</Door>;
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

const money = (dollars: number) => dollars.toLocaleString('tr-TR', { style: 'currency', currency: 'USD' });

function Home({ projects }: { projects: ProjectSummary[] }) {
  const site = useVisit(({ visit }) => (visit?.state === 'open' && visit.site.model ? visit.site : null));
  return (
    <>
      <HomePage projects={projects} />
      <footer className="grid gap-1 px-4 pb-[max(1.5rem,env(safe-area-inset-bottom))] text-center text-xs text-faint tabular-nums">
        {site && (
          <p>
            Claude için son 31 günde {money(site.spent)} harcandı{site.limit !== null && `, sınır ${money(site.limit)}`}
          </p>
        )}
        <p>Sürüm {VERSION}</p>
      </footer>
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
