import { ChevronsUpDown } from 'lucide-react';
import { useId, useRef } from 'react';
import { cx } from './cx';
import { useEarlyInput } from './useEarlyInput';

interface SelectProps<T extends string> {
  label: string;
  value: T;
  options: Array<{ value: T; label: string }>;
  onChange: (value: T) => void;
  disabled?: boolean;
  className?: string;
}

/** A native select, so phones show their own picker. Its label stays inside, above the value. */
export function Select<T extends string>({ label, value, options, onChange, disabled, className }: SelectProps<T>) {
  const id = useId();
  const field = useRef<HTMLSelectElement>(null);
  useEarlyInput(field, value, (entered) => onChange(entered as T));
  return (
    <div className={cx('relative min-w-0', className)}>
      <label htmlFor={id} className="pointer-events-none absolute top-1.5 left-3 text-xs text-faint">
        {label}
      </label>
      <select
        ref={field}
        id={id}
        value={value}
        disabled={disabled}
        onChange={(event) => onChange(event.target.value as T)}
        // At least 16px on phones, or Safari zooms in when the field is focused.
        className="h-13 w-full cursor-pointer appearance-none truncate rounded-lg bg-raised pt-4 pr-8 pl-3 text-base transition-colors hover:bg-lifted disabled:cursor-default disabled:opacity-40 md:h-12 md:text-sm"
      >
        {options.map((option) => (
          <option key={option.value} value={option.value} className="bg-raised text-ink">
            {option.label}
          </option>
        ))}
      </select>
      <ChevronsUpDown
        size={14}
        strokeWidth={1.75}
        className="pointer-events-none absolute top-1/2 right-3 -translate-y-1/2 text-faint"
        aria-hidden
      />
    </div>
  );
}
