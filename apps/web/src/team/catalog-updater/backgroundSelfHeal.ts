import { resetRefusedBackgroundCredential } from '../../api/recovery.js';
import { withRecoveryLock } from '../../api/recovery-lock.js';
import { analytics } from '../../analytics/service.js';

/*
 * A Soty before 1.8.6 keeps a refused credential and says «blocked» instead of asking for a new
 * one. The page repairs that by itself and says nothing: once per pause per space, whichever tab
 * gets there first, the pause doubling from a minute to an hour, for as long as it takes.
 */
export const SELF_HEAL_FIRST_PAUSE_MS = 60_000;
export const SELF_HEAL_MAX_PAUSE_MS = 60 * 60_000;
/** A repair this long after the previous one is a new story: the pause starts over. */
const FORGET_AFTER_MS = 2 * SELF_HEAL_MAX_PAUSE_MS;
/** Keeps the analytics step name short. */
const MAX_STEP = 99;
const KEY = 'soty.recovery.self-heal.v2:';

interface Attempts {
  count: number;
  at: number;
}
const memory = new Map<string, Attempts>();

/** Tests only. */
export function forgetSelfHealAttempts(): void {
  memory.clear();
}

function attemptsOf(teamId: string, now: number): Attempts {
  let value = memory.get(teamId);
  try {
    const stored = JSON.parse(window.localStorage.getItem(KEY + teamId) ?? 'null') as unknown;
    const item = stored as Partial<Attempts> | null;
    if (item && typeof item.count === 'number' && typeof item.at === 'number')
      value = { count: item.count, at: item.at };
  } catch {
    // No storage: this tab keeps its own count.
  }
  return value && now - value.at < FORGET_AFTER_MS ? value : { count: 0, at: 0 };
}

/** How long until the space may be repaired again; 0 is now. */
export function selfHealWait(teamId: string, now = Date.now()): number {
  const { count, at } = attemptsOf(teamId, now);
  if (count === 0) return 0;
  const pause = Math.min(SELF_HEAL_MAX_PAUSE_MS, SELF_HEAL_FIRST_PAUSE_MS * 2 ** (count - 1));
  return Math.max(0, at + pause - now);
}

function track(
  event: 'operation_started' | 'operation_completed' | 'operation_failed',
  flowId: string,
  attempt: number,
  errorCode?: string
) {
  try {
    analytics.track(event, {
      flow_id: flowId,
      flow_step: `background_self_heal_${Math.min(attempt, MAX_STEP)}`,
      ...(event === 'operation_started'
        ? {}
        : { outcome: event === 'operation_completed' ? 'success' : 'failure' }),
      ...(errorCode ? { error_code: errorCode } : {})
    });
  } catch {
    /* Diagnostics never change the repair. */
  }
}

/** Never throws: a failed repair is simply tried again after its pause. */
export async function healRefusedBackground(teamId: string, quiet = false): Promise<void> {
  try {
    await withRecoveryLock(teamId, undefined, async () => {
      // Another tab may have repaired it while this one waited.
      if (selfHealWait(teamId) > 0) return;
      const now = Date.now();
      const next = { count: attemptsOf(teamId, now).count + 1, at: now };
      memory.set(teamId, next);
      try {
        window.localStorage.setItem(KEY + teamId, JSON.stringify(next));
      } catch {
        // Kept in memory.
      }
      const flowId = crypto.randomUUID();
      track('operation_started', flowId, next.count);
      try {
        await resetRefusedBackgroundCredential(teamId, quiet);
        track('operation_completed', flowId, next.count);
      } catch (error) {
        const code =
          error instanceof Error && /^[A-Z][A-Z0-9_]{1,63}$/u.test(error.message)
            ? error.message
            : 'NETWORK';
        track('operation_failed', flowId, next.count, code);
      }
    });
  } catch {
    // The lock was not free in time; the next look tries again.
  }
}
