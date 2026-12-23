import { useToolOpened } from '../tools/tool-active';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useIntakeHeight } from '../components/useIntakeHeight';
import { useSettingsOpen } from '../components/useSettingsOpen';
import { SettingsBody, SettingsPanelHeader } from '../components/SettingsPanelHeader';
import { BatchBar, type BatchAction } from '../components/BatchBar';
import { FileList } from '../tools/FileList';
import { batchNext } from '../components/batch-next';
import { toggleSelection } from '../queue-ui';
import { Ban, Crown, Files, FolderOpen, Pause, Play, RefreshCw, Sparkles } from 'lucide-react';
import {
  LANDING_ERROR_CODES,
  knownErrorCode,
  LANDING_JOB_LIFECYCLE,
  isSettled,
  type LandingEvent,
  type LandingJob,
  type LandingSettings,
  isNewerSnapshot,
  defaultLandingSettings,
  DEFAULT_CRF,
  LANDING_HIGH_QUALITY_CRF,
  LANDING_IMAGE_QUALITY as IMAGE_QUALITY,
  type LandingState
} from '@video-compressor/shared';

import {
  toolEventUrl,
  landingFolderBegin,
  landingFolderFile,
  landingFolderFinish,
  request,
  requestBody,
  uploadLandingZip
} from '../api/client';
import { Onboarding } from '../App';
import { useAgent } from '../AgentContext';
import { useAgentEventStream } from '../api/useAgentEventStream';
import { DropZone } from '../components/DropZone';
import { ReconnectAction } from '../components/ReconnectAction';
import { useToolStateRead } from '../lib/use-tool-state-read';
import { ICON_SIZE, ICON_STROKE } from '../components/icons';
import { compactPath, formatSize } from '../format';
import { landingCountKey, useI18n, type Translate } from '../i18n';
import { usePageEntrance } from '../lib/navigation';
import { analytics } from '../analytics/service';
import { analyticsRunId, toolJobActivityEvents } from '../analytics/tools';
import { landingFailureError, trackToolError, type ToolErrorStage } from '../analytics/errors';
import { LandingJobCard, landingErrorKey, landingJobProgress } from './LandingJobCard';
import { Alert, HelpTip, RadioGroup, Spinner, Switch } from '../components/ui/index';

interface ToastMessage {
  id: number;
  text: string;
  tone: 'neutral' | 'success' | 'warning' | 'error';
}

interface UploadFile {
  file: File;
  relPath: string;
}

const readLandingState = () => request<LandingState>('/api/landing/state', 'GET');

