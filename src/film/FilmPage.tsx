'use client';

import { ChevronLeft, RotateCw, SquarePen } from 'lucide-react';
import Link from 'next/link';
import { useEffect, useRef, useState } from 'react';
import { useStore } from 'zustand';
import { ASPECT_RATIOS } from '@/core/document';
import { withoutDriveLinks } from '@/core/drive';
import type { EditJob } from '@/core/edit';
import { DriveDialog } from '@/drive/DriveDialog';
import { Button, buttonClass } from '@/ui/Button';
import { Disclosure } from '@/ui/Disclosure';
import { EditableName } from '@/ui/EditableName';
import { LogoMark } from '@/ui/Logo';
import { Notice } from '@/ui/Notice';
import { Composer, WISH_EXAMPLES, WISH_PLACEHOLDER } from './Composer';
import { EditProgress } from './EditProgress';
import { EmptyTray, FootageTray, useFootage, type FootageActions } from './FootageTray';
import { ModelChoice } from './ModelChoice';
import { isOpen, productionOf, strangerOf, type Production, type ProductionRecord } from './production';
import { Actions, Result, ResultDetails } from './Result';
import { useFileDrop } from './useFileDrop';
import { Versions } from './Versions';
import { VideoBox } from './VideoBox';
import { WishForm } from './WishForm';
import { filmFacts, momentText } from './words';

/** A project from its footage to the finished film. */
export function FilmPage({ record }: { record: ProductionRecord }) {
  const [production] = useState(() =>
    typeof window === 'undefined' ? strangerOf(record) : productionOf(record.projectId, record),
  );
  useEffect(() => production.open(), [production]);
  const [drive, setDrive] = useState<{ links: string; order: Order | null } | null>(null);
  const isGone = useStore(production.store, (state) => state.isGone);
  const onFiles = (files: File[]) => production.library.add(files);
  const isDropping = useFileDrop(onFiles);
  if (isGone) return <Gone />;
  return (
    <div className="min-h-dvh">
      <PageTitle production={production} />
      <Header production={production} />
      <main className="mx-auto max-w-[1240px] px-4 py-6 pb-[max(64px,env(safe-area-inset-bottom))] sm:px-6 sm:py-8">
        <Body
          production={production}
          isDropping={isDropping}
          onFiles={onFiles}
          onOpenDrive={(links = '', order = null) => setDrive({ links, order })}
        />
      </main>
      {drive && (
        <DriveDialog
          links={drive.links}
          submit={drive.order ? (drive.order.isChange ? 'Aktar ve değiştir' : 'Aktar ve videoyu hazırla') : undefined}
          onImport={(items) => production.library.importFromDrive(items)}
          onClose={(isDone) => {
            setDrive(null);
            if (!isDone) return;
            production.write({ request: withoutDriveLinks(production.store.getState().wish.request, drive.links) });
            if (drive.order) void production.start(drive.order.isChange);
          }}
        />
      )}
    </div>
  );
}

function Header({ production }: { production: Production }) {
  const name = useStore(production.store, (state) => state.name);
  return (
    <header className="flex h-14 min-w-0 items-center gap-1 border-b border-line bg-panel px-2 md:gap-2 md:px-4">
      <Link
        href="/"
        aria-label="Videolarınıza dönün"
        title="Videolarınıza dönün"
        className="flex h-11 shrink-0 items-center gap-1 rounded-lg px-1.5 text-soft transition-colors hover:bg-raised hover:text-ink md:h-9"
      >
        <ChevronLeft size={18} strokeWidth={1.75} aria-hidden />
        <LogoMark />
      </Link>
      <EditableName label="Videonun adı" name={name} onRename={(next) => void production.rename(next)} />
    </header>
  );
}

/** What the page shows: an edit, or a timeline that no edit belongs to. */
type View = { edit: EditJob } | 'timeline' | null;

/** What is to be made as soon as the files from Google Drive are there. */
interface Order {
  isChange: boolean;
}

interface BodyProps extends Pick<FootageActions, 'onFiles'> {
  production: Production;
  isDropping: boolean;
  onOpenDrive: (links?: string, order?: Order | null) => void;
}

