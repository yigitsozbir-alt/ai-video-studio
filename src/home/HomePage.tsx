import { HOST } from '@/core/host';
import type { ProjectSummary } from '@/core/project';
import { Logo } from '@/ui/Logo';
import { ProjectList } from './ProjectList';
import { Start } from './Start';

export function HomePage({ projects }: { projects: ProjectSummary[] }) {
  return (
    <div className="mx-auto min-h-dvh max-w-6xl px-4 pb-16 sm:px-8">
      <header className="flex h-16 items-center">
        <Logo />
      </header>
      <main>
        <h1 className="max-w-2xl pt-4 text-2xl font-medium text-balance sm:pt-10 sm:text-[34px] sm:leading-[1.2] sm:tracking-[-0.01em]">
          Çekimlerinizi ekleyin, nasıl bir video istediğinizi yazın
        </h1>
        <p className="mt-3 max-w-xl text-[15px] leading-6 text-soft sm:text-base">
          Yapay zekâ çekimleri izler, en iyi anları seçip kurgular, {HOST.hearsWords ? 'müziği ve altyazıyı ekler' : 'müziğini yazar'}. Size
          bitmiş bir MP4 kalır.
        </p>
        <div className="mt-6 sm:mt-10">
          <Start />
        </div>
        <ProjectList initial={projects} />
      </main>
    </div>
  );
}