export default function LandingOptimizerPage() {
  // The batch bar pins itself right under the intake, by the intake's real height.
  const intakeRef = useIntakeHeight();
  const { language, t } = useI18n();
  const { capabilities, connection, connectedOnce, reconnect } = useAgent();
  const multiplexed = capabilities.includes('event-stream');
  const entering = usePageEntrance();
  const [state, setStateRaw] = useState<LandingState | null>(null);

  /**
   * The one place this page's snapshot is written.
   *
   * Same rule as the queue context, for the same reason: a request in flight
   * when an event fires resolves second and would overwrite a newer snapshot
   * with an older one. Every writer below goes through here, so "newer wins" is
   * a property of the page rather than something each call site remembers.
   */
  const applyState = useCallback((next: LandingState | null) => {
    if (!next) return;
    setStateRaw(current => (isNewerSnapshot(next, current) ? next : current));
  }, []);
  const [help, setHelp] = useState(false);
  const [importing, setImporting] = useState(false);
  const [toasts, setToasts] = useState<ToastMessage[]>([]);
  const toastId = useRef(0);
  /** Live toast dismissal timers, so none of them outlives the page. */
  const toastTimers = useRef(new Set<number>());

  // Every dismissal timer dies with the page that scheduled it.
  useEffect(() => {
    const timers = toastTimers.current;
    return () => {
      for (const timer of timers) window.clearTimeout(timer);
      timers.clear();
    };
  }, []);
  const connected = connection === 'connected';
  const previousAnalyticsJobs = useRef<LandingJob[] | null>(null);

  useToolOpened('landing-optimizer', t('pageTitleLanding'));

  // Read again after every recovery, and said out loud when it fails (032 W12).
  const { stateError } = useToolStateRead(readLandingState, applyState, {
    tool: 'landing-optimizer'
  });

  // Through the shared hook rather than a socket of this page's own. Three pages each
  // opening their own `EventSource` is three of the seven connections the multiplexed
  // stream exists to replace — and three more places deciding for themselves whether the
  // local app is reachable.
  useAgentEventStream<LandingEvent>({
    url: connection === 'connected' ? toolEventUrl('landing') : null,
    channel: 'landing',
    multiplexed,
    enabled: connection === 'connected',
    onMessage: update => applyState(update.state)
  });

  const addToast = (text: string, tone: ToastMessage['tone'] = 'neutral') => {
    const id = ++toastId.current;
    setToasts(current => [...current, { id, text, tone }]);
    // D12. Tracked so unmount can clear it: a dismissal timer that fires after
    // the page is gone updates state on a tree that no longer exists.
    const timer = window.setTimeout(() => {
      toastTimers.current.delete(timer);
      setToasts(current => current.filter(toast => toast.id !== id));
    }, 3600);
    toastTimers.current.add(timer);
  };

  const handleError = (
    error: unknown,
    stage: ToolErrorStage<'landing-optimizer'> = 'optimize',
    runId?: string
  ) => {
    const message = error instanceof Error ? error.message : '';
    if (['CONNECTION_FAILED', 'TIMEOUT', 'PAIRING_REQUIRED'].includes(message)) reconnect();
    // A code is for the journal; the person gets its sentence.
    const code = knownErrorCode(LANDING_ERROR_CODES, message);
    const isCode = /^[A-Z][A-Z_]+$/.test(message);
    addToast(
      code
        ? t(landingErrorKey(code))
        : message && message.length < 120 && !isCode
          ? message
          : t('landingResultFailedTitle'),
      'error'
    );
    // 031 FR-052: the code and the stage, never the message the toast just showed.
    const run = analyticsRunId(runId);
    trackToolError({
      tool: 'landing-optimizer',
      stage,
      code: error,
      ...(run ? { runId: run } : { flowId: crypto.randomUUID() })
    });
  };

  const [selected, setSelected] = useState<ReadonlySet<string>>(new Set());
  const [lastSelectedIndex, setLastSelectedIndex] = useState<number | null>(null);
  const [busy, setBusy] = useState(false);
  const jobs = state?.jobs ?? (state?.job ? [state.job] : []);
  useEffect(() => {
    for (const event of toolJobActivityEvents(
      'landing-optimizer',
      previousAnalyticsJobs.current,
      jobs,
      {
        started: ['queued', 'processing'],
        completed: ['completed'],
        failed: ['failed'],
        cancelled: ['cancelled']
      },
      // 033 FR-007: the agent's code and the stage it names, never the card's text.
      (job, runId) => landingFailureError(job, runId)
    )) {
      analytics.track(event.name, event.properties);
      // The optimizer's own terminal beside the generic one, on the same `run_id` as its
      // `landing_optimization_started` (031 FR-050).
      if (event.name === 'operation_completed' || event.name === 'operation_failed') {
        analytics.track(
          event.name === 'operation_completed'
            ? 'landing_optimization_completed'
            : 'landing_optimization_failed',
          {
            tool_identifier: 'landing-optimizer',
            file_count: 1,
            ...(event.properties.run_id ? { run_id: event.properties.run_id } : {})
          }
        );
      }
    }
    previousAnalyticsJobs.current = jobs;
  }, [jobs]);
  const visibleJobs = useMemo(() => [...jobs].sort((a, b) => b.createdAt - a.createdAt), [jobs]);
  // A running landing has its own pause and stop on its row, and is not picked.
  const selectableIds = visibleJobs.filter(job => job.status !== 'processing').map(job => job.id);
  // A row that has gone, or has started, is no longer part of the selection.
  const picked = new Set(selectableIds.filter(id => selected.has(id)));
  const runningJob = jobs.find(job => job.status === 'processing') ?? null;
  const active = jobs.filter(job => job.status === 'processing' || job.status === 'queued').length;
  const completed = jobs.filter(job => job.status === 'completed');
  const failed = jobs.filter(job => job.status === 'failed');
  const ready = jobs.filter(job => job.status === 'ready').map(job => job.id);
  const finished = jobs.filter(job => isSettled(LANDING_JOB_LIFECYCLE, job.status));
  const empty = jobs.length === 0;
  const progress = useRunProgress(jobs);
  // Before the first snapshot arrives, the same defaults the agent would have sent.
  const settings = state?.settings ?? defaultLandingSettings();

  /** A started row has had its press: left selected, it would offer itself again once done. */
  const deselect = (ids: readonly string[]) => {
    setSelected(current => new Set([...current].filter(id => !ids.includes(id))));
    setLastSelectedIndex(null);
  };

  const updateSettings = async (patch: Partial<LandingSettings>) => {
    try {
      applyState(await requestBody<LandingState>('/api/landing/settings', patch));
    } catch (error) {
      handleError(error);
    }
  };

  /* The system dialog, then whatever it returned. A cancelled dialog changes nothing — the
     agent leaves the mode alone rather than switching to a folder nobody chose. */
  const chooseOutputFolder = async () => {
    try {
      applyState(await request<LandingState>('/api/landing/output/select', 'POST'));
    } catch (error) {
      handleError(error);
    }
  };

  const onDropData = async (data: DataTransfer) => {
    if (importing) return;
    const payloads = await collectDropped(data);
    if (!payloads.length) {
      addToast(t('landingUnsupportedDrop'), 'warning');
      return;
    }
    await importLandings(payloads);
  };

  const importLandings = async (payloads: DroppedPayload[]) => {
    setImporting(true);
    let loaded = 0;
    try {
      for (const payload of payloads) {
        try {
          if (payload.kind === 'zip') {
            applyState(await uploadLandingZip(payload.file));
            loaded += 1;
          } else if (payload.files.length) {
            await landingFolderBegin(payload.name);
            for (const item of payload.files) {
              await landingFolderFile(item.relPath, item.file);
            }
            applyState(await landingFolderFinish());
            loaded += 1;
          }
        } catch (error) {
          handleError(error, 'upload');
        }
      }
    } finally {
      setImporting(false);
    }
    if (loaded > 0) {
      analytics.track('landing_loaded', { tool_identifier: 'landing-optimizer' });
    }
  };

  const pick = async (endpoint: string) => {
    if (importing) return;
    setImporting(true);
    try {
      applyState(await request<LandingState>(endpoint, 'POST'));
    } catch (error) {
      handleError(error, 'upload');
    } finally {
      setImporting(false);
    }
  };

  // One start per landing, each on the id its terminal will carry (031 FR-050).
  const trackStarts = (ids: readonly string[]) => {
    for (const id of ids) {
      const runId = analyticsRunId(id);
      analytics.track('landing_optimization_started', {
        tool_identifier: 'landing-optimizer',
        file_count: 1,
        ...(runId ? { run_id: runId } : {})
      });
    }
  };

  const start = async (jobId: string) => {
    try {
      applyState(
        await request<LandingState>(`/api/landing/jobs/${encodeURIComponent(jobId)}/start`, 'POST')
      );
      deselect([jobId]);
      trackStarts([jobId]);
    } catch (error) {
      handleError(error, 'optimize', jobId);
    }
  };

  /*
   * The toolbar's run: the ready ones as they are, the finished ones prepared again first. The
   * agent's repeat only prepares a new landing, so its id is read off the snapshot and started
   * with the rest. One that cannot be prepared stays selected and holds nobody else back.
   */
  const run = async (ids: readonly string[]) => {
    setBusy(true);
    const fresh = ids.filter(id => ready.includes(id));
    const known = new Set(jobs.map(job => job.id));
    const refused = new Set<string>();
    try {
      for (const job of jobs.filter(one => ids.includes(one.id) && one.status !== 'ready')) {
        try {
          const next = await request<LandingState>(
            `/api/landing/jobs/${encodeURIComponent(job.id)}/repeat`,
            'POST'
          );
          applyState(next);
          // The newest of the same name: a landing somebody adds meanwhile is not ours to start.
          const added = next.jobs
            .filter(one => !known.has(one.id) && one.status === 'ready' && one.name === job.name)
            .at(-1);
          for (const one of next.jobs) known.add(one.id);
          if (!added) continue;
          fresh.push(added.id);
          // Such a row holds no result, and its replacement is now in the list.
          if (job.status !== 'completed') await remove(job.id);
        } catch (error) {
          refused.add(job.id);
          handleError(error, 'optimize', job.id);
        }
      }
      if (fresh.length) {
        applyState(await requestBody<LandingState>('/api/landing/start', { ids: fresh }));
        trackStarts(fresh);
      }
      deselect(ids.filter(id => !refused.has(id)));
    } catch (error) {
      handleError(error);
    } finally {
      setBusy(false);
    }
  };

  /*
   * Stopping one landing, not removing it.
   *
   * `remove` refuses while a landing is running — a job in flight has a workspace and a child
   * process behind it, and dropping the row would leave both. The agent has had a per-job
   * cancel for exactly this since stopping one of four became possible; nothing in the
   * interface had ever called it.
   */
  const stop = async (jobId: string) => {
    try {
      applyState(
        await request<LandingState>(`/api/landing/jobs/${encodeURIComponent(jobId)}/cancel`, 'POST')
      );
    } catch (error) {
      handleError(error);
    }
  };

  const remove = async (jobId: string) => {
    try {
      applyState(
        await request<LandingState>(`/api/landing/jobs/${encodeURIComponent(jobId)}`, 'DELETE')
      );
    } catch (error) {
      handleError(error);
    }
  };

  const removeSelected = async () => {
    if (!picked.size) return;
    try {
      applyState(await requestBody<LandingState>('/api/landing/remove', { ids: [...picked] }));
      setSelected(new Set());
    } catch (error) {
      handleError(error);
    }
  };

  const repeat = async (jobId: string) => {
    try {
      applyState(
        await request<LandingState>(`/api/landing/jobs/${encodeURIComponent(jobId)}/repeat`, 'POST')
      );
    } catch (error) {
      handleError(error);
    }
  };

  const pause = (jobId: string, paused: boolean) =>
    void requestBody<LandingState>(`/api/landing/jobs/${encodeURIComponent(jobId)}/pause`, {
      paused
    })
      .then(applyState)
      .catch(handleError);

  const reveal = (jobId: string, action: 'open' | 'reveal') =>
    void request(`/api/landing/jobs/${encodeURIComponent(jobId)}/output/${action}`, 'POST').catch(
      handleError
    );

  const stopAll = async () => {
    const stopping = active;
    try {
      applyState(await request<LandingState>('/api/landing/cancel-all', 'POST'));
      if (stopping) addToast(t('stoppedCount', { count: stopping }));
    } catch (error) {
      handleError(error);
    }
  };

  const clearFinished = async () => {
    try {
      applyState(await request<LandingState>('/api/landing/completed', 'DELETE'));
    } catch (error) {
      handleError(error);
    }
  };

  if (connection === 'checking') {
    return (
      <main className={`workspace compact-state${entering ? ' page-enter' : ''}`}>
        <Spinner size="md" />
        <span>{t('connectingAgent')}</span>
      </main>
    );
  }

  if (!connected && !connectedOnce) {
    return (
      <>
        <main className={`workspace${entering ? ' page-enter' : ''}`}>
          <Onboarding state={connection} help={help} setHelp={setHelp} connect={reconnect} t={t} />
        </main>
        <ToastRegion toasts={toasts} />
      </>
    );
  }

  const icon = { size: 18, strokeWidth: 1.75, 'aria-hidden': true } as const;
  const next = batchNext({
    // Rows can join a queue that is already going, so only an explicit choice counts as «next».
    running: active > 0 && !ready.some(id => picked.has(id)),
    selected: picked,
    ready,
    repeatable: finished.filter(job => job.repeatable).map(job => job.id),
    failed: jobs
      .filter(job => job.status === 'failed' || job.status === 'cancelled')
      .map(job => job.id),
    done: completed.length
  });
  // Results lie beside their originals, so «the folder» is the one of the latest result.
  const latest = [...completed]
    .filter(job => job.outputPath)
    .sort((a, b) => (b.finishedAt ?? 0) - (a.finishedAt ?? 0))[0];
  const folder: BatchAction | null = latest
    ? {
        label: t('openResultsFolder'),
        icon: <FolderOpen {...icon} />,
        disabled: !connected,
        run: () => reveal(latest.id, 'reveal')
      }
    : null;
  const startAction = (ids: string[]): BatchAction => {
    const word =
      next.kind === 'repeat'
        ? t('retry')
        : ids.some(id => picked.has(id))
          ? t('landingOptimizeSelected')
          : t('landingOptimizeAll');
    return {
      label: `${word} (${ids.length})`,
      icon: next.kind === 'repeat' ? <RefreshCw {...icon} /> : <Play {...icon} />,
      disabled: !connected || busy,
      loading: busy,
      run: () => void run(ids)
    };
  };
  const primary: BatchAction | null =
    next.kind === 'running'
      ? {
          label: t(runningJob?.paused ? 'resumeAll' : 'pauseAll'),
          icon: runningJob?.paused ? <Play {...icon} /> : <Pause {...icon} />,
          // Between two landings nobody is at work, and the button waits rather than goes.
          disabled: !connected || !runningJob,
          run: () => runningJob && pause(runningJob.id, !runningJob.paused)
        }
      : next.kind === 'start' || next.kind === 'repeat'
        ? startAction(next.ids)
        : next.kind === 'folder'
          ? folder
          : null;
  const originalTotal = completed.reduce((sum, job) => sum + job.originalMediaSize, 0);
  const optimizedTotal = completed.reduce((sum, job) => sum + job.optimizedMediaSize, 0);

  return (
    <>
      <main className={`workspace${entering ? ' page-enter' : ''}`}>
        {!connected && (
          <Alert
            className="blocking-message"
            color="neutral"
            variant="subtle"
            live="alert"
            title={t('linkConnectSoty')}
            action={<ReconnectAction surface="landing_optimizer" />}
          >
            {t('linkConnectSotyBody')}
          </Alert>
        )}
        {connected && stateError && (
          <Alert
            className="blocking-message"
            color="warning"
            variant="soft"
            live="alert"
            title={t('linkStateNotRead')}
            action={<ReconnectAction surface="landing_optimizer" />}
          />
        )}
        {connected && state && (!state.tools.ffmpeg || !state.tools.ffprobe) && (
          <section className="blocking-message blocking-error" role="alert">
            <div>
              <strong>{t('engineUnavailable')}</strong>
            </div>
          </section>
        )}

        {/* The drop zone first and the settings under it, as in the compressor: the thing you
            came to do, then the way it will be done. Nothing sits under the zone — the two
            pickers are the zone's own, because a landing arrives as either an archive or a
            folder and no system dialog offers both at once. */}
        <section ref={intakeRef} className="add-files-section" aria-label={t('landingDropTitle')}>
          <DropZone
            tool="landing"
            onSkipped={message => addToast(message, 'warning')}
            disabled={!connected || importing || !state?.tools.ffmpeg}
            importing={importing}
            spacious={empty}
            chooseFiles={() => void pick('/api/landing/select/zip')}
            addDroppedFiles={() => {}}
            onDropData={data => void onDropData(data)}
            title={t('landingDropTitle')}
            formats={t('landingDropFormats')}
            importingLabel={t('landingImporting')}
            secondaryAction={{
              label: t('landingChooseFolder'),
              run: () => void pick('/api/landing/select/folder'),
              disabled: !connected || importing
            }}
            t={t}
          />
        </section>

        {state && (
          <LandingSettingsPanel
            empty={empty}
            settings={settings}
            disabled={!connected || importing}
            update={updateSettings}
            chooseOutputFolder={() => void chooseOutputFolder()}
            t={t}
          />
        )}

        {!empty && (
          <BatchBar
            label={t('landingQueueTitle')}
            connected={connected}
            ids={selectableIds}
            selected={picked}
            onSelected={ids => {
              setSelected(ids);
              setLastSelectedIndex(null);
            }}
            total={{
              count: jobs.length,
              phrase: t(landingCountKey(language, jobs.length), { count: jobs.length })
            }}
            counts={{ active, completed: completed.length, failed: failed.length }}
            primary={primary}
            secondary={next.kind === 'repeat' ? folder : null}
            stop={
              active > 0
                ? {
                    label: t('batchStop'),
                    icon: <Ban {...icon} />,
                    disabled: !connected,
                    run: () => void stopAll()
                  }
                : null
            }
            remove={{ disabled: picked.size === 0, run: () => void removeSelected() }}
            clear={{
              label: t('landingClearFinished'),
              disabled: finished.length === 0,
              run: () => void clearFinished()
            }}
            progress={progress}
            saved={
              completed.length && originalTotal > 0
                ? {
                    sizes: `${formatSize(originalTotal, language)} → ${formatSize(optimizedTotal, language)}`,
                    percent: Math.round((1 - optimizedTotal / originalTotal) * 100)
                  }
                : null
            }
          />
        )}

        {/* Not a live region: a list that changes on a timer is a wall of speech a screen
            reader user cannot interrupt. */}
        <FileList label={t('landingQueueTitle')}>
          {visibleJobs.map((job, index) => (
            <LandingJobCard
              key={job.id}
              job={job}
              connected={connected}
              running={job.status === 'processing'}
              language={language}
              onStart={() => void start(job.id)}
              onReset={() => void remove(job.id)}
              onStop={() => void stop(job.id)}
              onReveal={action => reveal(job.id, action)}
              onRepeat={job.repeatable ? () => void repeat(job.id) : undefined}
              selected={picked.has(job.id)}
              onSelect={
                job.status === 'processing'
                  ? undefined
                  : (checked, shiftKey) => {
                      const update = toggleSelection(
                        picked,
                        job.id,
                        checked,
                        selectableIds,
                        lastSelectedIndex,
                        shiftKey
                      );
                      setSelected(update.selected);
                      setLastSelectedIndex(update.lastIndex ?? index);
                    }
              }
              onPause={paused => pause(job.id, paused)}
              t={t}
            />
          ))}
        </FileList>
      </main>
      <ToastRegion toasts={toasts} />
    </>
  );
}

