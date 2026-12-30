'use client';

import { Copy, EllipsisVertical, Film, LoaderCircle, Plus, Trash2, type LucideIcon } from 'lucide-react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useCallback, useEffect, useRef, useState } from 'react';
import { api, messageOf } from '@/client/api';
import type { ProjectSummary } from '@/core/project';
import { formatDuration } from '@/core/time';
import { Button } from '@/ui/Button';
import { Dialog, DialogActions } from '@/ui/Dialog';

const changedAt = new Intl.DateTimeFormat('tr-TR', { day: 'numeric', month: 'long', hour: '2-digit', minute: '2-digit' });

export function ProjectList({ initial }: { initial: ProjectSummary[] }) {
  const router = useRouter();
  const [projects, setProjects] = useState(initial);
  const [error, setError] = useState<string | null>(null);
  const [isCreating, setIsCreating] = useState(false);
  const [doomed, setDoomed] = useState<ProjectSummary | null>(null);

  const refresh = useCallback(async () => {
    try {
      setProjects(await api.listProjects());
      setError(null);
    } catch (failure) {
      setError(messageOf(failure));
    }
  }, []);

  // The browser may show this page from its cache after leaving the editor.
  useEffect(() => {
    void Promise.resolve().then(refresh);
    const onShow = () => document.visibilityState === 'visible' && void refresh();
    document.addEventListener('visibilitychange', onShow);
    return () => document.removeEventListener('visibilitychange', onShow);
  }, [refresh]);

  const create = async () => {
    setIsCreating(true);
    try {
      const project = await api.createProject('Adsız proje');
      router.push(`/projects/${project.id}`);
    } catch (failure) {
      setError(messageOf(failure));
      setIsCreating(false);
    }
  };

  const duplicate = async (project: ProjectSummary) => {
    try {
      const { document } = (await api.openProject(project.id)).project;
      await api.copyProject(project.id, { ...document, name: `${document.name.slice(0, 110)} (kopya)` });
      await refresh();
    } catch (failure) {
      setError(messageOf(failure));
    }
  };

  const remove = async (project: ProjectSummary) => {
    setDoomed(null);
    try {
      await api.deleteProject(project.id);
      setProjects((current) => current.filter(({ id }) => id !== project.id));
    } catch (failure) {
      setError(messageOf(failure));
    }
  };

  return (
    <>
      <div className="flex items-center justify-between gap-4">
        <h1 className="text-xl font-medium">Projeler</h1>
        <Button tone="primary" icon={isCreating ? undefined : Plus} disabled={isCreating} onClick={() => void create()}>
          {isCreating && <LoaderCircle size={16} strokeWidth={1.75} className="animate-spin" aria-hidden />}
          Yeni proje
        </Button>
      </div>
      {error && (
        <p role="alert" className="mt-4 rounded-lg bg-raised px-4 py-3 text-sm text-bad">
          {error}
        </p>
      )}
      {projects.length === 0 ? (
        <div className="mt-6 grid justify-items-center gap-1 rounded-2xl border border-line px-6 py-20 text-center">
          <Film size={28} strokeWidth={1.5} className="mb-3 text-faint" aria-hidden />
          <p className="font-medium">Henüz proje yok</p>
          <p className="max-w-xs text-sm text-soft">Yeni bir proje açıp video yükleyerek başlayın</p>
        </div>
      ) : (
        <ul className="mt-6 grid grid-cols-[repeat(auto-fill,minmax(min(100%,232px),1fr))] gap-4 sm:gap-5">
          {projects.map((project) => (
            <ProjectCard
              key={project.id}
              project={project}
              onDuplicate={() => void duplicate(project)}
              onRemove={() => setDoomed(project)}
            />
          ))}
        </ul>
      )}
      {doomed && (
        <Dialog title="Projeyi sil" onClose={() => setDoomed(null)}>
          <p className="text-sm text-soft">
            <span className="font-medium break-words text-ink">{doomed.name}</span> yüklediğiniz medya ve oluşturulan videolarla
            birlikte silinecek. Bu işlem geri alınamaz.
          </p>
          <DialogActions>
            <Button tone="danger" onClick={() => void remove(doomed)}>
              Projeyi sil
            </Button>
            <Button onClick={() => setDoomed(null)}>Vazgeç</Button>
          </DialogActions>
        </Dialog>
      )}
    </>
  );
}

