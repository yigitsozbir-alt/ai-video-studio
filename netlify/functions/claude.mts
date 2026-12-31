import type { Config } from '@netlify/functions';
import { gate } from '../../src/site/gate.ts';

export default gate;

export const config: Config = { path: ['/claude', '/claude/*'], excludedPath: '/claude/answers' };
