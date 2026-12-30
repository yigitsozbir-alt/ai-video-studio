import { useCallback, useEffect, useState } from 'react';
import type { GoogleStatus } from '@/core/drive';
import { api, messageOf } from './api';

/** The window that signs in tells the others about it here. */
const CHANNEL = 'google-account';

export function announceGoogleChange(): void {
  if (!('BroadcastChannel' in window)) return;
  const channel = new BroadcastChannel(CHANNEL);
  channel.postMessage('changed');
  channel.close();
}

/**
 * Starts signing in, in a window of its own so that running uploads go on. When
 * the browser does not allow a window, this page goes to Google and comes back.
 * Call it directly from a click.
 */
export function openGoogleSignIn(): void {
  const isInstalled = window.matchMedia('(display-mode: standalone)').matches;
  const popup = isInstalled ? null : window.open('/api/google/connect', '_blank', 'popup,width=520,height=680');
  if (popup) return;
  const returnTo = window.location.pathname + window.location.search;
  // eslint-disable-next-line @next/next/no-location-assign-relative-destination -- not a page: it leads to Google
  window.location.assign(`/api/google/connect?${new URLSearchParams({ returnTo })}`);
}

interface GoogleState {
  /** Null until the server answered. */
  status: GoogleStatus | null;
  error: string | null;
  refresh: () => void;
}

/** What this browser may read from Google Drive. Follows changes made in other windows. */
export function useGoogle(): GoogleState {
  const [state, setState] = useState<Pick<GoogleState, 'status' | 'error'>>({ status: null, error: null });
  const refresh = useCallback(() => {
    api.googleStatus().then(
      (status) => setState({ status, error: null }),
      (failure: unknown) => setState((current) => ({ ...current, error: messageOf(failure) })),
    );
  }, []);

  useEffect(() => {
    refresh();
    const channel = 'BroadcastChannel' in window ? new BroadcastChannel(CHANNEL) : null;
    channel?.addEventListener('message', refresh);
    // Without the channel, coming back to this page is the only hint.
    window.addEventListener('focus', refresh);
    return () => {
      channel?.close();
      window.removeEventListener('focus', refresh);
    };
  }, [refresh]);

  return { ...state, refresh };
}
