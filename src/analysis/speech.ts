import { availableParallelism } from 'node:os';
import sherpa from 'sherpa-onnx-node';
import type { SoundMeasures, SpokenLine, SpokenWord, Transcriber } from '../core/analysis.ts';
import type { SpeechRange } from '../core/sound.ts';
import { alignWords, type AlignedWord, type HeardToken } from './align.ts';
import { modelFile } from './models.ts';
import type { Span } from './sound-events.ts';
import { RATE, type SoundFile } from './sound-file.ts';

/**
 * Writes down what is said. Whisper is good at the words but vague about their
 * times. A second model listens letter by letter and gives every word its place,
 * exact enough to cut between two words. Where the two do not agree at all,
 * Whisper made something up, and the line is dropped.
 */

/** Whisper hears 30 seconds at a time, whether they are full or not. */
const WINDOW = 28;
/** Silence between two parts of the source that share a window. */
const GAP = 0.5;
/** Lines the second model hears less of than this are inventions. */
const LEAST_CERTAIN = 0.35;
/** Seconds of speech below which a guess of the language is not trusted. */
const SHORT = 8;

/** A stretch of the source inside of a window. */
interface WindowPart {
  /** Seconds in the window. */
  at: number;
  /** Seconds in the source. */
  from: number;
  length: number;
}

export interface SpeechWindow {
  parts: WindowPart[];
  length: number;
}

/** Splits long stretches where it is quiet, and puts short ones together. `level` is the loudness by `step` seconds. */
export function packWindows(voices: readonly Span[], { step, level }: Pick<SoundMeasures, 'step' | 'level'>): SpeechWindow[] {
  const stretches: Span[] = [];
  for (const { start, end } of voices) {
    let from = start;
    while (end - from > WINDOW) {
      let quietest = Math.round((from + WINDOW) / step);
      // Between two words nobody says anything for a moment, so the average of a few values counts.
      const loudness = (index: number) => (level[index - 1] ?? 0) + (level[index] ?? 0) + (level[index + 1] ?? 0);
      for (let index = quietest; index > (from + WINDOW * 0.7) / step; index -= 1) {
        if (loudness(index) < loudness(quietest)) quietest = index;
      }
      const cut = (quietest + 0.5) * step;
      stretches.push({ start: from, end: cut });
      from = cut;
    }
    stretches.push({ start: from, end });
  }
  const windows: SpeechWindow[] = [];
  for (const { start, end } of stretches) {
    const last = windows.at(-1);
    if (last && last.length + GAP + end - start <= WINDOW) {
      last.parts.push({ at: last.length + GAP, from: start, length: end - start });
      last.length += GAP + end - start;
    } else {
      windows.push({ parts: [{ at: 0, from: start, length: end - start }], length: end - start });
    }
  }
  return windows;
}

async function readWindow(sound: SoundFile, { parts, length }: SpeechWindow): Promise<Float32Array> {
  const samples = new Float32Array(Math.ceil(length * RATE));
  for (const part of parts) {
    const piece = await sound.read(Math.round(part.from * RATE), Math.round(part.length * RATE));
    samples.set(piece.subarray(0, samples.length - Math.round(part.at * RATE)), Math.round(part.at * RATE));
  }
  return samples;
}

/** Second of the source that is played at a second of the window. */
function sourceTime({ parts }: SpeechWindow, at: number): number {
  const part = parts.findLast((candidate) => candidate.at <= at) ?? parts[0]!;
  return part.from + Math.min(Math.max(0, at - part.at), part.length);
}

export interface SpeechSource {
  id: string;
  sound: SoundFile;
  /** Where somebody probably speaks. */
  voices: Span[];
  measures: Pick<SoundMeasures, 'step' | 'level'>;
}

export interface Transcription {
  language: string | null;
  lines: SpokenLine[];
}

export interface TranscribeOptions {
  models: string;
  transcriber: Transcriber;
  signal: AbortSignal;
  /** Called with the source that is being worked on, before its next part starts. */
  onProgress: (fraction: number, id: string) => void;
}

interface Task {
  source: SpeechSource;
  window: SpeechWindow;
  text: string;
  language: string;
}

