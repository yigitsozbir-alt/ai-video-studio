import { CircleAlert } from 'lucide-react';
import { cx } from '@/ui/cx';

/** A problem in our words, with Google's own words below it. */
export function Notice({ message, detail, className }: { message: string; detail?: string | null; className?: string }) {
  return (
    <div role="alert" className={cx('flex gap-2.5 rounded-lg bg-raised px-3.5 py-3 text-sm', className)}>
      <CircleAlert size={16} strokeWidth={1.75} className="mt-0.5 shrink-0 text-bad" aria-hidden />
      <div className="min-w-0">
        <p className="break-words">{message}</p>
        {detail && (
          <p lang="en" className="mt-1 text-xs break-words text-faint">
            {detail}
          </p>
        )}
      </div>
    </div>
  );
}
