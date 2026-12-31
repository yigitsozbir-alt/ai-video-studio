export type { JobContext, Run } from '../../../worker/host.ts';

/** The page calls the work itself, see src/phone/instead/server/worker-process.ts. */
export function hostJob(_run: unknown): void {}
