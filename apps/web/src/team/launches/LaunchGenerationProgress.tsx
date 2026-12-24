import {
  LAUNCH_POOL_WAIT_CODES,
  type LaunchGeneration,
  type LaunchStage
} from '@video-compressor/shared';
import { useCallback, useEffect, useRef, useState, type ReactNode } from 'react';
import { CircleAlert, Clock3 } from 'lucide-react';
import { ICON_SIZE, ICON_STROKE } from '../../components/icons';
import { Alert, Button, Card, StageProgress } from '../../components/ui/index';
import { useI18n, type TranslationKey } from '../../i18n';
import { useTeamOperation } from '../processing/useTeamOperation';
import { useOptionalTeam } from '../TeamContext';
import { teamErrorMessage } from '../errors';
import { CatalogFixButton, catalogCodeMessage } from '../catalogFixActions';
import { useQuotaRefusal } from '../pool/RefusalAlert';
import {
  launchProgressStages,
  launchProgressDisplayStage,
  launchStageLabels,
  newLaunchProgressMemory,
  rememberLaunchProgress
} from './progress';
import { restitchSettingsError, restitchMediaError } from './recovery';
import { parseComputerPresence, stoppedForSilence, useComputerWait } from './computerWait';
import { useLaunchElapsed } from './useLaunchElapsed';
import { useLaunchProgressWatch } from './useLaunchProgressWatch';
import { useSustained } from '../../lib/useSustained';

/**
 * Codes with which the server's recovery pass picks an interrupted catalog launch up again by
 * itself, thirty seconds later (service_list_launch_catalog_recovery). Such an interruption is a pause in
 * the run, not its end: 1.4.3 said "Generation stopped" while the server went on to finish it.
 */
const RECOVERED_INTERRUPTIONS = new Set([
  'DRIVE_UNAVAILABLE',
  'RATE_LIMITED',
  'LAUNCH_INTERNAL_ERROR',
  'LAUNCH_RESULT_UNCERTAIN',
  'GROUP_RECONCILING',
  'LEASE_MISMATCH',
  'UNKNOWN',
  'PROCESS_RESULT_UNCERTAIN'
]);