function Body({ production, isDropping, onFiles, onOpenDrive }: BodyProps) {
  const state = useStore(production.store);
  const { assets, uploads } = useStore(production.library.store);
  const footage = useFootage(production.library);
  const player = useRef<HTMLVideoElement>(null);
  const { edits, kept, current, isBusy, failure } = state;
  // What somebody chose to see counts until there is something new.
  const [choice, setChoice] = useState<{ id: string; newest: string | undefined } | null>(null);
  const chosen = choice?.newest === edits[0]?.id ? edits.find(({ id }) => id === choice?.id) : undefined;
  const [isFootageOpen, setFootageOpen] = useState(false);

  const running = edits.find(isOpen);
  const base = edits.find(({ id }) => id === current.editId);
  const view = viewOf(chosen, running, edits[0], base, current.isEmpty);
  const shown = view !== null && view !== 'timeline' ? view.edit : null;
  const isCurrent = shown !== null && shown.id === base?.id;

  const footageCount = footage.length + uploads.length;
  const tray =
    footageCount === 0 ? (
      <EmptyTray onFiles={onFiles} onOpenDrive={() => onOpenDrive()} />
    ) : (
      <FootageTray production={production} onFiles={onFiles} onOpenDrive={() => onOpenDrive()} />
    );
  const wishProps = {
    ...{ wish: state.wish, isBusy, failure, problem: state.problem },
    onChange: (change: Parameters<Production['write']>[0]) => production.write(change),
    onStopWaiting: state.waiting ? () => production.stopWaiting() : undefined,
  };

  if (view === null) {
    return (
      <>
        <h1 className="sr-only">{state.name}</h1>
        <Composer
          isDropping={isDropping}
          footage={tray}
          wish={
            <WishForm
              {...wishProps}
              hasOptions
              label="Nasıl bir video istiyorsunuz?"
              placeholder={WISH_PLACEHOLDER}
              examples={WISH_EXAMPLES}
              submit="Videoyu hazırla"
              onSubmit={() => void production.start(false)}
              onDriveLinks={(links, isReady) => onOpenDrive(links, isReady ? { isChange: false } : null)}
            >
              {footageCount > 0 && (
                <Link
                  href={`/projects/${production.projectId}/edit`}
                  className="mt-3 self-center text-sm text-faint underline decoration-faint/50 underline-offset-4 transition-colors hover:text-ink"
                >
                  Kendim kurgulayacağım
                </Link>
              )}
            </WishForm>
          }
        />
      </>
    );
  }

  const video = isCurrent && current.video?.status === 'done' ? current.video : (shown?.video ?? null);
  const showsHandwork = isCurrent && current.isByHand && video !== null && video.id === current.video?.id;
  const hasVersions = edits.length > 1 || kept.length > 0 || view === 'timeline';
  return (
    <div className="grid gap-x-10 gap-y-8 lg:grid-cols-[minmax(0,1fr)_340px] lg:items-start">
      <div className="min-w-0">
        {shown && isOpen(shown) && (
          <EditProgress {...{ edit: shown, assets, failure }} onStop={() => void production.remove(shown)} />
        )}
        {shown?.status === 'failed' && <Failure edit={shown} production={production} isBusy={isBusy} />}
        {shown?.status === 'done' && shown.result && (
          <VideoBox
            {...{ player, video, assets, isBusy }}
            current={isCurrent ? current : null}
            shots={isCurrent && current.isByHand ? current.shots : shown.result.shots}
            ratio={ASPECT_RATIOS[shown.result.aspect].width / ASPECT_RATIOS[shown.result.aspect].height}
            onRender={() => void production.render()}
          >
            <Result edit={shown} video={video} current={isCurrent ? current : null} projectId={production.projectId} />
          </VideoBox>
        )}
        {view === 'timeline' && (
          <VideoBox
            {...{ player, current, assets, isBusy, shots: current.shots, ratio: 16 / 9 }}
            video={current.video?.status === 'done' ? current.video : null}
            onRender={() => void production.render()}
          >
            <h1 className="text-2xl font-medium break-words">{state.name}</h1>
            <p className="mt-1 text-sm text-faint tabular-nums">
              Elle hazırlandı, {filmFacts(current.seconds, [], current.video?.status === 'done' ? current.video : null)}
            </p>
            <Actions
              projectId={production.projectId}
              video={current.video?.status === 'done' ? current.video : null}
              canOpen
            />
          </VideoBox>
        )}
      </div>
      <aside className="min-w-0 space-y-8 lg:col-start-2 lg:row-span-2 lg:row-start-1">
        {shown && isOpen(shown) && <Wish edit={shown} />}
        {shown?.status === 'done' && !isCurrent && !running && (
          <section className="rounded-2xl bg-panel p-4 ring-1 ring-line ring-inset">
            <p className="text-sm text-soft">Bu sürüm timeline’da değil. Değiştirmek için önce ona dönün.</p>
            {failure && <Notice message={failure.message} detail={failure.detail} className="mt-3" />}
            <Button
              disabled={isBusy}
              className="mt-3 w-full"
              onClick={() => void production.restore({ edit: shown.id })}
            >
              Bu sürüme dön
            </Button>
          </section>
        )}
        {(isCurrent || view === 'timeline') && shown?.status !== 'failed' && !running && (
          <ChangeForm {...{ production, wishProps, onOpenDrive }} />
        )}
        {hasVersions && (
          <Versions
            {...{ edits, kept, assets, isBusy }}
            shownId={shown?.id ?? null}
            currentId={current.isEmpty ? null : (base?.id ?? null)}
            onShow={(id) => setChoice({ id, newest: edits[0]?.id })}
            onRemove={(edit) => void production.remove(edit)}
            onRestoreKept={(id) => {
              setChoice(null);
              void production.restore({ kept: id });
            }}
          />
        )}
        {!running && (
          <div className="border-b border-line">
            <Disclosure
              title="Çekimler"
              count={footageCount}
              // Files on their way show it as well, but do not fold away what somebody opened.
              isOpen={isFootageOpen || uploads.length > 0}
              onToggle={setFootageOpen}
            >
              {tray}
            </Disclosure>
          </div>
        )}
      </aside>
      {shown?.status === 'done' && (
        <div className="min-w-0">
          <ResultDetails edit={shown} assets={assets} player={player} hasShots={!showsHandwork} />
        </div>
      )}
    </div>
  );
}

