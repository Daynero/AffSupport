import type { HiveCap, HiveCapId } from '../caps';
import { SQRT3, wrapIndex } from './math';

/**
 * Where every feature sits in the endless wall.
 *
 * The full list is laid out by hand, eight columns by five rows with one quiet cell. The next
 * block of five rows is shifted by half a block, so a repeat never stands in a column.
 */
const CURATED: readonly (readonly (HiveCapId | null)[])[] = [
  ['search', 'accounts', 'tasks', 'power', 'members', 'tags', 'widget', 'cover'],
  ['names', 'ending', 'schedule', 'quick', 'finance', 'landopt', 'subs', null],
  ['reinsert', 'catalog', 'compress', 'translate', 'ranks', 'storage', 'landview', 'vswap'],
  ['bulk', 'restitch', 'montage', 'launches', 'inserts', 'landedit', 'code2fa', 'meta'],
  ['transcribe', 'trash', 'multi', 'strip', 'finder', 'share', 'queue', 'embed']
];

/** Rows of equal length; `null` is a quiet cell, drawn as a small honeycomb with no name. */
export type WallLayout = readonly (readonly (HiveCap | null)[])[];

/**
 * The block for the features the page may show. With all of them it is the hand-made one. A
 * hidden feature first leaves a quiet cell; once there are enough of those for a whole column,
 * the block becomes a column narrower and what no longer fits its row moves into the quiet cells.
 * So at most four cells of a block are ever quiet, whatever is hidden.
 */
export function buildLayout(caps: readonly HiveCap[]): WallLayout {
  const visible = new Map(caps.map(cap => [cap.id, cap]));
  const cols = Math.max(1, Math.ceil(caps.length / CURATED.length));
  const moved: HiveCap[] = [];
  const rows = CURATED.map(curated => {
    const row = curated.map(id => (id && visible.get(id)) || null);
    while (row.length > cols) {
      const quiet = row.lastIndexOf(null);
      if (quiet >= 0) row.splice(quiet, 1);
      else moved.push(row.pop() as HiveCap);
    }
    return row;
  });
  return rows.map(row => row.map(cap => cap ?? moved.shift() ?? null));
}

/** The feature of a cell of the endless wall, or `null` for a quiet one. */
export function capAtCell(layout: WallLayout, col: number, row: number): HiveCap | null {
  const cols = layout[0].length;
  const shift = Math.floor(cols / 2) * Math.floor(row / layout.length);
  return layout[wrapIndex(row, layout.length)][wrapIndex(col + shift, cols)];
}

/** The centre of a cell on the wall's plane; a cell's radius is 1. */
export const cellCenter = (col: number, row: number): [number, number] => [
  SQRT3 * (col + wrapIndex(row, 2) * 0.5),
  -1.5 * row
];

/** The cell a point of the wall's plane falls into. */
export function cellAtPoint(u: number, v: number): [col: number, row: number] {
  const nearRow = Math.round(-v / 1.5);
  const nearCol = Math.round(u / SQRT3);
  let best: [number, number] = [nearCol, nearRow];
  let bestDistance = Infinity;
  for (let row = nearRow - 1; row <= nearRow + 1; row++) {
    for (let col = nearCol - 1; col <= nearCol + 1; col++) {
      const [cu, cv] = cellCenter(col, row);
      const distance = Math.hypot(cu - u, cv - v);
      if (distance < bestDistance) {
        bestDistance = distance;
        best = [col, row];
      }
    }
  }
  return best;
}

export const cellKey = (col: number, row: number): string => `${col}_${row}`;
