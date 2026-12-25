/**
 * Up and Down across the folder strip and the file grid (090, FR-030).
 *
 * The strip and the grid are two lists with their own column tracks, so one column count cannot
 * say where "below" is. The screen can: the tiles are read as they stand, grouped into visual
 * rows, and a step lands on the tile of the next row whose centre is nearest the current one's.
 * Left and Right need none of this — the tiles are in screen order, so they are index ± 1.
 */
export function verticalNeighbour(
  container: HTMLElement,
  knownIds: ReadonlySet<string>,
  currentId: string | null,
  direction: 1 | -1
): string | null {
  const tiles = Array.from(
    container.querySelectorAll<HTMLElement>('.team-explorer-tile[data-material-id]')
  ).filter(tile => knownIds.has(tile.dataset.materialId ?? ''));
  if (tiles.length === 0) return null;

  // Visual rows: consecutive tiles that share a top edge (a pixel of rounding is the same row).
  const rows: Array<Array<{ id: string; centre: number }>> = [];
  let rowTop = Number.NaN;
  for (const tile of tiles) {
    const rect = tile.getBoundingClientRect();
    if (Number.isNaN(rowTop) || Math.abs(rect.top - rowTop) > 1) {
      rows.push([]);
      rowTop = rect.top;
    }
    rows[rows.length - 1]!.push({
      id: tile.dataset.materialId!,
      centre: rect.left + rect.width / 2
    });
  }

  const at = rows.findIndex(row => row.some(tile => tile.id === currentId));
  if (at === -1) return rows[0]![0]!.id;
  const target = rows[at + direction];
  // Past the last or before the first row the highlight stays where it is.
  if (!target) return currentId;
  const centre = rows[at]!.find(tile => tile.id === currentId)!.centre;
  let best = target[0]!;
  for (const tile of target)
    if (Math.abs(tile.centre - centre) < Math.abs(best.centre - centre)) best = tile;
  return best.id;
}
