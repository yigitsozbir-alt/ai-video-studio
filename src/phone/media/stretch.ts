/** Seconds of the pieces that the sound is cut into, and how far a piece may move to fit onto the one before it. */
const PIECE = 0.04;
const SEARCH = 0.012;
/** Only every fourth sample is compared while looking for the place. Deep tones decide about it, and they need no more. */
const COARSE = 4;

/**
 * Plays sound faster or slower without changing how high it is. It is cut into
 * short pieces that overlap by half. They are put closer together or further
 * apart, each at the place nearby where its waves go on from those before it.
 */
export class Stretcher {
  readonly #speed: number;
  readonly #half: number;
  readonly #search: number;
  readonly #rise: Float32Array;
  /** Sound that is still needed, one array for each channel, and the sample at which it begins. */
  #kept: Float32Array[];
  #start = 0;
  /** Where the last piece was taken from. */
  #last: number | null = null;
  /** Pieces that were put down. */
  #count = 0;

  constructor(speed: number, rate: number, channels: number) {
    this.#speed = speed;
    this.#half = Math.round((PIECE / 2) * rate);
    this.#search = Math.round(SEARCH * rate);
    // Two of these that overlap always add up to one.
    this.#rise = Float32Array.from({ length: this.#half }, (_, index) => 0.5 - 0.5 * Math.cos((Math.PI * (index + 0.5)) / this.#half));
    this.#kept = Array.from({ length: channels }, () => new Float32Array());
  }

  /** What is ready after this much more sound. */
  push(sound: readonly Float32Array[]): Float32Array[] {
    this.#kept = this.#kept.map((kept, channel) => joined(kept, sound[channel]!));
    const ready: Float32Array[][] = [];
    // The next piece also needs what follows it, for the one after it.
    while (this.#wanted() + this.#search + 3 * this.#half <= this.#start + this.#kept[0]!.length) ready.push(this.#next());
    return this.#kept.map((_, channel) => joined(...ready.map((piece) => piece[channel]!)));
  }

  /** The rest. */
  end(): Float32Array[] {
    const length = this.#start + this.#kept[0]!.length;
    const silence = new Float32Array(3 * this.#half + 2 * this.#search);
    const rest = this.push(this.#kept.map(() => silence));
    const missing = Math.max(0, Math.round(length / this.#speed) - (this.#count * this.#half - rest[0]!.length));
    return rest.map((samples) => samples.subarray(0, missing));
  }

  /** Where the next piece would begin if it did not have to fit. */
  #wanted(): number {
    return Math.round(this.#count * this.#half * this.#speed);
  }

  #next(): Float32Array[] {
    const half = this.#half;
    const wanted = this.#wanted();
    const place = this.#last === null ? 0 : this.#fitting(this.#last + half, wanted);
    const before = this.#last;
    const piece = this.#kept.map((kept) => {
      const to = kept.slice(place - this.#start, place - this.#start + half);
      if (before === null) return to;
      const from = before + half - this.#start;
      for (let index = 0; index < half; index += 1) {
        const rise = this.#rise[index]!;
        to[index] = to[index]! * rise + kept[from + index]! * (1 - rise);
      }
      return to;
    });
    this.#last = place;
    this.#count += 1;
    // The next one starts from here at the earliest.
    const needed = Math.max(this.#start, Math.min(place + half, this.#wanted() - this.#search));
    this.#kept = this.#kept.map((kept) => kept.slice(needed - this.#start));
    this.#start = needed;
    return piece;
  }

  /** The place near `wanted` whose waves are most like those at `natural`, where the last piece goes on. */
  #fitting(natural: number, wanted: number): number {
    const from = Math.max(this.#start, wanted - this.#search);
    const until = wanted + this.#search;
    if (natural >= from && natural <= until && this.#speed === 1) return natural;
    let [best, place] = [Number.NEGATIVE_INFINITY, wanted];
    const consider = (candidate: number, step: number) => {
      const likeness = this.#likeness(natural - this.#start, candidate - this.#start, step);
      if (likeness > best) [best, place] = [likeness, candidate];
    };
    for (let candidate = from; candidate <= until; candidate += COARSE) consider(candidate, COARSE);
    const middle = place;
    best = Number.NEGATIVE_INFINITY;
    for (let candidate = Math.max(from, middle - COARSE); candidate <= Math.min(until, middle + COARSE); candidate += 1) consider(candidate, 1);
    return place;
  }

  /** From -1 for the opposite to 1 for the same waves. */
  #likeness(one: number, other: number, step: number): number {
    let [product, energy] = [0, 1e-9];
    for (const kept of this.#kept) {
      for (let index = 0; index < this.#half; index += step) {
        const value = kept[other + index]!;
        product += kept[one + index]! * value;
        energy += value * value;
      }
    }
    return product / Math.sqrt(energy);
  }
}

function joined(...pieces: readonly Float32Array[]): Float32Array {
  const whole = new Float32Array(pieces.reduce((sum, piece) => sum + piece.length, 0));
  let at = 0;
  for (const piece of pieces) {
    whole.set(piece, at);
    at += piece.length;
  }
  return whole;
}
