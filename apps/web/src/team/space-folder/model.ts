import {
  SPACE_FOLDER_GIGABYTE,
  type SpaceFolder,
  type SpaceFolderStorage
} from '@video-compressor/shared';
import type { FolderKey } from './folder-copy';

/** What the window shows, worked out of the state the program sends. No words and no time here. */

/** Without a connection files wait, and that is nothing to call a person for, up to this long. */
export const OFFLINE_IS_LONG_MS = 60 * 60 * 1000;

/** What stands in the way of every file at once. */
export type Stopped = 'offline' | 'down' | 'plan';
export const STOPPED: Record<Stopped, FolderKey> = {
  offline: 'teamSpaceFolderOffline',
  down: 'teamSpaceFolderDown',
  plan: 'teamSpaceFolderPlan'
};

export function stoppedBy(folder: SpaceFolder): Stopped | null {
  if (folder.connection === 'hold') return 'plan';
  if (folder.connection !== 'offline') return null;
  return folder.down ? 'down' : 'offline';
}

/**
 * The number beside «Простір»: files that will not go up by themselves. When the plan has run out
 * that is every one of them at once; without a connection, once it has lasted.
 */
export function stuckFiles(folder: SpaceFolder, now: number): number {
  const stopped =
    folder.connection === 'hold' ||
    (folder.connection === 'offline' && now - folder.since >= OFFLINE_IS_LONG_MS);
  return stopped ? folder.unsent : folder.problems;
}

/** When `stuckFiles` will answer otherwise by itself, in ms from now; `null`: it will not. */
export function stuckChangesIn(folder: SpaceFolder, now: number): number | null {
  if (folder.connection !== 'offline') return null;
  const left = folder.since + OFFLINE_IS_LONG_MS - now;
  return left > 0 ? left : null;
}

export type Fix = 'space-storage' | 'show' | 'again';
/** Why a file did not go up and the one thing that helps, by the server's own word. */
const PROBLEMS = new Map<string, { reason: FolderKey; fix: Fix | null }>([
  ['QUOTA', { reason: 'teamSpaceFolderNoRoom', fix: 'space-storage' }],
  ['TOO_LARGE', { reason: 'teamSpaceFolderTooLarge', fix: 'show' }],
  ['BAD_NAME', { reason: 'teamSpaceFolderBadName', fix: 'show' }],
  ['TOO_DEEP', { reason: 'teamSpaceFolderTooDeep', fix: 'show' }],
  ['PROGRAM', { reason: 'teamSpaceFolderProgram', fix: 'show' }],
  ['GONE', { reason: 'teamSpaceFolderExpired', fix: 'show' }],
  // It leaves by itself once the program has closed it.
  ['STILL_OPEN', { reason: 'teamSpaceFolderStillOpen', fix: null }]
]);
export const problemOf = (code: string) =>
  PROBLEMS.get(code) ?? { reason: 'teamSpaceFolderRefused' as const, fix: 'again' as const };

/** What the window is about. `leave` is asked by the page itself, before anything is told. */
export type View =
  'off' | 'connecting' | 'enable' | 'listing' | 'on' | 'leave' | 'waiting' | 'leaving';

export type Line =
  | { id: Stopped; files: number }
  | { id: 'sending'; files: number; fraction: number }
  | { id: 'leave' | 'refused'; files: number }
  | { id: 'loading'; fraction: number }
  | { id: 'leaving' | 'joining' | 'update' | 'power' | 'sent' };

/** The one line that says how the folder is doing. */
export function headline(view: View, folder: SpaceFolder | null): Line | null {
  if (view === 'leaving') return { id: 'leaving' };
  if (!folder || (view !== 'on' && view !== 'leave' && view !== 'waiting')) return null;
  const refused = folder.problems;
  const moving = Math.max(0, folder.unsent - refused);
  const stopped = stoppedBy(folder);
  if (stopped) return { id: stopped, files: moving };
  if (folder.connection === 'update') return { id: 'update' };
  if (folder.connection === 'sign-in') return { id: 'joining' };
  const sent = folder.files.reduce(
    (sum, file) => sum + (file.problem ? 0 : (file.fraction ?? 0)),
    0
  );
  const sending = { id: 'sending', files: moving, fraction: sent / Math.max(1, moving) } as const;
  if (view === 'waiting') return sending;
  if (view === 'leave') return { id: 'leave', files: folder.unsent };
  if (refused) return { id: 'refused', files: refused };
  if (moving) return sending;
  const { whole, used, space } = folder.storage;
  if (whole && used < space)
    return folder.power ? { id: 'power' } : { id: 'loading', fraction: used / space };
  return { id: 'sent' };
}

/** There is something on its way up, so waiting for it makes sense. */
export function canWait(folder: SpaceFolder): boolean {
  return folder.connection === 'good' && folder.unsent > folder.problems;
}

export function meter(storage: SpaceFolderStorage) {
  const { used, kept, free, space, limit, whole } = storage;
  // Out of what: the whole space while it comes down, the limit, or what the disk could give.
  const most = whole
    ? space
    : limit === 'auto'
      ? used + free
      : Number(limit) * SPACE_FOLDER_GIGABYTE;
  const share = (value: number) => (most > 0 ? Math.min(1, value / most) : 0);
  return {
    most,
    bounded: whole || limit !== 'auto',
    used: share(used),
    kept: share(kept),
    /** Less than this would free nothing a person could see. */
    freeable: !whole && used - kept > SPACE_FOLDER_GIGABYTE / 20
  };
}
