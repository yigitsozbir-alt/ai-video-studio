import { shaderEffect } from './shader-effect.ts';

/** A broken signal: strips jump sideways and the colours come apart. */

export interface GlitchParams {
  /** 0 to 1. */
  amount: number;
  /** Another number gives another pattern. */
  seed: number;
}

const FRAGMENT = `#version 300 es
precision highp float;
in vec2 vUv;
out vec4 fragColor;
uniform sampler2D uSource;
uniform float uAmount;
uniform float uSeed;

float hash(float cell, float salt) {
  vec3 p = fract(vec3(cell, uSeed, salt) * vec3(0.1031, 0.1030, 0.0973));
  p += dot(p, p.yzx + 33.33);
  return fract((p.x + p.y) * p.z);
}

// How far the strip at this height has moved, as a fraction of the width.
float jump(float y, float strips, float share, float reach, float salt) {
  float strip = floor(y * strips + hash(0.0, salt) * 7.0);
  return hash(strip, salt) < share * uAmount ? (hash(strip, salt + 1.7) - 0.5) * 2.0 * reach : 0.0;
}

void main() {
  float x = vUv.x + jump(vUv.y, 7.0, 0.45, 0.14, 3.0) * uAmount + jump(vUv.y, 38.0, 0.3, 0.07, 11.0) * uAmount;
  float split = (0.004 + 0.016 * hash(floor(vUv.y * 5.0), 23.0)) * uAmount;
  vec4 left = texture(uSource, vec2(fract(x - split), vUv.y));
  vec4 middle = texture(uSource, vec2(fract(x), vUv.y));
  vec4 right = texture(uSource, vec2(fract(x + split), vUv.y));
  vec3 color = vec3(left.r, middle.g, right.b);
  float flash = hash(floor(vUv.y * 11.0), 41.0) < 0.12 * uAmount ? 1.35 : 1.0;
  fragColor = vec4(min(color * flash, vec3(middle.a)), middle.a);
}`;

export const glitchEffect = shaderEffect<GlitchParams>('studio/glitch', FRAGMENT, (gl, uniform, { amount, seed }) => {
  gl.uniform1f(uniform('uAmount'), amount);
  gl.uniform1f(uniform('uSeed'), seed);
});
