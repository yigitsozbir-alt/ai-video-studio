'use client';

import dynamic from 'next/dynamic';
import { LoadingScreen } from './LoadingScreen';

/** The editor depends on browser features throughout, so it is not rendered on the server. */
export const EditorLoader = dynamic(() => import('./EditorPage'), { ssr: false, loading: () => <LoadingScreen /> });
