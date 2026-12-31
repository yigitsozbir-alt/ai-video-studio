import type { QuarterTurns } from '../../core/asset.ts';

export interface Size {
  width: number;
  height: number;
}

export type Context = OffscreenCanvasRenderingContext2D;

/** Gives `work` an empty canvas. Safari only gives the memory of one back when it is made small. */
export async function onCanvas<T>({ width, height }: Size, work: (context: Context, canvas: OffscreenCanvas) => T | Promise<T>): Promise<T> {
  const canvas = new OffscreenCanvas(width, height);
  try {
    const context = canvas.getContext('2d');
    if (!context) throw new Error('The browser has no canvas left');
    context.imageSmoothingQuality = 'high';
    return await work(context, canvas);
  } finally {
    canvas.width = 0;
    canvas.height = 0;
  }
}

/** Makes a picture smaller until its longest side fits. */
export function within({ width, height }: Size, longSide: number): Size {
  const scale = Math.min(1, longSide / Math.max(width, height));
  return { width: Math.max(1, Math.round(width * scale)), height: Math.max(1, Math.round(height * scale)) };
}

/** Draws a picture into the rectangle, turned clockwise. The rectangle has the shape of the turned picture. */
export function drawTurned(context: Context, picture: CanvasImageSource, turn: QuarterTurns, { width, height }: Size, left = 0, top = 0): void {
  const [across, down] = turn % 2 === 1 ? [height, width] : [width, height];
  context.save();
  context.translate(left + width / 2, top + height / 2);
  context.rotate((turn * Math.PI) / 2);
  context.drawImage(picture, -across / 2, -down / 2, across, down);
  context.restore();
}
