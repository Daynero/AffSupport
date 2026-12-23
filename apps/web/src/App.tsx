import { useEffect, useMemo, useRef, useState } from 'react';
import { useIntakeHeight } from './components/useIntakeHeight';
import { openNativeAppUpdate } from './updates/openNativeAppUpdate';
import { UpdateButton, useUpdateSpeaksForLink } from './updates/UpdateButton';
import { AlertTriangle, Ban, Broom, Check, Files, Loader, Pause, Play, Trash2 } from 'lucide-react';
import {
  COMPRESSION_LIFECYCLE,
  imageSelectionSupported,
  calculateQueueSummary,
  isSettled,
  type AgentSettingsPatch,
  type CompressionJob,
  type QueueState,
  type SelectionResponse,
  type SelectionWarning
} from '@video-compressor/shared';
import {
  agentKnown,
  agentLocalUrl,
  request,
  requestBody,
  addLocalFiles,
  uploadImage as uploadImageAsset,
  uploadEndVideo as uploadEndVideoAsset,
  uploadFile
} from './api/client';
import { isLinkBreak, overLink } from './api/over-link';
import { useEndVideoPoolSession } from './lib/end-video-pool-session';
import { InstallerDownload } from './components/InstallerDownload';
import { InstallStepsMac } from './components/InstallStepsMac';
import { type ConnectionState } from './connection';
import { formatSize } from './format';
import { useAgentLock } from './agent-lock/AgentLockProvider';
import { fileCountKey, type TranslationKey, useI18n, type Translate } from './i18n';
import { mergeSettingsPatches } from './settings-patch';
import {
  batchMetrics,
  compressBlock,
  embeddingHasSource,
  newestJobsFirst,
  removableSelectedIds,
  selectableJobIds,
  startableSelectedIds,
  stoppable,
  toggleSelection
} from './queue-ui';
import { DropZone } from './components/DropZone';
import { JobRow } from './components/JobRow';
import { MediaActionsPanel } from './components/MediaActionsPanel';
import { SettingsPanel } from './components/SettingsPanel';
import { SotyLogo, SotyMark } from './components/SotyLogo';
import { EnvironmentBadge } from './components/EnvironmentBadge';
import { NARROW_SM_QUERY, useMediaQuery } from './lib/useMediaQuery';
import { PowerThrottle } from './components/PowerThrottle';
import { useAgent } from './AgentContext';
import { internalLink, usePageEntrance } from './lib/navigation';
import { UserMenu } from './components/UserMenu';
import { CreditsButton } from './credits/CreditsButton';
import { analytics } from './analytics/service';
import {
  compressionErrorCategory,
  compressionErrorCode,
  compressionFailureError,
  estimateErrorCode,
  estimateFailureError,
  jobTransitionEventNames,
  safeBatchProperties,
  safeCompressionProperties
} from './analytics/compression';
import { trackToolReady } from './analytics/readiness';
import {
  Alert,
  Button,
  Checkbox,
  EmptyState,
  IconButton,
  Progress,
  Spinner,
  uiClasses,
  useCompactToolbar
} from './components/ui/index';
import { ReconnectAction } from './components/ReconnectAction';

const COMPRESSOR_SELECTION_KEY = 'wishly.compressor.selection.v1';

function storedCompressorSelection() {
  try {
    const value = JSON.parse(sessionStorage.getItem(COMPRESSOR_SELECTION_KEY) ?? '[]');
    return new Set<string>(
      Array.isArray(value) ? value.filter((id): id is string => typeof id === 'string') : []
    );
  } catch {
    return new Set<string>();
  }
}

interface ToastMessage {
  id: number;
  text: string;
  tone: 'neutral' | 'success' | 'warning' | 'error';
}

