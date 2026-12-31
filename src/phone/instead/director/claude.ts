import type { z } from 'zod';
import type { Cost } from '../../../core/edit.ts';
import * as server from '../../../director/claude.ts';
import { ClaudeInApp } from '../../brain/in-app.ts';
import { isInClaude } from '../../capability.ts';
import { explainSite, messagesWithLinks, siteClient, withLinks, type Pictures } from '../../site/client.ts';
import { problemOnSite } from '../../site/visit.ts';

export { ClaudeError, echoOf, Refusal } from '../../../director/claude.ts';

interface Options {
  model: string;
  signal: AbortSignal;
}
type AskOptions<Schema extends z.ZodType> = Parameters<typeof server.Claude.prototype.ask<Schema>>[0];
type TurnOptions = Parameters<typeof server.Claude.prototype.turn>[0];

/** Claude through the site that the page comes from. */
class ClaudeOnSite extends server.Claude {
  readonly #pictures: Pictures;

  constructor(options: Options) {
    const pictures: Pictures = new Map();
    super({ ...options, client: siteClient(pictures), explain: explainSite });
    this.#pictures = pictures;
  }

  override async check(): Promise<void> {
    const problem = await problemOnSite();
    if (problem) throw new server.ClaudeError(problem.message, problem.detail);
  }

  override ask<Schema extends z.ZodType>(options: AskOptions<Schema>): Promise<z.infer<Schema>> {
    return super.ask({ ...options, content: withLinks(options.content, this.#pictures) });
  }

  override turn(options: TurnOptions): ReturnType<server.Claude['turn']> {
    return super.turn({ ...options, messages: messagesWithLinks(options.messages, this.#pictures) });
  }
}

/** In Claude’s app the plan of the person pays for the answers. Everywhere else the site asks. */
export class Claude implements Pick<server.Claude, 'model' | 'check' | 'ask' | 'turn'> {
  readonly #way: ClaudeInApp | ClaudeOnSite;

  constructor(options: Options) {
    this.#way = isInClaude() ? new ClaudeInApp(options) : new ClaudeOnSite(options);
  }

  get model(): string {
    return this.#way.model;
  }

  get cost(): { total: Cost } {
    return this.#way.cost;
  }

  check(): Promise<void> {
    return this.#way.check();
  }

  ask<Schema extends z.ZodType>(options: AskOptions<Schema>): Promise<z.infer<Schema>> {
    return this.#way.ask(options);
  }

  turn(options: TurnOptions): ReturnType<server.Claude['turn']> {
    return this.#way.turn(options);
  }
}
