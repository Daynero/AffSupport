import type { CatalogRegistryRow } from '../../api/team';
import {
  catalogComputerSilent,
  catalogDriveStanding,
  catalogRestitchCount,
  catalogRowActivity,
  catalogVerifying,
  catalogVideosAutoStopped,
  lastSuccess,
  needsVideo,
  videoKept,
  videoWaitsForComputer,
  catalogRoundHeld
} from './catalogRowActivity';

/**
 * The one word a catalog's row says about itself (091). Every condition the row used to spell out
 * in its own sentence — a running stage, a result, a delivery check, a silent computer, a folder
 * Soty let go of — is read here once, in one order, so a row can never say two things at once.
 */
export type CatalogWord =
  | 'new'
  | 'queued'
  | 'updating'
  | 'restitching'
  | 'verifying'
  | 'stopping'
  | 'updated'
  | 'partial'
  | 'failed'
  | 'unconfirmed'
  | 'waitsComputer'
  | 'detached'
  /** A change of the catalog's content is waiting or being written (091, wave 5). */
  | 'changing';

export type CatalogWordTone = 'quiet' | 'neutral' | 'accent' | 'attention' | 'danger';

export interface CatalogRowWord {
  word: CatalogWord;
  tone: CatalogWordTone;
  /** «N з M» for re-stitching. */
  count?: { ready: number; total: number };
  /** When the last update succeeded, for «Оновлено». */
  at?: string | null;
  /** When a waiting round is tried next, if the server said and it is still ahead. */
  retryAt?: string | null;
  /** What the row's main button does. */
  action: 'run' | 'stop' | 'retry' | 'configure' | null;
  /** The sheet is updated and the previous video stayed while the next is made (calm). */
  keptVideo?: boolean;
  /** The code behind the word, for its tooltip, when there is one. */
  code?: string | null;
}

/** Codes where nothing happens because the computer that has to do the work does not answer. */
const COMPUTER_CODES = new Set([
  'AGENT_REQUIRED',
  'AGENT_STALLED',
  'AGENT_ID_CONFLICT',
  'AGENT_UPDATE_REQUIRED',
  'COMPUTER_SILENT'
]);

/** A delivery check younger than this is part of the update, not a doubt about it. */
const CONFIRMING_MS = 120_000;

const VIDEO_STAGES = new Set(['waiting_video', 'restitching']);
const VIDEO_STATES = new Set(['accepted', 'preparing', 'unknown']);

/** Nobody holds the round and its next try has a time: the row waits, it is not being updated. */
function roundWaitsForRetry(row: CatalogRegistryItem, retryAt: unknown): boolean {
  return Boolean(retryAt) && !catalogRoundHeld(row);
}

