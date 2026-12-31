import { AudioSampleSink, type AudioSample, type InputAudioTrack } from 'mediabunny';
import { samplesOf } from './open.ts';
import { Resampler } from './resampler.ts';

/** Seconds that a time in a file may be wrong without meaning a gap. */
const INEXACT = 0.02;
/** How much the centre of surround sound counts on both sides. */
const CENTRE = Math.SQRT1_2;

interface SoundOptions {
  /** Samples per second. */
  rate: number;
  channels: 1 | 2;
  /** Seconds. */
  from?: number;
  until?: number;
  signal?: AbortSignal;
}

/**
 * The sound of a file in pieces, one array for each channel. It starts exactly
 * at `from`, and gaps in the file are silent, so it stays in sync with the picture.
 */
export async function* soundOf(
  track: InputAudioTrack,
  { rate, channels, from = 0, until = Number.POSITIVE_INFINITY, signal }: SoundOptions,
): AsyncGenerator<Float32Array[], void, undefined> {
  let resamplers: Resampler[] = [];
  let next = 0;
  for await (const sample of samplesOf<AudioSample>(new AudioSampleSink(track), from, until)) {
    let parts: Float32Array[];
    try {
      signal?.throwIfAborted();
      // Only the decoder knows the rate. Some files give half of it.
      const { sampleRate } = sample;
      if (resamplers.length === 0) resamplers = Array.from({ length: channels }, () => new Resampler(sampleRate, rate));
      const place = Math.round((sample.timestamp - from) * sampleRate);
      const isExact = next > 0 && Math.abs(place - next) < INEXACT * sampleRate;
      const missing = isExact ? 0 : Math.max(0, place - next);
      const skipped = isExact ? 0 : Math.max(0, next - place);
      parts = mix(sample, channels).map((samples) => {
        const kept = samples.subarray(Math.min(skipped, samples.length));
        if (missing === 0) return kept;
        const later = new Float32Array(missing + kept.length);
        later.set(kept, missing);
        return later;
      });
      next += parts[0]!.length;
    } finally {
      sample.close();
    }
    yield parts.map((samples, channel) => resamplers[channel]!.push(samples));
  }
  yield resamplers.map((resampler) => resampler.end());
}

/** Puts any number of channels onto one or two. */
function mix(sample: AudioSample, wanted: 1 | 2): Float32Array[] {
  const channels = Array.from({ length: sample.numberOfChannels }, (_, planeIndex) => {
    const samples = new Float32Array(sample.numberOfFrames);
    sample.copyTo(samples, { planeIndex, format: 'f32-planar' });
    return samples;
  });
  const [left, right = left, centre] = channels as [Float32Array, Float32Array?, Float32Array?];
  if (centre) {
    for (const side of [left, right!]) {
      for (let index = 0; index < side.length; index += 1) side[index] = (side[index]! + CENTRE * centre[index]!) / (1 + CENTRE);
    }
  }
  if (wanted === 2) return [left, right!];
  if (right === left) return [left];
  return [left.map((value, index) => (value + right![index]!) / 2)];
}
