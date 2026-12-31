import type { ReactNode } from 'react';
import { LogoMark } from '@/ui/Logo';

/** A page that only says one thing. */
export function Message({ title, action, children }: { title: string; action?: ReactNode; children: ReactNode }) {
  return (
    <main className="grid min-h-dvh place-content-center justify-items-center gap-2 px-6 text-center">
      <LogoMark />
      <h1 className="mt-3 text-lg font-medium text-balance">{title}</h1>
      <p className="max-w-sm text-sm leading-6 text-pretty text-soft">{children}</p>
      {action && <div className="mt-4">{action}</div>}
    </main>
  );
}
