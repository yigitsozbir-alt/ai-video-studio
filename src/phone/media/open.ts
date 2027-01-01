import { ALL_FORMATS, BlobSource, Input, type AudioSample, type InputAudioTrack, type InputVideoTrack, type VideoSample } from 'mediabunny';
import { setTimeout as sleep } from '../node/timers.ts';

/** Reads videos and sounds with the decoders of the browser. */

export interface Media {
  input: Input;
  /** The tracks that this browser can decode. iPhones add one with sound from all around that no browser knows. */
  video: InputVideoTrack | null;
  audio: InputAudioTrack | null;
}

/** Whoever opens a file has to call `input.dispose()` in the end. */
export async function openMedia(contents: Blob): Promise<Media> {
  const input = new Input({ source: new BlobSource(contents), formats: ALL_FORMATS });
  try {
    const query = { filter: (track: { canDecode(): Promise<boolean> }) => track.canDecode() };
    return { input, video: await input.getPrimaryVideoTrack(query), audio: await input.getPrimaryAudioTrack(query) };
  } catch (error) {
    input.dispose();
    throw error;
  }
}

/** Failures at the same place after which there is no use in trying again, and milliseconds before the next try. */
const TRIES = 4;
const PAUSE = 1000;

/**
 * Everything that `read` gives. Browsers have few decoders, now and then one of
 * them fails for no reason, and phones take them away while the page is in the
 * background. So `read` is called again after a failure, and has to go on where
 * it stopped.
 */
async function* persistently<Sample>(read: () => AsyncGenerator<Sample, void, undefined>): AsyncGenerator<Sample, void, undefined> {
  let failures = 0;
  for (;;) {
    try {
      for await (const sample of read()) {
        failures = 0;
        yield sample;
      }
      return;
    } catch (error) {
      failures += 1;
      if (failures >= TRIES) throw error;
      console.warn('Reading stopped in the middle of a file, so it goes on in a moment:', error);
      await sleep(PAUSE);
    }
  }
}

interface Range<Sample> {
  samples(from?: number, until?: number): AsyncGenerator<Sample, void, unknown>;
}

/** Everything between two seconds, in order. Each sample has to be closed. */
export function samplesOf<Sample extends VideoSample | AudioSample>(
  sink: Range<Sample>,
  from = 0,
  until = Number.POSITIVE_INFINITY,
): AsyncGenerator<Sample, void, undefined> {
  let last = Number.NEGATIVE_INFINITY;
  return persistently(async function* () {
    for await (const sample of sink.samples(Math.max(from, last), until)) {
      if (sample.timestamp <= last) {
        sample.close();
        continue;
      }
      last = sample.timestamp;
      yield sample;
    }
  });
}

interface Places<Sample> {
  samplesAtTimestamps(seconds: number[]): AsyncGenerator<Sample | null, void, unknown>;
}

/** The pictures at these seconds, and null where there is none. Each has to be closed. */
export function picturesAt<Sample extends VideoSample>(sink: Places<Sample>, seconds: readonly number[]): AsyncGenerator<Sample | null, void, undefined> {
  let given = 0;
  return persistently(async function* () {
    for await (const sample of sink.samplesAtTimestamps(seconds.slice(given))) {
      given += 1;
      yield sample;
    }
  });
}
