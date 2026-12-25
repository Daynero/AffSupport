import type { WallCamera } from './camera';
import { SQRT3 } from './math';
import { CELL_FRAGMENT, CELL_VERTEX, HALO_FRAGMENT, HALO_VERTEX } from './shaders';
import type { CellTexture, WallTextures } from './textures';
import type { WallCell } from './types';

/** A cell with everything its draw call needs. */
export interface DrawnCell extends WallCell {
  texture: CellTexture | null;
  /** How far it stands out of the plane before it is lifted. */
  readonly relief: number;
  /** Its own random number: the tilt of its glass. */
  readonly seed: number;
}

export interface WallFrame {
  time: number;
  cam: WallCamera;
  matrix: Float32Array;
  eye: readonly [number, number, number];
  look: readonly [saturation: number, lightness: number];
  cells: readonly DrawnCell[];
  /** Cells that give light, the strongest first. */
  lights: readonly WallCell[];
}

export interface WallRenderer {
  /** Whether the shaders are ready. Throws if they did not compile. */
  ready(): boolean;
  draw(frame: WallFrame, textures: WallTextures): void;
  dispose(): void;
}

type Uniforms = Record<string, WebGLUniformLocation | null>;

interface Program {
  readonly program: WebGLProgram;
  /** Empty until the program is ready. */
  uniforms: Uniforms;
  ready(): boolean;
}

/** Lights the shader knows, and soft halos drawn around the strongest cells. */
const LIGHTS = 4;
const HALOS = 6;
/** The light of a quiet cell. */
const HONEY_GLOW = [1, 0.62, 0.22] as const;
/** Below this radius on the screen the walls of a cell cannot be seen. */
const FLAT_RADIUS = 14;
const FACE_VERTICES = 18;
const CELL_VERTICES = 54;
const BACK_LIMIT = 512;

/** A six-sided prism, position and normal per vertex: the face as a fan, then the walls. */
function prism(): Float32Array {
  const corner = (i: number) => [Math.sin((i * Math.PI) / 3), Math.cos((i * Math.PI) / 3)];
  const data: number[] = [];
  for (let i = 0; i < 6; i++) {
    data.push(0, 0, 0, 0, 0, 1, ...corner(i), 0, 0, 0, 1, ...corner(i + 1), 0, 0, 0, 1);
  }
  for (let i = 0; i < 6; i++) {
    const a = corner(i);
    const b = corner(i + 1);
    const normal = [(a[0] + b[0]) / SQRT3, (a[1] + b[1]) / SQRT3, 0];
    const quad: [number[], number][] = [
      [a, 0],
      [a, 1],
      [b, 0],
      [b, 0],
      [a, 1],
      [b, 1]
    ];
    for (const [point, depth] of quad) data.push(...point, depth, ...normal);
  }
  return new Float32Array(data);
}

/**
 * The graphics card builds the shaders on its own thread, so the page does not freeze at the
 * start: the state is asked once a frame.
 */
function createProgram(
  gl: WebGL2RenderingContext,
  parallel: KHR_parallel_shader_compile | null,
  vertex: string,
  fragment: string
): Program {
  const program = gl.createProgram();
  const shaders = (
    [
      [gl.VERTEX_SHADER, vertex],
      [gl.FRAGMENT_SHADER, fragment]
    ] as const
  ).map(([type, source]) => {
    const shader = gl.createShader(type);
    if (!shader) throw new Error('The wall could not create a shader');
    gl.shaderSource(shader, source);
    gl.compileShader(shader);
    gl.attachShader(program, shader);
    return shader;
  });
  gl.bindAttribLocation(program, 0, 'a');
  gl.bindAttribLocation(program, 1, 'n');
  gl.linkProgram(program);
  let done = false;
  const result: Program = {
    program,
    uniforms: {},
    ready() {
      if (done) return true;
      if (parallel && !gl.getProgramParameter(program, parallel.COMPLETION_STATUS_KHR)) {
        return false;
      }
      if (!gl.getProgramParameter(program, gl.LINK_STATUS)) {
        const logs = [gl.getProgramInfoLog(program), ...shaders.map(s => gl.getShaderInfoLog(s))];
        throw new Error(`The wall's shaders failed: ${logs.filter(Boolean).join(' ')}`);
      }
      const count: number = gl.getProgramParameter(program, gl.ACTIVE_UNIFORMS);
      for (let i = 0; i < count; i++) {
        const name = gl.getActiveUniform(program, i)?.name.replace('[0]', '');
        if (name) result.uniforms[name] = gl.getUniformLocation(program, name);
      }
      for (const shader of shaders) gl.deleteShader(shader);
      done = true;
      return true;
    }
  };
  if (!parallel) result.ready();
  return result;
}

