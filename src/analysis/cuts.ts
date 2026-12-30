import { median } from './motion-field.ts';

/** Pictures are compared at a quarter of their size. */
const SHRINK = 4;
/** Neighbouring frames of one shot stay above this even in a whip pan, different shots stay below. */
const SAME_SHOT = 0.65;

interface Small {
  width: number;
  height: number;
  light: Uint8Array;
}

/**
 * Finds where an edited video changes from one shot to the next.
 *
 * A lot of change alone says little: camera flashes and fast pans change every
 * pixel too. So the pictures before and after are laid over each other in every
 * position. When they fit somewhere, the camera only moved.
 */
export class CutFinder {
  readonly #width: number;
  readonly #height: number;
  readonly #reach: number;
  readonly #shortest: number;
  readonly #changes: number[] = [];
  /** The latest pictures, just enough of them to look both ways. */
  readonly #pictures: Small[] = [];
  readonly #cuts: number[] = [];
  #judged = 1;

  constructor(width: number, height: number, fps: number) {
    this.#width = width;
    this.#height = height;
    this.#reach = Math.max(8, Math.round(fps / 2));
    this.#shortest = fps * 0.2;
  }

  add(light: Uint8Array): void {
    const picture = shrink(light, this.#width, this.#height);
    const last = this.#pictures.at(-1);
    this.#changes.push(last ? averageChange(last.light, picture.light) : 0);
    this.#pictures.push(picture);
    if (this.#pictures.length > 2 * this.#reach + 1) this.#pictures.shift();
    if (this.#changes.length > this.#judged + this.#reach) this.#judge();
  }

  /** Numbers of the frames that start a new shot. */
  end(): number[] {
    while (this.#judged < this.#changes.length) this.#judge();
    return this.#cuts;
  }

  #judge(): void {
    const frame = this.#judged;
    this.#judged += 1;
    const change = this.#changes[frame]!;
    if (change < 6) return;
    const nearby = this.#changes
      .slice(Math.max(1, frame - this.#reach), frame + this.#reach + 1)
      .filter((_, index) => index !== Math.min(this.#reach, frame - 1));
    if (change < 2 * median(nearby) + 3) return;
    if (this.#cuts.length > 0 && frame - this.#cuts.at(-1)! < this.#shortest) return;

    const first = this.#changes.length - this.#pictures.length;
    const at = (index: number) =>
      this.#pictures[Math.max(0, Math.min(this.#pictures.length - 1, index - first))]!;
    // The wider pairs see past a flash, which is gone after a few frames.
    const pairs = [[1, 0], [4, 3], [7, 7]] as const;
    if (pairs.some(([before, after]) => likeness(at(frame - before), at(frame + after)) >= SAME_SHOT)) return;
    this.#cuts.push(frame);
  }
}

function shrink(light: Uint8Array, width: number, height: number): Small {
  const small = { width: Math.floor(width / SHRINK), height: Math.floor(height / SHRINK) };
  const pixels = new Uint8Array(small.width * small.height);
  for (let y = 0; y < small.height; y += 1) {
    for (let x = 0; x < small.width; x += 1) {
      let sum = 0;
      for (let row = 0; row < SHRINK; row += 1) {
        const start = (y * SHRINK + row) * width + x * SHRINK;
        for (let column = 0; column < SHRINK; column += 1) sum += light[start + column]!;
      }
      pixels[y * small.width + x] = sum / (SHRINK * SHRINK);
    }
  }
  return { ...small, light: pixels };
}

/** Correlation of two pictures in the position where they fit best: 1 for the same, 0 for unrelated ones. */
export function likeness(a: Small, b: Small): number {
  const { width, height } = a;
  const [reachX, reachY] = [Math.floor(width * 0.45), Math.floor(height * 0.25)];
  let best = 0;
  let flat = 0;
  for (let dy = -reachY; dy <= reachY; dy += 1) {
    for (let dx = -reachX; dx <= reachX; dx += 1) {
      const [left, right] = [Math.max(0, -dx), Math.min(width, width - dx)];
      const [top, bottom] = [Math.max(0, -dy), Math.min(height, height - dy)];
      let [sumA, sumB, squaresA, squaresB, products] = [0, 0, 0, 0, 0];
      for (let y = top; y < bottom; y += 1) {
        for (let x = left; x < right; x += 1) {
          const p = a.light[y * width + x]!;
          const q = b.light[(y + dy) * width + x + dx]!;
          sumA += p;
          sumB += q;
          squaresA += p * p;
          squaresB += q * q;
          products += p * q;
        }
      }
      const count = (right - left) * (bottom - top);
      const spreadA = squaresA - (sumA * sumA) / count;
      const spreadB = squaresB - (sumB * sumB) / count;
      if (spreadA < 4 * count || spreadB < 4 * count) {
        // Nothing to compare in an empty picture. Two empty ones are alike.
        if (dx === 0 && dy === 0) flat = spreadA < 4 * count && spreadB < 4 * count ? 1 : 0;
        continue;
      }
      best = Math.max(best, (products - (sumA * sumB) / count) / Math.sqrt(spreadA * spreadB));
    }
  }
  return Math.max(best, flat);
}

function averageChange(a: Uint8Array, b: Uint8Array): number {
  let sum = 0;
  for (let index = 0; index < a.length; index += 1) sum += Math.abs(a[index]! - b[index]!);
  return sum / a.length;
}
