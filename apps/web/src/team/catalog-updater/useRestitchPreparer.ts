import { spaceStorageAgentSupported } from '@video-compressor/shared';
import {
  claimRestitchForInstalledAgent,
  claimSpaceRestitchForInstalledAgent
} from '../restitch/claim';
import { rememberSpaceRun } from '../../api/space-operations';
import { useEffect, useRef, useState } from 'react';
import {
  parseMaterialRestitchPrep,
  usablePrep,
  type TeamRestitchDefaults
} from '@video-compressor/shared';
import { cancelTeamAgentProcess, startTeamAgentProcess, toolEventUrl } from '../../api/client';
import { useAgentEventStream } from '../../api/useAgentEventStream';
import { useOptionalAgent } from '../../AgentContext';
import { teamApi, type RestitchClaim } from '../../api/team';
import { ensureRestitchImages } from '../restitch/images';
import { withReadDeadline } from '../readCoordinator';
import {
  backgroundRecoveryStatus,
  ensureBackgroundRecovery,
  RECOVERY_CHANGED,
  type BackgroundRecoveryStatus,
  type RecoverySetupObservation
} from '../../api/recovery';
import { healRefusedBackground, selfHealWait } from './backgroundSelfHeal';

/**
 * This tab as a preparer of the catalog updater's spare copies (023).
 *
 * While the space's updater runs with re-stitching on, a member who may process and whose Soty app is
 * connected lends the app to it: the tab asks drive-ops for the next copy to make, hands the process to
 * the app — the same re-stitch the app already runs for a download — and keeps the lease while it
 * works. The copy lands through the ordinary finalize, where the server makes it the catalog's spare.
 * With no tab like this open, rounds keep moving the IDs and the sheets keep their video.
 *
 * One lease per member is enforced by the database, so a second tab of the same member simply finds
 * nothing to do.
 */

const POLL_MS = 30_000;
const AFTER_JOB_MS = 3_000;
const HEARTBEAT_MS = 25_000;
const PROGRESS_POLL_MS = 5_000;
const MAX_BACKOFF_MS = 5 * 60_000;
const RETIRING_LOOK_MS = 60_000;
const SELF_HEAL_LOOK_MS = 60_000;
/** Refusals that an early repeat cannot change: looked at again at the longest pause. */
const SLOW_LOOK_CODES = new Set(['AGENT_UPDATE_REQUIRED', 'PERMISSION_DENIED', 'AUTH_REQUIRED']);

export interface RestitchPreparerClient {
  claimRestitchJob: (teamId: string) => Promise<RestitchClaim | null>;
  heartbeatRestitchJob: (
    jobId: string,
    leaseToken: string,
    progress?: RestitchProgress
  ) => Promise<boolean>;
  completeRestitchJob: (input: {
    jobId: string;
    leaseToken: string;
    outcome: 'finalized' | 'failed';
    errorCode: string | null;
  }) => Promise<boolean>;
  startProcess: typeof startTeamAgentProcess;
  cancelProcess: typeof cancelTeamAgentProcess;
  ensureImages?: typeof ensureRestitchImages;
}

const defaultClient: RestitchPreparerClient = {
  claimRestitchJob: claimRestitchForInstalledAgent,
  heartbeatRestitchJob: (jobId, leaseToken, progress) =>
    teamApi.heartbeatRestitchJob(jobId, leaseToken, progress),
  completeRestitchJob: input => teamApi.completeRestitchJob(input),
  startProcess: startTeamAgentProcess,
  cancelProcess: cancelTeamAgentProcess,
  ensureImages: ensureRestitchImages
};

/**
 * An R2 space's spares (owner, 2026-12-05): claimed through space-storage, run as an R2 run.
 * The background agent is not handed a spare until it keeps a held job outside its Keychain
 * credential (next app release), so an open page makes them on the member's Soty meanwhile.
 */