function viewOf(
  chosen: EditJob | undefined,
  running: EditJob | undefined,
  newest: EditJob | undefined,
  base: EditJob | undefined,
  isEmpty: boolean,
): View {
  if (chosen) return { edit: chosen };
  if (running) return { edit: running };
  if (newest?.status === 'failed') return { edit: newest };
  if (base) return { edit: base };
  if (!isEmpty) return 'timeline';
  return newest ? { edit: newest } : null;
}

interface ChangeFormProps extends Pick<BodyProps, 'onOpenDrive'> {
  production: Production;
  wishProps: Omit<React.ComponentProps<typeof WishForm>, 'onSubmit' | 'label' | 'placeholder' | 'submit'>;
}

/** Asks for a change of the film, or for a new one from the same footage. */
function ChangeForm({ production, wishProps, onOpenDrive }: ChangeFormProps) {
  const [isAnew, setIsAnew] = useState(false);
  return (
    <section className="rounded-2xl bg-panel p-4 ring-1 ring-line ring-inset">
      <WishForm
        {...wishProps}
        hasOptions={isAnew}
        label={isAnew ? 'Nasıl bir video istiyorsunuz?' : 'Neyi değiştirelim?'}
        placeholder={isAnew ? WISH_PLACEHOLDER : 'Müzik daha sakin olsun, açılıştaki yazıyı kaldır'}
        submit={isAnew ? 'Yeni kurguyu hazırla' : 'Değiştir'}
        onSubmit={() => void production.start(!isAnew)}
        onDriveLinks={(links, isReady) => onOpenDrive(links, isReady ? { isChange: !isAnew } : null)}
      >
        <button
          type="button"
          onClick={() => setIsAnew(!isAnew)}
          className="mt-1 -mb-2 h-11 text-sm text-faint transition-colors hover:text-ink md:h-9"
        >
          {isAnew ? 'Bu kurguyu değiştir' : 'Baştan yeni bir kurgu iste'}
        </button>
      </WishForm>
    </section>
  );
}

/** What was asked for, while it is being made. */
function Wish({ edit: { brief, isChange } }: { edit: EditJob }) {
  return (
    <section aria-labelledby="wish">
      <h2 id="wish" className="text-sm font-medium">
        {isChange ? 'İstediğiniz değişiklik' : 'İsteğiniz'}
      </h2>
      <p className="mt-2 max-h-60 overflow-y-auto text-sm leading-6 break-words whitespace-pre-line text-soft">{brief.request}</p>
    </section>
  );
}

function Failure({ edit, production, isBusy }: { edit: EditJob; production: Production; isBusy: boolean }) {
  const failure = useStore(production.store, (state) => state.failure);
  const { error } = edit;
  return (
    <section className="rounded-2xl bg-panel p-4 ring-1 ring-line ring-inset sm:p-6">
      <h1 className="text-xl font-medium">Video tamamlanamadı</h1>
      {error && <Notice message={error.message} detail={error.detail} className="mt-4" />}
      <p className="mt-4 text-sm leading-6 break-words whitespace-pre-line text-soft">{edit.brief.request}</p>
      {failure && <Notice message={failure.message} detail={failure.detail} className="mt-4" />}
      <ModelChoice className="mt-5 sm:max-w-60" />
      <div className="mt-5 flex flex-wrap gap-2">
        <Button tone="primary" icon={RotateCw} disabled={isBusy} onClick={() => void production.retry(edit.id)}>
          Yeniden dene
        </Button>
        <Button icon={SquarePen} disabled={isBusy} onClick={() => void production.remove(edit)}>
          İsteği değiştir
        </Button>
      </div>
      <p className="mt-3 text-sm text-faint">Yeniden denerseniz tamamlanan adımlar tekrarlanmaz</p>
    </section>
  );
}

/** Tells in the tab of the browser how far it is, for somebody who does something else meanwhile. */
function PageTitle({ production }: { production: Production }) {
  const title = useStore(production.store, ({ name, edits }) => {
    const running = edits.find(isOpen);
    return running ? `${momentText(running)} · ${name}` : `${name} · AI Video Studio`;
  });
  useEffect(() => {
    document.title = title;
  }, [title]);
  return null;
}

function Gone() {
  return (
    <main className="grid h-dvh place-content-center justify-items-center gap-2 px-6 text-center">
      <h1 className="text-lg font-medium">Bu video bulunamadı</h1>
      <p className="max-w-sm text-sm text-soft">Silinmiş ya da adresi yanlış yazılmış olabilir</p>
      <Link href="/" className={buttonClass('secondary', 'mt-4')}>
        Videolarınıza dönün
      </Link>
    </main>
  );
}