/**
 * How much of what is running now is over, or null while nothing runs.
 *
 * The agent keeps no batch for this tool, so the page remembers which rows have been at work
 * since the queue last stood still; earlier results in the list are not part of it.
 */
function useRunProgress(jobs: readonly LandingJob[]) {
  const [run, setRun] = useState<ReadonlySet<string>>(new Set());
  const active = jobs.filter(job => job.status === 'processing' || job.status === 'queued');
  if (active.some(job => !run.has(job.id))) setRun(new Set([...run, ...active.map(job => job.id)]));
  else if (!active.length && run.size) setRun(new Set());
  if (!active.length) return null;
  const total =
    jobs.filter(job => run.has(job.id) && job.status !== 'cancelled').length || active.length;
  const done = total - active.length;
  const running = active.find(job => job.status === 'processing');
  const share = running ? (landingJobProgress(running) ?? 0) / 100 : 0;
  return { value: ((done + share) / total) * 100, paused: running?.paused === true, done, total };
}

export function LandingSettingsPanel({
  empty = true,
  settings,
  disabled,
  update,
  chooseOutputFolder,
  t
}: {
  /** Nothing on the page yet: the panel unfolds unless the person chose otherwise. */
  empty?: boolean;
  settings: LandingSettings;
  disabled: boolean;
  update: (patch: Partial<LandingSettings>) => void;
  /** Opens the system dialog; the agent stores whatever comes back. */
  chooseOutputFolder: () => void;
  t: Translate;
}) {
  const [open, toggleOpen] = useSettingsOpen('landing', empty);

  const mediaName = (on: boolean, quality: 'optimal' | 'high') =>
    !on ? t('landingMediaOff') : quality === 'high' ? t('highQuality') : t('optimal');

  /* The number behind the word, as the compressor prints "Optimal · 30 FPS · CRF 26 · 720p".
     "Optimal" on its own says which of two buttons is pressed and nothing about what it does;
     the dial is the whole answer, and it is the first thing anyone asks. */
  const imageDial = {
    optimal: `WebP ${IMAGE_QUALITY.optimal}`,
    high: `WebP ${IMAGE_QUALITY.high}`
  };
  const videoDial = { optimal: `CRF ${DEFAULT_CRF}`, high: `CRF ${LANDING_HIGH_QUALITY_CRF}` };

  return (
    <section
      className={`settings-panel landing-settings-panel ${open ? '' : 'is-collapsed'}`.trim()}
      aria-labelledby="landing-settings-title"
    >
      {/* The whole header is the toggle: gear and title on the left, what will actually run in
          the middle, chevron in the corner — the compressor's own header, because this is the
          same panel doing the same job. */}
      <SettingsPanelHeader
        title={t('landingQualityTitle')}
        titleId="landing-settings-title"
        bodyId="landing-settings-body"
        open={open}
        onToggle={toggleOpen}
        summary={
          <>
            <span>
              <span className="settings-summary-key">{t('landingSettingsSummaryImages')}</span>
              {mediaName(settings.optimizeImages, settings.imageQuality)}
            </span>
            <span>
              <span className="settings-summary-key">{t('landingSettingsSummaryVideos')}</span>
              {mediaName(settings.optimizeVideos, settings.videoQuality)}
            </span>
            <span>
              {settings.outputMode === 'next-to-originals'
                ? t('nextToOriginals')
                : t('chooseFolder')}
            </span>
            {/* Each of these is worth a word only when it is on. */}
            {settings.archive && <span>{t('landingArchive')}</span>}
            {settings.renameMedia && <span>{t('landingRenameMedia')}</span>}
          </>
        }
      />

      <SettingsBody id="landing-settings-body" open={open}>
        <div className="settings-primary-row landing-settings-primary-row">
          {/*
            Off, optimal, high — one row of pictos per kind of media rather than a switch
            beside a choice. The two questions a person has about images are "are you touching
            them?" and "how hard?", and answering both in one row is the shape the compressor
            gives its own mode, down to the grey line that spells the answer out underneath.

            The same three glyphs in both rows, deliberately: a sparkle means optimal here for
            the same reason it means optimal in the compressor, and an icon that changed its
            meaning between two adjacent controls would be worse than no icon at all.
          */}
          <LandingMediaField
            label={t('landingImageQuality')}
            value={settings.optimizeImages ? settings.imageQuality : 'off'}
            disabled={disabled}
            offHint={t('landingImagesOffHint')}
            optimalHint={t('landingImageOptimalHint')}
            highHint={t('landingImageHighHint')}
            dial={imageDial}
            onChange={choice =>
              update(
                choice === 'off'
                  ? { optimizeImages: false }
                  : { optimizeImages: true, imageQuality: choice }
              )
            }
            t={t}
          />
          <LandingMediaField
            label={t('landingVideoQuality')}
            value={settings.optimizeVideos ? settings.videoQuality : 'off'}
            disabled={disabled}
            offHint={t('landingVideosOffHint')}
            optimalHint={t('landingVideoOptimalHint')}
            highHint={t('landingVideoHighHint')}
            dial={videoDial}
            onChange={choice =>
              update(
                choice === 'off'
                  ? { optimizeVideos: false }
                  : { optimizeVideos: true, videoQuality: choice }
              )
            }
            t={t}
          />

          {/* The compressor's own destination control, in the compressor's own markup: a
              landing used to go beside its original or into Downloads depending on how it had
              arrived, and nothing said which. */}
          <div className="field-group landing-settings-field">
            <LandingFieldLabel label={t('saveResults')} tooltip={t('saveTooltip')} />
            <RadioGroup
              className="fit-mode-pictos"
              variant="pictos"
              label={t('saveResults')}
              value={settings.outputMode}
              disabled={disabled}
              /* Choosing a folder opens the picker; the mode follows from what
                 comes back, so a cancelled picker changes nothing. */
              onChange={mode =>
                mode === 'chosen-folder'
                  ? chooseOutputFolder()
                  : update({ outputMode: 'next-to-originals' })
              }
              options={[
                {
                  value: 'next-to-originals',
                  label: t('nextToOriginals'),
                  icon: <Files size={ICON_SIZE} strokeWidth={ICON_STROKE} aria-hidden="true" />
                },
                {
                  value: 'chosen-folder',
                  label: t('chooseFolder'),
                  icon: <FolderOpen size={ICON_SIZE} strokeWidth={ICON_STROKE} aria-hidden="true" />
                }
              ]}
            />
            <span className="optimal-summary output-mode-summary">
              {settings.outputMode === 'next-to-originals'
                ? t('nextToOriginals')
                : t('chooseFolder')}
            </span>
            {settings.outputMode === 'chosen-folder' && (
              <span
                className="selected-folder"
                title={settings.outputFolder ?? t('noFolderSelected')}
              >
                {settings.outputFolder ? compactPath(settings.outputFolder) : t('noFolderSelected')}
              </span>
            )}
          </div>

          {/* Three yes-or-no answers about the landing as a whole. Each is its own line with
              its own tooltip and nothing above it — the same weight the compressor gives
              "Remove metadata", because that is exactly what they are. */}
          <div className="field-group landing-switch-column">
            <LandingSwitch
              label={t('landingArchive')}
              hint={t('landingArchiveHint')}
              checked={settings.archive}
              disabled={disabled}
              onChange={archive => update({ archive })}
            />
            <LandingSwitch
              label={t('stripMetadata')}
              hint={t('landingStripMetadataHint')}
              checked={settings.stripMetadata}
              disabled={disabled}
              onChange={stripMetadata => update({ stripMetadata })}
            />
            <LandingSwitch
              label={t('landingRenameMedia')}
              hint={t('landingRenameMediaHint')}
              checked={settings.renameMedia}
              disabled={disabled}
              onChange={renameMedia => update({ renameMedia })}
            />
          </div>
        </div>
      </SettingsBody>
    </section>
  );
}