export const spaceRestitchPreparerClient: RestitchPreparerClient = {
  claimRestitchJob: claimSpaceRestitchForInstalledAgent,
  heartbeatRestitchJob: (jobId, leaseToken, progress) =>
    teamApi.heartbeatSpaceRestitchJob(jobId, leaseToken, progress),
  completeRestitchJob: input => teamApi.completeSpaceRestitchJob(input),
  startProcess: request => {
    // The agent reads and writes this run through space-storage, never Drive.
    rememberSpaceRun(request.operationId);
    return startTeamAgentProcess(request);
  },
  cancelProcess: cancelTeamAgentProcess,
  ensureImages: ensureRestitchImages
};

type RestitchProgressStage = 'downloading' | 'processing' | 'uploading' | 'finalizing';
interface RestitchProgress {
  progress: number;
  stage: RestitchProgressStage;
}
const PROGRESS_STAGES: readonly string[] = ['downloading', 'processing', 'uploading', 'finalizing'];

/** A preparation the app can trust for this exact file, or none — the run then inspects for itself. */
function preparedFor(claim: RestitchClaim): unknown {
  const parsed = parseMaterialRestitchPrep(claim.options.prepared);
  return usablePrep(parsed.ok ? parsed.value : null, claim.videoDriveVersion);
}

function errorCode(error: unknown): string {
  const message = error instanceof Error ? error.message : '';
  return /^[A-Z][A-Z0-9_]{1,63}$/u.test(message) ? message : 'PROCESS_FAILED';
}

/** Runs one claimed job to its end; resolves once the server has been told. */
export async function runRestitchClaim(
  claim: RestitchClaim,
  client: RestitchPreparerClient,
  isStopped: () => boolean,
  liveProgress: () => RestitchProgress | null = () => null,
  teamId?: string
): Promise<void> {
  let cancelled = false;
  let reporting = false;
  let lastReport: RestitchProgress | null = null;
  let lastHeartbeatAt = Date.now();
  const heartbeat = window.setInterval(() => {
    if (reporting || cancelled) return;
    const progress = liveProgress();
    if (
      Date.now() - lastHeartbeatAt < HEARTBEAT_MS &&
      (!progress ||
        (lastReport?.progress === progress.progress && lastReport.stage === progress.stage))
    )
      return;
    reporting = true;
    void client
      .heartbeatRestitchJob(claim.jobId, claim.leaseToken, progress ?? undefined)
      .then(cancel => {
        lastHeartbeatAt = Date.now();
        lastReport = progress;
        if (cancel && !cancelled) {
          cancelled = true;
          void client.cancelProcess(claim.operationId).catch(() => false);
        }
      })
      .catch(() => undefined)
      .finally(() => {
        reporting = false;
      });
  }, PROGRESS_POLL_MS);
  let outcome: 'finalized' | 'failed' = 'failed';
  let code: string | null = null;
  try {
    // A job that carries the space's drawn pictures (030) needs nothing from any library.
    const drawn = Array.isArray(claim.options.screens) ? claim.options.screens : null;
    if (!drawn && client.ensureImages && teamId) {
      await client.ensureImages(teamId, claim.options.defaults as TeamRestitchDefaults);
    }
    const result = await client.startProcess({
      operationId: claim.operationId,
      toolId: claim.toolId,
      options: {
        defaults: claim.options.defaults,
        prepared: preparedFor(claim),
        ...(claim.options.tailVideos ? { tailVideos: claim.options.tailVideos } : {}),
        ...(drawn ? { screens: drawn, teamId: claim.options.teamId ?? teamId } : {})
      },
      sourceGrant: claim.sourceGrant,
      finalizeGrant: claim.finalizeGrant
    });
    if (result.state === 'succeeded') outcome = 'finalized';
    else code = 'PROCESS_FAILED';
  } catch (error) {
    code = errorCode(error);
  } finally {
    window.clearInterval(heartbeat);
  }
  // A run the updater called off needs no report; nor does one this tab abandoned on unmount.
  if (cancelled || (isStopped() && code === 'PROCESS_CANCELED')) return;
  await client
    .completeRestitchJob({
      jobId: claim.jobId,
      leaseToken: claim.leaseToken,
      outcome,
      errorCode: outcome === 'failed' ? code : null
    })
    .catch(() => false);
}

