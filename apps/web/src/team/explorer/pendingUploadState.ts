import type { TeamMaterialRowKind } from '@video-compressor/shared';
import { fileCountKey, type Language, type TranslationKey } from '../../i18n';
import { isVideoUpload } from './uploadVideoChoice';
import type { WorkspaceOperationGroup } from './WorkspaceOperationsProvider';

/**
 * A file or folder that is on its way into the open folder (090, FR-024): it stands in the
 * list from the moment it is chosen or dropped, before the server has said anything, and gives
 * its place to the real row once that arrives.
 */
export interface PendingUpload {
  id: string;
  name: string;
  kind: TeamMaterialRowKind;
  /** The folder it is going into (`null` is the space root). */
  folderId: string | null;
  state: 'queued' | 'preparing' | 'sending' | 'done';
  /** Set when the item travels in a workspace group, whose progress it shares. */
  grouped?: boolean;
  /** 0–100 of its own, when the upload can tell. */
  progress?: number;
}

export interface PendingView {
  id: string;
  name: string;
  kind: TeamMaterialRowKind;
  state: 'queued' | 'preparing' | 'sending';
  progress?: number;
}

/** The glyph a placeholder wears, by the same classifier the space files materials with. */
export function pendingKind(
  name: string,
  mimeType: string | null | undefined,
  isDirectory: boolean
): TeamMaterialRowKind {
  if (isDirectory) return 'folder';
  if (isVideoUpload(name, mimeType)) return 'video';
  if ((mimeType ?? '').startsWith('image/')) return 'image';
  return 'other';
}

/**
 * What the open folder shows for its uploads: the ones going into it, minus any whose real row
 * is already there (so a file never stands twice), with a group's own stage and progress for
 * the ones that travel in one.
 */
export function visiblePending(
  items: readonly PendingUpload[],
  options: {
    folderId: string | null;
    rowNames: ReadonlySet<string>;
    groups: readonly WorkspaceOperationGroup[] | undefined;
    teamId: string;
  }
): PendingView[] {
  const group = [...(options.groups ?? [])]
    .reverse()
    .find(
      candidate =>
        candidate.teamId === options.teamId &&
        (candidate.state === 'preparing' || candidate.state === 'running')
    );
  const views: PendingView[] = [];
  for (const item of items) {
    if (item.folderId !== options.folderId) continue;
    if (options.rowNames.has(item.name.toLocaleLowerCase())) continue;
    let state: PendingView['state'] = item.state === 'done' ? 'sending' : item.state;
    let progress = item.state === 'done' ? 100 : item.progress;
    if (item.grouped && group) {
      state =
        group.stage === 'preparing' || group.stage === 'creating_folders' ? 'preparing' : 'sending';
      progress = typeof group.progress === 'number' ? group.progress : undefined;
    }
    views.push({
      id: item.id,
      name: item.name,
      kind: item.kind,
      state,
      ...(progress !== undefined ? { progress } : {})
    });
  }
  return views;
}

/** How a finished batch is told, in one line (090, FR-024). */
export interface UploadTally {
  total: number;
  uploaded: number;
  skipped: number;
  failed: number;
  /** Of `uploaded`: the folder already had the same content, so no file was added for them. */
  same?: number;
}

/**
 * The one line a batch ends with — never one per file (090, FR-024). A single file is named;
 * several are counted. A name the person passed over in a conflict is theirs, so it is counted
 * apart and never turns the line into an error.
 */
export function batchSummary(
  tally: UploadTally,
  one: { name: string; reason: string },
  language: Language,
  t: (key: TranslationKey, values?: Record<string, string | number>) => string
): { tone: 'success' | 'info' | 'warning' | 'error'; text: string } {
  const { total, uploaded, skipped, failed, same = 0 } = tally;
  if (same > 0) {
    if (total === 1)
      return { tone: 'info', text: t('teamExplorerUploadAlreadyPresent', { name: one.name }) };
    const copies = t('teamExplorerUploadSame', { count: same });
    const fresh = uploaded - same;
    if (!fresh && !skipped && !failed) return { tone: 'info', text: copies };
    if (!fresh && failed) return { tone: 'warning', text: copies };
    // Counted apart: a person who sent a hundred and sees sixty-four must not look for the rest.
    const line = batchSummary(
      { total: total - same, uploaded: fresh, skipped, failed },
      one,
      language,
      t
    );
    return { ...line, text: `${line.text.replace(/\.$/u, '')}. ${copies}` };
  }
  if (total === 1) {
    if (failed === 1)
      return {
        tone: 'error',
        text: t('teamExplorerUploadFailedFor', { name: one.name, reason: one.reason })
      };
    if (skipped === 1)
      return { tone: 'info', text: t('teamExplorerUploadSkipped', { name: one.name }) };
    return { tone: 'success', text: t('teamExplorerUploadedOne', { name: one.name }) };
  }
  if (failed > 0) {
    if (uploaded === 0)
      return {
        tone: 'error',
        text: t('teamExplorerUploadNoneDone', { count: failed, reason: one.reason })
      };
    return {
      tone: 'warning',
      text: t('teamExplorerUploadedPartial', { done: uploaded, total: uploaded + failed })
    };
  }
  if (skipped > 0)
    return {
      tone: 'info',
      text: t('teamExplorerUploadedWithSkipped', { done: uploaded, skipped })
    };
  return {
    tone: 'success',
    text: t('teamExplorerUploadedBatch', {
      what: t(fileCountKey(language, uploaded), { count: uploaded })
    })
  };
}

/** Names said in full; a folder nobody could open may hold hundreds. */
const UNREAD_NAMED = 3;

function named(names: readonly string[]): string {
  const rest = names.length - UNREAD_NAMED;
  const first = names.slice(0, UNREAD_NAMED).join(', ');
  return rest > 0 ? `${first}, +${rest}` : first;
}

/**
 * The same line when some files did not go up: which ones, and one press that sends only them.
 * It stays until it is closed or pressed, for the files are still only on this computer.
 */
export function withMissing<Line extends { tone: string; text: string }>(
  line: Line,
  missing: readonly string[],
  retry: () => void,
  t: (key: TranslationKey, values?: Record<string, string | number>) => string
) {
  if (missing.length === 0) return line;
  const told = missing.length === 1 && line.text.includes(missing[0]!);
  return {
    ...line,
    text: told
      ? line.text
      : `${line.text.replace(/\.$/u, '')}. ${t('teamExplorerUploadMissing', { names: named(missing) })}`,
    sticky: true as const,
    action: { label: t('retry'), run: retry }
  };
}

/**
 * The same line when this computer would not give some of the files: they were never sent, and
 * the person may be about to delete the originals. Named, never green, and it stays until closed.
 */
export function withUnread<Line extends { tone: string; text: string }>(
  line: Line,
  issues: ReadonlyArray<{ code: string; relativePath?: string }>,
  t: (key: TranslationKey, values?: Record<string, string | number>) => string
): Line | { tone: 'error' | 'warning'; text: string; sticky: true } {
  const unread = issues.flatMap(issue =>
    issue.code === 'UNREADABLE' && issue.relativePath ? [issue.relativePath] : []
  );
  if (unread.length === 0) return line;
  return {
    tone: line.tone === 'error' ? 'error' : 'warning',
    text: t('teamExplorerUploadUnread', {
      line: line.text.replace(/\.$/u, ''),
      names: named(unread)
    }),
    sticky: true
  };
}
