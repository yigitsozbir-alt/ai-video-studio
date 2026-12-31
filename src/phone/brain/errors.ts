/** The same as in src/director/claude.ts, which brings the whole client of the API with it. */

export class ClaudeError extends Error {
  readonly details: string | null;

  constructor(message: string, details: string | null = null) {
    super(message);
    this.details = details;
  }
}

/** Claude does not want to work with what it was shown. Asking again would not change that. */
export class Refusal extends ClaudeError {}

/** Claude cannot be asked at the moment. What it has said so far still holds. */
export class Unreachable extends ClaudeError {}