export function useRestitchPreparer(input: {
  teamId: string;
  /** Updater running with re-stitching on, the member may process, and the app is connected. */
  enabled: boolean;
  /**
   * The space keeps its files on R2. Its spares are claimed through space-storage and made by
   * this page even while the member's background agent owns the space's other work: that agent
   * takes no spare yet, and the database keeps one lease per member.
   */
  onR2?: boolean;
  client?: RestitchPreparerClient;
  /** Told once when the server says this page is too old to claim (030). */
  onOutdated?: () => void;
  onAgentOutdated?: () => void;
  /** Current authorized workspace session; absence keeps the legacy read-only owner. */
  automatic?: { actorId: string; sessionKey: string };
  onSetupStage?: (event: RecoverySetupObservation) => void;
  /**
   * Changes when the space's updater changed (a catalog's auto-update or re-stitch turned on, a
   * round closed): an idle tab asks for a job at once instead of at its next 30-second look.
   * Owner, 2026-12-05: «відео має перезашиватись одразу коли включили автооновлення».
   */
  wake?: unknown;
}): {
  preparing: boolean;
  backgroundStatus: BackgroundRecoveryStatus | null;
  setupErrorCode: string | null;
} {
  const { teamId, enabled } = input;
  const agentOutdatedRef = useRef(input.onAgentOutdated);
  agentOutdatedRef.current = input.onAgentOutdated;
  const outdatedRef = useRef(input.onOutdated);
  outdatedRef.current = input.onOutdated;
  const onR2 = input.onR2 === true;
  const chosenClient = input.client ?? (onR2 ? spaceRestitchPreparerClient : defaultClient);
  const clientRef = useRef(chosenClient);
  clientRef.current = chosenClient;
  const [preparing, setPreparing] = useState(false);
  const [watching, setWatching] = useState<string | null>(null);
  const progressRef = useRef<RestitchProgress | null>(null);
  const agent = useOptionalAgent();
  const [backgroundStatus, setBackgroundStatus] = useState<BackgroundRecoveryStatus | null>(null);
  const [setupErrorCode, setSetupErrorCode] = useState<string | null>(null);
  const automaticActor = input.automatic?.actorId;
  const automaticSession = input.automatic?.sessionKey;
  const setupStageRef = useRef(input.onSetupStage);
  setupStageRef.current = input.onSetupStage;
  const wakeRef = useRef<(() => void) | null>(null);
  useEffect(() => {
    wakeRef.current?.();
  }, [input.wake]);

  useAgentEventStream<{
    type: 'team:operations';
    operations: Array<{ operationId: string; state: string; stage: string; progress: number }>;
  }>({
    url: watching ? toolEventUrl('team') : null,
    channel: 'team',
    multiplexed: Boolean(agent?.capabilities?.includes('event-stream')),
    enabled: Boolean(watching),
    onMessage: event => {
      if (event.type !== 'team:operations' || !watching) return;
      const operation = event.operations.find(item => item.operationId === watching);
      if (
        operation?.state !== 'running' ||
        !PROGRESS_STAGES.includes(operation.stage) ||
        !Number.isFinite(operation.progress)
      )
        return;
      progressRef.current = {
        progress: Math.max(0, Math.min(100, Math.round(operation.progress))),
        stage: operation.stage as RestitchProgressStage
      };
    }
  });

  const nativeSupported = agent?.capabilities?.includes('team-background-recovery') === true;
  const actorBound = agent?.capabilities?.includes('team-background-recovery-actor-bound') === true;
  const agentConnected = agent?.connection === 'connected';
  const nativeInstanceId = agent?.lastKnownAgent?.instanceId;
  // An R2 space's background work is claimed by contract 3 (1.8.0) only; an older Soty is
  // refused with AGENT_UPDATE_REQUIRED on its first claim (06.12: a 1.7.2 app on stable was set
  // up five times in a day, each set-up refused within a second, each read as «lost permission»).
  const r2TooOld =
    onR2 && agentConnected && !spaceStorageAgentSupported(agent?.toolContracts ?? {});
  // Unknown native status must not start a competing browser executor.
  const [nativeOwner, setNativeOwner] = useState<boolean | null>(null);
  useEffect(() => {
    setBackgroundStatus(null);
    setSetupErrorCode(null);
    if (!nativeSupported) {
      setNativeOwner(false);
      return;
    }
    if (!agentConnected) {
      setNativeOwner(null);
      return;
    }
    let live = true;
    let revision = 0;
    let retry: number | null = null;
    let requestController: AbortController | null = null;
    let failures = 0;
    setNativeOwner(null);
    const refresh = () => {
      if (retry !== null) window.clearTimeout(retry);
      retry = null;
      const requestedRevision = ++revision;
      requestController?.abort();
      const controller = new AbortController();
      requestController = controller;
      setNativeOwner(null);
      const isCurrent = () => live && requestedRevision === revision && !controller.signal.aborted;
      void withReadDeadline(signal => backgroundRecoveryStatus(teamId, signal), controller.signal)
        .then(async value => {
          if (!isCurrent()) return;
          setBackgroundStatus(value);
          // Setting it up again cannot help: say «update Soty», enroll nothing.
          if (r2TooOld) throw new Error('AGENT_UPDATE_REQUIRED');
          // An older Soty that reports «blocked» for a refused credential never asks by itself.
          const refused =
            !!automaticActor &&
            actorBound &&
            value.automaticSetup === 'blocked' &&
            value.reason === 'needs_agent_setup' &&
            // Too old for the server: a new credential would be refused the same way.
            value.errorCode !== 'AGENT_UPDATE_REQUIRED';
          if (refused && selfHealWait(teamId) === 0) {
            // A repair that took announces the change, and this look is replaced by a new one.
            await healRefusedBackground(teamId);
            if (!isCurrent()) return;
          }
          if (automaticActor && actorBound) {
            // Native ownership is the only executor in the automatic mode.
            // A disabled/unknown response must not open a browser claim race.
            if (['eligible', 'pending'].includes(value.automaticSetup ?? '')) {
              value = await ensureBackgroundRecovery(teamId, {
                actorId: automaticActor,
                isCurrent,
                signal: controller.signal,
                onSetupStage: event => setupStageRef.current?.(event)
              });
            } else if (!value.enabled && !value.automaticSetup) {
              throw new Error('AGENT_UPDATE_REQUIRED');
            }
          }
          if (!isCurrent()) return;
          failures = 0;
          setBackgroundStatus(value);
          setSetupErrorCode(null);
          setNativeOwner(automaticActor && actorBound ? true : value.enabled);
          // The native credential can expire while this tab stays open. Re-read
          // ownership without making the browser a second worker.
          // A space «retiring» (an old Soty holding its withdrawn credential, 21.12) is read
          // again in a minute while it is in front of the person, so it moves on once let go.
          if (automaticActor && actorBound)
            retry = window.setTimeout(
              refresh,
              value.automaticSetup === 'retiring' && document.visibilityState === 'visible'
                ? RETIRING_LOOK_MS
                : refused
                  ? Math.min(MAX_BACKOFF_MS, selfHealWait(teamId) || SELF_HEAL_LOOK_MS)
                  : MAX_BACKOFF_MS
            );
        })
        .catch(error => {
          if (isCurrent()) {
            setNativeOwner(null);
            const code = errorCode(error);
            setSetupErrorCode(code);
            // No refusal is final: an update, a sign-in or returned rights may come any time.
            if (SLOW_LOOK_CODES.has(code) || code.startsWith('ENTITLEMENT_')) {
              retry = window.setTimeout(refresh, MAX_BACKOFF_MS);
              return;
            }
            // A transient loopback failure must not disable preparation until
            // the next focus/reconnect. Keep ownership unknown until a fresh read.
            failures += 1;
            retry = window.setTimeout(
              refresh,
              Math.min(MAX_BACKOFF_MS, POLL_MS * 2 ** Math.min(failures - 1, 4))
            );
          }
        });
    };
    refresh();
    const changedInAnotherTab = (event: StorageEvent) => {
      if (event.key === RECOVERY_CHANGED) refresh();
    };
    window.addEventListener(RECOVERY_CHANGED, refresh);
    window.addEventListener('storage', changedInAnotherTab);
    window.addEventListener('focus', refresh);
    return () => {
      live = false;
      requestController?.abort();
      if (retry !== null) window.clearTimeout(retry);
      window.removeEventListener(RECOVERY_CHANGED, refresh);
      window.removeEventListener('storage', changedInAnotherTab);
      window.removeEventListener('focus', refresh);
    };
  }, [
    teamId,
    nativeSupported,
    actorBound,
    agentConnected,
    nativeInstanceId,
    automaticActor,
    automaticSession,
    r2TooOld
  ]);

  useEffect(() => {
    if (!enabled || (!onR2 && nativeSupported && (!agentConnected || nativeOwner !== false)))
      return;
    let stopped = false;
    let timer: number | null = null;
    let failures = 0;
    /** Waiting for the next look with nothing in hand (not working, not backing off). */
    let idle = false;
    let lastClaimAt = 0;
    let toldAgentOutdated = false;
    let toldOutdated = false;

    const schedule = (delay: number, idleWait = false) => {
      if (stopped) return;
      idle = idleWait;
      timer = window.setTimeout(() => void tick(), delay);
    };
    // The updater changed: an idle look comes now, though never sooner than AFTER_JOB_MS after
    // the last one, so a burst of changes is one claim.
    wakeRef.current = () => {
      if (stopped || !idle || timer === null) return;
      window.clearTimeout(timer);
      schedule(Math.max(0, lastClaimAt + AFTER_JOB_MS - Date.now()));
    };

    const tick = async () => {
      timer = null;
      idle = false;
      if (stopped) return;
      lastClaimAt = Date.now();
      let claim: RestitchClaim | null;
      try {
        claim = await clientRef.current.claimRestitchJob(teamId);
        failures = 0;
      } catch (error) {
        // An old app or a page that predates the space's settings (030) can run nothing it
        // claims: said once, then asked again only at the longest pause.
        const code = errorCode(error);
        if (code === 'AGENT_UPDATE_REQUIRED' || code === 'RESTITCH_CLIENT_OUTDATED') {
          if (code === 'AGENT_UPDATE_REQUIRED' && !toldAgentOutdated) {
            toldAgentOutdated = true;
            agentOutdatedRef.current?.();
          }
          if (code === 'RESTITCH_CLIENT_OUTDATED' && !toldOutdated) {
            toldOutdated = true;
            outdatedRef.current?.();
          }
          schedule(MAX_BACKOFF_MS);
          return;
        }
        failures += 1;
        schedule(Math.min(MAX_BACKOFF_MS, POLL_MS * 2 ** Math.min(failures - 1, 4)));
        return;
      }
      if (stopped) {
        // A focus/ownership change can stop this executor while its cloud claim
        // is in flight. It has never reached the app, so return the lease.
        if (claim) {
          await clientRef.current
            .completeRestitchJob({
              jobId: claim.jobId,
              leaseToken: claim.leaseToken,
              outcome: 'failed',
              errorCode: 'PROCESS_CANCELED'
            })
            .catch(() => false);
        }
        return;
      }
      if (!claim) {
        schedule(POLL_MS, true);
        return;
      }
      setPreparing(true);
      progressRef.current = { progress: 0, stage: 'downloading' };
      setWatching(claim.operationId);
      try {
        await runRestitchClaim(
          claim,
          clientRef.current,
          () => stopped,
          () => progressRef.current,
          teamId
        );
      } finally {
        progressRef.current = null;
        if (!stopped) {
          setWatching(null);
          setPreparing(false);
        }
      }
      schedule(AFTER_JOB_MS);
    };

    schedule(AFTER_JOB_MS);
    return () => {
      stopped = true;
      wakeRef.current = null;
      if (timer !== null) window.clearTimeout(timer);
      setPreparing(false);
    };
  }, [enabled, onR2, teamId, nativeSupported, nativeOwner, agentConnected, nativeInstanceId]);

  return { preparing, backgroundStatus, setupErrorCode };
}
