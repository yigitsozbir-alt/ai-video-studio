import type * as server from '../../../worker/bundle.ts';

/** Put in when the page is built, see web/vite.config.ts. */
declare const COMPOSITION: string;

export const compositionFingerprint: typeof server.compositionFingerprint = async () => COMPOSITION;
