/** Gives the words of one recogniser the times of another one that listens letter by letter. */

/** A letter, or whatever a token holds, and the second it was heard. */
export interface HeardToken {
  text: string;
  at: number;
}

export interface AlignedWord {
  text: string;
  /** Seconds. Null when nothing that was heard fits this word. */
  start: number | null;
  end: number | null;
  letters: number;
  /** How many of its letters were heard as well. */
  heard: number;
}

/** Plain lower case letters and digits, so accents and capitals do not count as differences. */
export function lettersOf(text: string): string[] {
  const plain = text
    .normalize('NFKD')
    .replace(/\p{M}/gu, '')
    .toLowerCase()
    .replace(/ı/g, 'i');
  return [...plain].filter((letter) => /[\p{L}\p{N}]/u.test(letter));
}

export function alignWords(texts: string[], heard: HeardToken[]): AlignedWord[] {
  const written = texts.flatMap((text, word) => lettersOf(text).map((letter) => ({ letter, word })));
  const spoken = heard.flatMap(({ text, at }) => lettersOf(text).map((letter) => ({ letter, at })));
  const words = texts.map(
    (text): AlignedWord => ({ text, start: null, end: null, letters: lettersOf(text).length, heard: 0 }),
  );
  if (written.length === 0 || spoken.length === 0) return words;

  // Edit distance with a way back: 0 takes both letters, 1 skips a written one, 2 a spoken one.
  const width = spoken.length + 1;
  const steps = new Uint8Array((written.length + 1) * width);
  let above = Float32Array.from({ length: width }, (_, column) => column);
  for (let column = 1; column < width; column += 1) steps[column] = 2;
  for (let row = 1; row <= written.length; row += 1) {
    const current = new Float32Array(width);
    current[0] = row;
    steps[row * width] = 1;
    const { letter } = written[row - 1]!;
    for (let column = 1; column < width; column += 1) {
      const both = above[column - 1]! + (letter === spoken[column - 1]!.letter ? 0 : 1.2);
      const [skipWritten, skipSpoken] = [above[column]! + 1, current[column - 1]! + 1];
      const least = Math.min(both, skipWritten, skipSpoken);
      current[column] = least;
      steps[row * width + column] = least === both ? 0 : least === skipWritten ? 1 : 2;
    }
    above = current;
  }

  /** Position in what was heard, for every written letter that was heard too. */
  const partner = new Int32Array(written.length).fill(-1);
  for (let row = written.length, column = spoken.length; row > 0 || column > 0; ) {
    const step = steps[row * width + column];
    if (step === 0 && written[row - 1]!.letter === spoken[column - 1]!.letter) partner[row - 1] = column - 1;
    if (step !== 2) row -= 1;
    if (step !== 1) column -= 1;
  }
  written.forEach(({ word }, index) => {
    const own = partner[index]!;
    if (own === -1) return;
    // Letters that match by chance stand alone. Real ones come with their neighbours.
    const isReal = [index - 1, index + 1].some((near) => {
      const other = partner[near] ?? -1;
      return other !== -1 && Math.abs(other - own) <= 2 && Math.abs(spoken[other]!.at - spoken[own]!.at) < 0.5;
    });
    if (!isReal) return;
    const target = words[word]!;
    const { at } = spoken[own]!;
    target.heard += 1;
    target.start = target.start === null ? at : Math.min(target.start, at);
    target.end = target.end === null ? at : Math.max(target.end, at);
  });
  return words;
}
