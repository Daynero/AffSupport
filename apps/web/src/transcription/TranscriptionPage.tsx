import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { AlertTriangle, Ban, Broom, Check, Files, Loader, Pause, Play, Trash2 } from 'lucide-react';
import type {
  TranscriptionDocument,
  TranscriptionJob,
  TranscriptionModelInfo,
  TranscriptionQualityMode,
  TranscriptionState
} from '@video-compressor/shared';
import {
  TRANSCRIPTION_LIFECYCLE,
  canTransition,
  defaultTranscriptionSettings,
  isSettled,
  isNewerSnapshot
} from '@video-compressor/shared';
import {
  request,
  transcriptionAddLocalFiles,
  transcriptionCancel,
  transcriptionCancelAll,
  transcriptionClearFinished,
  toolEventUrl,
  transcriptionModelCancel,
  transcriptionModelDownload,
  transcriptionPause,
  transcriptionRemove,
  transcriptionRemoveMany,
  transcriptionRetry,
  transcriptionReveal,
  transcriptionSelect,
  transcriptionSettings,
  transcriptionStart,
  transcriptionJobLanguage,
  transcriptionUpload,
  type TranscriptionSelectionResponse
} from '../api/client';
import { overLink } from '../api/over-link';
import { Onboarding } from '../App';
import { useAgent } from '../AgentContext';
import { useAgentEventStream } from '../api/useAgentEventStream';
import { DropZone } from '../components/DropZone';

import { toggleSelection } from '../queue-ui';
import { useI18n } from '../i18n';
import { describeError } from './errors';
import { usePageEntrance } from '../lib/navigation';
import { analytics } from '../analytics/service';
import { analyticsRunId, toolJobActivityEvents } from '../analytics/tools';
import {
  trackToolError,
  transcriptionFailureError,
  type ToolErrorStage
} from '../analytics/errors';
import { TranscriptTextModal } from './TranscriptTextModal';
import {
  formatTranscriptionBatch,
  hasCopyContent,
  type TranscriptionCopyContent,
  type TranscriptionCopyEntry,
  type TranscriptionCopyScope
} from './copy';
import { TranscriptionCopyMenu } from './TranscriptionCopyMenu';
import { TranscriptionRow, type TranscriptionRowActions } from './TranscriptionRow';
import { TranscriptionSettingsPanel } from './TranscriptionSettingsPanel';
import { ConfirmDownloadModal, ModelGate } from './ModelGate';
import {
  forgetTranscriptDocuments,
  loadTranscriptDocument,
  loadTranscriptDocuments
} from './document-cache';
import {
  buildTranscriptExport,
  downloadTranscriptExport,
  hasTimings,
  type TranscriptExportContent,
  type TranscriptExportFormat
} from './export';
import {
  Alert,
  Button,
  Checkbox,
  EmptyState,
  IconButton,
  Progress,
  Spinner,
  useCompactToolbar
} from '../components/ui/index';
import { ReconnectAction } from '../components/ReconnectAction';
import { useToolStateRead } from '../lib/use-tool-state-read';

const EMPTY_MODEL: TranscriptionModelInfo = {
  present: false,
  downloading: false,
  progress: null,
  sizeBytes: 0,
  downloadedBytes: 0,
  label: '',
  error: null
};
function copyEntry(document: TranscriptionDocument, job: TranscriptionJob): TranscriptionCopyEntry {
  return {
    fileName: job.fileName,
    transcript: document.segments.map(segment => segment.sourceText).join('\n')
  };
}

export { describeError };

interface ToastMessage {
  id: number;
  text: string;
  tone: 'neutral' | 'success' | 'warning' | 'error';
}

