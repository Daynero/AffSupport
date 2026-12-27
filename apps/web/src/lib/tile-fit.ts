/**
 * How many tiles a row holds and how wide each is — the sum CSS does for
 * `repeat(auto-fill, minmax(min, 1fr))`, done here so that the size can be kept while the row
 * gets shorter.
 */
export function tileFit(width: number, min: number, gap: number): { count: number; size: number } {
  const count = Math.max(1, Math.floor((width + gap) / (min + gap)));
  return { count, size: Math.max(0, (width - (count - 1) * gap) / count) };
}

/** How many tiles of a kept size a shorter row holds. */
export function tilesIn(width: number, size: number, gap: number): number {
  return size > 0 ? Math.max(1, Math.floor((width + gap) / (size + gap))) : 1;
}

/**
 * The panel's usual width beside a grid: the one nearest to `initial` that leaves the files whole
 * columns, so no strip of nothing stands between the last tile and the panel. `initial` itself
 * when none fits the bounds.
 */
export function panelWidthForColumns({
  full,
  tile,
  tileGap,
  panelGap,
  initial,
  min,
  max
}: {
  /** The files' width with no panel. */
  full: number;
  tile: number;
  tileGap: number;
  panelGap: number;
  initial: number;
  min: number;
  max: number;
}): number {
  let best: number | null = null;
  for (let count = 1; tile > 0; count += 1) {
    // Down to a whole pixel: the row keeps the fraction, and its last tile with it.
    const width = Math.floor(full - panelGap - (count * (tile + tileGap) - tileGap));
    if (width < min) break;
    if (width > max) continue;
    if (best === null || Math.abs(width - initial) < Math.abs(best - initial)) best = width;
  }
  return best ?? Math.min(max, Math.max(min, initial));
}
