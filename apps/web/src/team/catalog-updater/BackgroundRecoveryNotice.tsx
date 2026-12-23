import { useEffect, useRef, useState } from 'react';
import { compareProductVersions } from '@video-compressor/shared';
import { useOptionalAgent } from '../../AgentContext.js';
import { windowsNeedsManualUpdate } from '../../components/ReleaseUpdateNotice.js';
import { disableBackgroundRecovery, type BackgroundRecoveryStatus } from '../../api/recovery.js';
import { analytics } from '../../analytics/service.js';
import { Alert, Button } from '../../components/ui/index.js';
import { useI18n } from '../../i18n.js';
import { canRepairBackground } from '../workspace/useSpaceHealth.js';
import { teamErrorMessageFor } from '../errors.js';
import { BackgroundRecoveryRetryButton } from '../tariffs/BackgroundRecoverySettings.js';
import { UpdateSotyAction, useAgentTooOldForSpace, useUpdateSotyText } from './updateSoty.js';

/**
 * Normal automatic setup is quiet; an authority/update problem must remain visible.
 *
 * A computer whose own credential the server refused is not «no permission»: the person has it,
 * Soty lost it (incident 2026-11-22). The page repairs that by itself, quietly, at most twice per
 * space and page (owner, 2026-12-06: the banner kept confusing people): the old credential is
 * withdrawn and the page's own setup loop sets up a new one. Only if that does not hold does the
 * banner say so, calmly, with the same repair on a button.
 *
 * A Soty too old for the space is not lost either (06.12: a 1.7.2 app in an R2 space was refused
 * on every claim, and «Налаштувати заново» set it up again five times). That says «update Soty»
 * with the way to do it, and nothing is repaired.
 */

export const SELF_HEAL_ATTEMPTS = 2;
/** The second attempt waits this long after the first. */
export const SELF_HEAL_BACKOFF_MS = 60_000;
/**
 * A space «retiring» this long is held by its old background credential, not leaving it.
 *
 * Production 2026-12-21 (Windows, Soty 1.8.1): «Налаштувати заново» left the space «retiring»
 * for an hour, because a Soty before 1.8.3 lets its old credential go only after its own pause
 * (fixed in the agent, e611ef301). The page set nothing up and said nothing; the person waited.
 * A short «retiring» is the normal hand-over and shows nothing.
 */
export const RETIRING_STUCK_MS = 30_000;
/** The first Soty that lets a withdrawn credential go at once. */
const RETIRES_AT_ONCE = '1.8.3';

function useStuckRetiring(retiring: boolean): boolean {
  const [stuck, setStuck] = useState(false);
  useEffect(() => {
    setStuck(false);
    if (!retiring) return;
    const timer = window.setTimeout(() => setStuck(true), RETIRING_STUCK_MS);
    return () => window.clearTimeout(timer);
  }, [retiring]);
  return retiring && stuck;
}

/** One tab repairs; the others wait this long before they may. */
const LOCK_MS = 45_000;
const LOCK_KEY = 'soty.recovery.self-heal.v1';

const tabId = typeof crypto !== 'undefined' ? crypto.randomUUID() : String(Math.random());
const attempts = new Map<string, { count: number; at: number }>();

/** Tests only. */
export function forgetSelfHealAttempts(): void {
  attempts.clear();
}

const lockKey = (teamId: string) => `${LOCK_KEY}:${teamId}`;

function readLock(teamId: string): { owner?: string; until?: number } | null {
  try {
    const raw = window.localStorage.getItem(lockKey(teamId));
    return raw ? (JSON.parse(raw) as { owner?: string; until?: number }) : null;
  } catch {
    return null;
  }
}

function lockedByOther(teamId: string, now: number): boolean {
  const held = readLock(teamId);
  return !!held && held.owner !== tabId && typeof held.until === 'number' && held.until > now;
}

