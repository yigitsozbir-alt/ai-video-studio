import type * as server from '../../../analysis/sound-events.ts';
import type { SoundEvent } from '../../../core/analysis.ts';

export type { Heard, Span } from '../../../analysis/sound-events.ts';

/** Nobody listens without the models, see models.ts. */
export class EventListener implements Pick<server.EventListener, 'listen'> {
  async listen(): Promise<server.Heard> {
    return { events: [], voices: [] };
  }
}

export const shareOf = (_events: readonly SoundEvent[], _name: string, _seconds: number): number => 0;
