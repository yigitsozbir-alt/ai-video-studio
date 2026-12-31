/** Jobs are named `project/job`, so `project` stands for all of its jobs. */
const isWithin = (key: string, whole: string): boolean => key === whole || key.startsWith(`${whole}/`);

/** Runs jobs in order, at most `concurrency` at a time. */
export class JobQueue {
  readonly #concurrency: () => number;
  readonly #waiting: Array<{ key: string; run: (signal: AbortSignal) => Promise<void> }> = [];
  readonly #active = new Map<string, { controller: AbortController; done: Promise<void> }>();
  /** Runs that were asked for while the same job was running. */
  readonly #repeats = new Map<string, (signal: AbortSignal) => Promise<void>>();
  /** What nobody may add at the moment. */
  readonly #held: string[] = [];

  constructor(concurrency: () => number) {
    this.#concurrency = concurrency;
  }

  /** Whether it is running or waiting, or nobody may add it at the moment. */
  has(key: string): boolean {
    return this.#active.has(key) || this.#waiting.some((job) => job.key === key) || this.#held.some((held) => isWithin(key, held));
  }

  /** Everything that is running or waiting. */
  get keys(): string[] {
    return [...this.#active.keys(), ...this.#waiting.map(({ key }) => key)];
  }

  /**
   * `run` must handle its own errors. Adding a key that is already queued does
   * nothing. With `again`, a job that is running already runs once more afterwards.
   */
  add(key: string, run: (signal: AbortSignal) => Promise<void>, { again = false } = {}): void {
    const active = this.#active.get(key);
    if (again && active && !active.controller.signal.aborted) this.#repeats.set(key, run);
    if (this.has(key)) return;
    this.#waiting.push({ key, run });
    this.#next();
  }

  /** Drops a waiting job, or aborts a running one and waits until it has stopped. */
  async cancel(key: string): Promise<void> {
    const index = this.#waiting.findIndex((job) => job.key === key);
    if (index !== -1) this.#waiting.splice(index, 1);
    this.#repeats.delete(key);
    const active = this.#active.get(key);
    if (active) {
      active.controller.abort();
      await active.done;
    }
  }

  /**
   * Cancels a job, or all jobs of a project, and then runs `task`. Nobody can add them again before
   * that is through. Otherwise an open page that asks how things are would take a job that is being
   * deleted for one that was interrupted, and start it once more.
   */
  async instead<T>(key: string, task: () => Promise<T>): Promise<T> {
    this.#held.push(key);
    try {
      await Promise.all(this.keys.filter((job) => isWithin(job, key)).map((job) => this.cancel(job)));
      return await task();
    } finally {
      this.#held.splice(this.#held.indexOf(key), 1);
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
          const repeat = this.#repeats.get(job.key);
          this.#repeats.delete(job.key);
          if (repeat) this.#waiting.push({ key: job.key, run: repeat });
          this.#next();
        });
      this.#active.set(job.key, { controller, done });
    }
  }
}
