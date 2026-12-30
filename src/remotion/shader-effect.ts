import { createEffect, createEffectImplementation, type EffectDescriptor } from 'remotion';

/** Effects made of a single WebGL 2 fragment shader. It gets the picture as `uSource` and its position as `vUv`. */

const VERTEX = `#version 300 es
in vec2 aPos;
out vec2 vUv;
void main() {
  vUv = aPos * 0.5 + 0.5;
  gl_Position = vec4(aPos, 0.0, 1.0);
}`;

type Uniform = (name: string) => WebGLUniformLocation | null;

interface State {
  gl: WebGL2RenderingContext;
  program: WebGLProgram;
  array: WebGLVertexArrayObject;
  buffer: WebGLBuffer;
  texture: WebGLTexture;
  uniform: Uniform;
}

function setup(target: HTMLCanvasElement, name: string, fragment: string): State {
  const gl = target.getContext('webgl2', { premultipliedAlpha: true, alpha: true, preserveDrawingBuffer: true });
  if (!gl) throw new Error('WebGL 2 is not available');
  const program = gl.createProgram();
  for (const [type, source] of [
    [gl.VERTEX_SHADER, VERTEX],
    [gl.FRAGMENT_SHADER, fragment],
  ] as const) {
    const shader = gl.createShader(type);
    if (!shader) throw new Error('Could not create a shader');
    gl.shaderSource(shader, source);
    gl.compileShader(shader);
    if (!gl.getShaderParameter(shader, gl.COMPILE_STATUS)) {
      throw new Error(`Shader ${name}: ${gl.getShaderInfoLog(shader) ?? 'unknown error'}`);
    }
    gl.attachShader(program, shader);
    // Freed together with the program.
    gl.deleteShader(shader);
  }
  gl.bindAttribLocation(program, 0, 'aPos');
  gl.linkProgram(program);
  if (!gl.getProgramParameter(program, gl.LINK_STATUS)) {
    throw new Error(`Program ${name}: ${gl.getProgramInfoLog(program) ?? 'unknown error'}`);
  }

  const array = gl.createVertexArray();
  gl.bindVertexArray(array);
  const buffer = gl.createBuffer();
  gl.bindBuffer(gl.ARRAY_BUFFER, buffer);
  gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 3, -1, -1, 3]), gl.STATIC_DRAW);
  gl.enableVertexAttribArray(0);
  gl.vertexAttribPointer(0, 2, gl.FLOAT, false, 0, 0);

  const texture = gl.createTexture();
  gl.bindTexture(gl.TEXTURE_2D, texture);
  for (const filter of [gl.TEXTURE_MIN_FILTER, gl.TEXTURE_MAG_FILTER]) {
    gl.texParameteri(gl.TEXTURE_2D, filter, gl.LINEAR);
  }
  for (const wrap of [gl.TEXTURE_WRAP_S, gl.TEXTURE_WRAP_T]) gl.texParameteri(gl.TEXTURE_2D, wrap, gl.CLAMP_TO_EDGE);

  const locations = new Map<string, WebGLUniformLocation | null>();
  const uniform: Uniform = (uniformName) => {
    let location = locations.get(uniformName);
    if (location === undefined) {
      location = gl.getUniformLocation(program, uniformName);
      locations.set(uniformName, location);
    }
    return location;
  };
  return { gl, program, array, buffer, texture, uniform };
}

export function shaderEffect<Params extends object>(
  name: string,
  fragment: string,
  setUniforms: (gl: WebGL2RenderingContext, uniform: Uniform, params: Params) => void,
): (params: Params) => EffectDescriptor<unknown> {
  const implementation = createEffectImplementation<Params, State>({
    setup: (target) => setup(target, name, fragment),
    apply({ source, state, params, width, height, flipSourceY }) {
      const { gl, uniform } = state;
      gl.viewport(0, 0, width, height);
      gl.clearColor(0, 0, 0, 0);
      gl.clear(gl.COLOR_BUFFER_BIT);
      gl.disable(gl.BLEND);
      gl.activeTexture(gl.TEXTURE0);
      gl.bindTexture(gl.TEXTURE_2D, state.texture);
      gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, true);
      gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, flipSourceY);
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, source as TexImageSource);
      gl.useProgram(state.program);
      gl.uniform1i(uniform('uSource'), 0);
      setUniforms(gl, uniform, params);
      gl.bindVertexArray(state.array);
      gl.drawArrays(gl.TRIANGLES, 0, 3);
      gl.bindVertexArray(null);
      gl.bindTexture(gl.TEXTURE_2D, null);
    },
    cleanup({ gl, program, array, buffer, texture }) {
      gl.deleteTexture(texture);
      gl.deleteBuffer(buffer);
      gl.deleteProgram(program);
      gl.deleteVertexArray(array);
    },
  });
  const effect = createEffect<Params, State>({
    type: name,
    label: `${name}()`,
    documentationLink: null,
    calculateKey: (params) => JSON.stringify(params),
    implementations: { webgl2: implementation },
    schema: {},
    validateParams: () => {},
  });
  return (params) => effect(params);
}
