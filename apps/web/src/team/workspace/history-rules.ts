import type { TeamRoute, TeamRouteQuery } from '../routes';

/**
 * What a change of one part of a space's address does to the history (092, FR-005).
 *
 * - `place` — where you are standing (the open folder): any change is an entry, so Back
 *   walks the folders before it leaves the space.
 * - `open` — a thing or a surface opened over where you are (a task, a launch, a preview,
 *   the settings, the history, the updater, ⌘K…): opening it, or opening another one in
 *   its place, is an entry; closing it steps back to the entry it was opened over when
 *   this tab opened it there, and otherwise replaces the address (a deep link in a new
 *   tab). Closing never writes an entry — Back would reopen what was just closed.
 * - `surface` — a window with pages of its own (the atlas, 094): opening it is an entry, like
 *   `open`; moving from one page of it to another replaces the address, so Back closes the
 *   window rather than leafing back through it; closing it is a close.
 * - `view` — how you look at where you are (search, filters, sort, tiles or rows, the
 *   selection, a dialog's tab): replaces the address, so Back is not a rewind of typing.
 *
 * A move to another section or another space is always an entry; that is not decided here.
 * The record names every field of the query, so a new one cannot arrive without a rule.
 */
export type SpaceHistoryRule = 'place' | 'open' | 'surface' | 'view';

export const SPACE_HISTORY_RULES: Record<keyof TeamRouteQuery, SpaceHistoryRule> = {
  folderId: 'place',
  taskId: 'open',
  launchId: 'open',
  open: 'open',
  studioTool: 'open',
  studioProject: 'open',
  settings: 'open',
  updater: 'open',
  history: 'open',
  palette: 'open',
  storage: 'open',
  spaceFolder: 'open',
  process: 'open',
  trash: 'open',
  knowledge: 'surface',
  q: 'view',
  filters: 'view',
  scope: 'view',
  kinds: 'view',
  view: 'view',
  itemId: 'view',
  settingsTab: 'view',
  agentId: 'view',
  accountId: 'view',
  launchTab: 'view',
  revisionId: 'view',
  launchMaterialId: 'view',
  launchMaterialName: 'view',
  launchSeed: 'view',
  quick: 'open',
  // Asked once, then taken out of the address by a replacement (Members → «Tasks»).
  assignee: 'view',
  studioShelf: 'view',
  studioSeed: 'view',
  back: 'view'
};

export type SpaceHistoryMove = 'push' | 'replace' | 'close';

type SpaceAddress = { spaceId: string; section: string; query: TeamRouteQuery };

function present(value: unknown): boolean {
  return value !== null && value !== undefined && value !== false && value !== '';
}

function rulesFor(folderEntryPushes: boolean) {
  return (Object.keys(SPACE_HISTORY_RULES) as Array<keyof TeamRouteQuery>).map(
    key =>
      [key, key === 'folderId' && !folderEntryPushes ? 'view' : SPACE_HISTORY_RULES[key]] as const
  );
}

/** The parts of the query that `to` closes: open in `from`, absent in `to`. */
export function closedParts(
  from: TeamRouteQuery,
  to: TeamRouteQuery,
  options: { folderEntryPushes: boolean }
): Array<keyof TeamRouteQuery> {
  return rulesFor(options.folderEntryPushes)
    .filter(
      ([key, rule]) =>
        (rule === 'open' || rule === 'surface') && present(from[key]) && !present(to[key])
    )
    .map(([key]) => key);
}

/**
 * How the move from one address of a space to another is written: an entry, a
 * replacement, or the close of what is open. Opening wins over closing — leaving the
 * trash for a folder from its tree is a move somewhere, not a close.
 */
export function spaceHistoryMove(
  from: SpaceAddress,
  to: SpaceAddress,
  options: { folderEntryPushes: boolean }
): SpaceHistoryMove {
  if (from.spaceId !== to.spaceId || from.section !== to.section) return 'push';
  let closed = false;
  for (const [key, rule] of rulesFor(options.folderEntryPushes)) {
    if (rule === 'view') continue;
    const before = from.query[key] ?? null;
    const after = to.query[key] ?? null;
    if (before === after || (!present(before) && !present(after))) continue;
    // Another page of a window that stays open.
    if (rule === 'surface' && present(before) && present(after)) continue;
    if (rule === 'place' || present(after)) return 'push';
    closed = true;
  }
  return closed ? 'close' : 'replace';
}

/**
 * Whether `previous` — the address the current entry was pushed from — is where closing
 * `closing` should step back to: the same space and section, without what is being closed.
 */
export function steppedBackTo(
  previous: TeamRoute | null,
  here: SpaceAddress,
  closing: Array<keyof TeamRouteQuery>
): boolean {
  if (!previous || previous.kind !== 'space') return false;
  if (previous.spaceId !== here.spaceId || previous.section !== here.section) return false;
  return closing.every(key => !present(previous.query[key]));
}
