import '@fontsource-variable/caveat';
import '@fontsource-variable/ibm-plex-sans';
import '@fontsource-variable/montserrat';
import '@fontsource-variable/oswald';
import '@fontsource-variable/playfair-display';
import '@fontsource/bebas-neue/400.css';
import '@fontsource/space-mono/400.css';
import '@fontsource/space-mono/700.css';
import type { FontId, ProjectDocument, TextStyle } from '../core/document.ts';

interface Font {
  family: string;
  lightest: number;
  heaviest: number;
  /** Small letters look like capitals, but without the dot of the Turkish İ. */
  hasOnlyCapitals?: true;
}

const FONTS: Record<FontId, Font> = {
  plex: { family: "'IBM Plex Sans Variable', sans-serif", lightest: 100, heaviest: 700 },
  montserrat: { family: "'Montserrat Variable', sans-serif", lightest: 100, heaviest: 900 },
  oswald: { family: "'Oswald Variable', sans-serif", lightest: 200, heaviest: 700 },
  bebas: { family: "'Bebas Neue', sans-serif", lightest: 400, heaviest: 400, hasOnlyCapitals: true },
  playfair: { family: "'Playfair Display Variable', serif", lightest: 400, heaviest: 900 },
  caveat: { family: "'Caveat Variable', cursive", lightest: 400, heaviest: 700 },
  mono: { family: "'Space Mono', monospace", lightest: 400, heaviest: 700 },
};

export interface FontFace {
  fontFamily: string;
  fontWeight: number;
}

export function fontFace(font: FontId, weight: number): FontFace {
  const { family, lightest, heaviest } = FONTS[font];
  return { fontFamily: family, fontWeight: Math.min(heaviest, Math.max(lightest, weight)) };
}

/** Weights that make a difference. */
export function weightsOf(font: FontId): { lightest: number; heaviest: number; step: number } {
  const { lightest, heaviest } = FONTS[font];
  // This one has two files, all others can be drawn in any weight.
  return { lightest, heaviest, step: font === 'mono' ? 300 : 100 };
}

export const hasOnlyCapitals = (font: FontId): boolean => FONTS[font].hasOnlyCapitals === true;

/** The text as it is drawn. */
export function toDisplay(text: string, style: Pick<TextStyle, 'font' | 'uppercase'>, language: string): string {
  return style.uppercase || FONTS[style.font].hasOnlyCapitals ? text.toLocaleUpperCase(language) : text;
}

interface FontUse {
  /** In the notation of the CSS font property. */
  font: string;
  text: string;
}

/** Every font the document needs, with the characters it draws. */
export function usedFonts({ tracks, captions, settings: { language } }: ProjectDocument): FontUse[] {
  const uses = new Map<string, Set<string>>();
  const add = (style: Pick<TextStyle, 'font' | 'weight' | 'uppercase'>, text: string) => {
    const face = fontFace(style.font, style.weight);
    const key = `${face.fontWeight} 32px ${face.fontFamily}`;
    const characters = uses.get(key) ?? new Set();
    for (const character of toDisplay(text, style, language)) characters.add(character);
    uses.set(key, characters);
  };
  for (const clip of tracks.flatMap((track) => track.clips)) {
    if (clip.kind === 'text') add(clip.style, clip.text);
  }
  if (captions && !captions.hidden) for (const line of captions.lines) add(captions.style, line.text);
  return Array.from(uses, ([font, characters]) => ({ font, text: [...characters].toSorted().join('') }));
}

/** Loads exactly the font files that hold these characters. */
export async function loadFonts(uses: FontUse[]): Promise<void> {
  await Promise.all(uses.map(({ font, text }) => document.fonts.load(font, text)));
}
