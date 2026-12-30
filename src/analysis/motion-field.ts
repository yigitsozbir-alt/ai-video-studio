/** How the picture moved between two frames. Distances are fractions of the picture width. */
export interface FrameMotion {
  /** The whole picture, which is the movement of the camera with its sign turned around. */
  x: number;
  y: number;
  /** Growth of the picture, 0.01 is one percent. */
  zoom: number;
  /** Average movement of what moves differently from the whole picture. */
  action: number;
}

const BLOCK = 16;
/** Pixels a block may move between two frames. */
const REACH = 7;
/** Blocks with less detail than this look the same everywhere. */
const LEAST_DETAIL = 5;

/** Compares two pictures of the same size, given as one byte of brightness per pixel. */
export function motionBetween(
  before: Uint8Array,
  after: Uint8Array,
  width: number,
  height: number,
  guess: FrameMotion | null,
): FrameMotion {
  const across = Math.floor((width - 2) / BLOCK);
  const down = Math.floor((height - 2) / BLOCK);
  const [left, top] = [(width - across * BLOCK) >> 1, (height - down * BLOCK) >> 1];
  const start = guess ? [Math.round(guess.x * width), Math.round(guess.y * width)] : [0, 0];
  const found: Array<{ cx: number; cy: number; dx: number; dy: number }> = [];

  for (let row = 0; row < down; row += 1) {
    for (let column = 0; column < across; column += 1) {
      const x = left + column * BLOCK;
      const y = top + row * BLOCK;
      if (detailOf(before, width, x, y) < LEAST_DETAIL) continue;
      const move = follow(before, after, width, height, x, y, start as [number, number]);
      if (move) found.push({ cx: x + BLOCK / 2 - width / 2, cy: y + BLOCK / 2 - height / 2, dx: move[0], dy: move[1] });
    }
  }
  if (found.length < 4) return { x: 0, y: 0, zoom: 0, action: 0 };

  const x = median(found.map(({ dx }) => dx));
  const y = median(found.map(({ dy }) => dy));
  // Under a zoom every block moves away from the centre, the further out the more.
  const growth = found.map(({ cx, cy, dx, dy }) => ((dx - x) * cx + (dy - y) * cy) / (cx * cx + cy * cy));
  const zoom = median(growth);
  let action = 0;
  for (const { cx, cy, dx, dy } of found) {
    action += Math.max(0, Math.hypot(dx - x - zoom * cx, dy - y - zoom * cy) - 0.25);
  }
  return { x: x / width, y: y / width, zoom, action: action / found.length / width };
}

/** Average distance from the mean, on every second pixel. */
function detailOf(picture: Uint8Array, width: number, x: number, y: number): number {
  let sum = 0;
  for (let row = 0; row < BLOCK; row += 2) {
    for (let column = 0; column < BLOCK; column += 2) sum += picture[(y + row) * width + x + column]!;
  }
  const mean = sum / 64;
  let detail = 0;
  for (let row = 0; row < BLOCK; row += 2) {
    for (let column = 0; column < BLOCK; column += 2) detail += Math.abs(picture[(y + row) * width + x + column]! - mean);
  }
  return detail / 64;
}

/** Finds a block of the first picture in the second one, in steps of 4, 2 and 1 pixels and then in between. */
function follow(
  before: Uint8Array,
  after: Uint8Array,
  width: number,
  height: number,
  x: number,
  y: number,
  start: [number, number],
): [number, number] | null {
  const cost = (dx: number, dy: number, limit = Infinity): number => {
    if (x + dx < 0 || y + dy < 0 || x + dx + BLOCK > width || y + dy + BLOCK > height) return Infinity;
    let sum = 0;
    for (let row = 0; row < BLOCK; row += 1) {
      const a = (y + row) * width + x;
      const b = (y + dy + row) * width + x + dx;
      // Every second pixel, in a chequered pattern.
      for (let column = row & 1; column < BLOCK; column += 2) sum += Math.abs(before[a + column]! - after[b + column]!);
      if (sum >= limit) return Infinity;
    }
    return sum;
  };

  let [dx, dy] = [0, 0];
  let best = cost(0, 0);
  if (start[0] !== 0 || start[1] !== 0) {
    const moved = cost(start[0], start[1], best);
    if (moved < best) [dx, dy, best] = [start[0], start[1], moved];
  }
  for (let step = 4; step >= 1; step >>= 1) {
    const [centerX, centerY] = [dx, dy];
    for (let sy = -step; sy <= step; sy += step) {
      for (let sx = -step; sx <= step; sx += step) {
        if ((sx === 0 && sy === 0) || Math.abs(centerX + sx - start[0]) > REACH || Math.abs(centerY + sy - start[1]) > REACH) continue;
        const candidate = cost(centerX + sx, centerY + sy, best);
        if (candidate < best) [dx, dy, best] = [centerX + sx, centerY + sy, candidate];
      }
    }
  }
  // Nothing in reach looks similar: the block is new, hidden, or moved too far.
  if (best > 128 * 40) return null;
  return [dx + between(cost(dx - 1, dy), best, cost(dx + 1, dy)), dy + between(cost(dx, dy - 1), best, cost(dx, dy + 1))];
}

/** Lowest point of a parabola through three costs, between -0.5 and 0.5. */
function between(before: number, middle: number, after: number): number {
  const curve = before - 2 * middle + after;
  if (!Number.isFinite(curve) || curve <= 0) return 0;
  return Math.max(-0.5, Math.min(0.5, (before - after) / (2 * curve)));
}

export function median(values: number[]): number {
  if (values.length === 0) return 0;
  const sorted = values.toSorted((a, b) => a - b);
  const middle = sorted.length >> 1;
  return sorted.length % 2 === 1 ? sorted[middle]! : (sorted[middle - 1]! + sorted[middle]!) / 2;
}
