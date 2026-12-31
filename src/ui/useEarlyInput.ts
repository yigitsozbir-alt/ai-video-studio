import { useEffect, useEffectEvent, useSyncExternalStore, type RefObject } from 'react';

type Field = HTMLInputElement | HTMLTextAreaElement | HTMLSelectElement;

const subscribe = () => () => {};

/**
 * A page from the server can be seen, and written on, before its code has
 * arrived. What was entered until then stands in the field only, where the
 * next drawing would replace it with what the page knows.
 */
export function useEarlyInput(field: RefObject<Field | null>, value: string, onChange: (value: string) => void): void {
  const isFromServer = useSyncExternalStore(subscribe, () => false, () => true);
  const adopt = useEffectEvent(() => {
    const entered = field.current?.value;
    if (entered !== undefined && entered !== value) onChange(entered);
  });
  useEffect(() => {
    if (isFromServer) adopt();
  }, [isFromServer]);
}
