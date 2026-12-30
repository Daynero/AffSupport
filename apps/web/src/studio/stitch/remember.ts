const STITCH = 'soty.studio.stitch';

/** Whether videos are stitched after an export, as this browser was last told; off at first. */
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
