'use client';

import { RotateCcw } from 'lucide-react';
import { useEffect, useId, useRef, type CSSProperties } from 'react';

interface SliderProps {
  label: string;
  value: number;
  min: number;
  max: number;
  step: number;
  format: (value: number) => string;
  /** Value of the reset button, shown once the value differs from it. */
  initial?: number;
  disabled?: boolean;
  /** Called on every movement. */
  onChange: (value: number) => void;
  /** Called when the movement ends, so it becomes one undo step. */
  onCommit: () => void;
}

export function Slider({ label, value, min, max, step, format, initial, disabled, onChange, onCommit }: SliderProps) {
  const id = useId();
  const input = useRef<HTMLInputElement>(null);
  const commit = useRef(onCommit);
  useEffect(() => {
    commit.current = onCommit;
  });

  // React's onChange fires while dragging. The native event marks the end of it.
  useEffect(() => {
    const element = input.current;
    const listener = () => commit.current();
    element?.addEventListener('change', listener);
    return () => element?.removeEventListener('change', listener);
  }, []);

  const fill = `${((value - min) / (max - min)) * 100}%`;
  return (
    <div>
      <div className="flex h-7 items-center justify-between gap-3 text-sm">
        <label htmlFor={id} className="text-soft">
          {label}
        </label>
        <div className="flex items-center gap-1">
          {initial !== undefined && value !== initial && !disabled && (
            <button
              type="button"
              aria-label={`${label}: sıfırla`}
              title="Sıfırla"
              className="grid size-7 place-items-center rounded-md text-faint hover:bg-raised hover:text-ink"
              onClick={() => {
                onChange(initial);
                onCommit();
              }}
            >
              <RotateCcw size={14} strokeWidth={1.75} aria-hidden />
            </button>
          )}
          <output htmlFor={id} className="min-w-12 text-right tabular-nums">
            {format(value)}
          </output>
        </div>
      </div>
      <input
        ref={input}
        id={id}
        type="range"
        min={min}
        max={max}
        step={step}
        value={value}
        disabled={disabled}
        aria-valuetext={format(value)}
        className="slider"
        style={{ '--fill': fill } as CSSProperties}
        onChange={(event) => onChange(event.target.valueAsNumber)}
      />
    </div>
  );
}