function ProjectCard({
  project,
  onDuplicate,
  onRemove,
}: {
  project: ProjectSummary;
  onDuplicate: () => void;
  onRemove: () => void;
}) {
  const [hasCover, setHasCover] = useState(true);
  return (
    <li className="group relative min-w-0">
      <Link href={`/projects/${project.id}`} className="block rounded-xl outline-offset-4">
        <span className="relative grid aspect-video place-items-center overflow-hidden rounded-xl bg-panel ring-1 ring-line transition-colors ring-inset group-hover:bg-raised">
          {project.coverUrl && hasCover ? (
            // eslint-disable-next-line @next/next/no-img-element -- served by our own API in the right size
            <img
              src={project.coverUrl}
              alt=""
              loading="lazy"
              onError={() => setHasCover(false)}
              className="absolute inset-0 size-full object-contain"
            />
          ) : (
            <Film size={24} strokeWidth={1.5} className="text-faint" aria-hidden />
          )}
          <span className="absolute right-2 bottom-2 rounded-sm bg-black/70 px-1.5 text-xs leading-5 tabular-nums">
            {formatDuration(project.duration)}
          </span>
        </span>
        <span className="mt-2.5 block truncate pr-10 text-sm font-medium">{project.name}</span>
        <span className="block truncate pr-10 text-xs text-faint">
          <time dateTime={project.updatedAt} suppressHydrationWarning>
            {changedAt.format(new Date(project.updatedAt))}
          </time>
        </span>
      </Link>
      <ProjectMenu name={project.name} onDuplicate={onDuplicate} onRemove={onRemove} />
    </li>
  );
}

function ProjectMenu({ name, onDuplicate, onRemove }: { name: string; onDuplicate: () => void; onRemove: () => void }) {
  const [isOpen, setIsOpen] = useState(false);
  const root = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!isOpen) return;
    const closeOutside = (event: PointerEvent) => {
      if (event.target instanceof Node && !root.current?.contains(event.target)) setIsOpen(false);
    };
    const closeOnEscape = (event: KeyboardEvent) => event.key === 'Escape' && setIsOpen(false);
    window.addEventListener('pointerdown', closeOutside);
    window.addEventListener('keydown', closeOnEscape);
    return () => {
      window.removeEventListener('pointerdown', closeOutside);
      window.removeEventListener('keydown', closeOnEscape);
    };
  }, [isOpen]);

  const choose = (action: () => void) => () => {
    setIsOpen(false);
    action();
  };
  return (
    <div ref={root} className="absolute right-0 bottom-0">
      <button
        type="button"
        aria-label={`${name}: seçenekler`}
        aria-expanded={isOpen}
        onClick={() => setIsOpen(!isOpen)}
        className="grid size-11 place-items-center rounded-lg text-soft transition-colors hover:bg-raised hover:text-ink md:size-9"
      >
        <EllipsisVertical size={18} strokeWidth={1.75} aria-hidden />
      </button>
      {isOpen && (
        <div className="absolute right-0 bottom-full z-10 mb-1 w-44 rounded-xl border border-line bg-raised p-1 shadow-lg shadow-black/40 transition-[opacity,transform] duration-200 starting:translate-y-1 starting:opacity-0">
          <MenuItem icon={Copy} label="Çoğalt" onClick={choose(onDuplicate)} />
          <MenuItem icon={Trash2} label="Sil" onClick={choose(onRemove)} isDanger />
        </div>
      )}
    </div>
  );
}

function MenuItem({ icon: Icon, label, onClick, isDanger }: { icon: LucideIcon; label: string; onClick: () => void; isDanger?: boolean }) {
  return (
    <button
      type="button"
      onClick={onClick}
      className={`flex h-10 w-full items-center gap-2.5 rounded-lg px-3 text-sm transition-colors hover:bg-lifted md:h-8 ${isDanger ? 'text-bad' : ''}`}
    >
      <Icon size={16} strokeWidth={1.75} aria-hidden />
      {label}
    </button>
  );
}
