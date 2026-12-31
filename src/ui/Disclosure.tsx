import { ChevronRight } from 'lucide-react';
import type { ReactNode } from 'react';

/** A part of the page that can be folded away. */
export function Disclosure({ title, count, isOpen, children }: { title: string; count?: number; isOpen?: boolean; children: ReactNode }) {
  return (
    <details open={isOpen} className="group border-t border-line">
      <summary className="flex h-12 list-none items-center gap-2 text-sm font-medium transition-colors hover:text-mark [&::-webkit-details-marker]:hidden">
        <ChevronRight
          size={16}
          strokeWidth={1.75}
          className="shrink-0 text-faint transition-transform group-open:rotate-90"
          aria-hidden
        />
        {title}
        {count !== undefined && <span className="font-normal text-faint tabular-nums">{count}</span>}
      </summary>
      <div className="pb-5">{children}</div>
    </details>
  );
}