/** A switch, its name and its question mark on one line — the compressor's metadata control. */
function LandingSwitch({
  label,
  hint,
  checked,
  disabled,
  onChange
}: {
  label: string;
  hint: string;
  checked: boolean;
  disabled: boolean;
  onChange: (value: boolean) => void;
}) {
  return (
    <div className="metadata-control">
      <Switch
        className="feature-switch"
        checked={checked}
        disabled={disabled}
        label={<strong>{label}</strong>}
        onChange={onChange}
      />
      <HelpTip label={hint}>{hint}</HelpTip>
    </div>
  );
}

/** Off, optimal or high for one kind of media — the compressor's picto row, three wide. */
function LandingMediaField({
  label,
  value,
  disabled,
  offHint,
  optimalHint,
  highHint,
  dial,
  onChange,
  t
}: {
  label: string;
  value: 'off' | 'optimal' | 'high';
  disabled: boolean;
  offHint: string;
  optimalHint: string;
  highHint: string;
  /** The figure each mode actually asks the encoder for, printed beside its name. */
  dial: { optimal: string; high: string };
  onChange: (value: 'off' | 'optimal' | 'high') => void;
  t: Translate;
}) {
  const hint = value === 'off' ? offHint : value === 'high' ? highHint : optimalHint;
  const name =
    value === 'off'
      ? t('landingMediaOff')
      : value === 'high'
        ? `${t('highQuality')} · ${dial.high}`
        : `${t('optimal')} · ${dial.optimal}`;
  return (
    <div className="field-group landing-settings-field">
      <LandingFieldLabel label={label} tooltip={hint} />
      <RadioGroup
        className="fit-mode-pictos"
        variant="pictos"
        label={label}
        value={value}
        disabled={disabled}
        onChange={onChange}
        options={[
          {
            value: 'off',
            label: `${label}: ${t('landingMediaOff')}`,
            title: offHint,
            icon: <Ban size={ICON_SIZE} strokeWidth={ICON_STROKE} aria-hidden="true" />
          },
          {
            value: 'optimal',
            label: `${label}: ${t('optimal')}`,
            title: optimalHint,
            icon: <Sparkles size={ICON_SIZE} strokeWidth={ICON_STROKE} aria-hidden="true" />
          },
          {
            value: 'high',
            label: `${label}: ${t('highQuality')}`,
            title: highHint,
            icon: <Crown size={ICON_SIZE} strokeWidth={ICON_STROKE} aria-hidden="true" />
          }
        ]}
      />
      {/* Three pictos say nothing on their own, so the answer is spelled out under them. */}
      <span className="optimal-summary">{name}</span>
    </div>
  );
}

