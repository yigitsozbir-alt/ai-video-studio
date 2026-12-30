import { claudeProblem } from '@/server/claude';
import { route } from '@/server/http';

/** Says whether films can be made on this server, before anybody uploads something in vain. */
export const GET = route(async () => Response.json({ problem: await claudeProblem() }));
