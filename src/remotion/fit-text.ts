import type { FontId } from '../core/document.ts';
import { fontFace } from './fonts.ts';

interface TextBlock {
  /** As it is drawn, with the line breaks somebody typed. */
  text: string;
  font: FontId;
  weight: number;
  /** Pixels. */
  size: number;
  /** Em. */
  spacing: number;
  lineHeight: number;
}

export interface FittedText {
  size: number;
  /** Text with a line break wherever a line ends. */
  text: string;
  /** Pixels. */
  width: number;
}

let measuring: CanvasRenderingContext2D | null | undefined;

function measure(text: string, { font, weight, size }: Pick<TextBlock, 'font' | 'weight' | 'size'>): TextMetrics | null {
  measuring ??= document.createElement('canvas').getContext('2d');
  if (!measuring) return null;
  const face = fontFace(font, weight);
  measuring.font = `${face.fontWeight} ${size}px ${face.fontFamily}`;
  return measuring.measureText(text);
}

function widthOf(text: string, block: TextBlock): number {
  const width = measure(text, block)?.width ?? text.length * block.size * 0.6;
  return width + text.length * block.spacing * block.size;
}

/** Height of the area behind the letters of a font that a background fills, as a multiple of their size. */
export function backgroundHeight(font: FontId, weight: number): number {
  const size = 100;
  const { fontBoundingBoxAscent: above = Number.NaN, fontBoundingBoxDescent: below = Number.NaN } = measure('x', { font, weight, size }) ?? {};
  return (above + below) / size || 1.3;
}

/** Fills one line after the other. */
function wrap(paragraph: string, block: TextBlock, width: number): string[] {
  const lines: string[] = [];
  for (const word of paragraph.split(' ')) {
    const longer = lines.length > 0 ? `${lines.at(-1)} ${word}` : word;
    if (lines.length > 0 && widthOf(longer, block) <= width) lines[lines.length - 1] = longer;
    else lines.push(word);
  }
  return lines;
}

/** As few lines as possible, and all of them about equally long. */
function balance(paragraph: string, block: TextBlock, width: number): string[] {
  const greedy = wrap(paragraph, block, width);
  if (greedy.length === 1) return greedy;
  let [narrow, wide] = [0, width];
  for (let round = 0; round < 7; round += 1) {
    const middle = (narrow + wide) / 2;
    const lines = wrap(paragraph, block, middle);
    const fits = lines.length === greedy.length && lines.every((line) => widthOf(line, block) <= middle);
    if (fits) wide = middle;
    else narrow = middle;
  }
  return wrap(paragraph, block, wide);
}

/**
 * Breaks a text into lines at the wished size, or at the largest one at which
 * every word fits and the block is not too tall. Lines are decided here and not
 * by the browser, so they stay the same while letters move.
 */
export function fitText(block: TextBlock, width: number, height: number): FittedText {
  const longest = Math.max(1, ...block.text.split(/\s+/).map((word) => widthOf(word, block)));
  let size = block.size * Math.min(1, width / longest);
  const linesAt = (candidate: number) =>
    block.text.split('\n').flatMap((paragraph) => balance(paragraph, { ...block, size: candidate }, width));
  let lines = linesAt(size);
  while (size > 8 && lines.length * size * block.lineHeight > height) {
    size *= 0.94;
    lines = linesAt(size);
  }
  return { size, text: lines.join('\n'), width: Math.max(...lines.map((line) => widthOf(line, { ...block, size }))) };
}
