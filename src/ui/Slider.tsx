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
  /** CSS colours from left to right, for values that are colours themselves. */
  colors?: string;
  /** Called on every movement. */
  onChange: (value: number) => void;
  /** Called when the movement ends, so it becomes one undo step. */
  onCommit: () => void;
}

/** Presses of the arrow keys that follow each other this fast, in milliseconds, are one movement. */
const PAUSE_MS = 700;

export function Slider({ label, value, min, max, step, format, initial, disabled, colors, onChange, onCommit }: SliderProps) {
  const id = useId();
  const input = useRef<HTMLInputElement>(null);
  const commit = useRef(onCommit);
  useEffect(() => {
    commit.current = onCommit;
  });

  // React's onChange fires while dragging. The native event marks the end of it,
  // but with the keyboard it comes after every press.
  useEffect(() => {
    const element = input.current!;
    const listeners = new AbortController();
    const { signal } = listeners;
    let isByKey = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const finish = () => {
      if (timer === undefined) return;
      clearTimeout(timer);
      timer = undefined;
      commit.current();
    };
    element.addEventListener('keydown', () => (isByKey = true), { signal });
    element.addEventListener('pointerdown', () => (isByKey = false), { signal });
    element.addEventListener('blur', finish, { signal });
    element.addEventListener(
      'change',
      () => {
        clearTimeout(timer);
        timer = setTimeout(finish, PAUSE_MS);
        if (!isByKey) finish();
      },
      { signal },
    );
    return () => {
      listeners.abort();
      finish();
    };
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
        style={
          {
            '--fill': fill,
            ...(colors && { background: `linear-gradient(to right, ${colors}) no-repeat center / 100% 4px` }),
          } as CSSProperties
        }
        onChange={(event) => onChange(event.target.valueAsNumber)}
      />
    </div>
  );
}
