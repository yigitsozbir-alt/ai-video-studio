import sherpa from 'sherpa-onnx-node';
import type { SoundEvent } from '../core/analysis.ts';
import { modelFile } from './models.ts';
import { RATE, type SoundFile } from './sound-file.ts';

/** Seconds that are judged together, and seconds between two judgements. */
const WINDOW = 4;
const STEP = 2;
const LEAST_CERTAIN = 0.25;

/** Labels of voices that may say something. */
const VOICES = new Set([
  'Speech',
  'Male speech, man speaking',
  'Female speech, woman speaking',
  'Child speech, kid speaking',
  'Conversation',
  'Narration, monologue',
  'Whispering',
  'Shout',
  'Yell',
  'Children shouting',
]);

/** Labels that say nothing about what happens. */
const MEANINGLESS = new Set([
  'Inside, small room',
  'Inside, large room or hall',
  'Inside, public space',
  'Outside, urban or manmade',
  'Outside, rural or natural',
  'Sound effect',
  'Noise',
  'Static',
  'Mains hum',
  'Hum',
  'White noise',
  'Pink noise',
  'Echo',
  'Reverberation',
  'Silence',
  'Musical instrument',
]);

/** Seconds from and to. */
export interface Span {
  start: number;
  end: number;
}

export interface Heard {
  events: SoundEvent[];
  /** Where somebody probably speaks, with some room around it. */
  voices: Span[];
}

export class EventListener {
  readonly #tagger: sherpa.AudioTagging;

  constructor(models: string) {
    this.#tagger = new sherpa.AudioTagging({
      model: { ced: modelFile(models, 'events'), numThreads: 2, provider: 'cpu', debug: 0 },
      labels: modelFile(models, 'events', 'labels.csv'),
      topK: 8,
    });
  }

  async listen(sound: SoundFile, signal: AbortSignal): Promise<Heard> {
    const events: SoundEvent[] = [];
    const voices: Span[] = [];
    const open = new Map<string, SoundEvent>();
    for (let at = 0; at < sound.seconds; at += STEP) {
      signal.throwIfAborted();
      const samples = await sound.read(Math.round(at * RATE), WINDOW * RATE);
      const stream = this.#tagger.createStream();
      stream.acceptWaveform({ sampleRate: RATE, samples });
      // The window reaches further than the step, so its middle is what the guess is about.
      const [start, end] = [at === 0 ? 0 : at + 1, Math.min(sound.seconds, at + 1 + STEP)];
      const guesses = this.#tagger.compute(stream, 8);
      if (guesses.some(({ name, prob }) => VOICES.has(name) && prob >= LEAST_CERTAIN)) {
        const last = voices.at(-1);
        const until = Math.min(sound.seconds, at + WINDOW);
        if (last && last.end >= at) last.end = until;
        else voices.push({ start: at, end: until });
      }
      for (const { name, prob } of guesses) {
        if (prob < LEAST_CERTAIN || MEANINGLESS.has(name) || end <= start) continue;
        const certainty = Math.round(prob * 100) / 100;
        const current = open.get(name);
        if (current && current.end >= start - 0.01) {
          current.end = end;
          current.certainty = Math.max(current.certainty, certainty);
        } else {
          const event = { name, start, end, certainty };
          open.set(name, event);
          events.push(event);
        }
      }
    }
    const rounded = events.map((event) => ({ ...event, end: Math.round(event.end * 10) / 10 }));
    return { events: rounded.toSorted((a, b) => a.start - b.start), voices };
  }
}

/** Share of the time that a sound of this name can be heard. */
export function shareOf(events: readonly SoundEvent[], name: string, seconds: number): number {
  const heard = events.filter((event) => event.name === name).reduce((sum, { start, end }) => sum + end - start, 0);
  return seconds > 0 ? heard / seconds : 0;
}
