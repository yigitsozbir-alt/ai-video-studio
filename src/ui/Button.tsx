import type { LucideIcon } from 'lucide-react';
import type { ComponentProps } from 'react';
import { cx } from './cx';

type Tone = 'primary' | 'secondary' | 'quiet' | 'danger';

const TONES: Record<Tone, string> = {
  primary: 'bg-mark text-mark-ink hover:bg-[#ffcb55]',
  secondary: 'bg-raised text-ink hover:bg-lifted',
  quiet: 'text-soft hover:bg-raised hover:text-ink',
  danger: 'bg-raised text-bad hover:bg-lifted',
};

const BASE =
  'inline-flex shrink-0 items-center justify-center gap-2 rounded-lg font-medium whitespace-nowrap select-none ' +
  'transition-[background-color,color,transform] active:scale-[0.98] disabled:pointer-events-none disabled:opacity-40';

/** The look of a button, for links that lead somewhere or save a file. */
export const buttonClass = (tone: Tone = 'secondary', className?: string): string =>
  cx(BASE, 'h-10 px-4 text-sm md:h-9 md:px-3.5', TONES[tone], className);

interface ButtonProps extends ComponentProps<'button'> {
  tone?: Tone;
  icon?: LucideIcon;
}

export function Button({ tone, icon: Icon, className, children, ...props }: ButtonProps) {
  return (
    <button type="button" className={buttonClass(tone, className)} {...props}>
      {Icon && <Icon size={16} strokeWidth={1.75} aria-hidden />}
      {children}
    </button>
  );
}

interface IconButtonProps extends ComponentProps<'button'> {
  icon: LucideIcon;
  /** Read by screen readers and shown as a tooltip. */
  label: string;
  /** For switches: whether it is on. */
  pressed?: boolean;
  /** Shown in the tooltip after the label. */
  shortcut?: string;
}

export function IconButton({ icon: Icon, label, pressed, shortcut, className, ...props }: IconButtonProps) {
  return (
    <button
      type="button"
      aria-label={label}
      aria-pressed={pressed}
      title={shortcut ? `${label} (${shortcut})` : label}
      className={cx(
        BASE,
        'size-11 md:size-9',
        pressed ? 'bg-raised text-mark hover:bg-lifted' : 'text-soft hover:bg-raised hover:text-ink',
        className,
      )}
      {...props}
    >
      <Icon size={18} strokeWidth={1.75} aria-hidden />
    </button>
  );
}
