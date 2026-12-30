import { beginSignIn } from '@/server/google/account';
import { route } from '@/server/http';

/** Opened as a page: sends the browser on to Google. */
export const GET = route(beginSignIn);