export default function TranscriptionPage() {
  const { language, t } = useI18n();
  const { connection, connectedOnce, reconnect, capabilities } = useAgent();
  const multiplexed = capabilities.includes('event-stream');
  const entering = usePageEntrance();
  const [state, setStateRaw] = useState<TranscriptionState | null>(null);
  /**
   * The one place this page's snapshot is written.
   *
   * Same rule as the queue context: a request in flight when an event fires resolves
   * second and would otherwise overwrite a newer snapshot with an older one.
   */
  const applyState = useCallback((next: TranscriptionState | null) => {
    if (!next) return;
    setStateRaw(current => {
      // A restarted agent counts from zero again. Its snapshots carry the new process's
      // identity, and the first one from a different process is accepted whatever its
      // number says — comparing numbers alone froze the page on the previous run's last
      // state until a reload.
      const accepted = isNewerSnapshot(next, current, {
        sameInstance: !current?.instance || !next.instance || current.instance === next.instance
      });
      if (!accepted) return current;
      // A job that did not change keeps its object. The agent builds fresh objects for every
      // job on every frame, which made every memoised row re-render on every progress tick
      // of one file; identity is what the memo compares, so identity is kept.
      return current ? { ...next, jobs: reuseUnchangedJobs(current.jobs, next.jobs) } : next;
    });
  }, []);
  const [help, setHelp] = useState(false);
  const [importing, setImporting] = useState(false);
  const [preview, setPreview] = useState<{ jobId: string; trigger: HTMLElement | null } | null>(
    null
  );
  const [toasts, setToasts] = useState<ToastMessage[]>([]);
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const lastSelectedIndex = useRef<number | null>(null);

  const [confirmingDownload, setConfirmingDownload] = useState<false | 'run'>(false);
  const [copyingAll, setCopyingAll] = useState(false);
  const [copyScope, setCopyScope] = useState<TranscriptionCopyScope>('finished');
  const [copyContent, setCopyContent] = useState<TranscriptionCopyContent>('transcript');
  const toastId = useRef(0);
  const toastTimers = useRef(new Set<number>());
  /** Ends with the page: what waits for Soty to come back stops waiting. */
  const lifetime = useRef<AbortController | null>(null);
  useEffect(() => {
    const controller = new AbortController();
    lifetime.current = controller;
    return () => controller.abort();
  }, []);
  const { ref: toolbarRow, compactActions, compactChips } = useCompactToolbar();
  // The toolbar pins itself under the intake zone by the zone's real height, not a guess.
  const intakeRef = useRef<HTMLElement>(null);
  const workspaceRef = useRef<HTMLElement>(null);
  useEffect(() => {
    const zone = intakeRef.current;
    const workspace = workspaceRef.current;
    if (!zone || !workspace) return;
    const apply = () => workspace.style.setProperty('--intake-h', `${zone.offsetHeight}px`);
    apply();
    if (typeof ResizeObserver === 'undefined') return;
    const observer = new ResizeObserver(apply);
    observer.observe(zone);
    return () => observer.disconnect();
  }, [connection, connectedOnce]);

  useEffect(() => {
    const timers = toastTimers.current;
    return () => {
      for (const timer of timers) window.clearTimeout(timer);
      timers.clear();
    };
  }, []);
  // What the user asked to transcribe before the model was present; started automatically
  // once the download completes, on the quality it was asked for.
  const pendingStart = useRef<{ ids: string[]; quality?: TranscriptionQualityMode } | null>(null);
  const previousAnalyticsJobs = useRef<TranscriptionJob[] | null>(null);
  const connected = connection === 'connected';
  const stateReady = state !== null;
  const canUseLocalPaths = capabilities.includes('local-file-paths');

  useEffect(() => {
    document.title = t('pageTitleTranscription');
    analytics.track('tool_opened', { tool_identifier: 'transcription' });
  }, []);

  // Read again after every recovery, and said out loud when it fails (032 W12).
  const { stateError } = useToolStateRead(readTranscriptionState, applyState, {
    tool: 'transcription'
  });

  useAgentEventStream<{ state: TranscriptionState }>({
    url: connection === 'connected' ? toolEventUrl('transcription') : null,
    channel: 'transcription',
    multiplexed,
    enabled: connection === 'connected',
    onMessage: update => applyState(update.state)
  });

  const addToast = useCallback((text: string, tone: ToastMessage['tone'] = 'neutral') => {
    const id = ++toastId.current;
    setToasts(current => [...current, { id, text, tone }]);
    const timer = window.setTimeout(() => {
      toastTimers.current.delete(timer);
      setToasts(current => current.filter(toast => toast.id !== id));
    }, 3600);
    toastTimers.current.add(timer);
  }, []);

  const handleError = useCallback(
    (error: unknown, stage: ToolErrorStage<'transcription'> = 'transcribe', runId?: string) => {
      const message = error instanceof Error ? error.message : '';
      if (['CONNECTION_FAILED', 'TIMEOUT', 'PAIRING_REQUIRED'].includes(message)) reconnect();
      addToast(describeError(error, t), 'error');
      // 031 FR-052: the code and the stage, never the sentence that was shown.
      const run = analyticsRunId(runId);
      trackToolError({
        tool: 'transcription',
        stage,
        code: error,
        ...(run ? { runId: run } : { flowId: crypto.randomUUID() })
      });
    },
    [addToast, reconnect, t]
  );

  const applySelection = (response: TranscriptionSelectionResponse) => {
    applyState(response.state);
    for (const warning of response.warnings) {
      addToast(`${warning.fileName}: ${warning.message}`, 'warning');
    }
  };

  const jobs = state?.jobs ?? EMPTY_JOBS;
  useEffect(() => {
    for (const event of toolJobActivityEvents(
      'transcription',
      previousAnalyticsJobs.current,
      jobs,
      {
        started: ['queued', 'processing'],
        completed: ['completed'],
        failed: ['failed', 'interrupted'],
        cancelled: ['cancelled']
      },
      // 033 FR-007: the agent's code and the stage it names, never the row's sentence.
      (job, runId) => transcriptionFailureError(job, runId)
    )) {
      analytics.track(event.name, event.properties);
    }
    previousAnalyticsJobs.current = jobs;
  }, [jobs]);
  const visibleJobs = useMemo(() => [...jobs].sort((a, b) => b.createdAt - a.createdAt), [jobs]);
  const settings = state?.settings ?? {
    ...defaultTranscriptionSettings()
  };
  const tools = state?.tools ?? { ffmpeg: false, whisper: false, model: false };
  const model: TranscriptionModelInfo = state?.model ?? EMPTY_MODEL;
  const binaryReady = tools.ffmpeg && tools.whisper;
  const modelReady = tools.model;

  const counts = useMemo(() => {
    let processing = 0;
    let completed = 0;
    let failed = 0;
    for (const job of jobs) {
      if (job.status === 'processing' || job.status === 'queued') processing += 1;
      else if (job.status === 'completed') completed += 1;
      else if (job.status === 'failed' || job.status === 'interrupted') failed += 1;
    }
    return { processing, completed, failed };
  }, [jobs]);
  const startable = (job: TranscriptionJob) =>
    canTransition(TRANSCRIPTION_LIFECYCLE, job.status, 'queued');
  const { readyJobs, finishedJobs } = useMemo(
    () => ({
      readyJobs: jobs.filter(job => job.status === 'ready' || job.status === 'cancelled'),
      finishedJobs: jobs.filter(job => isSettled(TRANSCRIPTION_LIFECYCLE, job.status))
    }),
    [jobs]
  );
  const selectableIds = useMemo(
    () => visibleJobs.filter(job => job.status !== 'analyzing').map(job => job.id),
    [visibleJobs]
  );
  const { startableSelected, removableSelected } = useMemo(
    () => ({
      startableSelected: jobs
        .filter(job => selected.has(job.id) && startable(job))
        .map(job => job.id),
      removableSelected: jobs
        .filter(job => selected.has(job.id) && job.status !== 'processing')
        .map(job => job.id)
    }),
    [jobs, selected]
  );
  const runningJob = jobs.find(job => job.status === 'processing') ?? null;
  const stoppable = jobs.some(job => job.status === 'processing' || job.status === 'queued');
  const copyableJobs = visibleJobs.filter(
    job => job.status === 'completed' && (job.characters ?? 0) > 0
  );
  const selectedCopyableJobs = copyableJobs.filter(job => selected.has(job.id));
  const copyJobs = copyScope === 'selected' ? selectedCopyableJobs : copyableJobs;
  const previewJob = preview ? jobs.find(job => job.id === preview.jobId) : null;
  const batchProgress = useMemo(() => {
    const running = jobs.filter(job => job.status === 'processing' || job.status === 'queued');
    if (!running.length) return null;
    // Weighted by duration when it is known: a ten-minute file and a ten-second one are not
    // the same share of the wait.
    let total = 0;
    let done = 0;
    for (const job of running) {
      const weight = job.durationSeconds ?? 60;
      total += weight;
      done += (weight * (job.status === 'processing' ? (job.progress ?? 0) : 0)) / 100;
    }
    return total > 0 ? Math.min(99, Math.round((done / total) * 100)) : null;
  }, [jobs]);

  const jobIdsKey = jobs.map(job => job.id).join('|');
  useEffect(() => {
    if (!stateReady) return;
    const existing = new Set(jobs.map(job => job.id));
    setSelected(current => {
      const next = new Set([...current].filter(id => existing.has(id)));
      return next.size === current.size ? current : next;
    });
  }, [jobIdsKey, stateReady]);

  const updateSettings = useCallback(
    async (patch: Parameters<typeof transcriptionSettings>[0]) => {
      try {
        applyState(await transcriptionSettings(patch));
      } catch (error) {
        handleError(error);
      }
    },
    [applyState, handleError]
  );
  const updateLanguage = useCallback(
    (value: string) => void updateSettings({ language: value }),
    [updateSettings]
  );
  const updateQuality = useCallback(
    (value: TranscriptionQualityMode) => void updateSettings({ quality: value }),
    [updateSettings]
  );

  const chooseFiles = async () => {
    if (importing || !connected) return;
    setImporting(true);
    try {
      applySelection(await transcriptionSelect());
    } catch (error) {
      handleError(error, 'input');
    } finally {
      setImporting(false);
    }
  };
  const addDroppedFiles = async (files: File[]) => {
    if (importing || !files.length) return;
    setImporting(true);
    const signal = lifetime.current?.signal;
    const known = new Set(jobs.map(job => job.id));
    try {
      for (const file of files) {
        let tries = 0;
        const response = await overLink(
          async (): Promise<TranscriptionSelectionResponse> => {
            tries += 1;
            // Soty makes a second row of a copy it gets twice, so after a break it is asked
            // whether the first one arrived before the file is sent again.
            const now = tries > 1 ? await readTranscriptionState() : null;
            const key = `${file.name}:${file.size}:${file.lastModified}`;
            return now?.jobs.some(job => !known.has(job.id) && job.sourceKey === key)
              ? { state: now, warnings: [] }
              : transcriptionUpload(file);
          },
          { signal }
        );
        // An original found on the disk is refused the second time: it is the one just added.
        const arrived = tries > 1 && response.state.jobs.some(job => !known.has(job.id));
        applySelection(
          arrived
            ? {
                ...response,
                warnings: response.warnings.filter(warning => warning.reason !== 'duplicate')
              }
            : response
        );
        for (const job of response.state.jobs) known.add(job.id);
      }
    } catch (error) {
      if (signal?.aborted) return;
      handleError(error, 'input');
    } finally {
      setImporting(false);
    }
  };
  const addDroppedFilePaths = async (paths: string[]) => {
    if (importing || !paths.length) return;
    setImporting(true);
    try {
      applySelection(await transcriptionAddLocalFiles(paths));
    } catch (error) {
      handleError(error, 'input');
    } finally {
      setImporting(false);
    }
  };

  const run = useCallback(
    async (action: () => Promise<TranscriptionState>) => {
      try {
        applyState(await action());
      } catch (error) {
        handleError(error);
      }
    },
    [applyState, handleError]
  );
  const startNow = useCallback(
    (ids: string[], quality?: TranscriptionQualityMode) =>
      run(() => (quality ? transcriptionStart(ids, quality) : transcriptionStart(ids))),
    [run]
  );
  /** Runs what was waiting on a download, if anything was. */
  const startPending = () => {
    const pending = pendingStart.current;
    pendingStart.current = null;
    if (pending) void startNow(pending.ids, pending.quality);
  };

  const requestStart = (ids: string[], quality?: TranscriptionQualityMode) => {
    if (!ids.length) return;
    const speechModel = quality ? (state?.models?.[quality] ?? model) : model;
    if (!speechModel.present) {
      if (quality && quality !== settings.quality && !speechModel.present) {
        void updateSettings({ quality });
      }
      pendingStart.current = { ids, quality };
      setConfirmingDownload('run');
      return;
    }
    void startNow(ids, quality);
  };

  const confirmDownload = async () => {
    setConfirmingDownload(false);
    try {
      applyState(
        await transcriptionModelDownload({
          quality: pendingStart.current?.quality
        })
      );
      const pendingQuality = pendingStart.current?.quality;
      const speechModel = pendingQuality ? (state?.models?.[pendingQuality] ?? model) : model;
      if (speechModel.present) startPending();
    } catch (error) {
      handleError(error, 'model');
    }
  };
  const cancelDownloadConfirmation = () => {
    pendingStart.current = null;
    setConfirmingDownload(false);
  };

  // Auto-start whatever the user queued for download once its model arrives.
  const pendingModelPresent = pendingStart.current
    ? (state?.models?.[pendingStart.current.quality ?? settings.quality]?.present ?? model.present)
    : false;
  // Not while the dialog is still asking: with the speech model already on disk the flag
  // is true from the first render, and the files started behind an open question.
  useEffect(() => {
    if (pendingModelPresent && confirmingDownload === false) startPending();
  }, [pendingModelPresent, confirmingDownload]);

  const jobsRef = useRef(jobs);
  jobsRef.current = jobs;
  const jobById = useCallback((id: string) => jobsRef.current.find(job => job.id === id), []);

  const copyTranscript = useCallback(
    async (jobId: string) => {
      const job = jobById(jobId);
      if (!job) return false;
      try {
        const document = await loadTranscriptDocument(job);
        await navigator.clipboard.writeText(
          document.segments.map(segment => segment.sourceText).join('\n')
        );
        return true;
      } catch {
        addToast(t('transcriptionCopyFailed'), 'error');
        return false;
      }
    },
    [jobById, addToast, t]
  );

  const exportTranscript = useCallback(
    async (jobId: string, format: TranscriptExportFormat, content: TranscriptExportContent) => {
      const job = jobById(jobId);
      if (!job) return;
      try {
        const document = await loadTranscriptDocument(job);
        if (format !== 'txt' && !hasTimings(document.segments)) {
          addToast(t('transcriptionExportNoTimings'), 'warning');
          return;
        }
        downloadTranscriptExport(
          buildTranscriptExport({
            fileName: job.fileName,
            segments: document.segments,
            content,
            format
          })
        );
      } catch {
        addToast(t('transcriptionExportFailed'), 'error');
      }
    },
    [jobById, addToast, t]
  );

  const selectedRef = useRef(selected);
  selectedRef.current = selected;
  const selectableRef = useRef(selectableIds);
  selectableRef.current = selectableIds;
  const requestStartRef = useRef(requestStart);
  requestStartRef.current = requestStart;

  /** One stable object, so every row can be memoised against the job it shows. */
  const rowActions = useMemo<TranscriptionRowActions>(
    () => ({
      select: (id, index, checked, shiftKey) => {
        const update = toggleSelection(
          selectedRef.current,
          id,
          checked,
          selectableRef.current,
          lastSelectedIndex.current,
          shiftKey
        );
        setSelected(update.selected);
        lastSelectedIndex.current = update.lastIndex ?? index;
      },
      start: id => requestStartRef.current([id]),
      startWith: (id, quality) => requestStartRef.current([id], quality),
      cancel: id => void run(() => transcriptionCancel(id)),
      pause: (id, paused) => void run(() => transcriptionPause(id, paused)),
      retry: id => void run(() => transcriptionRetry(id)),
      remove: id => void run(() => transcriptionRemove(id)),
      reveal: id => void run(() => transcriptionReveal(id)),
      setLanguage: (id, code) => void run(() => transcriptionJobLanguage(id, code)),
      view: (id, trigger) => setPreview({ jobId: id, trigger }),
      copy: copyTranscript,
      export: (id, format, content) => void exportTranscript(id, format, content)
    }),
    [run, copyTranscript, exportTranscript]
  );

  const stopAll = async () => {
    const stopping = jobs.filter(
      job => job.status === 'processing' || job.status === 'queued'
    ).length;
    try {
      applyState(await transcriptionCancelAll());
      if (stopping) addToast(t('stoppedCount', { count: stopping }), 'neutral');
    } catch (error) {
      handleError(error);
    }
  };
  const removeSelected = async () => {
    if (!removableSelected.length) return;
    await run(() => transcriptionRemoveMany(removableSelected));
    setSelected(new Set());
  };
  const clearFinished = async () => {
    await run(transcriptionClearFinished);
    forgetTranscriptDocuments();
  };

  const copyBatch = async () => {
    if (!copyJobs.length || copyingAll) return;
    setCopyingAll(true);
    try {
      const documents = await loadTranscriptDocuments(copyJobs);
      const entries = documents.map((document, index) => copyEntry(document, copyJobs[index]));
      const included = entries.filter(entry => hasCopyContent(entry, copyContent));
      if (!included.length) {
        addToast(t('transcriptionCopyEmpty'), 'warning');
        return;
      }
      await navigator.clipboard.writeText(
        formatTranscriptionBatch(entries, copyContent, {
          heading: number => t('transcriptionBatchHeading', { number }),
          transcript: t('transcriptionCopyTranscriptLabel')
        })
      );
      addToast(
        t('transcriptionCopiedTranscripts', { count: included.length, total: entries.length }),
        'success'
      );
    } catch {
      addToast(t('transcriptionCopyFailed'), 'error');
    } finally {
      setCopyingAll(false);
    }
  };
  const previewJobId = preview?.jobId ?? null;
  const exportFromViewer = useCallback(
    (format: TranscriptExportFormat, content: TranscriptExportContent) => {
      if (previewJobId) void exportTranscript(previewJobId, format, content);
    },
    [previewJobId, exportTranscript]
  );
  const closeViewer = useCallback(() => setPreview(null), []);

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
      <main
        ref={workspaceRef}
        className={`workspace transcription-workspace${entering ? ' page-enter' : ''}`}
      >
        {!connected && (
          <Alert
            className="blocking-message"
            color="neutral"
            variant="subtle"
            live="alert"
            title={t('linkConnectSoty')}
            action={<ReconnectAction surface="transcription" />}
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
            action={<ReconnectAction surface="transcription" />}
          />
        )}
        {connected && state && !binaryReady && (
          <section className="blocking-message blocking-error" role="alert">
            <div>
              <strong>{t('transcriptionEngineUnavailable')}</strong>
              <span>{t('transcriptionEngineUnavailableBody')}</span>
            </div>
          </section>
        )}

        <section
          ref={intakeRef}
          className="add-files-section"
          aria-label={t('transcriptionDropTitle')}
        >
          <DropZone
            disabled={!connected || importing || !binaryReady}
            importing={importing}
            chooseFiles={() => void chooseFiles()}
            addDroppedFiles={files => void addDroppedFiles(files)}
            addDroppedFilePaths={
              canUseLocalPaths ? paths => void addDroppedFilePaths(paths) : undefined
            }
            title={t('transcriptionDropTitle')}
            activeLabel={t('transcriptionDropActive')}
            formats={t('transcriptionDropFormats')}
            importingLabel={t('transcriptionImporting')}
            t={t}
          />
        </section>

        {connected && binaryReady && !modelReady && (
          <ModelGate
            model={model}
            parts={[model]}
            language={language}
            onDownload={() => setConfirmingDownload('run')}
            onCancel={() => void run(transcriptionModelCancel)}
            t={t}
          />
        )}

        <TranscriptionSettingsPanel
          settings={settings}
          language={language}
          disabled={!connected || !binaryReady}
          // An empty queue is the moment to choose; with files on the page the files come
          // first and the settings fold to their summary line.
          defaultOpen={jobs.length === 0}
          onLanguage={updateLanguage}
          onQuality={updateQuality}
          t={t}
        />

        {jobs.length > 0 && (
          <section className="batch-toolbar" aria-label={t('transcriptionQueueTitle')}>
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
                    lastSelectedIndex.current = null;
                  }}
                >
                  {selected.size > 0
                    ? t('clearSelectionCount', { count: selected.size })
                    : t('clearSelection')}
                </Button>
              </div>
              {/* Not a live region: a summary re-read on every job transition talked over
                  the row that had just changed. Each chip carries its own words. */}
              <div className="batch-chips">
                <Chip
                  count={jobs.length}
                  phrase={t('transcriptionFilesCount', { count: jobs.length })}
                  icon={<Files size={12} strokeWidth={2} aria-hidden="true" />}
                />
                {/* A zero says nothing worth the room; the total is always shown. */}
                {counts.processing > 0 && (
                  <Chip
                    className="is-processing"
                    count={counts.processing}
                    phrase={t('chipProcessing', { count: counts.processing })}
                    icon={<Loader size={12} strokeWidth={2} aria-hidden="true" />}
                  />
                )}
                {counts.completed > 0 && (
                  <Chip
                    className="is-done"
                    count={counts.completed}
                    phrase={t('chipCompleted', { count: counts.completed })}
                    icon={<Check size={12} strokeWidth={2.2} aria-hidden="true" />}
                  />
                )}
                {counts.failed > 0 && (
                  <Chip
                    className="is-failed"
                    count={counts.failed}
                    phrase={t('chipFailed', { count: counts.failed })}
                    icon={<AlertTriangle size={12} strokeWidth={2} aria-hidden="true" />}
                  />
                )}
              </div>
              <div className="primary-actions">
                {runningJob ? (
                  <Button
                    color="primary"
                    variant="solid"
                    className="is-primary-action"
                    disabled={!connected}
                    title={t(runningJob.paused ? 'jobResume' : 'jobPause')}
                    aria-label={t(runningJob.paused ? 'jobResume' : 'jobPause')}
                    onClick={() => rowActions.pause(runningJob.id, !runningJob.paused)}
                  >
                    {runningJob.paused ? (
                      <Play size={18} strokeWidth={1.75} aria-hidden="true" />
                    ) : (
                      <Pause size={18} strokeWidth={1.75} aria-hidden="true" />
                    )}
                    <span className="action-label">
                      {t(runningJob.paused ? 'jobResume' : 'jobPause')}
                    </span>
                  </Button>
                ) : (selected.size ? startableSelected : readyJobs).length === 0 ? null : (
                  /* Shown only when there is something it can start: a greyed primary in the
                     most prominent slot for a whole session read as a broken button. A
                     finished file is re-run from its own row. */
                  <Button
                    className="is-primary-action"
                    color="primary"
                    variant="solid"
                    disabled={!connected || !binaryReady || model.downloading}
                    title={
                      selected.size ? t('transcriptionStartSelected') : t('transcriptionStartAll')
                    }
                    // The words fold away when the toolbar is narrow; the name must not — and
                    // it is the visible label, count included, so the two never disagree.
                    aria-label={
                      selected.size
                        ? `${t('transcriptionStartSelected')} (${startableSelected.length})`
                        : t('transcriptionStartAll')
                    }
                    onClick={() =>
                      requestStart(selected.size ? startableSelected : readyJobs.map(job => job.id))
                    }
                  >
                    <Play size={18} strokeWidth={1.75} aria-hidden="true" />
                    <span className="action-label">
                      {selected.size
                        ? `${t('transcriptionStartSelected')} (${startableSelected.length})`
                        : t('transcriptionStartAll')}
                    </span>
                  </Button>
                )}
                {stoppable && (
                  <Button
                    color="error"
                    variant="soft"
                    disabled={!connected}
                    title={t('stopAllHint')}
                    aria-label={t('stopAll')}
                    onClick={() => void stopAll()}
                  >
                    <Ban size={18} strokeWidth={1.75} aria-hidden="true" />
                    <span className="action-label">{t('stopAll')}</span>
                  </Button>
                )}
                <TranscriptionCopyMenu
                  scope={copyScope}
                  content={copyContent}
                  finishedCount={copyableJobs.length}
                  selectedCount={selectedCopyableJobs.length}
                  busy={copyingAll}
                  disabled={!connected || copyJobs.length === 0}
                  onScopeChange={setCopyScope}
                  onContentChange={setCopyContent}
                  onCopy={() => void copyBatch()}
                  t={t}
                />
                {/* Housekeeping as icons beside the bar's verbs, as in the compressor (070, the
                    tools pass). */}
                {selected.size > 0 && (
                  <IconButton
                    color="error"
                    label={t('removeSelected')}
                    disabled={!connected || removableSelected.length === 0}
                    onClick={() => void removeSelected()}
                  >
                    <Trash2 size={18} strokeWidth={1.75} aria-hidden="true" />
                  </IconButton>
                )}
                {finishedJobs.length > 0 && (
                  <IconButton
                    label={t('transcriptionClearFinished')}
                    disabled={!connected}
                    onClick={() => void clearFinished()}
                  >
                    <Broom size={18} strokeWidth={1.75} aria-hidden="true" />
                  </IconButton>
                )}
              </div>
            </div>
            {batchProgress !== null && (
              <div className="batch-progress-heading transcription-batch-progress">
                <Progress
                  value={batchProgress}
                  color={connected && !runningJob?.paused ? 'primary' : 'neutral'}
                  label={t('transcriptionQueueTitle')}
                />
                <span>{batchProgress}%</span>
              </div>
            )}
          </section>
        )}

        {/* Not a live region — see the compressor queue. A list that announces itself on
            every progress tick is a screen reader that cannot be interrupted. */}
        <section className="video-list transcription-list">
          {jobs.length === 0 ? (
            <EmptyState
              className="soty-empty-state"
              title={t('transcriptionEmpty')}
              description={t('transcriptionEmptyBody')}
              action={
                <Button color="neutral" variant="outline" onClick={() => void chooseFiles()}>
                  {t('chooseFiles')}
                </Button>
              }
            />
          ) : (
            visibleJobs.map((job, index) => (
              <TranscriptionRow
                key={job.id}
                job={job}
                index={index}
                language={language}
                connected={connected}
                selected={selected.has(job.id)}
                actions={rowActions}
                t={t}
              />
            ))
          )}
        </section>
        <p className="transcription-processed-locally">{t('transcriptionProcessedLocally')}</p>
        <p className="visually-hidden" role="status" aria-live="polite">
          {runningJob ? (runningJob.paused ? t('jobPaused') : t('transcriptionProcessing')) : ''}
        </p>
      </main>
      <ToastRegion toasts={toasts} />
      {previewJob && (
        <TranscriptTextModal
          job={previewJob}
          language={language}
          returnFocus={preview?.trigger ?? null}
          onExport={exportFromViewer}
          onToast={addToast}
          onClose={closeViewer}
          t={t}
        />
      )}
      {confirmingDownload && (
        <ConfirmDownloadModal
          speechModel={model}
          language={language}
          willStart={pendingStart.current !== null}
          onConfirm={() => void confirmDownload()}
          onClose={cancelDownloadConfirmation}
          t={t}
        />
      )}
    </>
  );
}

