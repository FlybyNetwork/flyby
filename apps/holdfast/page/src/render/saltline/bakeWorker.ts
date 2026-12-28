// Bakes Saltline's texture sets off the page's thread (bake.ts bakeIn): the page would stand still while their shaders compile.
import { LIB, MAIN, NORMAL, SET_DEFS, SETS } from "./glsl.ts";

/** A set's sheets as RGBA bytes, `size` texels square. */
export interface SetPixels {
  size: number;
  albedo: Uint8Array<ArrayBuffer>;
  orm: Uint8Array<ArrayBuffer>;
  normal: Uint8Array<ArrayBuffer>;
}
/** What the worker says: that it is up, then its one answer, the sets or why there are none (`lost`: no context, or a lost one). */
export type Baked = { up: true } | { sets: Record<string, SetPixels> } | { failed: string; lost: boolean };

const VERT =
  "#version 300 es\nin vec2 position; out vec2 vUv;\nvoid main(){ vUv = position * 0.5 + 0.5; gl_Position = vec4(position, 0.0, 1.0); }";

function program(gl: WebGL2RenderingContext, frag: string): WebGLProgram {
  const p = gl.createProgram()!;
  for (const [type, src] of [
    [gl.VERTEX_SHADER, VERT],
    [gl.FRAGMENT_SHADER, `#version 300 es\n${frag}`],
  ] as const) {
    const s = gl.createShader(type)!;
    gl.shaderSource(s, src);
    gl.compileShader(s);
    if (!gl.getShaderParameter(s, gl.COMPILE_STATUS)) throw new Error(`saltline bake: ${gl.getShaderInfoLog(s)}`);
    gl.attachShader(p, s);
  }
  gl.bindAttribLocation(p, 0, "position");
  gl.linkProgram(p);
  if (!gl.getProgramParameter(p, gl.LINK_STATUS)) throw new Error(`saltline bake: ${gl.getProgramInfoLog(p)}`);
  return p;
}

function target(gl: WebGL2RenderingContext, size: number): WebGLTexture {
  const t = gl.createTexture()!;
  gl.bindTexture(gl.TEXTURE_2D, t);
  gl.texStorage2D(gl.TEXTURE_2D, 1, gl.RGBA8, size, size);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.NEAREST);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.NEAREST);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.REPEAT);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.REPEAT);
  return t;
}

/** Bakes every set once; `scale` is Saltline's base size (1024 at full quality). */
function bake(gl: WebGL2RenderingContext, scale: number): Record<string, SetPixels> {
  const quad = gl.createBuffer();
  gl.bindBuffer(gl.ARRAY_BUFFER, quad);
  gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 3, -1, -1, 3]), gl.STATIC_DRAW);
  gl.enableVertexAttribArray(0);
  gl.vertexAttribPointer(0, 2, gl.FLOAT, false, 0, 0);
  const fb = gl.createFramebuffer();
  gl.bindFramebuffer(gl.FRAMEBUFFER, fb);
  const normalProg = program(gl, NORMAL);
  const out: Record<string, SetPixels> = {};
  for (const [name, d] of Object.entries(SET_DEFS)) {
    const size = Math.max(32, Math.round(scale * d.size));
    const prog = program(gl, LIB + SETS[name] + MAIN);
    const mrt = [target(gl, size), target(gl, size), target(gl, size)];
    mrt.forEach((t, i) => gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0 + i, gl.TEXTURE_2D, t, 0));
    gl.drawBuffers([gl.COLOR_ATTACHMENT0, gl.COLOR_ATTACHMENT1, gl.COLOR_ATTACHMENT2]);
    gl.viewport(0, 0, size, size);
    gl.useProgram(prog);
    const p = d.p ?? [];
    gl.uniform4f(gl.getUniformLocation(prog, "uP"), p[0] ?? 0, p[1] ?? 0, p[2] ?? 0, p[3] ?? 0);
    gl.uniform1f(gl.getUniformLocation(prog, "uSeed"), 0);
    gl.uniform1f(gl.getUniformLocation(prog, "uTexel"), 1 / size);
    gl.drawArrays(gl.TRIANGLES, 0, 3);
    const read = (i: number) => {
      const px = new Uint8Array(size * size * 4);
      gl.readBuffer(gl.COLOR_ATTACHMENT0 + i);
      gl.readPixels(0, 0, size, size, gl.RGBA, gl.UNSIGNED_BYTE, px);
      return px;
    };
    const albedo = read(0),
      orm = read(1);
    // Height (two bytes) to a normal map, into the first target, which is read already.
    gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT1, gl.TEXTURE_2D, null, 0);
    gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT2, gl.TEXTURE_2D, null, 0);
    gl.drawBuffers([gl.COLOR_ATTACHMENT0]);
    gl.useProgram(normalProg);
    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D, mrt[2]);
    gl.uniform1i(gl.getUniformLocation(normalProg, "tH"), 0);
    gl.uniform1f(gl.getUniformLocation(normalProg, "uTexel"), 1 / size);
    gl.uniform2f(
      gl.getUniformLocation(normalProg, "uK"),
      (d.bump * 0.001 * size) / d.tile[0],
      (d.bump * 0.001 * size) / d.tile[1],
    );
    gl.drawArrays(gl.TRIANGLES, 0, 3);
    const normal = read(0);
    for (const t of mrt) gl.deleteTexture(t);
    gl.deleteProgram(prog);
    out[name] = { size, albedo, orm, normal };
  }
  // A lost context reads back black, with no error.
  if (gl.isContextLost()) throw new Error("context lost");
  gl.getExtension("WEBGL_lose_context")?.loseContext();
  return out;
}

const scope = self as unknown as {
  onmessage: (() => void) | null;
  postMessage(m: Baked, transfer?: Transferable[]): void;
};
// The context is asked for as the worker starts, the bake waits for the page's word (bake.ts bakeIn).
const gl = new OffscreenCanvas(1, 1).getContext("webgl2", { antialias: false, depth: false });
scope.onmessage = () => {
  try {
    if (!gl) throw new Error("no WebGL2 context");
    const sets = bake(gl, 1024);
    scope.postMessage(
      { sets },
      Object.values(sets).flatMap((s) => [s.albedo.buffer, s.orm.buffer, s.normal.buffer]),
    );
  } catch (e) {
    scope.postMessage({ failed: e instanceof Error ? e.message : String(e), lost: !gl || gl.isContextLost() });
  }
};
scope.postMessage({ up: true });
