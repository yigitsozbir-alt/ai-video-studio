import { ChevronRight } from 'lucide-react';
import type { ReactNode } from 'react';
import { cx } from './cx';

interface DisclosureProps {
  title: string;
  count?: number;
  /** What it holds, in a word or two. Shown while it is folded away. */
  note?: string | null;
  isOpen?: boolean;
  onToggle?: (isOpen: boolean) => void;
  className?: string;
  children: ReactNode;
}

/** A part of the page that can be folded away. */
export function Disclosure({ title, count, note, isOpen, onToggle, className, children }: DisclosureProps) {
  return (
    <details
      open={isOpen}
      onToggle={(event) => {
        // The browser reports every change, also the ones that come from here.
        if (event.currentTarget.open !== isOpen) onToggle?.(event.currentTarget.open);
      }}
      className={cx('group/part border-t border-line', className)}
    >
      <summary className="flex h-12 list-none items-center gap-2 text-sm font-medium transition-colors hover:text-mark [&::-webkit-details-marker]:hidden">
        <ChevronRight
          size={16}
          strokeWidth={1.75}
          className="shrink-0 text-faint transition-transform group-open/part:rotate-90"
          aria-hidden
        />
        <span className="shrink-0">{title}</span>
        {count !== undefined && <span className="font-normal text-faint tabular-nums">{count}</span>}
        {note && (
          <span className="ml-auto min-w-0 truncate pl-2 font-normal text-faint tabular-nums group-open/part:hidden">{note}</span>
        )}
      </summary>
      <div className="pb-5">{children}</div>
    </details>
  );
}
