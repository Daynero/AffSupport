/** Small numbers shared by the wall and its pictures. */

export const SQRT3 = Math.sqrt(3);

export const clamp = (value: number, low = 0, high = 1): number =>
  Math.min(high, Math.max(low, value));

export const mix = (from: number, to: number, share: number): number => from + (to - from) * share;

/** Smoothstep: slow at both ends. */
export const ease = (share: number): number => {
  const k = clamp(share);
  return k * k * (3 - 2 * k);
};

/** Fast start, soft landing. */
export const easeOut = (share: number): number => 1 - Math.pow(1 - clamp(share), 3);

/** A remainder that stays positive for negative numbers. */
export const wrapIndex = (value: number, size: number): number => ((value % size) + size) % size;

/** The same "random" number for the same cell, every time. */
export const cellRandom = (col: number, row: number): number => {
  const s = Math.sin(col * 127.1 + row * 311.7) * 43758.5453;
  return s - Math.floor(s);
};