/** True when this tab holds the repair of this space, or has just taken it. */
function takeLock(teamId: string, now: number): boolean {
  if (lockedByOther(teamId, now)) return false;
  try {
    window.localStorage.setItem(
      lockKey(teamId),
      JSON.stringify({ owner: tabId, until: now + LOCK_MS })
    );
  } catch {
    // No storage: this tab repairs on its own.
    return true;
  }
  return readLock(teamId)?.owner === tabId;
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
      flow_step: `background_self_heal_${attempt}`,
      ...(event === 'operation_started'
        ? {}
        : { outcome: event === 'operation_completed' ? 'success' : 'failure' }),
      ...(errorCode ? { error_code: errorCode } : {})
    });
  } catch {
    /* Diagnostics never change the repair. */
  }
}

const codeOf = (error: unknown) =>
  error instanceof Error && /^[A-Z][A-Z0-9_]{1,63}$/u.test(error.message)
    ? error.message
    : 'NETWORK';

/** The one repair: withdraw the refused credential; the page's setup loop sets up a new one. */
export function BackgroundRepairButton({
  teamId,
  repair = disableBackgroundRecovery,
  onError
}: {
  teamId: string;
  repair?: (teamId: string) => Promise<unknown>;
  onError?: (code: string | null) => void;
}) {
  const { t } = useI18n();
  const [repairing, setRepairing] = useState(false);
  return (
    <Button
      variant="outline"
      size="sm"
      disabled={repairing}
      onClick={() => {
        setRepairing(true);
        onError?.(null);
        void repair(teamId)
          .catch(error => onError?.(codeOf(error)))
          .finally(() => setRepairing(false));
      }}
    >
      {t(repairing ? 'backgroundRecoveryRepairing' : 'backgroundRecoveryRepair')}
    </Button>
  );
}

