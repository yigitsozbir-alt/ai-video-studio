import type { EffectDescriptor } from 'remotion';
import type { ColorCorrection, Look } from '../core/document.ts';
import { GAMMA, gradeStage, LUMA, toneOf, type GradeStage, type Tone } from '../core/grade.ts';
import { shaderEffect } from './shader-effect.ts';

/**
 * Colour correction of the clip and look of the film in one pass on the
 * graphics card. CSS filters do less and take several times longer to export.
 */

/** Maps a point of the picture (0 to 1 from the top left) to a point of the canvas. */
export type CanvasMap = readonly [xx: number, xy: number, yx: number, yy: number, x: number, y: number];

export interface GradeParams {
  clip: GradeStage | null;
  film: GradeStage | null;
  tone: Tone | null;
  vignette: number;
  grain: number;
  canvas: CanvasMap;
  /** Size of the canvas in grains. */
  grains: readonly [number, number];
  frame: number;
}

const FRAGMENT = `#version 300 es
precision highp float;
in vec2 vUv;
out vec4 fragColor;
uniform sampler2D uSource;
uniform vec3 uGains[2];
uniform vec4 uCurve[2];
uniform bool uStage[2];
uniform bool uTone;
uniform vec3 uShadow;
uniform vec3 uHighlight;
uniform float uFade;
uniform float uVignette;
uniform float uGrain;
uniform vec4 uCanvas;
uniform vec2 uOrigin;
uniform vec2 uGrains;
uniform float uFrame;

const vec3 LUMA = vec3(${LUMA.join(', ')});
const float KNEE = 0.7;
const float PIVOT = 0.45;

vec3 shoulder(vec3 value, float white) {
  if (white <= 1.0) return value;
  float slope = (white - KNEE) / (1.0 - KNEE);
  vec3 u = clamp((value - KNEE) / (white - KNEE), 0.0, 1.0);
  vec3 bent = KNEE + (1.0 - KNEE) * slope * u / (1.0 + (slope - 1.0) * u);
  return mix(value, bent, step(KNEE, value));
}

// x: contrast, y: highlights, z: shadows, w: saturation
float toneCurve(float value, vec4 curve) {
  float y = clamp(value, 0.0, 1.0);
  y += (curve.z > 0.0 ? 1.6 : 0.9) * curve.z * y * pow(1.0 - y, 3.0);
  y += (curve.y < 0.0 ? 1.6 : 0.9) * curve.y * (1.0 - y) * pow(y, 3.0);
  if (curve.x < 0.0) return PIVOT + (y - PIVOT) * (1.0 + 0.6 * curve.x);
  float power = exp2(0.9 * curve.x);
  return y < PIVOT
    ? PIVOT * pow(max(y, 0.0) / PIVOT, power)
    : 1.0 - (1.0 - PIVOT) * pow(max(1.0 - y, 0.0) / (1.0 - PIVOT), power);
}

vec3 grade(vec3 color, vec3 gains, vec4 curve) {
  float white = max(gains.r, max(gains.g, gains.b));
  vec3 c = pow(shoulder(pow(max(color, 0.0), vec3(${GAMMA.toFixed(1)})) * gains, white), vec3(1.0 / ${GAMMA.toFixed(1)}));
  float y = max(dot(c, LUMA), 1e-4);
  float target = toneCurve(y, curve);
  c = 0.65 * c * (target / y) + 0.35 * (c + target - y);
  float spread = clamp(max(c.r, max(c.g, c.b)) - min(c.r, min(c.g, c.b)), 0.0, 1.0);
  float amount = curve.w > 0.0 ? 1.0 + 0.9 * curve.w * (1.0 - 0.6 * spread) : 1.0 + curve.w;
  return clamp(target + (c - target) * amount, 0.0, 1.0);
}

float hash(vec2 cell, float seed) {
  vec3 p = fract(vec3(cell.xyx + seed * 17.17) * vec3(0.1031, 0.1030, 0.0973));
  p += dot(p, p.yzx + 33.33);
  return fract((p.x + p.y) * p.z);
}

void main() {
  vec4 source = texture(uSource, vUv);
  if (source.a <= 0.001) {
    fragColor = vec4(0.0);
    return;
  }
  vec3 color = source.rgb / source.a;
  if (uStage[0]) color = grade(color, uGains[0], uCurve[0]);
  if (uStage[1]) color = grade(color, uGains[1], uCurve[1]);
  if (uTone) {
    float y = clamp(dot(color, LUMA), 0.0, 1.0);
    float dark = pow(1.0 - y, 2.0) * (0.3 + 0.7 * smoothstep(0.0, 0.12, y));
    float bright = y * y * (1.0 - 0.6 * smoothstep(0.9, 1.0, y));
    color = clamp(0.16 * uFade + (color + uShadow * dark + uHighlight * bright) * (1.0 - 0.2 * uFade), 0.0, 1.0);
  }
  if (uVignette > 0.0 || uGrain > 0.0) {
    vec2 uv = vec2(vUv.x, 1.0 - vUv.y);
    vec2 canvas = vec2(dot(uCanvas.xy, uv), dot(uCanvas.zw, uv)) + uOrigin;
    float edge = smoothstep(0.55, 1.5, length((canvas - 0.5) * 2.0));
    color *= 1.0 - uVignette * 0.8 * edge;
    vec2 cell = canvas * uGrains;
    // Two layers of cells, so the grain is soft and has no visible raster.
    float noise = hash(floor(cell), uFrame) + hash(floor(cell * 0.6 + 7.3), uFrame + 0.5) - 1.0;
    float y = dot(color, LUMA);
    color = clamp(color + noise * uGrain * 0.09 * (0.35 + 2.6 * y * (1.0 - y)), 0.0, 1.0);
  }
  fragColor = vec4(color * source.a, source.a);
}`;

