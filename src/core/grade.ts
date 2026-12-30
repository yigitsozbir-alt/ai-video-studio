import type { ColorCorrection, Look } from './document.ts';
import { clamp } from './time.ts';

export type Rgb = readonly [red: number, green: number, blue: number];

/** Brightness of a colour as the eye sees it (BT.709). */
export const LUMA: Rgb = [0.2126, 0.7152, 0.0722];
export const GAMMA = 2.2;

/** Numbers the shader needs for one set of corrections. */
export interface GradeStage {
  /** Exposure and white balance, applied to linear light. */
  gains: Rgb;
  contrast: number;
  highlights: number;
  shadows: number;
  saturation: number;
}

export interface Tone {
  /** Colour that is mixed in. Its brightness is 0, so it only tints. */
  shadow: Rgb;
  highlight: Rgb;
  fade: number;
}

const luminance = ([red, green, blue]: Rgb): number => red * LUMA[0] + green * LUMA[1] + blue * LUMA[2];

/** Null when nothing changes, so the work can be skipped. */
export function gradeStage(color: ColorCorrection | null): GradeStage | null {
  if (!color) return null;
  const { exposure, contrast, highlights, shadows, temperature, tint, saturation } = color;
  if ([exposure, contrast, highlights, shadows, temperature, tint, saturation].every((value) => value === 0)) return null;
  const balance: Rgb = [
    2 ** (0.45 * temperature + 0.12 * tint),
    2 ** (0.04 * temperature - 0.35 * tint),
    2 ** (-0.55 * temperature + 0.12 * tint),
  ];
  // Changing the colour of the light must not change its brightness.
  const gain = 2 ** exposure / luminance(balance);
  return {
    gains: [balance[0] * gain, balance[1] * gain, balance[2] * gain],
    contrast,
    highlights,
    shadows,
    saturation,
  };
}

/** Fully saturated colour of a hue, without its brightness. */
function tintOf(hue: number, amount: number): Rgb {
  const channel = (offset: number) => clamp(Math.abs(((hue / 60 + offset) % 6) - 3) - 1, 0, 1);
  const color: Rgb = [channel(0), channel(4), channel(2)];
  const brightness = luminance(color);
  return [(color[0] - brightness) * amount, (color[1] - brightness) * amount, (color[2] - brightness) * amount];
}

export function toneOf(look: Look | null): Tone | null {
  if (!look || (look.fade === 0 && look.shadowTone === 0 && look.highlightTone === 0)) return null;
  return {
    shadow: tintOf(look.shadowHue, look.shadowTone * 0.3),
    highlight: tintOf(look.highlightHue, look.highlightTone * 0.3),
    fade: look.fade,
  };
}

/* ------------------------------------------------------------------ */
/* The same steps as in the shader (src/remotion/grade-effect.ts).     */
/* Used to predict what a correction does, and to test the shader.     */
/* ------------------------------------------------------------------ */

export function gradeColor(color: Rgb, stages: (GradeStage | null)[], tone: Tone | null): Rgb {
  let graded = color;
  for (const stage of stages) if (stage) graded = applyStage(graded, stage);
  return tone ? applyTone(graded, tone) : graded;
}

/** Keeps values up to `KNEE` and bends the rest, so brightened highlights do not clip. */
const KNEE = 0.7;

function shoulder(value: number, white: number): number {
  if (white <= 1 || value <= KNEE) return value;
  const slope = (white - KNEE) / (1 - KNEE);
  const u = Math.min(1, (value - KNEE) / (white - KNEE));
  return KNEE + ((1 - KNEE) * slope * u) / (1 + (slope - 1) * u);
}

const PIVOT = 0.45;

export function toneCurve(value: number, { contrast, highlights, shadows }: Omit<GradeStage, 'gains' | 'saturation'>): number {
  let y = clamp(value, 0, 1);
  y += (shadows > 0 ? 1.6 : 0.9) * shadows * y * (1 - y) ** 3;
  y += (highlights < 0 ? 1.6 : 0.9) * highlights * (1 - y) * y ** 3;
  if (contrast < 0) return PIVOT + (y - PIVOT) * (1 + 0.6 * contrast);
  const power = 2 ** (0.9 * contrast);
  return y < PIVOT ? PIVOT * (y / PIVOT) ** power : 1 - (1 - PIVOT) * ((1 - y) / (1 - PIVOT)) ** power;
}

function applyStage(color: Rgb, stage: GradeStage): Rgb {
  const white = Math.max(...stage.gains);
  const [red, green, blue] = color.map(
    (value, index) => shoulder(Math.max(0, value) ** GAMMA * stage.gains[index]!, white) ** (1 / GAMMA),
  ) as [number, number, number];
  const y = Math.max(luminance([red, green, blue]), 1e-4);
  const target = toneCurve(y, stage);
  // Between scaling (keeps the colours rich) and shifting (keeps shadows clean).
  const curved = [red, green, blue].map((value) => 0.65 * value * (target / y) + 0.35 * (value + target - y));
  const spread = clamp(Math.max(...curved) - Math.min(...curved), 0, 1);
  // Pale colours gain more than strong ones, which would turn into flat patches.
  const { saturation } = stage;
  const amount = saturation > 0 ? 1 + 0.9 * saturation * (1 - 0.6 * spread) : 1 + saturation;
  return curved.map((value) => clamp(target + (value - target) * amount, 0, 1)) as unknown as Rgb;
}

const smoothstep = (from: number, to: number, value: number): number => {
  const t = clamp((value - from) / (to - from), 0, 1);
  return t * t * (3 - 2 * t);
};

function applyTone(color: Rgb, { shadow, highlight, fade }: Tone): Rgb {
  const y = clamp(luminance(color), 0, 1);
  const dark = (1 - y) ** 2 * (0.3 + 0.7 * smoothstep(0, 0.12, y));
  const bright = y ** 2 * (1 - 0.6 * smoothstep(0.9, 1, y));
  return color.map((value, index) => {
    const tinted = value + shadow[index]! * dark + highlight[index]! * bright;
    return clamp(0.16 * fade + tinted * (1 - 0.2 * fade), 0, 1);
  }) as unknown as Rgb;
}
