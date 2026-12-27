import type { TeamMaterialRow, TeamMaterialRowKind } from '@video-compressor/shared';

/**
 * A file that belongs to another file, folded under it (024, US25).
 *
 * A video makes a transcript and one catalog per variation, and all of them landed in the folder
 * as equals: ten creatives read as thirty files, and the grid of thumbnails was broken up by grey
 * document icons. They are attachments of their video, so the folder shows the video with a count
 * and opens them on a press.
 *
 * Folding happens only where the video is in the listing: a companion whose video is filtered out,
 * deleted or in another folder stands on its own, because a file that cannot be reached any other
 * way must never be hidden. While pages are still unread the video may simply be on one of them
 * (`X_v2_catalog` sorts before `X.mp4`), so such a file waits — see `companionWait`.
 *
 * The field is optional on the row type (012, T003): a server that predates it sends nothing,
 * and such a row simply stands on its own.
 */
export const companionOf = (row: TeamMaterialRow): string | null => {
  const value: unknown = row.companionOf;
  return typeof value === 'string' && value.length > 0 ? value : null;
};

export interface FoldedRows {
  /** The rows to show, in order, with any opened companions after their video. */
  rows: TeamMaterialRow[];
  /** How many companions each video holds, for the count on its tile. */
  counts: Map<string, number>;
  /** The companions themselves, by video — the grid lists them on the tile instead of as tiles. */
  children: Map<string, TeamMaterialRow[]>;
  /** The video whose count is only what has been read so far: more may be on the next page. */
  partial: string | null;
}

/** What the listing does not know yet, because not every page of the folder has been read. */
export interface CompanionWait {
  /** Companions whose video may still be on an unread page: not shown until it is read. */
  held: ReadonlySet<string>;
  /** A video whose files may run on into the next page: its count is not the whole one yet. */
  unsettled: string | null;
}

export const NOTHING_TO_WAIT_FOR: CompanionWait = { held: new Set(), unsettled: null };

/**
 * Takes the rows in the order the server paged them, not as they are sorted on screen: the last
 * one says where the page boundary fell.
 */
export function companionWait(
  rows: readonly TeamMaterialRow[],
  hasMore: boolean,
  kinds: readonly TeamMaterialRowKind[]
): CompanionWait {
  // A filter that leaves videos out: none will ever arrive, so there is nothing to wait for.
  const videosListed = kinds.length === 0 || kinds.includes('video') || kinds.includes('image');
  if (!hasMore || !videosListed) return NOTHING_TO_WAIT_FOR;
  const present = new Set(rows.map(row => row.id));
  const held = new Set<string>();
  for (const row of rows) {
    const parent = companionOf(row);
    if (parent && !present.has(parent)) held.add(row.id);
  }
  const last = rows[rows.length - 1];
  const parent = last ? companionOf(last) : null;
  let unsettled: string | null = null;
  if (parent) unsettled = present.has(parent) ? parent : null;
  // `.txt` sorts after `.mp4`: a transcript the video says it has may be the next file.
  else if (
    (kinds.length === 0 || kinds.includes('transcript')) &&
    last?.hasTranscriptCompanion &&
    !rows.some(row => row.kind === 'transcript' && companionOf(row) === last.id)
  )
    unsettled = last.id;
  return { held, unsettled };
}

/**
 * The listing with companions folded away — and put back under their video when it is open.
 */
export function foldCompanions(
  rows: readonly TeamMaterialRow[],
  opened: ReadonlySet<string>,
  wait: CompanionWait = NOTHING_TO_WAIT_FOR
): FoldedRows {
  const present = new Set(rows.map(row => row.id));
  const children = new Map<string, TeamMaterialRow[]>();
  const top: TeamMaterialRow[] = [];
  for (const row of rows) {
    const parent = companionOf(row);
    if (parent && present.has(parent)) {
      const list = children.get(parent) ?? [];
      list.push(row);
      children.set(parent, list);
      continue;
    }
    if (!wait.held.has(row.id)) top.push(row);
  }
  const counts = new Map<string, number>();
  for (const [parent, list] of children) counts.set(parent, list.length);
  const folded: TeamMaterialRow[] = [];
  for (const row of top) {
    folded.push(row);
    if (opened.has(row.id)) folded.push(...(children.get(row.id) ?? []));
  }
  // The files already read stay reachable; only their number is said to be incomplete.
  const partial = wait.unsettled && counts.has(wait.unsettled) ? wait.unsettled : null;
  return { rows: folded, counts, children, partial };
}
