import type { HealthResponse } from '@video-compressor/shared';
import { request } from '../../api/client.js';
import { ensureAgentEntitlement } from '../../api/entitlement.js';
import {
  backgroundRecoveryStatus,
  ensureBackgroundRecovery,
  type BackgroundRecoveryStatus,
  type RecoverySetupObservation
} from '../../api/recovery.js';
import { withReadDeadline } from '../readCoordinator.js';
import { healRefusedBackground, selfHealWait } from './backgroundSelfHeal.js';

/*
 * Background work in the spaces nobody has open (owner, 2026-12-23: it simply works, always and
 * for everyone). A permission lives thirty days, ends with a sign-out and with lost rights, and
 * only a signed-in page may give a new one. The open space does that for itself
 * (`useRestitchPreparer`); this walks the others, one at a time, and says nothing to anyone.
 */

/** How many spaces a Soty keeps, by whether it says it keeps many (0905983d7). */
export const REACH_MANY_SPACES = 50;
export const REACH_FEW_SPACES = 6;
/** Places a walk never takes: they are for the spaces the person opens next. */
export const REACH_SPARE_PLACES = 2;
/** A space whose setup was refused is left alone this long, then twice as long, up to the most. */
export const REACH_FIRST_PAUSE_MS = 60_000;
export const REACH_MAX_PAUSE_MS = 15 * 60_000;
const STEP_TIMEOUT_MS = 10_000;

/** Answers about one space; anything else may mean that Soty or the server is away. */
const SPACE_REFUSALS = new Set([
  'AGENT_UPDATE_REQUIRED',
  'AUTH_REQUIRED',
  'EXPIRED',
  'INVALID_INPUT',
  'INVALID_RESPONSE',
  'NOT_FOUND',
  'PERMISSION_DENIED',
  'SPACE_BLOCKED',
  'WRONG_STATE'
]);

export interface ReachScope {
  actorId: string;
  /** Every space of this person where they may process files, the open one too. */
  spaceIds: readonly string[];
  /** The open space sets itself up. Read before each space: the person walks on meanwhile. */
  openSpaceId: () => string | null;
  isCurrent: () => boolean;
  signal: AbortSignal;
  manySpaces: boolean;
  onSetupStage?: (event: RecoverySetupObservation) => void;
}

/** A Soty before 1.8.6 keeps a refused credential and says «blocked» instead of asking anew. */
const refused = (value: BackgroundRecoveryStatus) =>
  value.automaticSetup === 'blocked' &&
  value.reason === 'needs_agent_setup' &&
  value.errorCode !== 'AGENT_UPDATE_REQUIRED';

/** A setup that was begun and not finished keeps a place in Soty as well. */
const holdsPlace = (value: BackgroundRecoveryStatus) =>
  value.enabled || value.automaticSetup === 'pending';

export type ReachPauses = Map<string, { count: number; until: number }>;

/** One walk over the spaces. Never throws. */
export async function reachBackgroundSpaces(scope: ReachScope, pauses: ReachPauses): Promise<void> {
  const live = () => scope.isCurrent() && !scope.signal.aborted;
  const step = <T>(run: (signal: AbortSignal) => Promise<T>) =>
    withReadDeadline(run, scope.signal, STEP_TIMEOUT_MS);
  const status = (teamId: string) => step(signal => backgroundRecoveryStatus(teamId, signal));
  // Counted once, when a space without a place first asks for one. A Soty that is full refuses
  // the next space, and that one may be the space in front of the person.
  const places: { free: number | null } = { free: null };
  const placeLeft = async () => {
    if (places.free === null) {
      let taken = 0;
      let silent = 0;
      for (const teamId of scope.spaceIds) {
        if (!live()) return false;
        // One that does not answer may hold a place, and never keeps the others from theirs.
        // After two in a row nobody else is asked: the rest are taken to hold one as well.
        const known = silent < 2 ? await status(teamId).catch(() => null) : null;
        if (!known || holdsPlace(known)) taken += 1;
        silent = known ? 0 : silent + 1;
      }
      places.free =
        (scope.manySpaces ? REACH_MANY_SPACES : REACH_FEW_SPACES) - REACH_SPARE_PLACES - taken;
    }
    return places.free > 0;
  };
  let unanswered = 0;
  for (const teamId of scope.spaceIds) {
    if (!live()) return;
    if (teamId === scope.openSpaceId() || (pauses.get(teamId)?.until ?? 0) > Date.now()) continue;
    try {
      let value = await status(teamId);
      if (!live()) return;
      // A repair gives the place up on the way to a new permission: it is still this space's.
      const held = holdsPlace(value);
      if (refused(value) && selfHealWait(teamId) === 0) {
        // A Soty nobody is signed in to says the same of a permission that works. Only then is
        // this person signed in: see `quiet` in api/recovery.ts.
        const health = await step(signal =>
          request<Partial<HealthResponse>>('/api/health', 'GET', signal)
        );
        if (!live()) return;
        if (health.entitlement?.enforced && !health.entitlement.entitled) {
          await step(signal => ensureAgentEntitlement(signal));
          value = await status(teamId);
          if (!live()) return;
        }
        if (refused(value)) {
          await healRefusedBackground(teamId, true);
          if (!live()) return;
          value = await status(teamId);
        }
      }
      const wanted = ['eligible', 'pending'].includes(value.automaticSetup ?? '');
      const place = wanted && (held || (await placeLeft()));
      if (!live()) return;
      if (place && teamId !== scope.openSpaceId()) {
        await ensureBackgroundRecovery(teamId, {
          actorId: scope.actorId,
          isCurrent: scope.isCurrent,
          signal: scope.signal,
          quiet: true,
          ...(scope.onSetupStage ? { onSetupStage: scope.onSetupStage } : {})
        });
        if (!held && places.free !== null) places.free -= 1;
      }
      pauses.delete(teamId);
      unanswered = 0;
    } catch (error) {
      if (!live()) return;
      const count = (pauses.get(teamId)?.count ?? 0) + 1;
      pauses.set(teamId, {
        count,
        until:
          Date.now() +
          Math.min(REACH_MAX_PAUSE_MS, REACH_FIRST_PAUSE_MS * 2 ** Math.min(count - 1, 8))
      });
      // One space without an answer never hides the ones behind it; two in a row is an outage.
      if (error instanceof Error && SPACE_REFUSALS.has(error.message)) unanswered = 0;
      else if (++unanswered >= 2) return;
    }
  }
}
