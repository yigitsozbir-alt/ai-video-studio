/** Runs jobs in order, at most `concurrency` at a time. */
export class JobQueue {
  readonly #concurrency: () => number;
  readonly #waiting: Array<{ key: string; run: (signal: AbortSignal) => Promise<void> }> = [];
  readonly #active = new Map<string, { controller: AbortController; done: Promise<void> }>();

  constructor(concurrency: () => number) {
    this.#concurrency = concurrency;
  }

  has(key: string): boolean {
    return this.#active.has(key) || this.#waiting.some((job) => job.key === key);
  }

  /** `run` must handle its own errors. Adding a key that is already queued does nothing. */
  add(key: string, run: (signal: AbortSignal) => Promise<void>): void {
    if (this.has(key)) return;
    this.#waiting.push({ key, run });
    this.#next();
  }

  /** Drops a waiting job, or aborts a running one and waits until it has stopped. */
  async cancel(key: string): Promise<void> {
    const index = this.#waiting.findIndex((job) => job.key === key);
    if (index !== -1) this.#waiting.splice(index, 1);
    const active = this.#active.get(key);
    if (active) {
      active.controller.abort();
      await active.done;
    }
  }

  /** Resolves once nothing is waiting or running. */
  async idle(): Promise<void> {
    while (this.#active.size > 0) await Promise.all([...this.#active.values()].map((job) => job.done));
  }

  #next(): void {
    while (this.#active.size < this.#concurrency()) {
      const job = this.#waiting.shift();
      if (!job) return;
      const controller = new AbortController();
      const done = job
        .run(controller.signal)
        .catch((error: unknown) => console.error(`Job ${job.key} failed`, error))
        .finally(() => {
          this.#active.delete(job.key);
          this.#next();
        });
      this.#active.set(job.key, { controller, done });
    }
  }
}
