'use client';

import { useState } from 'react';

interface EditableNameProps {
  label: string;
  name: string;
  onRename: (name: string) => void;
}

/** A name that turns into a field when it is clicked. Enter keeps the change, Escape drops it. */
export function EditableName({ label, name, onRename }: EditableNameProps) {
  const [draft, setDraft] = useState<string | null>(null);
  return (
    <input
      aria-label={label}
      value={draft ?? name}
      maxLength={120}
      spellCheck={false}
      onFocus={() => setDraft(name)}
      onChange={(event) => setDraft(event.target.value)}
      onBlur={() => {
        const next = draft?.trim();
        if (next && next !== name) onRename(next);
        setDraft(null);
      }}
      onKeyDown={(event) => {
        if (event.key === 'Enter') event.currentTarget.blur();
        if (event.key === 'Escape') {
          setDraft(null);
          // After the next render, when there is nothing left to keep.
          requestAnimationFrame(() => (document.activeElement as HTMLElement | null)?.blur());
        }
      }}
      // At least 16px on phones, or Safari zooms in when the field is focused.
      className="h-9 max-w-72 min-w-0 flex-[0_1_auto] truncate rounded-lg bg-transparent px-2 text-base font-medium hover:bg-raised focus:bg-raised md:text-sm"
      style={{ fieldSizing: 'content' } as React.CSSProperties}
    />
  );
}
