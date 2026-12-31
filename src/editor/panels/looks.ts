import { NEUTRAL_LOOK, type Look } from '@/core/document';
import { isSameJson } from '@/core/equal';

/** Colours to start from. Every one of them can be changed further. The shape of the picture is another matter. */
export const LOOKS: ReadonlyArray<{ name: string; look: Look }> = [
  { name: 'Doğal', look: NEUTRAL_LOOK },
  { name: 'Sıcak', look: { ...NEUTRAL_LOOK, temperature: 0.22, saturation: 0.06, contrast: 0.06, highlightHue: 40, highlightTone: 0.12 } },
  { name: 'Soğuk', look: { ...NEUTRAL_LOOK, temperature: -0.2, saturation: -0.1, contrast: 0.1, shadowHue: 215, shadowTone: 0.12 } },
  {
    name: 'Sinema',
    look: {
      ...NEUTRAL_LOOK,
      ...{ contrast: 0.14, highlights: -0.12, saturation: -0.06, vignette: 0.15 },
      ...{ shadowHue: 195, shadowTone: 0.22, highlightHue: 32, highlightTone: 0.16 },
    },
  },
  { name: 'Eski film', look: { ...NEUTRAL_LOOK, temperature: 0.16, saturation: -0.25, fade: 0.4, grain: 0.4, vignette: 0.3 } },
  { name: 'Siyah beyaz', look: { ...NEUTRAL_LOOK, saturation: -1, contrast: 0.2, grain: 0.15 } },
];

export function lookName(look: Look | null): string {
  const colors = { ...(look ?? NEUTRAL_LOOK), letterbox: null };
  return LOOKS.find((one) => isSameJson(one.look, colors))?.name ?? 'Özel';
}
