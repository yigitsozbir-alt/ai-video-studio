'use client';

import { useEffect, useRef } from 'react';
import { cx } from './cx';

interface ColorFieldProps {
  label: string;
  /** #rrggbb */
  value: string;
  /** Colours that are one tap away. */
  swatches: readonly string[];
  /** Called for every step while the picker of the system is open. */
  onChange: (color: string) => void;
  /** Called when a colour is chosen, so it becomes one undo step. */
  onCommit: () => void;
}

export function ColorField({ label, value, swatches, onChange, onCommit }: ColorFieldProps) {
  const input = useRef<HTMLInputElement>(null);
  const commit = useRef(onCommit);
  useEffect(() => {
    commit.current = onCommit;
  });

  // The native change event marks the end of a choice, React's version every step of it.
  useEffect(() => {
    const element = input.current;
    const listener = () => commit.current();
    element?.addEventListener('change', listener);
    return () => element?.removeEventListener('change', listener);
  }, []);

  const isCustom = !swatches.includes(value);
  const look = (isActive: boolean) =>
    cx('size-10 rounded-lg ring-inset md:size-8', isActive ? 'ring-2 ring-mark' : 'ring-1 ring-ink/20');
  return (
    <fieldset>
      <legend className="mb-2 text-sm text-soft">{label}</legend>
      <div className="flex flex-wrap gap-2">
        {swatches.map((color) => (
          <button
            key={color}
            type="button"
            aria-label={`${label}: ${color}`}
            aria-pressed={color === value}
            onClick={() => {
              onChange(color);
              onCommit();
            }}
            className={look(color === value)}
            style={{ backgroundColor: color }}
          />
        ))}
        <label
          className={cx(
            look(isCustom),
            'relative grid cursor-pointer place-items-center has-focus-visible:outline-2 has-focus-visible:outline-mark',
          )}
          style={isCustom ? { backgroundColor: value } : undefined}
          title="Başka renk"
        >
          {!isCustom && (
            <span
              aria-hidden
              className="size-4 rounded-full bg-[conic-gradient(#d9534f,#f2b93b,#63b59d,#4a80c4,#a05cb0,#d9534f)]"
            />
          )}
          <input
            ref={input}
            type="color"
            aria-label={`${label}: başka renk seç`}
            value={value}
            onChange={(event) => onChange(event.target.value)}
            className="absolute inset-0 size-full cursor-pointer opacity-0"
          />
        </label>
      </div>
    </fieldset>
  );
}
