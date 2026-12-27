import { clamp, mix } from './show/motion';

/** Where the camera stands: the numbers of `WallCamera` a scroll moves. */
export interface Pose {
  readonly yaw: number;
  readonly pitch: number;
  readonly roll: number;
  readonly dist: number;
  readonly fov: number;
  readonly ox: number;
  readonly oy: number;
  readonly u: number;
  readonly v: number;
  readonly fog: readonly [start: number, length: number, strength: number];
}

/** A window this narrow for its height gets the poses of a phone. */
export const isTall = (width: number, height: number) => width / height < 0.85;

/** The wall leads away from the reader at the start and faces them once they have scrolled. */
export function poses(width: number, height: number): { away: Pose; facing: Pose } {
  const facing = { yaw: 0, pitch: 0, roll: 0, ox: 0 };
  if (isTall(width, height))
    return {
      away: {
        yaw: -0.26,
        pitch: -0.5,
        roll: 0.03,
        dist: 9.4,
        fov: 0.76,
        ox: 0.06,
        oy: -0.42,
        u: 5.6,
        v: -3.9,
        fog: [9, 10, 0.985]
      },
      facing: { ...facing, dist: 13.5, fov: 0.8, oy: -0.04, u: 6.9, v: -4, fog: [16, 14, 1] }
    };
  const wide = clamp((width / height - 0.85) / 0.75);
  return {
    away: {
      yaw: -0.5,
      pitch: -0.27,
      roll: 0.03,
      dist: mix(9.8, 8.4, wide),
      fov: 0.66,
      ox: mix(0.16, 0.3, wide),
      oy: -0.1,
      u: 5,
      v: -3.85,
      fog: [9, 12.5, 0.97]
    },
    facing: {
      ...facing,
      dist: mix(17, 14.2, wide),
      fov: 0.62,
      oy: -0.035,
      u: 7.2,
      v: -3,
      fog: [18, 16, 1]
    }
  };
}
