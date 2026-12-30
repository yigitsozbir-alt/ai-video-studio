import { LoaderCircle } from 'lucide-react';

export function LoadingScreen() {
  return (
    <div role="status" className="grid h-dvh place-items-center bg-bench text-faint">
      <LoaderCircle size={24} strokeWidth={1.75} className="animate-spin" aria-hidden />
      <span className="sr-only">Proje açılıyor</span>
    </div>
  );
}