export default function CompressorPage() {
  // The batch bar pins itself right under the intake, by the intake's real height.
  const intakeRef = useIntakeHeight();
  const { language, t } = useI18n();
  const { state, setState, connection, connectedOnce, reconnect, capabilities, toolContracts } =
    useAgent();
  const entering = usePageEntrance();
  const endVideoCapable = capabilities.includes('compressor-end-video-v1');
  useEndVideoPoolSession(endVideoCapable);
  const [selected, setSelected] = useState<Set<string>>(storedCompressorSelection);
  const [lastSelectedIndex, setLastSelectedIndex] = useState<number | null>(null);
  const [importing, setImporting] = useState(false);
  // The intake zone flashes green or red for a second after an import so the
  // result is visible where the action happened, not only in a toast.
  // Freshly imported rows glow honey for three seconds — easing in, holding,
  // fading out — so the eye finds them in a long list without hunting.
  const [freshJobs, setFreshJobs] = useState<ReadonlySet<string>>(new Set());
  const markFresh = (ids: string[]) => {
    if (!ids.length) return;
    setFreshJobs(new Set(ids));
    window.setTimeout(() => setFreshJobs(new Set()), 3000);
  };
  // The toolbar collapses its action labels the moment the row would overflow,
  // measured rather than guessed at a breakpoint: the same window is wide
  // enough in English and too narrow in Ukrainian.
  // The same measurement the stitcher's toolbar uses; see `useCompactToolbar`.
  const { ref: toolbarRow, compactActions, compactChips } = useCompactToolbar();

  const [intake, setIntake] = useState<'ok' | 'fail' | null>(null);
  const [intakeMessage, setIntakeMessage] = useState<string | null>(null);
  // Both outcomes hold for two seconds — long enough to read the line where
  // the drop happened, short enough not to linger.
  const flashIntake = (outcome: 'ok' | 'fail', message?: string) => {
    setIntake(outcome);
    setIntakeMessage(outcome === 'fail' ? (message ?? null) : null);
    window.setTimeout(
      () =>
        setIntake(current => {
          if (current !== outcome) return current;
          setIntakeMessage(null);
          return null;
        }),
      2000
    );
  };
  const [help, setHelp] = useState(false);
  const [embeddingFormValid, setEmbeddingFormValid] = useState(true);
  const [toasts, setToasts] = useState<ToastMessage[]>([]);
  const toastId = useRef(0);
  /** True while a stop-all is between request and response. */
  const [stopInFlight, setStopInFlight] = useState(false);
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
  const settingsTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const pendingSettings = useRef<AgentSettingsPatch>({});
  /** One settings request at a time, so an older change sent late never lands over a newer one. */
  const settingsSending = useRef(false);
  /** Ends with the page: what waits for Soty to come back stops waiting. */
  const lifetime = useRef<AbortController | null>(null);
  const previousJobs = useRef<Map<string, CompressionJob> | null>(null);
  const estimateStartedAt = useRef(new Map<string, number>());
  const connected = connection === 'connected';

  useEffect(() => {
    document.title = t('pageTitleCompressor');
    analytics.track('tool_opened', { tool_identifier: 'compressor' });
  }, []);

  /*
   * 031 FR-051 — `tool_ready` for the compressor. Its first read is not this page's: the
   * provider reads `/api/queue` as part of connecting and applies that snapshot before it
   * reports `connected`, so the first render that sees `connected` already holds the queue.
   * One verdict per connected period, timed from the page opening or the link coming back.
   */
  const readySince = useRef(Date.now());
  const readyReported = useRef(false);
  useEffect(() => {
    if (connection !== 'connected') {
      readyReported.current = false;
      readySince.current = Date.now();
      return;
    }
    if (readyReported.current) return;
    readyReported.current = true;
    trackToolReady({
      tool: 'compressor',
      outcome: 'success',
      durationMs: Date.now() - readySince.current
    });
  }, [connection]);

  useEffect(() => {
    if (!previousJobs.current) {
      previousJobs.current = new Map(state.jobs.map(job => [job.id, job]));
      return;
    }
    const now = Date.now();
    for (const job of state.jobs) {
      const previous = previousJobs.current.get(job.id);
      for (const event of jobTransitionEventNames(previous, job)) {
        const properties = safeCompressionProperties(job);
        if (event === 'estimate_started') {
          estimateStartedAt.current.set(job.id, now);
          analytics.track(event, properties);
        } else if (event === 'estimate_completed') {
          const started = estimateStartedAt.current.get(job.id);
          analytics.track(event, {
            ...properties,
            ...(started ? { processing_duration_ms: now - started } : {})
          });
          estimateStartedAt.current.delete(job.id);
        } else if (event === 'estimate_failed') {
          const started = estimateStartedAt.current.get(job.id);
          analytics.track(event, {
            ...properties,
            success: false,
            error_code: estimateErrorCode(job),
            ...(started ? { processing_duration_ms: now - started } : {})
          });
          analytics.track('error_occurred', estimateFailureError(job));
          estimateStartedAt.current.delete(job.id);
        } else if (event === 'compression_failed') {
          analytics.track(event, {
            ...properties,
            success: false,
            error_code: compressionErrorCode(job),
            error_category: compressionErrorCategory(job.error)
          });
          analytics.track('error_occurred', compressionFailureError(job));
        } else if (event === 'compression_completed') {
          analytics.track(event, { ...properties, success: true });
        } else if (event === 'operation_cancelled') {
          analytics.track(event, { ...properties, outcome: 'cancelled' });
        } else {
          analytics.track(event, properties);
        }
      }
    }
    previousJobs.current = new Map(state.jobs.map(job => [job.id, job]));
  }, [state.jobs]);

  const addToast = (text: string, tone: ToastMessage['tone'] = 'neutral') => {
    const id = ++toastId.current;
    setToasts(current => [...current, { id, text, tone }]);
    // D12. Tracked so unmount can clear it. An unmounted component's dismissal
    // timer still fires, and React then warns about a state update on a tree
    // that no longer exists — noise that trains people to ignore the console,
    // for a callback whose only remaining job is to remove something already
    // gone.
    const timer = window.setTimeout(() => {
      toastTimers.current.delete(timer);
      setToasts(current => current.filter(toast => toast.id !== id));
    }, 3600);
    toastTimers.current.add(timer);
  };

  useEffect(() => {
    const controller = new AbortController();
    lifetime.current = controller;
    return () => {
      controller.abort();
      if (settingsTimer.current) clearTimeout(settingsTimer.current);
    };
  }, []);

  useEffect(() => {
    if (connection !== 'connected') return;
    // Keyed on the jobs array itself, which reconciliation keeps stable while
    // nothing changes. The previous version built a joined string of every id
    // on every render — allocating a string proportional to the queue several
    // times a second, purely to decide whether to skip an effect.
    const existing = new Set(state.jobs.map(job => job.id));
    setSelected(current => {
      const kept = [...current].filter(id => existing.has(id));
      // Returning the same set when nothing was dropped keeps every consumer of
      // the selection from re-rendering too.
      return kept.length === current.size ? current : new Set(kept);
    });
  }, [connection, state.jobs]);

  useEffect(() => {
    sessionStorage.setItem(COMPRESSOR_SELECTION_KEY, JSON.stringify([...selected]));
  }, [selected]);

  const handleError = (error: unknown) => {
    const text = localizedError(error, t);
    addToast(text, 'error');
    const code = error instanceof Error ? error.message : '';
    if (['CONNECTION_FAILED', 'TIMEOUT', 'PAIRING_REQUIRED'].includes(code)) {
      reconnect();
    }
  };

  const action = async (url: string, method = 'POST', body?: unknown) => {
    try {
      setState(
        body === undefined
          ? await request<QueueState>(url, method)
          : await requestBody<QueueState>(url, body)
      );
    } catch (error) {
      handleError(error);
    }
  };

  /**
   * Stopping a conversion started from the file manager.
   *
   * Its reply wraps the compressor state rather than being it, because "stop everything"
   * also answers how much it stopped. The state inside is the whole compressor state —
   * the conversions ride it (FR-009b) — so applying it is the same as any other action.
   */
  const mediaAction = async (url: string) => {
    try {
      const reply = await request<{ state: QueueState }>(url, 'POST');
      setState(reply.state);
    } catch (error) {
      handleError(error);
    }
  };

  /**
   * Stops the batch and says how much was stopped. The count comes from what
   * this window could see before the call, so a click that lands just after the
   * last file finished reports honestly instead of implying it did something.
   */
  const stopAll = async () => {
    // D8/FR-041. Guarded against a second press: stopping takes a moment, the
    // button stays under the cursor, and a double-click used to fire two
    // cancel-all requests and report the count twice.
    if (stopInFlight) return;
    const before = state.jobs.filter(stoppable).length;
    setStopInFlight(true);
    try {
      const next = await request<QueueState>('/api/queue/cancel-all', 'POST');
      setState(next);
      // Counted from what actually changed, not from what was stoppable when
      // the button was pressed: a job that finished in between was never
      // stopped, and saying it was is a small lie the user can see.
      const after = next.jobs.filter(stoppable).length;
      const stopped = Math.max(0, before - after);
      if (stopped) addToast(t('stoppedCount', { count: stopped }), 'neutral');
    } catch (error) {
      handleError(error);
    } finally {
      setStopInFlight(false);
    }
  };

  /**
   * Sends what is pending. A change a break in the link kept from Soty goes back under whatever
   * was changed since, and is sent when Soty is back. A settings request sets values, so sending
   * one twice changes nothing.
   */
  const sendSettings = async () => {
    if (settingsSending.current) return;
    settingsSending.current = true;
    const signal = lifetime.current?.signal;
    try {
      // What a timer still gathers is left to its timer, which calls here again.
      while (Object.keys(pendingSettings.current).length && !settingsTimer.current) {
        try {
          const next = await overLink(
            async () => {
              const body = pendingSettings.current;
              pendingSettings.current = {};
              try {
                return await requestBody<QueueState>('/api/settings', body);
              } catch (error) {
                if (isLinkBreak(error))
                  pendingSettings.current = mergeSettingsPatches(body, pendingSettings.current);
                throw error;
              }
            },
            { signal }
          );
          setState(next);
        } catch (error) {
          if (signal?.aborted) return;
          // Told to the person now: the change must not arrive by itself with a later one.
          if (isLinkBreak(error)) pendingSettings.current = {};
          handleError(error);
        }
      }
    } finally {
      settingsSending.current = false;
    }
  };

  const updateSettings = (patch: AgentSettingsPatch, debounce = false) => {
    if (patch.imageEmbedding?.enabled === true && !state.settings.imageEmbedding.enabled)
      analytics.track('image_embedding_enabled', { image_embedding: true });
    pendingSettings.current = mergeSettingsPatches(pendingSettings.current, patch);
    if (settingsTimer.current) clearTimeout(settingsTimer.current);
    settingsTimer.current = null;
    if (!debounce) {
      void sendSettings();
      return;
    }
    settingsTimer.current = setTimeout(() => {
      settingsTimer.current = null;
      void sendSettings();
    }, 350);
  };

  const selectNativeFiles = async () => {
    const before = new Set(state.jobs.map(job => job.id));
    try {
      const result = await request<SelectionResponse>('/api/files/select', 'POST');
      setState(result.state);
      selectNewJobs(before, result.state, setSelected);
      const added = result.state.jobs.filter(job => !before.has(job.id));
      if (added.length)
        analytics.track('videos_added', {
          video_count: added.length,
          total_input_bytes: added.reduce((total, job) => total + job.originalSize, 0)
        });
      await handleSelectionWarnings(
        result.warnings,
        result.state,
        t,
        addToast,
        setState,
        setSelected
      );
      if (added.length) {
        markFresh(added.map(job => job.id));
        flashIntake('ok');
      }
    } catch (error) {
      flashIntake('fail', localizedError(error, t));
      handleError(error);
    }
  };

  const addDroppedFiles = async (files: File[]) => {
    if (!files.length) return;
    setImporting(true);
    const signal = lifetime.current?.signal;
    const known = new Set(state.jobs.map(job => job.id));
    try {
      let addedCount = 0;
      let addedBytes = 0;
      const freshIds: string[] = [];
      for (const file of files) {
        // A break in the link stops the drop at this file, not for good: Soty knows a file it
        // has already, so the one it may have got is sent again and the rest follow it.
        let tries = 0;
        const result = await overLink(
          () => {
            tries += 1;
            return uploadFile(file);
          },
          { signal }
        );
        setState(result.state);
        selectNewJobs(known, result.state, setSelected);
        const added = result.state.jobs.filter(job => !known.has(job.id));
        addedCount += added.length;
        addedBytes += added.reduce((total, job) => total + job.originalSize, 0);
        freshIds.push(...added.map(job => job.id));
        for (const job of result.state.jobs) known.add(job.id);
        // The first try arrived and only its answer was lost: that is no duplicate to report.
        const arrived = tries > 1 && added.length > 0;
        showSelectionWarnings(
          arrived
            ? result.warnings.filter(warning => warning.reason !== 'duplicate')
            : result.warnings,
          t,
          addToast
        );
      }
      if (addedCount)
        analytics.track('videos_added', {
          video_count: addedCount,
          total_input_bytes: addedBytes
        });
      markFresh(freshIds);
      flashIntake(addedCount ? 'ok' : 'fail');
    } catch (error) {
      if (signal?.aborted) return;
      flashIntake('fail', localizedError(error, t));
      handleError(error);
    } finally {
      setImporting(false);
    }
  };

  const addDroppedFilePaths = async (paths: string[]) => {
    if (!paths.length) return;
    setImporting(true);
    const known = new Set(state.jobs.map(job => job.id));
    try {
      const result = await addLocalFiles(paths);
      setState(result.state);
      selectNewJobs(known, result.state, setSelected);
      const added = result.state.jobs.filter(job => !known.has(job.id));
      if (added.length) {
        analytics.track('videos_added', {
          video_count: added.length,
          total_input_bytes: added.reduce((total, job) => total + job.originalSize, 0)
        });
      }
      showSelectionWarnings(result.warnings, t, addToast);
      markFresh(added.map(job => job.id));
      flashIntake(added.length ? 'ok' : 'fail');
    } catch (error) {
      flashIntake('fail', localizedError(error, t));
      handleError(error);
    } finally {
      setImporting(false);
    }
  };

  const startSelected = async () => {
    const ids = startableSelectedIds(state.jobs, selected);
    if (
      !ids.length ||
      !embeddingFormValid ||
      (state.settings.imageEmbedding.enabled && !embeddingHasSource(state.settings.imageEmbedding))
    ) {
      return;
    }
    try {
      const next = await requestBody<QueueState>('/api/queue/start', { ids });
      setState(next);
      analytics.track(
        'compression_batch_started',
        safeBatchProperties(
          state.settings,
          state.jobs.filter(job => ids.includes(job.id)),
          next.batch?.id
        )
      );
      setSelected(current => {
        const updated = new Set(current);
        ids.forEach(id => updated.delete(id));
        return updated;
      });
      setLastSelectedIndex(null);
    } catch (error) {
      handleError(error);
    }
  };

  const setImages = async (slot: 'start' | 'end', files: File[]) => {
    for (const file of files) {
      try {
        setState(await uploadImageAsset(slot, file));
      } catch (error) {
        handleError(error);
        throw error;
      }
    }
  };

  const removeImage = async (slot: 'start' | 'end', id: string) => {
    try {
      setState(
        await request<QueueState>(`/api/images/${slot}/${encodeURIComponent(id)}`, 'DELETE')
      );
    } catch (error) {
      handleError(error);
      throw error;
    }
  };

  const setEndVideos = async (files: File[]) => {
    for (const file of files) {
      try {
        setState(await uploadEndVideoAsset(file));
      } catch (error) {
        handleError(error);
        throw error;
      }
    }
  };

  const removeEndVideo = async (id: string) => {
    try {
      setState(await request<QueueState>(`/api/end-videos/${encodeURIComponent(id)}`, 'DELETE'));
    } catch (error) {
      handleError(error);
      throw error;
    }
  };

  const removeSelected = async () => {
    const removable = removableSelectedIds(state.jobs, selected);
    if (!removable.length) return;
    const activeSelected = [...selected].some(id =>
      state.jobs.some(job => job.id === id && stoppable(job))
    );
    try {
      const next = await requestBody<QueueState>('/api/jobs/remove', { ids: [...selected] });
      setState(next);
      setSelected(current => {
        const existing = new Set(next.jobs.map(job => job.id));
        return new Set([...current].filter(id => existing.has(id)));
      });
      if (activeSelected) addToast(t('activeJobsNotRemoved'), 'warning');
    } catch (error) {
      handleError(error);
    }
  };

  const visibleJobs = useMemo(() => newestJobsFirst(state.jobs), [state.jobs]);
  const selectableIds = useMemo(() => selectableJobIds(visibleJobs), [visibleJobs]);
  // Derived from the job list and the selection, so they change when those do
  // and not when a progress tick arrives. Each of these walks every job; three
  // walks per render, several times a second, on a list with no upper bound.
  const selectedStartable = useMemo(
    () => startableSelectedIds(state.jobs, selected),
    [state.jobs, selected]
  );
  const selectedRemovable = useMemo(
    () => removableSelectedIds(state.jobs, selected),
    [state.jobs, selected]
  );
  const anythingStoppable = useMemo(() => state.jobs.some(stoppable), [state.jobs]);
  const runningJob = useMemo(
    () => state.jobs.find(job => job.status === 'processing') ?? null,
    [state.jobs]
  );
  const allPaused = runningJob?.paused === true;
  const metrics = useMemo(() => batchMetrics(state.jobs, state.batch), [state.jobs, state.batch]);
  /**
   * What the counters above the list describe: the list itself.
   *
   * They used to read from the running batch, so a finished or failed card
   * from an earlier run — or any card at all once no batch was active — left
   * every counter at zero while the rows plainly said otherwise.
   */
  const counts = useMemo(
    () => ({
      processing: state.jobs.filter(job => job.status === 'processing').length,
      completed: state.jobs.filter(job => job.status === 'completed').length,
      failed: state.jobs.filter(job => job.status === 'failed' || job.status === 'interrupted')
        .length
    }),
    [state.jobs]
  );
  const summary = useMemo(() => calculateQueueSummary(state.jobs), [state.jobs]);
  const blocked = compressBlock({
    running: state.running,
    embeddingEnabled: state.settings.imageEmbedding.enabled,
    // 086: a video end needs no picture, same as the agent's own rule.
    embeddingHasImages: embeddingHasSource(state.settings.imageEmbedding),
    embeddingFormValid,
    selectedCount: selected.size,
    startableCount: selectedStartable.length,
    // Counted from the same list the batch panel renders, so the button and
    // the numbers beside it can no longer tell different stories.
    activeCount: state.jobs.filter(job => job.status === 'queued' || job.status === 'processing')
      .length
  });

  if (connection === 'checking') {
    return (
      <main className={`workspace compact-state${entering ? ' page-enter' : ''}`}>
        <Spinner />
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

  return (
    <>
      <main className={`workspace${entering ? ' page-enter' : ''}`}>
        {!connected && (
          <BlockingMessage
            title={t('agentDisconnected')}
            body={t('restoreQueue')}
            action={<ReconnectAction surface="compressor" />}
          />
        )}
        {connected && (!state.tools.ffmpeg || !state.tools.ffprobe) && (
          <BlockingMessage title={t('engineUnavailable')} tone="error" />
        )}
        {state.warning && (
          <BlockingMessage title={localizedAgentText(state.warning, t)} tone="warning" />
        )}

        <section ref={intakeRef} className="add-files-section" aria-label={t('chooseFiles')}>
          <DropZone
            disabled={!connected || importing || !state.tools.ffprobe}
            importing={importing}
            outcome={intake}
            outcomeMessage={intakeMessage}
            chooseFiles={() => void selectNativeFiles()}
            addDroppedFiles={files => void addDroppedFiles(files)}
            addDroppedFilePaths={
              capabilities.includes('local-file-paths')
                ? paths => void addDroppedFilePaths(paths)
                : undefined
            }
            t={t}
          />
        </section>

        <SettingsPanel
          explicitImageChoice={imageSelectionSupported(toolContracts)}
          settings={state.settings}
          disabled={!connected}
          updateSettings={updateSettings}
          chooseOutputFolder={() => void action('/api/output/select')}
          uploadImages={setImages}
          removeImage={removeImage}
          uploadEndVideos={endVideoCapable ? setEndVideos : undefined}
          removeEndVideo={endVideoCapable ? removeEndVideo : undefined}
          onEmbeddingValidityChange={setEmbeddingFormValid}
          t={t}
        />

        {state.jobs.length > 0 && (
          <>
            <section
              className="batch-toolbar"
              aria-label={t('fileActions', { name: t('appName') })}
            >
              <div
                className={`batch-toolbar-row ${compactActions ? 'is-compact' : ''} ${
                  compactChips ? 'is-compact-chips' : ''
                }`.trim()}
                ref={toolbarRow}
              >
                <div className="selection-actions">
                  <Checkbox
                    className="select-all-box"
                    checked={selectableIds.length > 0 && selected.size === selectableIds.length}
                    disabled={!connected || selectableIds.length === 0}
                    onChange={all => setSelected(all ? new Set(selectableIds) : new Set())}
                    label={<strong>{t('selectAll')}</strong>}
                  />
                  <Button
                    color="neutral"
                    variant="ghost"
                    disabled={!connected || selected.size === 0}
                    onClick={() => {
                      setSelected(new Set());
                      setLastSelectedIndex(null);
                    }}
                  >
                    {selected.size > 0
                      ? t('clearSelectionCount', { count: selected.size })
                      : t('clearSelection')}
                  </Button>
                </div>
                <div className="batch-chips" aria-hidden="true">
                  <span
                    className="batch-chip"
                    title={t('chipFilesMany', { count: state.jobs.length })}
                  >
                    {/* The word folds away on a narrow bar; the icon stays, so a count is never a
                        bare digit told apart by colour alone (070, the tools pass). */}
                    <span className="chip-icon">
                      <Files size={12} strokeWidth={2} aria-hidden="true" />
                    </span>
                    <b>{state.jobs.length}</b>
                    <span className="chip-word">
                      {' '}
                      {t(fileCountKey(language, state.jobs.length), { count: state.jobs.length })
                        .replace(String(state.jobs.length), '')
                        .trim()}
                    </span>
                  </span>
                  {/* All four counters stay on screen — a zero is information too. */}
                  <span
                    className="batch-chip is-processing"
                    title={t('chipProcessing', { count: counts.processing })}
                  >
                    <span className="chip-icon">
                      <Loader size={12} strokeWidth={2} aria-hidden="true" />
                    </span>
                    <b>{counts.processing}</b>
                    <span className="chip-word">
                      {' '}
                      {t('chipProcessing', { count: counts.processing })
                        .replace(String(counts.processing), '')
                        .trim()}
                    </span>
                  </span>
                  <span
                    className="batch-chip is-done"
                    title={t('chipCompleted', { count: counts.completed })}
                  >
                    <span className="chip-icon">
                      <Check size={12} strokeWidth={2} aria-hidden="true" />
                    </span>
                    <b>{counts.completed}</b>
                    <span className="chip-word">
                      {' '}
                      {t('chipCompleted', { count: counts.completed })
                        .replace(String(counts.completed), '')
                        .trim()}
                    </span>
                  </span>
                  <span
                    className="batch-chip is-failed"
                    title={t('chipFailed', { count: counts.failed })}
                  >
                    <span className="chip-icon">
                      <AlertTriangle size={12} strokeWidth={2} aria-hidden="true" />
                    </span>
                    <b>{counts.failed}</b>
                    <span className="chip-word">
                      {' '}
                      {t('chipFailed', { count: counts.failed })
                        .replace(String(counts.failed), '')
                        .trim()}
                    </span>
                  </span>
                </div>
                <div className="primary-actions">
                  {/* While something is encoding the primary button becomes
                    pause/resume for the whole run — the reason text it used to
                    sit beside said the same thing and did nothing. */}
                  {runningJob ? (
                    <Button
                      color="primary"
                      variant="solid"
                      disabled={!connected}
                      title={t(allPaused ? 'resumeAll' : 'pauseAll')}
                      onClick={() =>
                        void action(`/api/jobs/${runningJob.id}/pause`, 'POST', {
                          paused: !allPaused
                        })
                      }
                    >
                      {allPaused ? (
                        <Play size={18} strokeWidth={1.75} aria-hidden="true" />
                      ) : (
                        <Pause size={18} strokeWidth={1.75} aria-hidden="true" />
                      )}
                      <span className="action-label">
                        {t(allPaused ? 'resumeAll' : 'pauseAll')}
                      </span>
                    </Button>
                  ) : (
                    <Button
                      color="primary"
                      variant="solid"
                      disabled={!connected || blocked !== null}
                      title={t('compressSelected')}
                      onClick={() => void startSelected()}
                    >
                      <Play size={18} strokeWidth={1.75} aria-hidden="true" />
                      <span className="action-label">
                        {`${t('compressSelected')}${selected.size ? ` (${selected.size})` : ''}`}
                      </span>
                    </Button>
                  )}
                  {anythingStoppable && (
                    <Button
                      color="error"
                      variant="soft"
                      disabled={!connected || stopInFlight}
                      title={t('stopAll')}
                      onClick={() => void stopAll()}
                    >
                      <Ban size={18} strokeWidth={1.75} aria-hidden="true" />
                      <span className="action-label">{t('stopAll')}</span>
                    </Button>
                  )}
                  {/* The two housekeeping actions are icons beside the one primary (070, the
                      tools pass): two more worded buttons made the bar fold all three to
                      icons, and the run itself lost its name. */}
                  <IconButton
                    color="error"
                    label={t('removeSelected')}
                    disabled={!connected || selectedRemovable.length === 0}
                    onClick={() => void removeSelected()}
                  >
                    <Trash2 size={18} strokeWidth={1.75} aria-hidden="true" />
                  </IconButton>
                  {state.jobs.some(job => isSettled(COMPRESSION_LIFECYCLE, job.status)) && (
                    <IconButton
                      label={t('clearFinished')}
                      disabled={!connected}
                      onClick={() => void action('/api/jobs/completed', 'DELETE')}
                    >
                      <Broom size={18} strokeWidth={1.75} aria-hidden="true" />
                    </IconButton>
                  )}
                </div>
              </div>
              {/* Only while something runs: a bar at 0% under an idle queue was a promise of
                  progress with nothing behind it (070, the tools pass). */}
              {state.batch && (state.running || metrics.processing > 0) && (
                <BatchProgress metrics={metrics} t={t} />
              )}
            </section>
          </>
        )}

        {/* Not a live region.

            A list of jobs that updates several times a second announced its
            entire contents on every progress tick — a screen reader read the
            queue aloud, continuously, for as long as an encode ran, and the
            user could not interrupt it to do anything else. Progress belongs to
            each row's own progressbar, which announces a value when asked
            rather than shouting it. */}
        <section className="video-list">
          {state.jobs.length === 0 ? (
            /* An empty queue is filled by choosing files, so the state carries
               the same control the intake above it does (FR-021). */
            <EmptyState
              className="soty-empty-state"
              title={t('queueEmpty')}
              description={t('queueEmptyBody')}
              action={
                <Button color="neutral" variant="outline" onClick={() => void selectNativeFiles()}>
                  {t('chooseFiles')}
                </Button>
              }
            />
          ) : (
            visibleJobs.map((job, index) => (
              <JobRow
                key={job.id}
                job={job}
                selected={selected.has(job.id)}
                fresh={freshJobs.has(job.id)}
                disabled={!connected}
                connected={connected}
                compressionRunning={state.running}
                language={language}
                onSelected={(checked, shiftKey) => {
                  const update = toggleSelection(
                    selected,
                    job.id,
                    checked,
                    selectableIds,
                    lastSelectedIndex,
                    shiftKey
                  );
                  setSelected(update.selected);
                  setLastSelectedIndex(update.lastIndex ?? index);
                }}
                action={(url, method, body) => void action(url, method, body)}
                t={t}
              />
            ))
          )}
        </section>

        <MediaActionsPanel
          mediaActions={state.mediaActions}
          disabled={!connected}
          onStop={id => void mediaAction(`/api/media-actions/${id}/cancel`)}
          onStopAll={() => void mediaAction('/api/media-actions/cancel-all')}
          t={t}
        />

        {(summary.successful > 0 || summary.failed > 0) && (
          <section className="result-summary" aria-labelledby="summary-title">
            <h2 id="summary-title">{t('summaryTitle')}</h2>
            <dl>
              <div>
                <dt>{t('summaryFiles')}</dt>
                <dd>{summary.successful}</dd>
              </div>
              <div>
                <dt>{t('summaryOriginal')}</dt>
                <dd>{formatSize(summary.originalSize, language)}</dd>
              </div>
              <div>
                <dt>{t('summaryResult')}</dt>
                <dd>{formatSize(summary.finalSize, language)}</dd>
              </div>
              <div>
                <dt>{t('summarySaved')}</dt>
                <dd>
                  {formatSize(summary.savedBytes, language)} · {summary.savedPercent}%
                </dd>
              </div>
            </dl>
          </section>
        )}
      </main>
      <ToastRegion toasts={toasts} />
    </>
  );
}

/**
 * The shell every tool sits in. The language switch reads the context itself
 * (021, T040), so the header no longer takes a language it only passed on.
 *
 * On a phone (070, T077) the mark and the account are what the bar keeps
 * first: the wordmark becomes the hexagon, the credits chip says only its
 * number, and the theme and language move into the account menu. The beta
 * badge sits beside the mark in every width rather than floating over content.
 */
export function Header({
  connection,
  t,
  reconnect = true
}: {
  connection: ConnectionState;
  t: Translate;
  /** False where the page beside it already offers the reconnect (a space's header). */
  reconnect?: boolean;
}) {
  const narrow = useMediaQuery(NARROW_SM_QUERY);
  const updateSpeaks = useUpdateSpeaksForLink();
  return (
    <header className="topbar">
      <div className="topbar-lead">
        <h1>
          <a
            className="brand-link"
            href="/"
            onClick={event => internalLink(event, '/')}
            aria-label={t('backToTools')}
          >
            <SotyLogo name={t('appName')} />
            <SotyMark size={32} />
          </a>
        </h1>
        <EnvironmentBadge placement="bar" />
      </div>
      <div className="topbar-actions">
        <CreditsButton compact={narrow} />
        <PowerThrottle />
        {!updateSpeaks && (
          <ConnectionBadge state={connection} t={t} narrow={narrow} reconnect={reconnect} />
        )}
        <UpdateButton />
        <UserMenu />
      </div>
    </header>
  );
}

export function ConnectionBadge({
  state,
  t,
  narrow = false,
  reconnect = true
}: {
  state: ConnectionState;
  t: Translate;
  /** A phone's bar: the reconnect is its arrow, not its word. */
  narrow?: boolean;
  /** False where the page already shows the same reconnect (070 T069). */
  reconnect?: boolean;
}) {
  const keys: Record<ConnectionState, TranslationKey> = {
    checking: 'connectingAgent',
    connecting: 'lookingForAgent',
    connected: 'agentConnected',
    // Not a fault to report (077): the site works without the app, and says which way it is.
    not_installed_or_not_running: 'agentChipNone',
    pairing_required: 'agentReady',
    agent_update_required: 'agentUpdateRequired',
    web_update_required: 'webUpdateRequired',
    connection_blocked: 'linkBrowserBlocked',
    entitlement_blocked: 'entitlementBlocked',
    disconnected: 'agentDisconnected'
  };
  // 077: with no Soty the badge is the one place that says so, and the way to what it means.
  // The page finds the app by itself once it runs, so the fact needs no "reconnect" beside it.
  const { explain } = useAgentLock();
  const without = state === 'not_installed_or_not_running';
  // Its own element, so a phone can keep the dot and drop the words from sight without
  // dropping them from the page (024): cut to fit, the chip read "підк".
  const words = <span className="connection-badge-text">{t(keys[state])}</span>;
  return (
    <>
      {without ? (
        // The inventory's button wearing the badge's skin: the press, the focus ring and the
        // keyboard come from the one place every other control takes them from.
        <Button
          color="neutral"
          variant="soft"
          size="sm"
          className={`connection-badge connection-badge-action connection-${state}`}
          aria-label={t('agentChipNoneLabel')}
          aria-haspopup="dialog"
          leading={<i />}
          onClick={() => explain()}
        >
          {words}
        </Button>
      ) : (
        <span className={`connection-badge connection-${state}`} title={t(keys[state])}>
          <i aria-hidden="true" />
          {words}
        </span>
      )}
      {/* The way out, beside the fact (032, FR-010). A browser that blocks
          loopback blocks every retry, so there the one action is the Agent's
          own copy of this page. */}
      {reconnect && RECONNECTABLE.has(state) && (
        <ReconnectAction surface="header_badge" compact iconOnly={narrow} />
      )}
      {state === 'connection_blocked' && (
        <a
          className={uiClasses('button', { color: 'neutral', variant: 'outline', size: 'xs' })}
          href={agentLocalUrl()}
        >
          {t('linkOpenInSoty')}
        </a>
      )}
    </>
  );
}

/** The states the header offers to reconnect from: Soty is, or was, reachable. */
const RECONNECTABLE: ReadonlySet<ConnectionState> = new Set<ConnectionState>([
  'disconnected',
  'pairing_required'
]);

export function Onboarding({
  state,
  help,
  setHelp,
  connect,
  t
}: {
  state: ConnectionState;
  help: boolean;
  setHelp: (value: boolean) => void;
  connect: () => void;
  t: Translate;
}) {
  const { reason, capabilities } = useAgent();
  // A manual connect flips the connection to "connecting" for a moment. Rather
  // than swapping the whole panel for a spinner (which read as a flicker), we
  // keep the panel mounted and let the button animate the search in place.
  const busy = state === 'connecting';
  if (state === 'pairing_required') {
    return (
      <BlockingMessage
        title={t('pairingTitle')}
        body={t('pairingBody')}
        action={
          <Button color="primary" variant="solid" onClick={connect} loading={busy}>
            {t('connectAgent')}
          </Button>
        }
      />
    );
  }
  if (state === 'agent_update_required') {
    return (
      <BlockingMessage
        title={t('updateTitle')}
        body={t(
          capabilities.includes('native-app-updates-v1') ? 'appUpdateRequired' : 'updateBody'
        )}
        action={
          <div className="inline-actions">
            <a
              className={uiClasses('button', { color: 'primary', variant: 'solid', size: 'md' })}
              href={agentLocalUrl()}
            >
              {t('openInstalledVersion')}
            </a>
            {capabilities.includes('native-app-updates-v1') ? (
              <Button color="primary" onClick={openNativeAppUpdate}>
                {t('appUpdateDetails')}
              </Button>
            ) : (
              <InstallerDownload intent="update">{t('downloadLatest')}</InstallerDownload>
            )}
          </div>
        }
      />
    );
  }
  if (state === 'web_update_required') {
    return (
      <BlockingMessage
        title={t('webUpdateTitle')}
        body={t('webUpdateBody')}
        action={
          <Button color="primary" variant="solid" onClick={() => window.location.reload()}>
            {t('reloadPage')}
          </Button>
        }
      />
    );
  }
  if (state === 'entitlement_blocked') {
    // The server that could not be reached is not the server that said no: the
    // context retries the check on its own (032 FR-015), and the panel says so
    // rather than sending anyone to re-pair.
    return (
      <BlockingMessage
        title={t('entitlementBlockedTitle')}
        body={
          reason === 'account_check_unavailable'
            ? t('linkReasonAccountUnavailable')
            : t('entitlementBlockedBody')
        }
        action={
          <div className="inline-actions">
            {/**
             * A fresh visit through the Agent is more than a second attempt at
             * the same request: it replaces a stale browser/Agent pairing token
             * and returns to this exact page, where the entitlement exchange
             * starts again. This is the recovery path for a local check that
             * failed after an Agent restart or an update.
             */}
            <a
              className={uiClasses('button', { color: 'primary', variant: 'solid', size: 'md' })}
              href={agentLocalUrl()}
            >
              {t('reconnectThroughSoty')}
            </a>
            <Button color="neutral" onClick={connect}>
              {t('tryAgain')}
            </Button>
          </div>
        }
      />
    );
  }
  if (state === 'connection_blocked') {
    // The browser has refused this page permission to reach loopback, so
    // "try again" is the one action guaranteed not to work — it asks for the
    // same denied permission. Opening the copy the Agent serves itself sidesteps
    // the permission entirely, and it leads — on this very page, path and query
    // kept (032 FR-016). Same tab: this is a way onward, not a detour. The
    // download stays, quieter, for the one person whose Agent really is gone.
    return (
      <BlockingMessage
        title={t('linkBrowserBlocked')}
        body={t('linkBrowserBlockedBody')}
        action={
          <div className="inline-actions">
            <a
              className={uiClasses('button', { color: 'primary', variant: 'solid', size: 'md' })}
              href={agentLocalUrl()}
            >
              {t('linkOpenInSoty')}
            </a>
            <InstallerDownload>{t('downloadAgent')}</InstallerDownload>
          </div>
        }
      />
    );
  }
  // Someone whose browser has already met the Agent is not looking at an
  // onboarding problem, and telling them to install it again reads as "it did
  // not work". Opening the Agent's own copy is the whole remaining step, and it
  // is the only one that works when the browser will not let this page look for
  // the Agent at all — which is precisely the case this page cannot detect.
  const known = agentKnown();
  return (
    <section className="onboarding-panel">
      <SotyMark size={40} />
      <h2>{t(known ? 'localAppOpenTitle' : 'onboardingTitle')}</h2>
      <p>{t(known ? 'localAppOpenBody' : 'onboardingBody')}</p>
      <div className="inline-actions">
        {known ? (
          <>
            <a
              className={uiClasses('button', { color: 'primary', variant: 'solid', size: 'md' })}
              href={agentLocalUrl()}
            >
              {t('openSoty')}
            </a>
            <Button color="neutral" onClick={connect} loading={busy}>
              {t('checkAgain')}
            </Button>
          </>
        ) : (
          <>
            <InstallerDownload>{t('downloadAgent')}</InstallerDownload>
            <Button color="neutral" onClick={connect} loading={busy}>
              {t('connectAgent')}
            </Button>
          </>
        )}
      </div>
      {known && (
        // The way out for the one person this screen guesses wrong about: the
        // flag is never cleared, so someone who has uninstalled Soty would
        // otherwise be offered nothing but a link to an app that is gone.
        <p className="onboarding-alternative">
          <InstallerDownload>{t('downloadAgentAgain')}</InstallerDownload>
        </p>
      )}
      <p className={`agent-search ${busy ? 'is-active' : ''}`.trim()} role="status">
        <span className="agent-search-dot" aria-hidden="true" />
        {t('lookingForAgent')}
      </p>
      <Button
        variant="link"
        color="primary"
        className="onboarding-help-toggle"
        aria-expanded={help}
        onClick={() => setHelp(!help)}
      >
        {t('installationHelp')}
      </Button>
      {help && (
        <div className="installation-help">
          <h3>{t('installTitle')}</h3>
          <InstallStepsMac />
        </div>
      )}
    </section>
  );
}

function BlockingMessage({
  title,
  body,
  action,
  tone = 'neutral'
}: {
  title: string;
  body?: string;
  action?: React.ReactNode;
  tone?: 'neutral' | 'warning' | 'error';
}) {
  return (
    <Alert
      className="blocking-message"
      color={tone}
      variant={tone === 'neutral' ? 'subtle' : 'soft'}
      live="alert"
      title={title}
      action={action}
    >
      {body}
    </Alert>
  );
}

function BatchProgress({ metrics, t }: { metrics: ReturnType<typeof batchMetrics>; t: Translate }) {
  return (
    <div className="batch-progress" aria-label={t('batchProgress')}>
      <Progress
        value={metrics.progress}
        label={t('overallProgress')}
        color={metrics.processing > 0 ? 'primary' : 'neutral'}
      />
      <span className="batch-progress-value">{Math.round(metrics.progress)}%</span>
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

async function handleSelectionWarnings(
  warnings: SelectionWarning[],
  state: QueueState,
  t: Translate,
  addToast: (text: string, tone?: ToastMessage['tone']) => void,
  setState: (state: QueueState) => void,
  setSelected: React.Dispatch<React.SetStateAction<Set<string>>>
) {
  showSelectionWarnings(warnings, t, addToast);
  const confirmable = warnings.filter(warning =>
    ['duplicate', 'already-compressed'].includes(warning.reason)
  );
  if (!confirmable.length) return;
  const prompt = confirmable
    .map(warning => `${warning.fileName}: ${warningText(warning, t)}`)
    .join('\n');
  if (!window.confirm(`${prompt}\n\n${t('addAnyway')}`)) return;
  const before = new Set(state.jobs.map(job => job.id));
  const next = await requestBody<QueueState>('/api/files/confirm', {
    ids: confirmable.map(warning => warning.id)
  });
  setState(next);
  selectNewJobs(before, next, setSelected);
}

function showSelectionWarnings(
  warnings: SelectionWarning[],
  t: Translate,
  addToast: (text: string, tone?: ToastMessage['tone']) => void
) {
  for (const warning of warnings) {
    addToast(`${warning.fileName}: ${warningText(warning, t)}`, 'warning');
  }
}

function warningText(warning: SelectionWarning, t: Translate) {
  const keys: Record<SelectionWarning['reason'], TranslationKey> = {
    duplicate: 'duplicate',
    'already-compressed': 'alreadyCompressed',
    'unsupported-format': 'unsupportedFormat',
    inaccessible: 'inaccessibleFile'
  };
  return t(keys[warning.reason]);
}

function selectNewJobs(
  before: ReadonlySet<string>,
  next: QueueState,
  setSelected: React.Dispatch<React.SetStateAction<Set<string>>>
) {
  const added = next.jobs.filter(job => !before.has(job.id) && job.status !== 'analyzing');
  if (!added.length) return;
  setSelected(current => {
    const updated = new Set(current);
    added.forEach(job => updated.add(job.id));
    return updated;
  });
}

function localizedError(value: unknown, t: Translate) {
  const raw = value instanceof Error ? value.message : '';
  const map: Record<string, TranslationKey> = {
    PAIRING_REQUIRED: 'pairingRequired',
    CONNECTION_FAILED: 'connectionFailed',
    TIMEOUT: 'timeout',
    'Invalid session token.': 'invalidToken',
    EMBED_IMAGES_REQUIRED: 'embeddingNeedsImage',
    INVALID_CUSTOM_IMAGE_DURATION: 'invalidCustomDuration',
    IMAGE_UNSUPPORTED_FORMAT: 'unsupportedImageFormat',
    IMAGE_DAMAGED: 'damagedImage',
    IMAGE_TOO_LARGE: 'imageTooLarge',
    IMAGE_UNAVAILABLE: 'imageUnavailable',
    IMAGE_IMPORT_FAILED: 'imageUploadFailed',
    // The stable codes the local app emits in place of relaying a raw message.
    // A relayed message routinely carried a full path and could not be
    // translated anyway, so it fell through to the generic text — meaning this
    // map is what finally makes these failures readable rather than merely
    // safe.
    UPLOAD_FAILED: 'errorUploadFailed',
    IMPORT_FAILED: 'errorImportFailed',
    FILE_TOO_LARGE: 'errorFileTooLarge',
    FILE_UNAVAILABLE: 'errorFileUnavailable',
    UNSUPPORTED_FORMAT: 'errorUnsupportedFormat',
    DISK_FULL: 'errorDiskFull',
    PERMISSION_DENIED: 'errorPermissionDenied',
    PATH_NOT_GRANTED: 'errorPathNotGranted',
    TOOL_UNAVAILABLE: 'engineUnavailable',
    MEDIA_TOOL_UNAVAILABLE: 'engineUnavailable',
    NATIVE_PICKER_UNAVAILABLE: 'nativePickerUnavailable',
    NATIVE_PICKER_TIMEOUT: 'nativePickerTimeout',
    OPERATION_FAILED: 'genericError'
  };
  return t(map[raw] ?? 'genericError');
}

/**
 * Renders a message the local app sent, by its code.
 *
 * It used to match the English wording with regular expressions, which meant
 * rewording a sentence in the agent silently untranslated it here — and neither
 * side could notice, because both kept working in English. The agent emits
 * codes now; anything unrecognised falls through unchanged, which keeps an
 * older agent's prose readable instead of blanking it.
 */
function localizedAgentText(raw: string, t: Translate) {
  const byCode: Record<string, TranslationKey> = {
    DISK_SPACE_LOW: 'diskWarning',
    DISK_SPACE_UNKNOWN: 'diskCheckFailed',
    MEDIA_TOOLS_UNAVAILABLE: 'engineUnavailable',
    MEDIA_TOOLS_UNAVAILABLE_JOB: 'engineUnavailable'
  };
  const key = byCode[raw];
  if (key) return t(key);
  // An agent from before this change still sends sentences. Matching them is
  // kept as a fallback and nothing new should be added to it.
  if (/free space may be insufficient/i.test(raw)) return t('diskWarning');
  if (/could not check free space/i.test(raw)) return t('diskCheckFailed');
  if (/media tools became unavailable/i.test(raw)) return t('engineUnavailable');
  return raw;
}
