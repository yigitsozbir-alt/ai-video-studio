import { useId, type ReactNode } from 'react';
import { cx } from './cx';

interface SegmentedProps<T extends string | number> {
  label: string;
  /** Leaves the label to screen readers. */
  isLabelHidden?: boolean;
  value: T;
  options: Array<{ value: T; label: ReactNode; name?: string }>;
  onChange: (value: T) => void;
  disabled?: boolean;
}

/** A choice between a few options, all visible. Radio buttons underneath. */
export function Segmented<T extends string | number>({
  label,
  isLabelHidden,
  value,
  options,
  onChange,
  disabled,
}: SegmentedProps<T>) {
  const name = useId();
  return (
    <fieldset disabled={disabled} className="relative min-w-0 disabled:opacity-40">
      <legend className={isLabelHidden ? 'sr-only' : 'mb-2 text-sm text-soft'}>{label}</legend>
      <div className="flex gap-1 rounded-lg bg-raised p-1">
        {options.map((option) => (
          <label
            key={option.value}
            className={cx(
              // The hidden button has to stay here, or the page would scroll to it when it gets the focus.
              'relative flex min-h-9 flex-1 cursor-pointer items-center justify-center rounded-md px-2 text-center text-sm transition-colors md:min-h-7',
              'has-focus-visible:outline-2 has-focus-visible:outline-mark',
              option.value === value ? 'bg-lifted text-ink' : 'text-soft hover:text-ink',
            )}
          >
            <input
              type="radio"
              name={name}
              className="sr-only"
              checked={option.value === value}
              aria-label={option.name}
              onChange={() => onChange(option.value)}
            />
            {option.label}
          </label>
        ))}
      </div>
    </fieldset>
  );
}
