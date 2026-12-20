import type { CatalogRegistryRow } from '../../api/team';
import {
  catalogComputerSilent,
  catalogDriveStanding,
  catalogRestitchCount,
  catalogRowActivity,
  catalogVerifying,
  catalogVideosAutoStopped,
  needsVideo
} from './catalogRowActivity';
import { lastSuccess, videoKept, videoWaitsForComputer } from './catalogRowState';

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
  | 'detached';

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
  action: 'run' | 'stop' | 'retry' | null;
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

export function catalogRowWord(
  row: CatalogRegistryRow,
  now: number,
  opts: { queued: boolean }
): CatalogRowWord {
  const activity = catalogRowActivity(row, now);
  const active = activity.active;
  const generation = row.videoGeneration;
  const profile = row.profile;

  if (!active && catalogDriveStanding(row) === 'other_folder')
    return { word: 'detached', tone: 'quiet', action: null, code: row.lastUpdateError ?? null };

  if (generation?.state === 'cancel_requested')
    return { word: 'stopping', tone: 'neutral', action: null };

  // A press on «Оновити» is answered at once; the server's answer replaces it (091 US1).
  if (opts.queued && !active) return { word: 'queued', tone: 'neutral', action: 'stop' };

  const computerProblem =
    activity.motion === 'stalled' ||
    (activity.motion === 'problem' && COMPUTER_CODES.has(activity.code ?? '')) ||
    catalogComputerSilent(row, now) ||
    videoWaitsForComputer(row);
  if (computerProblem)
    return {
      word: 'waitsComputer',
      tone: 'attention',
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
    if (waitingTurn || (opts.queued && activity.motion === 'waiting'))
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
  if (
    row.lastUpdateError ||
    profile?.lastResult === 'failed' ||
    (needsVideo(row) && profile?.restitchStatus === 'blocked') ||
    autoStopped
  )
    return {
      word: 'failed',
      tone: 'danger',
      action: 'retry',
      code: row.lastUpdateError ?? autoStopped ?? profile?.restitchBlockedCode ?? null
    };

  if (profile?.lastResult === 'partial' || videoKept(row))
    return { word: 'partial', tone: 'attention', action: 'run', code: null };

  const success = lastSuccess(row);
  if (success) return { word: 'updated', tone: 'quiet', action: 'run', at: success };
  return { word: 'new', tone: 'quiet', action: 'run' };
}
