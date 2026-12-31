import { cx } from './cx';

interface SwitchProps {
  label: string;
  isOn: boolean;
  onChange: (isOn: boolean) => void;
  disabled?: boolean;
}

/** On or off, in effect right away. A checkbox underneath. */
export function Switch({ label, isOn, onChange, disabled }: SwitchProps) {
  return (
    <label
      className={cx(
        'relative flex h-11 items-center justify-between gap-3 rounded-md text-sm text-soft md:h-9',
        'has-focus-visible:outline-2 has-focus-visible:outline-mark',
        disabled ? 'opacity-40' : 'cursor-pointer hover:text-ink',
      )}
    >
      {label}
      <input
        type="checkbox"
        role="switch"
        checked={isOn}
        disabled={disabled}
        onChange={(event) => onChange(event.target.checked)}
        className="peer sr-only"
      />
      <span
        aria-hidden
        className={cx(
          'h-5 w-9 shrink-0 rounded-full bg-lifted p-0.5 transition-colors peer-checked:bg-mark',
          'before:block before:size-4 before:rounded-full before:bg-soft before:transition-[transform,background-color]',
          'peer-checked:before:translate-x-4 peer-checked:before:bg-mark-ink',
        )}
      />
    </label>
  );
}