export function LaunchGenerationProgress({
  generation,
  onCancel,
  onFailedRestitch,
  disabled,
  teamId,
  method = 'catalog',
  restitchEnabled = Boolean(
    generation?.videoGeneration ||
    generation?.restitchOperationId ||
    generation?.stage.startsWith('restitch_')
  ),
  pendingStage,
  requestError,
  onRefresh,
  onOpenRestitchSettings,
  onUseOriginalVideo,
  launchId,
  requestErrorCode,
  requestErrorDefinitive = false,
  requestCause,
  retryActions,
  creativeAliases,
  space = false,
  sotyAway = false
}: {
  /** 057 T119: an R2 space's Launch: its variations' wait reason is said, with its door. */
  space?: boolean;
  /**
   * The open page's passes found no Soty on this computer, or lost it with runs in its hands
   * (useSpaceCatalogVariantRunner), for five seconds by now. Known before the server has any
   * word on the computer: the videos are said to wait for it instead of being counted as if
   * they were made.
   */
  sotyAway?: boolean;
  /** 062: creatives in order, to name the video whose restitch failed. */
  creativeAliases?: readonly string[];
  onOpenRestitchSettings?: () => void;
  onUseOriginalVideo?: () => void;
  launchId?: string;
  requestErrorCode?: string | null;
  retryActions?: ReactNode;
  generation: LaunchGeneration | null;
  onCancel: () => void;
  onFailedRestitch?: (operationId: string | null) => void;
  disabled: boolean;
  teamId?: string;
  method?: 'catalog' | 'other';
  restitchEnabled?: boolean;
  pendingStage?: LaunchStage | null;
  requestError?: string | null;
  /** The server refused the request outright; no generation is running. */
  requestErrorDefinitive?: boolean;
  /** What was thrown: a refusal for room carries its numbers. */
  requestCause?: unknown;
  onRefresh?: (signal: AbortSignal) => Promise<void>;
}) {
  const { t, language } = useI18n();
  const offline = useOffline();
  const activeRestitch = Boolean(generation?.videoGeneration) || restitchEnabled;
  const workspace = useOptionalTeam();
  const observingRestitch = !pendingStage && generation?.state === 'waiting_dependency';
  const child = useTeamOperation({
    teamId: teamId ?? '',
    operationId: observingRestitch && teamId ? (generation.restitchOperationId ?? null) : null,
    workspaceObservation: true,
    workflowId: generation?.id
  });
  const retainedVideoInterruption = Boolean(
    generation?.videoGeneration?.state === 'unknown' &&
    ['failed', 'partial', 'interrupted'].includes(generation.state)
  );
  const canonicalCancellationPending = Boolean(
    generation &&
    (['cancel_requested', 'canceled_with_cleanup_pending'].includes(generation.state) ||
      generation.videoGeneration?.state === 'cancel_requested')
  );
  const retainCanonicalStatus = retainedVideoInterruption || canonicalCancellationPending;
  const current = pendingStage && !retainCanonicalStatus ? null : generation;
  const videoGeneration = current?.videoGeneration;
  const videoPending = Boolean(
    videoGeneration &&
    ['accepted', 'preparing', 'cancel_requested', 'unknown'].includes(videoGeneration.state)
  );
  const requestedStage = retainCanonicalStatus
    ? generation!.stage
    : (pendingStage ?? current?.stage ?? 'validation');
  const cancelling =
    pendingStage === 'cancel' ||
    videoGeneration?.state === 'cancel_requested' ||
    current?.state === 'cancel_requested' ||
    current?.state === 'canceled_with_cleanup_pending';
  const cleanupPending = current?.state === 'canceled_with_cleanup_pending';
  const terminal =
    current &&
    ['failed', 'partial', 'interrupted', 'succeeded', 'canceled'].includes(current.state);
  const childState =
    child.operation && !['running', 'pending'].includes(child.operation.state)
      ? child.operation.state
      : (child.localState ?? child.operation?.state);
  const childFailed = observingRestitch && (childState === 'failed' || childState === 'canceled');
  const childSucceeded = observingRestitch && childState === 'succeeded';
  // An interrupted catalog run whose video result is not settled yet is picked
  // up again on its own: the agent resumes or the server takes the variant over,
  // and the launch recovery carries on (1.4.3). It used to say «Генерацію
  // зупинено» with «Повторити» while the run finished 5 of 5 seven minutes later.
  // A catalog step that met a picture pool not ready yet waits for it and is taken up again by
  // the server (20261231949100), interrupted between tries and running during one. Past the
  // wait's bound the server stops it with another code, which is said as an error.
  const waitingForImages = Boolean(
    method === 'catalog' &&
    current?.errorCode &&
    LAUNCH_POOL_WAIT_CODES.includes(current.errorCode) &&
    ['accepted', 'running', 'interrupted'].includes(current.state)
  );
  const recovering = Boolean(
    waitingForImages ||
    (method === 'catalog' &&
      current?.state === 'interrupted' &&
      !childFailed &&
      (!current.errorCode || RECOVERED_INTERRUPTIONS.has(current.errorCode)))
  );
  const checkingVideoResult = recovering && retainedVideoInterruption;
  // Retry is not offered while the run is still picking itself up; it returns
  // only if the recovery has not moved for a while.
  const recoveryStalled = useSustained(recovering, LAUNCH_RECOVERY_PATIENCE_MS);
  const stage = launchProgressDisplayStage({
    generation: current,
    stage: requestedStage,
    restitch: activeRestitch,
    childSucceeded
  });
  const reconciling = Boolean(
    current &&
    ['accepted', 'running', 'waiting_dependency'].includes(current.state) &&
    requestError &&
    requestErrorCode &&
    ['LEASE_MISMATCH', 'LEASE_EXPIRED', 'LAUNCH_BUSY', 'LAUNCH_RESULT_UNCERTAIN'].includes(
      requestErrorCode
    )
  );
  const failedChildId =
    childFailed && !child.streamDisconnected ? (generation?.restitchOperationId ?? null) : null;
  useEffect(() => {
    onFailedRestitch?.(failedChildId);
    return () => onFailedRestitch?.(null);
  }, [failedChildId, onFailedRestitch]);
  const canonicalTerminalCause = Boolean(
    current &&
    ['failed', 'partial', 'interrupted'].includes(current.state) &&
    current.errorCode &&
    ![
      'UNKNOWN',
      'LAUNCH_BUSY',
      'LEASE_MISMATCH',
      'LEASE_EXPIRED',
      'LAUNCH_RESULT_UNCERTAIN',
      'PROCESS_RESULT_UNCERTAIN'
    ].includes(current.errorCode)
  );
  const code =
    (canonicalTerminalCause ? current?.errorCode : null) ??
    (reconciling ? null : requestErrorCode) ??
    current?.errorCode ??
    (childFailed
      ? (child.localErrorCode ??
        child.operation?.errorCode ??
        (childState === 'canceled' ? 'PROCESS_CANCELED' : 'PROCESS_FAILED'))
      : null);
  // A generation that stopped on a changed source froze its video and its re-stitch pictures
  // when it was accepted, so the general "reopen the file" does not help: it is started again.
  const codeMessage = !code
    ? null
    : code === 'SOURCE_CHANGED'
      ? t('launchesProgressSourceChanged')
      : code === 'TOO_LARGE' && method === 'catalog' && space
        ? t('launchesProgressCatalogVideoTooLarge')
        : // The server stopped the videos after thirty minutes without the computer that makes
          // them (20261231939600): what was made stays, and Retry takes it up.
          code === 'AGENT_REQUIRED' && canonicalTerminalCause && method === 'catalog' && space
          ? t('computerNoAnswer')
          : teamErrorMessage(code, t, space ? 'r2' : workspace?.activeTeam?.storageBackend);
  const needsAttention =
    !recovering &&
    Boolean(
      code ||
      (!reconciling && requestError) ||
      childFailed ||
      (terminal && current?.state !== 'succeeded' && current?.state !== 'canceled')
    );
  const evidence = JSON.stringify([
    current?.id,
    current?.stateVersion,
    current?.state,
    stage,
    current?.progress,
    videoGeneration,
    current?.steps,
    child.operation?.id,
    child.operation?.state,
    child.operation?.stage,
    child.operation?.progress,
    child.operation?.updatedAt,
    child.localProgress?.stage,
    child.localProgress?.progress,
    childState
  ]);
  // A recovering run is watched like a running one, so its finish shows without a reload.
  const watching = videoPending || recovering || (!terminal && (cancelling || !needsAttention));
  const refreshChild = child.refetch;
  const refresh = useCallback(
    async (signal: AbortSignal) => {
      await Promise.all([onRefresh?.(signal), observingRestitch ? refreshChild?.() : undefined]);
    },
    [onRefresh, observingRestitch, refreshChild]
  );
  const watch = useLaunchProgressWatch(
    watching,
    evidence,
    refresh,
    canonicalCancellationPending && onRefresh ? `${teamId ?? ''}:${generation!.id}` : undefined,
    space && !activeRestitch && (current?.state === 'accepted' || current?.state === 'running')
  );
  // The server's own reason («nothing makes them») is said as it is; short of one, a quiet
  // computer is waited for out loud instead of spun for.
  // The server names the computer its sets wait for; an older one says nothing about a space's
  // own sets, made from the open page, so there the local sign of life counts.
  const presence = parseComputerPresence((current as { computer?: unknown } | null)?.computer);
  const videosPending = Boolean(
    (space || presence) &&
    teamId &&
    !cancelling &&
    videoGeneration &&
    ['accepted', 'preparing'].includes(videoGeneration.state) &&
    !videoGeneration.waitReason &&
    videoGeneration.registeredCount < videoGeneration.requestedCount
  );
  const quietWait = useComputerWait({
    teamId: teamId ?? '',
    pending: videosPending,
    made: `${videoGeneration?.setId ?? ''}:${videoGeneration?.registeredCount ?? 0}`,
    presence,
    setIds: [
      ...(videoGeneration?.setId ? [videoGeneration.setId] : []),
      ...(videoGeneration?.spaceSets?.map(set => set.setId) ?? [])
    ]
  });
  // The page's own passes are the first to know that Soty is not there (owner, 2026-12-07).
  const computerWait = videosPending && sotyAway ? (quietWait ?? 'waiting') : quietWait;
  const nobodyMaking = Boolean(computerWait || (space && videoGeneration?.waitReason));
  // Contact is any fresh word on the run, whichever way it came: a change in what it shows
  // (a realtime signal, the steady read, Soty's own progress on this computer) or the server
  // answering the steady read. A dropped channel is not news: the read every ten seconds covers
  // it, and the channel reconnects by itself. Production 2026-12-10: the realtime channel
  // alone said «Оновлення прогресу недоступні» with «Повторити» over a run whose videos kept
  // being made one after another.
  // Without a read of its own, the page only knows the run through the realtime channel.
  const channelOnly = !onRefresh && workspace?.realtimeConnectionState === 'connected';
  const silentSince = useSilence(
    watching && !channelOnly,
    `${evidence}|${watch.answeredAt}`,
    LAUNCH_SILENCE_MS
  );
  const uncertain = silentSince !== null;
  const elapsedLabel = useLaunchElapsed(
    `${teamId ?? ''}:${launchId ?? 'new'}`,
    generation,
    Boolean(pendingStage && pendingStage !== 'cancel'),
    watching
  );
  const localLabels: Record<string, TranslationKey> = {
    downloading: 'teamOperationDownloading',
    processing: 'launchesStageRestitchProcessing',
    uploading: 'launchesStageRestitchUploading',
    finalizing: 'teamOperationFinalizing'
  };
  const childStage = !child.streamDisconnected
    ? (child.localProgress?.stage ?? child.operation?.stage)
    : child.operation?.stage;
  const action = childSucceeded
    ? t('launchesProgressVideoReady')
    : t(
        observingRestitch && childStage
          ? (localLabels[childStage] ?? launchStageLabels[stage] ?? 'launchesStageUnknown')
          : (launchStageLabels[stage] ?? 'launchesStageUnknown')
      );
  const measured = current?.progress;
  const validMeasured =
    stage === requestedStage &&
    !observingRestitch &&
    measured &&
    Number.isFinite(measured.completed) &&
    Number.isFinite(measured.total) &&
    measured.total > 0 &&
    measured.completed >= 0 &&
    measured.completed <= measured.total;
  const childPercent = child.localProgress?.progress ?? child.operation?.progress;
  const validChild =
    observingRestitch &&
    !childSucceeded &&
    typeof childPercent === 'number' &&
    Number.isFinite(childPercent) &&
    childPercent >= 0 &&
    childPercent <= 100;
  const videoPhase = ['downloading', 'processing', 'uploading', 'finalizing'].indexOf(
    childStage ?? ''
  );
  // Encoding 100% is not video delivery: upload and finalization still follow.
  const fraction =
    validChild && videoPhase >= 0
      ? (videoPhase + childPercent / 100) / 4
      : validMeasured
        ? measured.completed / measured.total
        : undefined;
  const observedStages = launchProgressStages(
    {
      generation: current,
      stage,
      method,
      restitch: activeRestitch,
      childSucceeded,
      // A stale observation does not undo completed work or turn it into a failure.
      attention: needsAttention || cancelling || uncertain,
      fraction
    },
    t
  );
  const progressMemory = useRef(newLaunchProgressMemory());
  const stages = rememberLaunchProgress(progressMemory.current, {
    scope: `${teamId ?? ''}:${current?.id ?? 'pending'}`,
    generation: current,
    stage,
    stages: observedStages,
    attention: needsAttention || cancelling || uncertain
  });
  const confirmedAction =
    progressMemory.current.stage && progressMemory.current.stage !== stage && current
      ? t(launchStageLabels[progressMemory.current.stage] ?? 'launchesStageUnknown')
      : action;
  const statusLabel = cancelling
    ? t(cleanupPending ? 'launchesStageCleanup' : 'launchesStageCancel')
    : current?.state === 'canceled'
      ? t(stoppedForSilence(current) ? 'computerStoppedTitle' : 'teamAuditCanceled')
      : needsAttention
        ? t('launchesProgressLastConfirmed', { stage: confirmedAction })
        : computerWait
          ? t('computerWaitTitle')
          : confirmedAction;
  const currentIndex = stages.findIndex(
    entry => entry.state === 'active' || entry.state === 'attention'
  );
  const count =
    currentIndex >= 0
      ? t('productCatalogStageOf', { step: currentIndex + 1, total: stages.length })
      : undefined;
  const detail =
    !uncertain && !needsAttention && !cancelling
      ? validMeasured
        ? measured.source === 'registered_video_variants'
          ? videoGeneration
            ? count
            : t('catalogVideoCreationProgress', {
                ready: measured.completed,
                total: measured.total
              })
          : `${measured.completed} / ${measured.total} ${measured.unit}`
        : validChild
          ? `${Math.round(childPercent)}%`
          : count
      : count;
  const failed = Boolean(
    childFailed ||
    (current && ['failed', 'partial', 'interrupted'].includes(current.state) && !recovering)
  );
  const showError =
    !cancelling &&
    needsAttention &&
    current?.state !== 'succeeded' &&
    current?.state !== 'canceled';
  const room = useQuotaRefusal(
    teamId ?? '',
    showError && code === 'STORAGE_QUOTA_EXCEEDED'
      ? canonicalTerminalCause
        ? { code }
        : (requestCause ?? { code })
      : null
  );
  // Refused before anything ran: say so plainly, no "may still be running", no clock.
  const notStarted = showError && !failed && requestErrorDefinitive && !current;
  const unconfirmed =
    showError &&
    !failed &&
    !notStarted &&
    code !== 'AGENT_REQUIRED' &&
    Boolean(requestError || code === 'LAUNCH_RESULT_UNCERTAIN');
  // Google refused even after the automatic repeats (production 2026-11-12). Repeat sends the
  // same request key, so it can never duplicate: say that, not «may still be running».
  const googleBusy = unconfirmed && (code === 'DRIVE_UNAVAILABLE' || code === 'RATE_LIMITED');
  const showNotice =
    recovering ||
    canonicalCancellationPending ||
    cleanupPending ||
    reconciling ||
    (!showError && uncertain) ||
    Boolean(current?.stepsTruncated);
  return (
    <Card
      role="section"
      className={`launch-generation-progress${showError ? ' is-error' : uncertain ? ' is-unconfirmed' : ''}`}
      title={t('launchesProgressTitle')}
      aside={
        elapsedLabel &&
        !notStarted && (
          <span
            className="inline-flex items-center gap-2 rounded-md bg-surface px-3 py-2 text-caption text-muted tabular-nums"
            aria-label={t('launchesProgressElapsed', { time: elapsedLabel })}
          >
            <Clock3 size={ICON_SIZE} strokeWidth={ICON_STROKE} aria-hidden="true" />
            <span>{elapsedLabel}</span>
          </span>
        )
      }
    >
      {showError && (
        <Alert
          color="error"
          live="alert"
          action={room?.action}
          icon={<CircleAlert size={ICON_SIZE} strokeWidth={ICON_STROKE} />}
          title={t(
            failed
              ? 'launchesProgressStopped'
              : notStarted
                ? 'launchesProgressNotStarted'
                : googleBusy
                  ? 'launchesProgressGoogleBusy'
                  : unconfirmed
                    ? 'launchesProgressErrorUnconfirmed'
                    : 'launchesProgressActionRequired'
          )}
        >
          {room?.text ||
            (!canonicalTerminalCause && !reconciling && requestError) ||
            codeMessage ||
            t('launchesProgressActionRequired')}
          {unconfirmed && (
            <span className="launch-progress-error-hint">
              {t(googleBusy ? 'launchesProgressRetrySafe' : 'launchesProgressUnconfirmedHint')}
            </span>
          )}
        </Alert>
      )}
      <StageProgress
        captionBelow
        stages={stages}
        label={statusLabel}
        detail={detail ?? '\u00a0'}
        active={
          watching &&
          !cancelling &&
          !uncertain &&
          !needsAttention &&
          !nobodyMaking &&
          (videoGeneration?.state !== 'unknown' || checkingVideoResult)
        }
        stepsLabel={t('launchesSteps')}
      />
      {videoGeneration && (
        <p role="status" className="field-hint">
          {t('catalogVideoCreationProgress', {
            ready: videoGeneration.registeredCount,
            total: videoGeneration.requestedCount
          })}
          {videoGeneration.state === 'unknown'
            ? ` · ${t(checkingVideoResult ? 'catalogVideoCheckingResult' : 'catalogVideoCreationUnknown')}`
            : videoGeneration.state === 'cancel_requested'
              ? ` · ${t('catalogVideoCreationCanceling')}`
              : videoGeneration.state === 'canceled'
                ? ` · ${t('teamAuditCanceled')}`
                : ''}
        </p>
      )}
      {computerWait && teamId && (
        // The person has to act, so it stands out as the quick launch's does: a quiet note under
        // «0 з 2» was read as work going on (owner, prod 2026-12-21: «просто сидів чекав»).
        <Alert
          color="warning"
          live="status"
          action={<CatalogFixButton teamId={teamId} code="AGENT_REQUIRED" />}
        >
          {t(computerWait === 'silent' ? 'computerSilent' : 'computerWaiting')}
        </Alert>
      )}
      {space && teamId && videoGeneration?.waitReason && videoGeneration.state === 'preparing' && (
        <div className="flex flex-col items-start gap-2" role="status">
          <p className="team-inline-note m-0">
            {catalogCodeMessage(videoGeneration.waitReason, t, { space: true })}
          </p>
          <CatalogFixButton teamId={teamId} code={videoGeneration.waitReason} />
        </div>
      )}
      {showNotice && (
        <div className="launch-progress-notice">
          {recovering && !uncertain ? (
            <p role="status">
              {t(
                waitingForImages
                  ? 'launchesProgressWaitingForImages'
                  : checkingVideoResult
                    ? 'launchesProgressCheckingResult'
                    : 'launchesProgressRecovering'
              )}
            </p>
          ) : reconciling && !showError ? (
            <p role="status">{t('launchesProgressReconciling')}</p>
          ) : cleanupPending || canonicalCancellationPending ? (
            <p role="status">{t('launchesCleanupPending')}</p>
          ) : silentSince !== null && !showError ? (
            <Alert color="warning">
              {t(offline ? 'launchesProgressOffline' : 'launchesProgressServerSilent', {
                time: new Intl.DateTimeFormat(language === 'uk' ? 'uk-UA' : 'en-US', {
                  hour: '2-digit',
                  minute: '2-digit'
                }).format(silentSince)
              })}
            </Alert>
          ) : null}
          {current?.stepsTruncated && <p>{t('launchesStepsTruncated')}</p>}
        </div>
      )}
      {showError && activeRestitch && restitchMediaError(code) && onUseOriginalVideo && (
        <div className="flex flex-col items-start gap-3 rounded-md bg-surface p-3">
          <p className="m-0 text-caption text-muted">{t('launchesOriginalVideoHint')}</p>
          <Button color="neutral" disabled={disabled} onClick={onUseOriginalVideo}>
            {t('launchesUseOriginalVideo')}
          </Button>
        </div>
      )}
      <div className="launch-progress-actions flex flex-wrap items-center gap-2">
        {onOpenRestitchSettings && restitchSettingsError(code) && (
          <Button color="neutral" onClick={onOpenRestitchSettings}>
            {t('launchesOpenRestitchSettings')}
          </Button>
        )}
        {!cancelling &&
          (current?.state !== 'succeeded' || videoPending) &&
          current?.state !== 'canceled' && (
            <Button color="neutral" disabled={disabled} onClick={onCancel}>
              {t(current?.state === 'succeeded' ? 'catalogVideoCancel' : 'launchesCancel')}
            </Button>
          )}
        {needsAttention && videoGeneration?.failedOrdinal !== undefined && (
          <p className="m-0 basis-full text-ink-muted" role="status">
            {t('launchVideoSegmentFailed', {
              name:
                creativeAliases?.[videoGeneration.failedOrdinal] ??
                String(videoGeneration.failedOrdinal + 1)
            })}
          </p>
        )}
        {!canonicalCancellationPending &&
          (!recovering || recoveryStalled) &&
          (needsAttention || terminal) &&
          retryActions}
      </div>
    </Card>
  );
}

