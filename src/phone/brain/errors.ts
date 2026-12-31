import { ClaudeError } from '../../director/errors.ts';

export { ClaudeError, Refusal } from '../../director/errors.ts';

/** Claude cannot be asked at the moment. What it has said so far still holds. */
export class Unreachable extends ClaudeError {}
