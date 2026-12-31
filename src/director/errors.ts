/** What can go wrong with Claude. Phones ask it in more ways than one, so this needs nothing else. */

export class ClaudeError extends Error {
  /** What Claude or the connection said about it. */
  readonly details: string | null;

  constructor(message: string, details: string | null = null) {
    super(message);
    this.details = details;
  }
}

/** Claude does not want to work with what it was shown. Asking again would not change that. */
export class Refusal extends ClaudeError {}
