import type {
  SpaceFolderNotice,
  SpaceFolderNoticeEntry,
  SpaceFolderReason
} from '@video-compressor/shared';
import type { FolderWords } from './words';

/** What can be done about an event, besides putting it away. */
export type EventAct = 'swap' | 'catalog' | 'restore' | 'show';

/** What happened to the folder and waits for the reader; the Mac's own notification says the same. */
export interface FolderEvent {
  id: string;
  notice: SpaceFolderNotice;
  /** Those it is about: they are put away together. */
  entries: readonly SpaceFolderNoticeEntry[];
  text: string;
  /** A file's name, or how many of them. */
  detail: string | null;
  /** The one that settles it stands first. */
  acts: readonly EventAct[];
}

const RETURNED = {
  noRight: 'teamSpaceFolderNoRight',
  changed: 'teamSpaceFolderChanged',
  kept: 'teamSpaceFolderKept'
} as const;
type Returned = keyof typeof RETURNED;
/** The reasons that need nothing of the person. `person`: they brought the file back themselves. */
const plainly = (reason: SpaceFolderReason): Returned | null =>
  reason === 'noRight' || reason === 'changed'
    ? reason
    : reason === 'kept' || reason === 'launched'
      ? 'kept'
      : null;

function replaced(notice: SpaceFolderNotice, { t }: FolderWords): FolderEvent[] {
  return notice.entries.map(entry => ({
    id: `replaced:${entry.item}`,
    notice,
    entries: [entry],
    text: entry.names.length
      ? t('teamSpaceFolderOldVideo', { catalog: entry.names.join(', ') })
      : t('teamSpaceFolderOldVideoAny'),
    detail: entry.newName ?? entry.name,
    acts: [entry.newItem ? 'swap' : 'catalog', 'show']
  }));
}

function returned(notice: SpaceFolderNotice, { t, files }: FolderWords): FolderEvent[] {
  const events: FolderEvent[] = [];
  const plain = new Map<Returned, SpaceFolderNoticeEntry[]>();
  for (const entry of notice.entries) {
    if (entry.reason === 'inUse' || entry.reason === 'catalog') {
      const needed = entry.names.length
        ? t('teamSpaceFolderNeeded', { catalog: entry.names.join(', ') })
        : t('teamSpaceFolderNeededAny');
      events.push({
        id: `returned:${entry.item}`,
        notice,
        entries: [entry],
        text: entry.reason === 'inUse' ? needed : t('teamSpaceFolderCatalogStays'),
        detail: entry.name,
        acts: ['catalog']
      });
      continue;
    }
    const reason = plainly(entry.reason);
    if (reason) plain.set(reason, [...(plain.get(reason) ?? []), entry]);
  }
  // A folder thrown away without the right to it is one row, not one for each of its files.
  for (const [reason, entries] of plain)
    events.push({
      id: `returned:${reason}`,
      notice,
      entries,
      text: t(RETURNED[reason]),
      detail: entries.length === 1 ? entries[0].name : files(entries.length),
      acts: ['show']
    });
  return events;
}

function launched(notice: SpaceFolderNotice, { t, files }: FolderWords): FolderEvent[] {
  const { entries } = notice;
  const only = entries.length === 1 ? entries[0] : null;
  const text = !only
    ? t('teamSpaceFolderLaunchedMany', { files: files(entries.length) })
    : only.names.length
      ? t('teamSpaceFolderLaunched', { launch: only.names.join(', ') })
      : t('teamSpaceFolderLaunchedAny');
  return [{ id: 'launched', notice, entries, text, detail: only?.name ?? null, acts: ['restore'] }];
}

/** The rows of what has happened, in the order the program tells of it. */
export function folderEvents(
  notices: readonly SpaceFolderNotice[],
  words: FolderWords
): FolderEvent[] {
  return notices.flatMap(notice =>
    notice.kind === 'replaced'
      ? replaced(notice, words)
      : notice.kind === 'returned'
        ? returned(notice, words)
        : launched(notice, words)
  );
}

/** A row that was put away stays away; when more has happened since, it may come again. */
export const eventKey = ({ id, notice }: FolderEvent) => `${id}@${notice.number}`;