/** Transcribes several sources in one go, because loading the models takes a while. */
export async function transcribe(sources: SpeechSource[], options: TranscribeOptions): Promise<Map<string, Transcription>> {
  const { models, signal, onProgress } = options;
  const tasks = sources.flatMap((source) =>
    packWindows(source.voices, source.measures).map((window): Task => ({ source, window, text: '', language: '' })),
  );
  if (tasks.length > 0) {
    await write(tasks, options, (fraction, id) => onProgress(0.75 * fraction, id));
    // Whisper needs a lot of memory. It has to go before the next model comes.
    globalThis.gc?.();
  }
  const written = tasks.filter(({ text }) => text !== '');
  const heard = new Map<Task, HeardToken[]>();
  if (written.length > 0) {
    const recognizer = await sherpa.OfflineRecognizer.createAsync({
      featConfig: { sampleRate: RATE, featureDim: 80 },
      modelConfig: {
        omnilingual: { model: modelFile(models, 'words') },
        tokens: modelFile(models, 'words', 'tokens.txt'),
        ...{ numThreads: threads(), provider: 'cpu', debug: 0 },
      },
    });
    for (const [index, task] of written.entries()) {
      signal.throwIfAborted();
      onProgress(0.75 + (0.25 * index) / written.length, task.source.id);
      const stream = recognizer.createStream();
      stream.acceptWaveform({ sampleRate: RATE, samples: await readWindow(task.source.sound, task.window) });
      const { tokens = [], timestamps = [] } = await recognizer.decodeAsync(stream);
      heard.set(task, tokens.map((text, position) => ({ text, at: timestamps[position] ?? 0 })));
    }
  }

  return new Map(
    sources.map((source) => {
      const own = written.filter((task) => task.source === source);
      const lines = own.flatMap(({ window, text }, index) => linesOf(text, heard.get(own[index]!) ?? [], window));
      return [source.id, { language: mostSpoken(own), lines }];
    }),
  );
}

/** One thread less than there are, so the rest of the server keeps breathing. */
const threads = () => Math.max(1, Math.min(8, availableParallelism() - 1));

async function write(tasks: Task[], { models, transcriber, signal }: TranscribeOptions, onProgress: TranscribeOptions['onProgress']): Promise<void> {
  const name = `whisper-${transcriber}` as const;
  const configFor = (language: string): sherpa.OfflineRecognizerConfig => ({
    featConfig: { sampleRate: RATE, featureDim: 80 },
    modelConfig: {
      whisper: {
        encoder: modelFile(models, name, 'encoder.onnx'),
        decoder: modelFile(models, name, 'decoder.onnx'),
        ...{ language, task: 'transcribe', tailPaddings: -1 },
      },
      tokens: modelFile(models, name, 'tokens.txt'),
      ...{ numThreads: threads(), provider: 'cpu', debug: 0 },
    },
  });
  const recognizer = await sherpa.OfflineRecognizer.createAsync(configFor(''));
  const run = async (task: Task) => {
    signal.throwIfAborted();
    const stream = recognizer.createStream();
    stream.acceptWaveform({ sampleRate: RATE, samples: await readWindow(task.source.sound, task.window) });
    const { text, lang } = await recognizer.decodeAsync(stream);
    task.text = withoutNotes(text);
    if (lang) task.language = lang.replace(/[^a-z]/g, '');
  };
  for (const [index, task] of tasks.entries()) {
    onProgress(index / tasks.length, task.source.id);
    await run(task);
  }
  // A few words are not enough to tell a language. The same people probably went on in the same one.
  const language = mostSpoken(tasks);
  const doubtful = tasks.filter((task) => task.window.length < SHORT && task.language !== language);
  if (language && doubtful.length > 0) {
    recognizer.setConfig(configFor(language));
    for (const task of doubtful) {
      task.language = language;
      await run(task);
    }
  }
}

/** Whisper describes sounds as well: *wind*, [Music], ♪. */
const withoutNotes = (text: string) =>
  text
    .replace(/\*[^*]*\*|\[[^\]]*\]|\([^)]*\)|♪+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();

