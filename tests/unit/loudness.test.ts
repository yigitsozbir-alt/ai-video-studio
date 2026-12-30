import { describe, expect, it } from 'vitest';
import { Limiter, LoudnessMeter, SAMPLE_RATE } from '../../src/worker/loudness.ts';

function sine(frequency: number, decibels: number, seconds: number, channels: 1 | 2 = 2): Float32Array {
  const amplitude = 10 ** (decibels / 20);
  const samples = new Float32Array(Math.round(seconds * SAMPLE_RATE) * 2);
  for (let index = 0; index < samples.length / 2; index += 1) {
    const value = amplitude * Math.sin((2 * Math.PI * frequency * index) / SAMPLE_RATE);
    samples[index * 2] = value;
    samples[index * 2 + 1] = channels === 2 ? value : 0;
  }
  return samples;
}

function loudness(...parts: Float32Array[]): number | null {
  const meter = new LoudnessMeter();
  for (const part of parts) {
    for (let at = 0; at < part.length; at += 9600) meter.add(part.subarray(at, at + 9600));
  }
  return meter.result();
}

describe('loudness (EBU Tech 3341 test signals)', () => {
  it('reads -23 and -33 LUFS for tones at those levels', () => {
    expect(loudness(sine(1000, -23, 20))).toBeCloseTo(-23, 1);
    expect(loudness(sine(1000, -33, 20))).toBeCloseTo(-33, 1);
  });

  it('ignores passages that are much quieter', () => {
    expect(loudness(sine(1000, -36, 10), sine(1000, -23, 60), sine(1000, -36, 10))).toBeCloseTo(-23, 1);
    expect(loudness(sine(1000, -72, 10), sine(1000, -23, 60))).toBeCloseTo(-23, 1);
  });

  it('counts one channel as half', () => {
    expect(loudness(sine(1000, -23, 20, 1))).toBeCloseTo(-26, 1);
  });

  it('reads short sounds, and nothing in silence', () => {
    expect(loudness(sine(1000, -20, 0.2))).toBeCloseTo(-20, 0);
    expect(loudness(new Float32Array(96_000))).toBeNull();
    expect(loudness()).toBeNull();
  });
});

describe('limiter', () => {
  const ceiling = 10 ** (-1.2 / 20);

  function limit(samples: Float32Array, gain = 1, block = 4800): Float32Array {
    const limiter = new Limiter(gain);
    const padded = new Float32Array(samples.length + Limiter.DELAY * 2);
    padded.set(samples);
    for (let at = 0; at < padded.length; at += block * 2) limiter.process(padded.subarray(at, at + block * 2));
    return padded.subarray(Limiter.DELAY * 2);
  }

  it('does not touch what is quiet enough', () => {
    const tone = sine(440, -6, 0.5);
    const limited = limit(tone);
    tone.forEach((value, index) => {
      if (Math.abs(limited[index]! - value) > 1e-6) expect(limited[index]).toBeCloseTo(value, 6);
    });
  });

  it('never lets a peak through, however it arrives', () => {
    const samples = sine(440, -12, 1);
    // Bursts, single clicks and a sudden loud passage.
    for (let index = 0; index < samples.length; index += 1) {
      if (index % 9973 < 3) samples[index] = index % 2 ? 1.9 : -1.9;
      if (index > 60_000 && index < 70_000) samples[index]! *= 9;
    }
    const limited = limit(samples, 1.5);
    expect(limited.reduce((peak, value) => Math.max(peak, Math.abs(value)), 0)).toBeLessThanOrEqual(ceiling + 1e-6);
  });

  it('gives the same result for any block size', () => {
    const samples = sine(200, 3, 0.3);
    const [small, large] = [limit(samples, 1, 77), limit(samples, 1, 4800)];
    expect(Buffer.compare(Buffer.from(small.slice().buffer), Buffer.from(large.slice().buffer))).toBe(0);
  });
});
