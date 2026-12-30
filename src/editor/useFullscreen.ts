import { useCallback, useEffect, useState } from 'react';

/**
 * Lets the preview fill the window, and the whole screen where the browser
 * allows it. Phones often do not, so the caller does the layout itself.
 */
export function useFullscreen(): [boolean, () => void] {
  const [isOn, setIsOn] = useState(false);

  const toggle = useCallback(() => {
    if (isOn) {
      setIsOn(false);
      if (document.fullscreenElement) void document.exitFullscreen().catch(() => {});
    } else {
      setIsOn(true);
      void document.documentElement.requestFullscreen?.().catch(() => {});
    }
  }, [isOn]);

  useEffect(() => {
    if (!isOn) return;
    const onChange = () => {
      if (!document.fullscreenElement) setIsOn(false);
    };
    // Escape ends the browser's own full screen by itself, without a key event.
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== 'Escape') return;
      event.stopPropagation();
      setIsOn(false);
    };
    document.addEventListener('fullscreenchange', onChange);
    window.addEventListener('keydown', onKeyDown, { capture: true });
    return () => {
      document.removeEventListener('fullscreenchange', onChange);
      window.removeEventListener('keydown', onKeyDown, { capture: true });
    };
  }, [isOn]);

  return [isOn, toggle];
}
