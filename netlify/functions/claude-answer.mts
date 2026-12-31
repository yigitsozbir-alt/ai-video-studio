import type { Config } from '@netlify/functions';
import { startAnswer } from '../../src/site/gate.ts';

export default startAnswer;

export const config: Config = { path: '/claude/answers', method: 'POST', background: true };
