'use client';

import { Copy, EllipsisVertical, Film, LoaderCircle, Trash2, type LucideIcon } from 'lucide-react';
import Link from 'next/link';
import { useCallback, useEffect, useRef, useState } from 'react';
import { api, messageOf } from '@/client/api';
import { forgetUnsaved } from '@/client/unsaved';
import type { ProjectSummary } from '@/core/project';
import { formatDuration } from '@/core/time';
import { Button } from '@/ui/Button';
import { Dialog, DialogActions } from '@/ui/Dialog';
import { When } from '@/ui/When';

/** Milliseconds between two looks while the AI is working on something. */
const POLL = 5000;

const changedAt = new Intl.DateTimeFormat('tr-TR', { day: 'numeric', month: 'long', hour: '2-digit', minute: '2-digit' });

/** Everything that was made or begun here. Missing as long as there is nothing. */
export function ProjectList({ initial }: { initial: ProjectSummary[] }) {
  const [projects, setProjects] = useState(initial);
  const [error, setError] = useState<string | null>(null);
  const [doomed, setDoomed] = useState<ProjectSummary | null>(null);

  const refresh = useCallback(async () => {
    try {
      setProjects(await api.listProjects());
      setError(null);
    } catch (failure) {
      setError(messageOf(failure));
    }
  }, []);

  // The browser may show this page from its cache when somebody comes back to it.
  useEffect(() => {
    void Promise.resolve().then(refresh);
    const onShow = () => document.visibilityState === 'visible' && void refresh();
    document.addEventListener('visibilitychange', onShow);
    return () => document.removeEventListener('visibilitychange', onShow);
  }, [refresh]);

  const isEditing = projects.some((project) => project.isEditing);
  useEffect(() => {
    if (!isEditing) return;
    const timer = setInterval(() => document.visibilityState === 'visible' && void refresh(), POLL);
    return () => clearInterval(timer);
  }, [isEditing, refresh]);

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
      forgetUnsaved(project.id);
      setProjects((current) => current.filter(({ id }) => id !== project.id));
    } catch (failure) {
      setError(messageOf(failure));
    }
  };

  if (projects.length === 0 && !error) return null;
  return (
    <section aria-labelledby="projects" className="mt-12 sm:mt-16">
      <h2 id="projects" className="text-lg font-medium">
        Videolarınız
      </h2>
      {error && (
        <p role="alert" className="mt-4 rounded-lg bg-raised px-4 py-3 text-sm text-bad">
          {error}
        </p>
      )}
      <ul className="mt-5 grid grid-cols-2 gap-x-3 gap-y-5 sm:grid-cols-[repeat(auto-fill,minmax(232px,1fr))] sm:gap-5">
        {projects.map((project) => (
          <ProjectCard
            key={project.id}
            project={project}
            onDuplicate={() => void duplicate(project)}
            onRemove={() => setDoomed(project)}
          />
        ))}
      </ul>
      {doomed && (
        <Dialog title="Videoyu sil" onClose={() => setDoomed(null)}>
          <p className="text-sm text-soft">
            <span className="font-medium break-words text-ink">{doomed.name}</span> yüklediğiniz çekimler ve oluşturulan tüm
            sürümlerle birlikte silinir. Bu işlem geri alınamaz.
          </p>
          <DialogActions>
            <Button tone="danger" onClick={() => void remove(doomed)}>
              Videoyu sil
            </Button>
            <Button onClick={() => setDoomed(null)}>Vazgeç</Button>
          </DialogActions>
        </Dialog>
      )}
    </section>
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
          {project.duration > 0 && !project.isEditing && (
            <span className="absolute right-2 bottom-2 rounded-sm bg-black/70 px-1.5 text-xs leading-5 tabular-nums">
              {formatDuration(project.duration)}
            </span>
          )}
        </span>
        <span className="mt-2.5 block truncate pr-10 text-sm font-medium">{project.name}</span>
        <span className="flex h-4 min-w-0 items-center gap-1.5 pr-10 text-xs text-faint">
          {project.isEditing ? (
            <>
              <LoaderCircle size={12} strokeWidth={2} className="shrink-0 animate-spin text-mark" aria-hidden />
              <span className="truncate">Kurgu hazırlanıyor</span>
            </>
          ) : (
            <span className="truncate">
              <When at={project.updatedAt} format={changedAt} />
            </span>
          )}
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
