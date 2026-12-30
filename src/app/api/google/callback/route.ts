import { finishSignIn } from '@/server/google/account';

/**
 * Google sends the browser back here. The request comes from another site by
 * design, so it is protected by the state value instead of the usual check.
 */
export const GET = finishSignIn;