export function catalogRowWord(
  row: CatalogRegistryRow,
  now: number,
  opts: { queued: boolean; changing?: boolean }
): CatalogRowWord {
  const activity = catalogRowActivity(row, now);
  const active = activity.active;
  const generation = row.videoGeneration;
  const profile = row.profile;

  if (!active && catalogDriveStanding(row) === 'other_folder')
    return { word: 'detached', tone: 'quiet', action: null, code: row.lastUpdateError ?? null };

  if (generation?.state === 'cancel_requested') {
    // A stop that hangs because the computer is silent is that computer's problem, not progress.
    if (activity.motion === 'stalled')
      return {
        word: 'waitsComputer',
        tone: 'attention',
        action: null,
        code: activity.code,
        retryAt: activity.retryAt
      };
    return { word: 'stopping', tone: 'neutral', action: null };
  }

  // The server's own lock (a round, a restitch) names itself; until it does, the change is «Changing».
  if (opts.changing && !active) return { word: 'changing', tone: 'neutral', action: null };

  // A press on «Оновити» is answered at once; the server's answer replaces it (091 US1).
  if (opts.queued && !active) return { word: 'queued', tone: 'neutral', action: 'stop' };

  // A computer that is only quiet while a round runs is not a fault (072): it goes on when it
  // wakes. It is attention once the round stalls, names a computer code, or ended without video.
  const computerFault =
    activity.motion === 'stalled' ||
    (activity.motion === 'problem' && COMPUTER_CODES.has(activity.code ?? '')) ||
    (!active && videoWaitsForComputer(row));
  const computerQuiet = active && catalogComputerSilent(row, now);
  if (computerFault || computerQuiet)
    return {
      word: 'waitsComputer',
      tone: computerFault ? 'attention' : 'neutral',
      action: active ? 'stop' : 'run',
      code: activity.code ?? row.videoKept?.reason ?? null,
      retryAt: activity.retryAt
    };

  if (activity.motion === 'problem')
    return {
      word: 'failed',
      tone: 'danger',
      action: 'stop',
      code: activity.code,
      retryAt: activity.retryAt
    };

  const confirming =
    profile?.reconciliationRequired === true &&
    (profile.lastResult === 'running' || now - Date.parse(profile.updatedAt) < CONFIRMING_MS);
  if (catalogVerifying(row) || confirming)
    return { word: 'verifying', tone: 'neutral', action: null };

  if (active) {
    const videoWork =
      (row.updateStage !== undefined &&
        row.updateStage !== null &&
        VIDEO_STAGES.has(row.updateStage)) ||
      // The round's own re-stitch sets (an R2 round) and its video set are work on video.
      catalogRestitchCount(row) !== null ||
      (!row.updatePending && generation != null && VIDEO_STATES.has(generation.state));
    if (videoWork) {
      const count = catalogRestitchCount(row) ?? undefined;
      const fromSet =
        !count && generation && generation.requestedCount > 0
          ? {
              ready: Math.min(generation.registeredCount, generation.requestedCount),
              total: generation.requestedCount
            }
          : undefined;
      const shown = count ?? fromSet;
      return {
        word: 'restitching',
        tone: 'accent',
        action: 'stop',
        ...(shown ? { count: { ready: shown.ready, total: shown.total } } : {}),
        retryAt: activity.retryAt
      };
    }
    const waitingTurn =
      activity.motion === 'waiting' &&
      activity.stop === 'round' &&
      (!row.updateStage || row.updateStage === 'preparing') &&
      !catalogRestitchCount(row);
    if (
      roundWaitsForRetry(row, activity.retryAt) ||
      waitingTurn ||
      (opts.queued && activity.motion === 'waiting')
    )
      return { word: 'queued', tone: 'neutral', action: 'stop', retryAt: activity.retryAt };
    return { word: 'updating', tone: 'accent', action: 'stop', retryAt: activity.retryAt };
  }

  // A video set whose outcome nobody confirmed: not work to stop, a result to look at.
  if (generation?.state === 'unknown')
    return { word: 'unconfirmed', tone: 'attention', action: 'run', code: 'VIDEO_UNKNOWN' };

  if (
    profile?.reconciliationRequired ||
    row.lastUpdateError === 'CATALOG_ATTEMPT_STATE_INCONSISTENT' ||
    profile?.lastResult === 'unknown'
  )
    return {
      word: 'unconfirmed',
      tone: 'attention',
      action: null,
      code: row.lastUpdateError ?? null
    };

  const autoStopped = catalogVideosAutoStopped(row);
  // A refused re-stitch would only meet the same refusal again: the way on is the settings.
  const blocked = needsVideo(row) && profile?.restitchStatus === 'blocked';
  if (row.lastUpdateError || profile?.lastResult === 'failed' || blocked || autoStopped)
    return {
      word: 'failed',
      tone: 'danger',
      action: blocked ? 'configure' : 'retry',
      code: row.lastUpdateError ?? autoStopped ?? profile?.restitchBlockedCode ?? null
    };

  const success = lastSuccess(row);
  // The sheet is updated and the video stays while the next is made: calm (owner, 2026-12-05).
  if (videoKept(row))
    return { word: 'updated', tone: 'quiet', action: 'run', at: success, keptVideo: true };

  if (profile?.lastResult === 'partial')
    return { word: 'partial', tone: 'attention', action: 'run', code: null };

  if (success || row.updateCount > 0)
    return { word: 'updated', tone: 'quiet', action: 'run', at: success };
  return { word: 'new', tone: 'quiet', action: 'run' };
}