const effect = shaderEffect<GradeParams>('studio/grade', FRAGMENT, (gl, uniform, params) => {
  const stages = [params.clip, params.film];
  gl.uniform1iv(uniform('uStage'), stages.map((stage) => (stage ? 1 : 0)));
  gl.uniform3fv(uniform('uGains'), stages.flatMap((stage) => stage?.gains ?? [1, 1, 1]));
  gl.uniform4fv(
    uniform('uCurve'),
    stages.flatMap((stage) =>
      stage ? [stage.contrast, stage.highlights, stage.shadows, stage.saturation] : [0, 0, 0, 0],
    ),
  );
  gl.uniform1i(uniform('uTone'), params.tone ? 1 : 0);
  gl.uniform3fv(uniform('uShadow'), params.tone?.shadow ?? [0, 0, 0]);
  gl.uniform3fv(uniform('uHighlight'), params.tone?.highlight ?? [0, 0, 0]);
  gl.uniform1f(uniform('uFade'), params.tone?.fade ?? 0);
  gl.uniform1f(uniform('uVignette'), params.vignette);
  gl.uniform1f(uniform('uGrain'), params.grain);
  gl.uniform4fv(uniform('uCanvas'), params.canvas.slice(0, 4));
  gl.uniform2fv(uniform('uOrigin'), params.canvas.slice(4));
  gl.uniform2fv(uniform('uGrains'), params.grains);
  // The noise repeats after a while. Large numbers would lose their fraction in the shader.
  gl.uniform1f(uniform('uFrame'), params.frame % 997);
});

/** Null when the picture stays as it is. */
export function gradeEffect(
  color: ColorCorrection | null,
  look: Look | null,
  place: Pick<GradeParams, 'canvas' | 'grains' | 'frame'>,
): EffectDescriptor<unknown> | null {
  const [clip, film, tone] = [gradeStage(color), gradeStage(look), toneOf(look)];
  const [vignette, grain] = [look?.vignette ?? 0, look?.grain ?? 0];
  if (!clip && !film && !tone && vignette === 0 && grain === 0) return null;
  // Without grain nothing depends on the frame, so the picture need not be drawn again.
  return effect({ clip, film, tone, vignette, grain, ...place, frame: grain > 0 ? place.frame : 0 });
}
