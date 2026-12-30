/** Strength of every frequency in a short piece of sound. */
export class Spectrum {
  readonly size: number;
  readonly #window: Float32Array;
  readonly #cos: Float32Array;
  readonly #sin: Float32Array;
  readonly #order: Uint16Array;
  readonly #real: Float32Array;
  readonly #imaginary: Float32Array;

  /** `size` has to be a power of two. */
  constructor(size: number) {
    this.size = size;
    this.#window = Float32Array.from({ length: size }, (_, i) => 0.5 - 0.5 * Math.cos((2 * Math.PI * i) / size));
    this.#cos = Float32Array.from({ length: size / 2 }, (_, i) => Math.cos((2 * Math.PI * i) / size));
    this.#sin = Float32Array.from({ length: size / 2 }, (_, i) => -Math.sin((2 * Math.PI * i) / size));
    const bits = Math.log2(size);
    this.#order = Uint16Array.from({ length: size }, (_, index) => {
      let reversed = 0;
      for (let bit = 0; bit < bits; bit += 1) if (index & (1 << bit)) reversed |= 1 << (bits - 1 - bit);
      return reversed;
    });
    this.#real = new Float32Array(size);
    this.#imaginary = new Float32Array(size);
  }

  /** Writes size / 2 magnitudes into `target`. */
  of(samples: Float32Array, target: Float32Array): void {
    const [real, imaginary, size] = [this.#real, this.#imaginary, this.size];
    for (let index = 0; index < size; index += 1) {
      const from = this.#order[index]!;
      real[index] = samples[from]! * this.#window[from]!;
      imaginary[index] = 0;
    }
    for (let half = 1; half < size; half *= 2) {
      const stride = size / 2 / half;
      for (let start = 0; start < size; start += 2 * half) {
        for (let index = 0; index < half; index += 1) {
          const [cos, sin] = [this.#cos[index * stride]!, this.#sin[index * stride]!];
          const [a, b] = [start + index, start + index + half];
          const re = real[b]! * cos - imaginary[b]! * sin;
          const im = real[b]! * sin + imaginary[b]! * cos;
          real[b] = real[a]! - re;
          imaginary[b] = imaginary[a]! - im;
          real[a]! += re;
          imaginary[a]! += im;
        }
      }
    }
    for (let index = 0; index < size / 2; index += 1) target[index] = Math.hypot(real[index]!, imaginary[index]!);
  }
}
