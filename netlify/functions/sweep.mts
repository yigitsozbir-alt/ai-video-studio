import type { Config } from '@netlify/functions';
import { sweep } from '../../src/site/sweep.ts';

export default sweep;

/** Every night, when hardly anybody makes a film. */
export const config: Config = { schedule: '20 1 * * *' };