function mostSpoken(tasks: Task[]): string | null {
  const seconds = new Map<string, number>();
  for (const { language, window } of tasks) {
    if (language) seconds.set(language, (seconds.get(language) ?? 0) + window.length);
  }
  return [...seconds].toSorted((a, b) => b[1] - a[1])[0]?.[0] ?? null;
}

/* ------------------------------------------------------------------ */
/* Lines                                                               */
/* ------------------------------------------------------------------ */

/** A letter is recognised a little after it began. */
const LEAD = 0.06;
const TAIL = 0.12;
/** Silence that ends a line even without a full stop. */
const LINE_PAUSE = 0.8;
const LONGEST_LINE = 14;

export function linesOf(text: string, heard: HeardToken[], window: SpeechWindow): SpokenLine[] {
  const aligned = alignWords(text.split(/\s+/).filter((word) => word !== ''), heard);
  const placed = placeWords(aligned, window);
  const lines: SpokenLine[] = [];
  let current: number[] = [];
  const finish = () => {
    const members = current.map((index) => aligned[index]!);
    const letters = members.reduce((sum, word) => sum + word.letters, 0);
    const certainty = letters === 0 ? 0 : members.reduce((sum, word) => sum + word.heard, 0) / letters;
    if (certainty >= LEAST_CERTAIN) {
      const words = current.map((index) => placed[index]!);
      const [start, end] = [words[0]!.start, words.at(-1)!.end];
      lines.push({ start, end, words, certainty: Math.round(certainty * 100) / 100 });
    }
    current = [];
  };
  for (const [index, word] of placed.entries()) {
    const first = placed[current[0] ?? index]!;
    const previous = placed[index - 1];
    if (current.length > 0 && previous) {
      const isApart = word.start - previous.end > LINE_PAUSE;
      if (isApart || word.end - first.start > LONGEST_LINE || /[.?!…]["'”’»)]*$/.test(previous.text)) finish();
    }
    current.push(index);
  }
  if (current.length > 0) finish();
  return lines;
}

/** Gives every word a start and an end in the source. Words that were not heard share the gap they are in. */
function placeWords(words: AlignedWord[], window: SpeechWindow): SpokenWord[] {
  const known = words.map(({ start, end, letters, heard }) =>
    start !== null && end !== null && heard >= Math.min(2, letters) ? { start: Math.max(0, start - LEAD), end: end + TAIL } : null,
  );
  const placed: Array<{ start: number; end: number }> = [];
  for (let index = 0; index < words.length; index += 1) {
    const own = known[index];
    if (own) {
      placed.push(own);
      continue;
    }
    // From the end of the last known word to the start of the next one.
    let last = index;
    while (last + 1 < words.length && !known[last + 1]) last += 1;
    const from = Math.max(placed.at(-1)?.end ?? 0, (known[last + 1]?.start ?? 0) - 0.4 * (last - index + 1));
    const to = Math.max(from, known[last + 1]?.start ?? Math.min(window.length, from + 0.3 * (last - index + 1)));
    const share = (to - from) / (last - index + 1);
    for (let gap = index; gap <= last; gap += 1) {
      placed.push({ start: from + share * (gap - index), end: from + share * (gap - index + 1) });
    }
    index = last;
  }
  let reached = 0;
  return placed.map(({ start, end }, index) => {
    const next = placed[index + 1];
    const from = Math.max(reached, sourceTime(window, start));
    const until = next && next.start < end ? Math.max(start + 0.02, next.start) : end;
    // A word never goes on in the next part of the window.
    const to = Math.max(from + 0.02, Math.min(sourceTime(window, until), from + Math.max(0.02, until - start) + 0.5));
    reached = to;
    return { text: words[index]!.text, start: Math.round(from * 1000) / 1000, end: Math.round(to * 1000) / 1000 };
  });
}

/** When somebody speaks, for music that steps back. */
export function speechRanges(spans: readonly Span[]): SpeechRange[] {
  const ranges: Array<[number, number]> = [];
  for (const { start, end } of spans) {
    const last = ranges.at(-1);
    if (last && start - last[1] < 0.6) last[1] = Math.max(last[1], end);
    else ranges.push([start, end]);
  }
  return ranges;
}
