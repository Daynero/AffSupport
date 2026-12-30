const STITCH = 'soty.studio.stitch';

/** Whether the last export of this browser was stitched; off for a new person. */
export function lastStitch(): boolean {
  try {
    return localStorage.getItem(STITCH) === '1';
  } catch {
    return false;
  }
}

export function rememberStitch(on: boolean): void {
  try {
    if (on) localStorage.setItem(STITCH, '1');
    else localStorage.removeItem(STITCH);
  } catch {
    /* closed storage: the next one starts without it, as the first did */
  }
}