function LandingFieldLabel({ label, tooltip }: { label: string; tooltip: string }) {
  return (
    <div className="field-label">
      <span>{label}</span>
      <HelpTip label={tooltip}>{tooltip}</HelpTip>
    </div>
  );
}

function ToastRegion({ toasts }: { toasts: ToastMessage[] }) {
  return (
    <div className="soty-toast-region" aria-live="polite" aria-atomic="false">
      {toasts.map(toast => (
        <div className={`soty-toast toast-${toast.tone}`} key={toast.id}>
          {toast.text}
        </div>
      ))}
    </div>
  );
}

/* ---------------------------- drop handling ---------------------------- */

export type DroppedPayload =
  { kind: 'zip'; file: File } | { kind: 'folder'; name: string; files: UploadFile[] };

export async function collectDroppedLandings(data: DataTransfer): Promise<DroppedPayload[]> {
  const items = data.items ? Array.from(data.items) : [];
  const entries = items
    .map(item => (item.webkitGetAsEntry ? item.webkitGetAsEntry() : null))
    .filter((entry): entry is FileSystemEntry => Boolean(entry));
  if (entries.length) {
    const payloads: DroppedPayload[] = [];
    for (const entry of entries) {
      if (entry.isDirectory) {
        const directory = entry as FileSystemDirectoryEntry;
        const files: UploadFile[] = [];
        await readDirectory(directory, directory.name, files);
        if (files.length) payloads.push({ kind: 'folder', name: directory.name, files });
      } else if (entry.isFile && /\.zip$/i.test(entry.name)) {
        const file = await entryFile(entry as FileSystemFileEntry);
        if (file) payloads.push({ kind: 'zip', file });
      }
    }
    return payloads;
  }
  return Array.from(data.files ?? [])
    .filter(file => /\.zip$/i.test(file.name))
    .map(file => ({ kind: 'zip' as const, file }));
}

const collectDropped = collectDroppedLandings;

async function readDirectory(
  directory: FileSystemDirectoryEntry,
  base: string,
  out: UploadFile[]
): Promise<void> {
  const reader = directory.createReader();
  const entries = await readAllEntries(reader);
  for (const entry of entries) {
    const relPath = `${base}/${entry.name}`;
    if (entry.isFile) {
      const file = await entryFile(entry as FileSystemFileEntry);
      if (file) out.push({ file, relPath });
    } else if (entry.isDirectory) {
      await readDirectory(entry as FileSystemDirectoryEntry, relPath, out);
    }
  }
}

function readAllEntries(reader: FileSystemDirectoryReader): Promise<FileSystemEntry[]> {
  const all: FileSystemEntry[] = [];
  return new Promise((resolve, reject) => {
    const step = () => {
      reader.readEntries(batch => {
        if (!batch.length) {
          resolve(all);
          return;
        }
        all.push(...batch);
        step();
      }, reject);
    };
    step();
  });
}

function entryFile(entry: FileSystemFileEntry): Promise<File | null> {
  return new Promise(resolve => entry.file(resolve, () => resolve(null)));
}