const EMPTY_JOBS: TranscriptionJob[] = [];

const readTranscriptionState = () => request<TranscriptionState>('/api/transcription/state', 'GET');
function sameJob(previous: TranscriptionJob, next: TranscriptionJob): boolean {
  const keys = Object.keys(next) as (keyof TranscriptionJob)[];
  return (
    keys.length === Object.keys(previous).length && keys.every(key => previous[key] === next[key])
  );
}

function reuseUnchangedJobs(
  previous: readonly TranscriptionJob[],
  next: readonly TranscriptionJob[]
): TranscriptionJob[] {
  const byId = new Map(previous.map(job => [job.id, job]));
  let changed = previous.length !== next.length;
  const merged = next.map((job, index) => {
    const known = byId.get(job.id);
    if (known && sameJob(known, job)) {
      if (previous[index] !== known) changed = true;
      return known;
    }
    changed = true;
    return job;
  });
  return changed ? merged : (previous as TranscriptionJob[]);
}

function Chip({
  count,
  phrase,
  icon,
  className = ''
}: {
  count: number;
  phrase: string;
  /** What stands in for the word when the toolbar folds the words away. */
  icon: ReactNode;
  className?: string;
}) {
  // The phrases all lead with the number; the word is what follows it.
  const word = phrase.replace(new RegExp(`^\\s*${count}\\s*`, 'u'), '');
  return (
    <span className={`batch-chip ${className}`.trim()} title={phrase}>
      <span className="chip-icon">{icon}</span>
      <b>{count}</b>
      <span className="chip-word"> {word}</span>
      {/* Read out even when the visible word has folded away. */}
      <span className="sr-only"> {word}</span>
    </span>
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
