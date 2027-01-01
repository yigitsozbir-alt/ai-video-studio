'use client';

import { X } from 'lucide-react';
import { useEffect, useId, useRef, type ReactNode } from 'react';
import { IconButton } from './Button';
import { cx } from './cx';

interface DialogProps {
  title: string;
  children: ReactNode;
  /** Missing when the user has to choose one of the offered actions. */
  onClose?: () => void;
  /** Stays visible below the scrolling content. */
  footer?: ReactNode;
  /** For lists: wider, and as tall as the screen allows whatever the content. */
  isLarge?: boolean;
}

/**
 * A native modal dialog, which brings focus handling and Escape with it. On
 * phones it sits at the bottom of the screen like a sheet. Render it only while
 * it is open.
 */
export function Dialog({ title, children, onClose, footer, isLarge }: DialogProps) {
  const ref = useRef<HTMLDialogElement>(null);
  const titleId = useId();

  useEffect(() => {
    const dialog = ref.current;
    if (dialog && !dialog.open) {
      dialog.showModal();
      // The browser has chosen the first button, and Safari draws a ring around it although nobody uses a keyboard.
      dialog.focus();
    }
    return () => dialog?.close();
  }, []);

  return (
    <dialog
      ref={ref}
      aria-labelledby={titleId}
      onCancel={(event) => {
        event.preventDefault();
        onClose?.();
      }}
      onPointerDown={(event) => {
        if (event.target === ref.current) onClose?.();
      }}
      className={cx(
        'm-0 mt-auto max-h-[88dvh] w-full max-w-none overflow-hidden rounded-t-2xl border-t border-line bg-panel p-0 text-ink outline-none',
        'transition-[opacity,transform] duration-300 starting:translate-y-3 starting:opacity-0',
        'sm:m-auto sm:rounded-2xl sm:border',
        isLarge ? 'sm:max-w-2xl' : 'sm:max-w-md',
      )}
    >
      <div className={cx('flex max-h-[88dvh] flex-col', isLarge && 'h-[88dvh] sm:h-[min(88dvh,680px)]')}>
        <header className="flex items-center justify-between gap-4 py-3 pr-3 pl-5">
          <h2 id={titleId} className="min-w-0 truncate text-base font-medium">
            {title}
          </h2>
          {onClose && <IconButton icon={X} label="Kapat" onClick={onClose} />}
        </header>
        <div
          className={cx(
            'scrollbar-quiet min-h-0 flex-1 overflow-y-auto overscroll-contain px-5',
            footer ? 'pb-5' : 'pb-[max(20px,env(safe-area-inset-bottom))]',
          )}
        >
          {children}
        </div>
        {footer && (
          <footer className="border-t border-line px-5 pt-3 pb-[max(12px,env(safe-area-inset-bottom))]">{footer}</footer>
        )}
      </div>
    </dialog>
  );
}

/** Row of actions at the end of a dialog, stacked on phones. */
export function DialogActions({ children }: { children: ReactNode }) {
  return <div className="mt-6 flex flex-col gap-2 *:h-11 sm:flex-row-reverse sm:*:h-9">{children}</div>;
}
