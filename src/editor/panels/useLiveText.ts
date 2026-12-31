import { useEffect, useRef, useState } from 'react';

interface LiveText {
  /** What stands in the field while somebody writes. Null at all other times. */
  draft: string | null;
  write: (text: string) => void;
  /** Keeps what was written. */
  finish: () => void;
  /** Goes back to what was there before. */
  cancel: () => void;
}

interface LiveTextOptions {
  /** Shows the text on the picture, called for every letter. */
  onShow: (text: string) => void;
  onCommit: () => void;
  onCancel: () => void;
  /** A break in writing this long, in milliseconds, makes what was written one undo step. */
  pause?: number;
}

/** A text that shows on the picture while it is written. It can be empty in between, whatever comes of it. */
export function useLiveText(options: LiveTextOptions): LiveText {
  const [draft, setDraft] = useState<string | null>(null);
  const timer = useRef<ReturnType<typeof setTimeout>>(undefined);
  /** What ends the writing when the field disappears in the middle of it, for example with its clip. */
  const leave = useRef<(() => void) | null>(null);
  useEffect(
    () => () => {
      clearTimeout(timer.current);
      leave.current?.();
    },
    [],
  );

  const stop = (end: () => void) => {
    clearTimeout(timer.current);
    // Giving up also takes the focus away, which would finish the same text once more.
    if (leave.current === null) return;
    leave.current = null;
    setDraft(null);
    end();
  };
  return {
    draft,
    write: (text) => {
      setDraft(text);
      options.onShow(text);
      leave.current = options.onCommit;
      clearTimeout(timer.current);
      if (options.pause !== undefined) timer.current = setTimeout(options.onCommit, options.pause);
    },
    finish: () => stop(options.onCommit),
    cancel: () => stop(options.onCancel),
  };
}