export function createRenderer(
  gl: WebGL2RenderingContext,
  options: { waitForShaders: boolean }
): WallRenderer {
  const parallel = options.waitForShaders ? null : gl.getExtension('KHR_parallel_shader_compile');
  const cellProgram = createProgram(gl, parallel, CELL_VERTEX, CELL_FRAGMENT);
  const haloProgram = createProgram(gl, parallel, HALO_VERTEX, HALO_FRAGMENT);

  const cellArray = gl.createVertexArray();
  const cellBuffer = gl.createBuffer();
  gl.bindVertexArray(cellArray);
  gl.bindBuffer(gl.ARRAY_BUFFER, cellBuffer);
  gl.bufferData(gl.ARRAY_BUFFER, prism(), gl.STATIC_DRAW);
  gl.enableVertexAttribArray(0);
  gl.vertexAttribPointer(0, 3, gl.FLOAT, false, 24, 0);
  gl.enableVertexAttribArray(1);
  gl.vertexAttribPointer(1, 3, gl.FLOAT, false, 24, 12);

  const haloArray = gl.createVertexArray();
  const haloBuffer = gl.createBuffer();
  gl.bindVertexArray(haloArray);
  gl.bindBuffer(gl.ARRAY_BUFFER, haloBuffer);
  gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 1, -1, -1, 1, 1, 1]), gl.STATIC_DRAW);
  gl.enableVertexAttribArray(0);
  gl.vertexAttribPointer(0, 2, gl.FLOAT, false, 0, 0);

  const drawCells = (frame: WallFrame, textures: WallTextures) => {
    const { cam, look } = frame;
    const u = cellProgram.uniforms;
    const lights = new Float32Array(LIGHTS * 4);
    const lightColors = new Float32Array(LIGHTS * 4);
    frame.lights.slice(0, LIGHTS).forEach((cell, i) => {
      const [r, g, b] = cell.cap?.glow ?? HONEY_GLOW;
      lights.set([cell.u, cell.v, cell.state.lift + 0.25, cell.state.live], i * 4);
      lightColors.set([r * 0.3 + 0.26, g * 0.3 + 0.14, b * 0.3 + 0.06, 1], i * 4);
    });
    gl.useProgram(cellProgram.program);
    gl.bindVertexArray(cellArray);
    gl.uniformMatrix4fv(u.M, false, frame.matrix);
    gl.uniform3fv(u.E, frame.eye);
    gl.uniform4fv(u.L, lights);
    gl.uniform4fv(u.LC, lightColors);
    gl.uniform1f(u.T, frame.time);
    gl.uniform1f(u.LT, cam.lit);
    gl.uniform2f(u.LK, look[0], look[1]);
    gl.uniform3f(u.K, ...cam.fog);
    gl.uniform3f(u.Z, ...cam.dof);
    gl.uniform1i(u.A, 0);
    gl.uniform1i(u.B, 1);

    // Cells with one picture go side by side, so textures are switched once per picture and not
    // once per cell; the depth buffer sorts out what covers what.
    const ordered = [...frame.cells].sort(
      (a, b) => (a.texture?.order ?? 0) - (b.texture?.order ?? 0)
    );
    let bound: CellTexture | null | undefined;
    for (const cell of ordered) {
      const { state, texture } = cell;
      if (texture !== bound) {
        bound = texture;
        textures.bind(texture);
        const size = texture?.size ?? 1;
        gl.uniform2f(u.Q, Math.min(BACK_LIMIT, size), size);
      }
      gl.uniform4f(u.C, cell.u, cell.v, state.lift + cell.relief, 1 + state.big);
      gl.uniform4f(u.S, state.live, state.hover, state.dim, cell.seed);
      gl.drawArrays(gl.TRIANGLES, 0, cell.radius > FLAT_RADIUS ? CELL_VERTICES : FACE_VERTICES);
    }
  };

  /** Soft light around the cells that play. */
  const drawHalos = ({ cam, matrix, lights }: WallFrame) => {
    const u = haloProgram.uniforms;
    gl.useProgram(haloProgram.program);
    gl.bindVertexArray(haloArray);
    gl.enable(gl.BLEND);
    gl.blendFunc(gl.ONE, gl.ONE);
    gl.depthMask(false);
    gl.disable(gl.DEPTH_TEST);
    gl.uniformMatrix4fv(u.M, false, matrix);
    for (const cell of lights.slice(0, HALOS)) {
      const [r, g, b] = cell.cap?.glow ?? HONEY_GLOW;
      const fog = Math.exp(-Math.max(0, cell.distance - cam.fog[0]) / cam.fog[1]);
      const strength = 0.035 * cell.state.live * fog;
      gl.uniform4f(u.C, cell.u, cell.v, cell.state.lift + 0.25 - 0.2, 3.1);
      gl.uniform4f(u.G, r * 0.5 + 0.3, g * 0.5 + 0.25, b * 0.5 + 0.2, strength);
      gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
    }
    gl.depthMask(true);
  };

  return {
    ready: () => {
      const cells = cellProgram.ready();
      return cells && haloProgram.ready();
    },
    draw(frame, textures) {
      gl.viewport(0, 0, gl.canvas.width, gl.canvas.height);
      gl.clearColor(0.032, 0.028, 0.043, 1);
      gl.enable(gl.DEPTH_TEST);
      gl.disable(gl.BLEND);
      gl.clear(gl.COLOR_BUFFER_BIT | gl.DEPTH_BUFFER_BIT);
      drawCells(frame, textures);
      if (frame.lights.length) drawHalos(frame);
    },
    dispose() {
      gl.deleteProgram(cellProgram.program);
      gl.deleteProgram(haloProgram.program);
      gl.deleteVertexArray(cellArray);
      gl.deleteVertexArray(haloArray);
      gl.deleteBuffer(cellBuffer);
      gl.deleteBuffer(haloBuffer);
    }
  };
}
