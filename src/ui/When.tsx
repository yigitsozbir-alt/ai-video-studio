'use client';

import { useSyncExternalStore } from 'react';

const never = () => () => {};

interface WhenProps {
  /** ISO 8601 */
  at: string;
  format: Intl.DateTimeFormat;
}

/** A moment in the time zone of the person who reads it, which the server does not know. */
export function When({ at, format }: WhenProps) {
  const text = useSyncExternalStore(
    never,
    () => format.format(new Date(at)),
    () => '',
  );
  return <time dateTime={at}>{text}</time>;
}
