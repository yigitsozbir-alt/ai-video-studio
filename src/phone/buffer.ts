import { Buffer } from 'buffer';

/** Node.js has this everywhere. It has to be there before anything else is loaded. */
(globalThis as { Buffer?: unknown }).Buffer ??= Buffer;