export function BackgroundRecoveryNotice({
  teamId,
  status,
  errorCode,
  onR2 = false,
  autoRepair = true,
  repair: repairCall = disableBackgroundRecovery,
  now = Date.now
}: {
  teamId: string;
  status: BackgroundRecoveryStatus | null;
  errorCode: string | null;
  /** The space keeps its files on Soty storage: its background work needs contract 3. */
  onR2?: boolean;
  /** The page's own setup loop runs here (an authorized member), so a repair can take hold. */
  autoRepair?: boolean;
  repair?: (teamId: string) => Promise<unknown>;
  now?: () => number;
}) {
  const { t } = useI18n();
  const tooOld = useAgentTooOldForSpace(teamId, onR2);
  const updateText = useUpdateSotyText();
  const agent = useOptionalAgent();
  const agentVersion = agent?.agentVersion ?? null;
  // A Windows Soty before 1.8.5 cannot update itself: quit it in the tray, then install (Fleur).
  const manualUpdate = windowsNeedsManualUpdate(agent?.agentRuntime?.platform, agentVersion);
  const stuckRetiring =
    useStuckRetiring(status?.automaticSetup === 'retiring') &&
    agentVersion !== null &&
    compareProductVersions(agentVersion.split('+')[0], RETIRES_AT_ONCE) === -1;
  const [repairing, setRepairing] = useState(false);
  const [repairError, setRepairError] = useState<string | null>(null);
  // A wake-up: the effect looks again (backoff over, another tab's lock expired).
  const [tick, setTick] = useState(0);
  const running = useRef(false);

  const blockedForSetup =
    status?.automaticSetup === 'blocked' && status.reason === 'needs_agent_setup';
  const outdated = errorCode === 'AGENT_UPDATE_REQUIRED' || (blockedForSetup && tooOld);
  const lost = !errorCode && blockedForSetup && !outdated;
  const record = attempts.get(teamId) ?? { count: 0, at: 0 };
  const selfHealing =
    lost &&
    autoRepair &&
    (record.count < SELF_HEAL_ATTEMPTS || running.current || lockedByOther(teamId, now()));

  useEffect(() => {
    if (!lost || !autoRepair || running.current) return;
    let live = true;
    let timer: number | null = null;
    const later = (ms: number) => {
      timer = window.setTimeout(() => {
        if (live) setTick(value => value + 1);
      }, ms);
    };
    const current = attempts.get(teamId) ?? { count: 0, at: 0 };
    const wait = current.count === 0 ? 0 : current.at + SELF_HEAL_BACKOFF_MS - now();
    if (current.count >= SELF_HEAL_ATTEMPTS) {
      // Spent here; another tab's repair still in hand is waited for, then the banner shows.
      if (lockedByOther(teamId, now())) later(5_000);
    } else if (wait > 0) {
      later(wait);
    } else if (!takeLock(teamId, now())) {
      // Another tab is repairing this space: wait for it instead of a second repair.
      later(5_000);
    } else {
      running.current = true;
      const attempt = current.count + 1;
      attempts.set(teamId, { count: attempt, at: now() });
      const flowId = crypto.randomUUID();
      track('operation_started', flowId, attempt);
      void repairCall(teamId)
        .then(
          () => track('operation_completed', flowId, attempt),
          error => track('operation_failed', flowId, attempt, codeOf(error))
        )
        .finally(() => {
          running.current = false;
          setTick(value => value + 1);
        });
    }
    return () => {
      live = false;
      if (timer !== null) window.clearTimeout(timer);
    };
  }, [lost, autoRepair, teamId, repairCall, now, tick]);

  const retryable =
    status?.enabled &&
    status.state === 'blocked' &&
    (status.reason === 'retry_exhausted' || status.reason === 'checkpoint_unavailable');
  const rateWaiting = status?.enabled && status.errorCode === 'RATE_LIMITED';
  const code = errorCode ?? (status?.automaticSetup === 'blocked' ? 'PERMISSION_DENIED' : null);
  if (!errorCode && !stuckRetiring && (retryable || rateWaiting)) {
    return (
      <Alert
        color={retryable ? 'warning' : 'info'}
        variant="subtle"
        action={
          retryable && autoRepair ? (
            <BackgroundRecoveryRetryButton teamId={teamId} onError={setRepairError} />
          ) : undefined
        }
      >
        <span>
          {t(rateWaiting ? 'backgroundRecoveryRateLimited' : 'backgroundRecoveryRetryPaused')}
          {!rateWaiting && status.errorCode
            ? ` ${teamErrorMessageFor({ code: status.errorCode }, t)}`
            : ''}
          {repairError ? ` ${teamErrorMessageFor({ code: repairError }, t)}` : ''}
        </span>
      </Alert>
    );
  }
  if (!code && !stuckRetiring) return null;

  if (outdated || stuckRetiring)
    return (
      <Alert color="warning" variant="subtle" action={<UpdateSotyAction />}>
        <span>{manualUpdate ? t('releaseManualInstruction') : updateText}</span>
      </Alert>
    );

  if (lost) {
    if (selfHealing) return null;
    const repair = async () => {
      setRepairing(true);
      setRepairError(null);
      try {
        // Withdraws the refused credential on both sides; the page's own setup loop hears the
        // change and sets up a new one.
        await repairCall(teamId);
      } catch (error) {
        setRepairError(codeOf(error));
      } finally {
        setRepairing(false);
      }
    };
    return (
      <Alert
        color="info"
        variant="subtle"
        action={
          <Button variant="outline" size="sm" disabled={repairing} onClick={() => void repair()}>
            {t(repairing ? 'backgroundRecoveryRepairing' : 'backgroundRecoveryRetry')}
          </Button>
        }
      >
        <span>
          {t('backgroundRecoveryNotStarted')}
          {repairError ? ` ${teamErrorMessageFor({ code: repairError }, t)}` : ''}
        </span>
      </Alert>
    );
  }
  return (
    <Alert
      color="warning"
      variant="subtle"
      action={
        autoRepair && canRepairBackground(status, errorCode) ? (
          <BackgroundRepairButton teamId={teamId} repair={repairCall} onError={setRepairError} />
        ) : undefined
      }
    >
      <span>
        {t('backgroundRecoveryAttention')} {teamErrorMessageFor({ code: repairError ?? code }, t)}
      </span>
    </Alert>
  );
}