/**
 * How long nothing at all may be heard of a run — no change, no answer from the server —
 * before the page says so. Reads come every ten seconds and back off to thirty after a failure,
 * so this is several missed answers in a row, never one.
 */
export const LAUNCH_SILENCE_MS = 2 * 60_000;

/** A tab shown again after a long quiet: the read it starts at once may answer within this. */
const SILENCE_SHOWN_GRACE_MS = 15_000;

/**
 * When contact was last made, once nothing has been heard for `ms` while `active`; null before.
 * `contact` changes whenever a fresh word arrives, and each one starts the wait again.
 */
function useSilence(active: boolean, contact: string, ms: number): number | null {
  const [silence, setSilence] = useState<{ contact: string; since: number } | null>(null);
  useEffect(() => {
    setSilence(null);
    if (!active) return;
    const since = Date.now();
    let timer: ReturnType<typeof setTimeout> | null = null;
    // A hidden tab reads nothing, so its quiet is not the server's. Back on screen, the read
    // that follows at once gets a moment to answer before anything is said.
    const fire = () => {
      timer = null;
      if (document.visibilityState === 'hidden') return;
      setSilence({ contact, since });
    };
    const shown = () => {
      if (document.visibilityState === 'hidden' || timer || Date.now() - since < ms) return;
      timer = setTimeout(fire, SILENCE_SHOWN_GRACE_MS);
    };
    timer = setTimeout(fire, ms);
    document.addEventListener('visibilitychange', shown);
    return () => {
      if (timer) clearTimeout(timer);
      document.removeEventListener('visibilitychange', shown);
    };
  }, [active, contact, ms]);
  // A fresh word hides the note in the same render that brings it, not one effect later.
  return active && silence?.contact === contact ? silence.since : null;
}

/** Whether the browser itself says it is offline. */
function useOffline(): boolean {
  const [offline, setOffline] = useState(() => navigator.onLine === false);
  useEffect(() => {
    const update = () => setOffline(navigator.onLine === false);
    window.addEventListener('online', update);
    window.addEventListener('offline', update);
    return () => {
      window.removeEventListener('online', update);
      window.removeEventListener('offline', update);
    };
  }, []);
  return offline;
}

/** How long a run may pick itself up before Retry is offered as a way out. */
export const LAUNCH_RECOVERY_PATIENCE_MS = 3 * 60_000;
