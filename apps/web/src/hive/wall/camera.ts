/** Where the wall is looked at from. The page's director moves these numbers; the wall reads them. */
export interface WallCamera {
  /** The point of the wall in the middle of the view. */
  u: number;
  v: number;
  yaw: number;
  pitch: number;
  roll: number;
  dist: number;
  /** Vertical field of view, radians. */
  fov: number;
  /** Shift of the picture on the screen, in halves of its size. */
  ox: number;
  oy: number;
  /** Where the dark begins, over what length it thickens, and how complete it is. */
  fog: [start: number, length: number, strength: number];
  /** 0 — the wall leads away from the reader, 1 — it faces them. */
  lit: number;
  /** Depth blur: where it begins, over what length it grows, how many mip levels it adds. */
  dof: [start: number, length: number, levels: number];
}

export const newCamera = (): WallCamera => ({
  u: 0,
  v: 0,
  yaw: 0,
  pitch: 0,
  roll: 0,
  dist: 8,
  fov: 0.6,
  ox: 0,
  oy: 0,
  fog: [6, 8, 1],
  lit: 0,
  dof: [14, 12, 2.6]
});

const NEAR = 0.05;
const FAR = 80;

export interface Projection {
  /** Column-major view-projection matrix, as WebGL takes it. */
  readonly matrix: Float32Array;
  eye: [number, number, number];
  width: number;
  height: number;
  update(): void;
  /** Clip x, y (−1…1) and the distance along the view. */
  project(u: number, v: number, z: number): [x: number, y: number, w: number];
  /** The point of the plane `z` under a point of the screen. */
  pick(x: number, y: number, z?: number): [u: number, v: number];
}

export function createProjection(cam: WallCamera): Projection {
  const m = new Float32Array(16);
  const projection: Projection = {
    matrix: m,
    eye: [0, 0, 0],
    width: 1,
    height: 1,
    update() {
      const cy = Math.cos(cam.yaw);
      const sy = Math.sin(cam.yaw);
      const cp = Math.cos(cam.pitch);
      const sp = Math.sin(cam.pitch);
      const cr = Math.cos(cam.roll);
      const sr = Math.sin(cam.roll);
      // R = Rz · Rx · Ry
      const a = [
        [cy, 0, sy],
        [sp * sy, cp, -sp * cy],
        [-cp * sy, sp, cp * cy]
      ];
      const right = a[0].map((x, i) => cr * x - sr * a[1][i]);
      const up = a[0].map((x, i) => sr * x + cr * a[1][i]);
      const back = a[2];
      const moved = (axis: number[], push: number) => [
        ...axis,
        -(axis[0] * cam.u + axis[1] * cam.v) - push
      ];
      const viewX = moved(right, 0);
      const viewY = moved(up, 0);
      const viewZ = moved(back, cam.dist);
      const focal = 1 / Math.tan(cam.fov / 2);
      const aspect = projection.width / projection.height;
      for (let i = 0; i < 4; i++) {
        const z = viewZ[i];
        m[i * 4] = (focal / aspect) * viewX[i] - cam.ox * z;
        m[i * 4 + 1] = focal * viewY[i] - cam.oy * z;
        m[i * 4 + 2] =
          ((FAR + NEAR) / (NEAR - FAR)) * z + (i === 3 ? (2 * FAR * NEAR) / (NEAR - FAR) : 0);
        m[i * 4 + 3] = -z;
      }
      projection.eye = [back[0] * cam.dist + cam.u, back[1] * cam.dist + cam.v, back[2] * cam.dist];
    },
    project(u, v, z) {
      const w = m[3] * u + m[7] * v + m[11] * z + m[15];
      return [
        (m[0] * u + m[4] * v + m[8] * z + m[12]) / w,
        (m[1] * u + m[5] * v + m[9] * z + m[13]) / w,
        w
      ];
    },
    pick(x, y, z = 0) {
      const nx = (x / projection.width) * 2 - 1;
      const ny = 1 - (y / projection.height) * 2;
      // Two equations in u and v, solved by Cramer's rule.
      const a0 = m[0] - nx * m[3];
      const a1 = m[4] - nx * m[7];
      const a2 = -(m[8] - nx * m[11]) * z - (m[12] - nx * m[15]);
      const b0 = m[1] - ny * m[3];
      const b1 = m[5] - ny * m[7];
      const b2 = -(m[9] - ny * m[11]) * z - (m[13] - ny * m[15]);
      const d = a0 * b1 - a1 * b0;
      return [(a2 * b1 - a1 * b2) / d, (a0 * b2 - a2 * b0) / d];
    }
  };
  return projection;
}
