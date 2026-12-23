import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Ban, Copy, CopyCheck, Download, Pause, Play, RotateCcw } from 'lucide-react';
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
import { BatchBar, type BatchAction } from '../components/BatchBar';
import { FileList } from '../tools/FileList';
import { batchNext } from '../components/batch-next';
import { DropZone } from '../components/DropZone';
import { useIntakeHeight } from '../components/useIntakeHeight';
import { toggleSelection } from '../queue-ui';
import { useToolOpened } from '../tools/tool-active';
import { fileCountKey, useI18n } from '../i18n';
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
import { formatTranscriptionBatch, hasCopyContent, type TranscriptionCopyEntry } from './copy';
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
import { Alert, Button, Spinner } from '../components/ui/index';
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
  /** Which batch read is in flight; the documents are fetched one by one. */
  const [reading, setReading] = useState<'all' | 'selected' | 'export' | null>(null);
  const toastId = useRef(0);
  const toastTimers = useRef(new Set<number>());
  const intakeRef = useIntakeHeight();
  /** Ends with the page: what waits for Soty to come back stops waiting. */
  const lifetime = useRef<AbortController | null>(null);
  useEffect(() => {
    const controller = new AbortController();
    lifetime.current = controller;
    return () => controller.abort();
  }, []);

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

  useToolOpened('transcription', t('pageTitleTranscription'));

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
  const removableSelected = useMemo(
    () =>
      jobs.filter(job => selected.has(job.id) && job.status !== 'processing').map(job => job.id),
    [jobs, selected]
  );
  const runningJob = jobs.find(job => job.status === 'processing') ?? null;
  const stoppable = jobs.some(job => job.status === 'processing' || job.status === 'queued');
  const copyableJobs = visibleJobs.filter(
    job => job.status === 'completed' && (job.characters ?? 0) > 0
  );
  const selectedCopyableJobs = copyableJobs.filter(job => selected.has(job.id));
  const previewJob = preview ? jobs.find(job => job.id === preview.jobId) : null;
  const progress = useRunProgress(jobs);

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
        return true;
      } catch (error) {
        handleError(error);
        return false;
      }
    },
    [applyState, handleError]
  );
  /** Started rows leave the selection, or the yellow button would offer them again. */
  const deselect = useCallback((ids: readonly string[]) => {
    setSelected(current => {
      const next = new Set([...current].filter(id => !ids.includes(id)));
      return next.size === current.size ? current : next;
    });
  }, []);
  const startNow = useCallback(
    async (ids: string[], quality?: TranscriptionQualityMode) => {
      try {
        applyState(await (quality ? transcriptionStart(ids, quality) : transcriptionStart(ids)));
        deselect(ids);
      } catch (error) {
        handleError(error);
      }
    },
    [applyState, deselect, handleError]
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
      retry: id =>
        void run(async () => {
          const next = await transcriptionRetry(id);
          deselect([id]);
          return next;
        }),
      remove: id => void run(() => transcriptionRemove(id)),
      reveal: id => void run(() => transcriptionReveal(id)),
      setLanguage: (id, code) => void run(() => transcriptionJobLanguage(id, code)),
      view: (id, trigger) => setPreview({ jobId: id, trigger }),
      copy: copyTranscript,
      export: (id, format, content) => void exportTranscript(id, format, content)
    }),
    [run, deselect, copyTranscript, exportTranscript]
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
    if (await run(() => transcriptionRemoveMany(removableSelected))) setSelected(new Set());
  };
  const clearFinished = async () => {
    await run(transcriptionClearFinished);
    forgetTranscriptDocuments();
  };

  /** The finished transcripts as one text: what copying and the .txt file both carry. */
  const readBatch = async (targets: TranscriptionJob[]) => {
    const documents = await loadTranscriptDocuments(targets);
    const entries = documents.map((document, index) => copyEntry(document, targets[index]));
    return {
      total: entries.length,
      included: entries.filter(entry => hasCopyContent(entry, 'transcript')).length,
      text: formatTranscriptionBatch(entries, 'transcript', {
        heading: number => t('transcriptionBatchHeading', { number }),
        transcript: t('transcriptionCopyTranscriptLabel')
      })
    };
  };
  const takeBatch = async (kind: 'all' | 'selected' | 'export') => {
    const targets = kind === 'selected' ? selectedCopyableJobs : copyableJobs;
    if (!targets.length || reading) return;
    setReading(kind);
    try {
      const batch = await readBatch(targets);
      if (!batch.included) {
        addToast(t('transcriptionCopyEmpty'), 'warning');
        return;
      }
      if (kind === 'export') {
        downloadTranscriptExport({
          name: `${t('transcriptionExportBatchName')}.txt`,
          mimeType: 'text/plain;charset=utf-8',
          text: batch.text
        });
        return;
      }
      await navigator.clipboard.writeText(batch.text);
      addToast(
        t('transcriptionCopiedTranscripts', { count: batch.included, total: batch.total }),
        'success'
      );
    } catch {
      addToast(
        t(kind === 'export' ? 'transcriptionExportFailed' : 'transcriptionCopyFailed'),
        'error'
      );
    } finally {
      setReading(null);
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

  // What did not get done, for whatever reason: the next step after it is to do it again.
  const failedIds = jobs
    .filter(job => ['failed', 'interrupted', 'cancelled'].includes(job.status))
    .map(job => job.id);
  const next = batchNext({
    // Rows can join a queue that is already going, so only an explicit choice counts as «next».
    running: stoppable && !readyJobs.some(job => selected.has(job.id)),
    selected,
    ready: readyJobs.map(job => job.id),
    repeatable: jobs.filter(job => job.status !== 'ready' && startable(job)).map(job => job.id),
    failed: failedIds,
    done: counts.completed
  });

  const batchIcon = { size: 18, strokeWidth: 1.75, 'aria-hidden': true } as const;
  const batchRead = (
    kind: 'all' | 'selected' | 'export',
    label: string,
    icon: BatchAction['icon']
  ): BatchAction => ({
    label,
    icon,
    disabled: !connected || (reading !== null && reading !== kind),
    loading: reading === kind,
    run: () => void takeBatch(kind)
  });
  const copyAll = copyableJobs.length
    ? batchRead(
        'all',
        t('transcriptionCopyAllCount', { count: copyableJobs.length }),
        <Copy {...batchIcon} />
      )
    : null;
  const exportAll = copyableJobs.length
    ? batchRead('export', t('transcriptionExport'), <Download {...batchIcon} />)
    : null;
  const copySelected = selectedCopyableJobs.length
    ? batchRead(
        'selected',
        t('transcriptionCopySelected', { count: selectedCopyableJobs.length }),
        <CopyCheck {...batchIcon} />
      )
    : null;
  const start = (ids: string[]): BatchAction => {
    // «Retry» only where nothing but failures would run; a finished file is transcribed again.
    const retry = next.kind === 'repeat' && ids.every(id => failedIds.includes(id));
    return {
      label: `${t(retry ? 'transcriptionRetry' : 'transcriptionStart')} (${ids.length})`,
      icon: retry ? <RotateCcw {...batchIcon} /> : <Play {...batchIcon} />,
      disabled: !connected || !binaryReady || model.downloading,
      run: () => requestStart(ids)
    };
  };
  // Between two files nobody is at work, and the button waits rather than goes.
  const pause: BatchAction = {
    label: t(runningJob?.paused ? 'jobResume' : 'jobPause'),
    icon: runningJob?.paused ? <Play {...batchIcon} /> : <Pause {...batchIcon} />,
    disabled: !connected || !runningJob,
    run: () => runningJob && rowActions.pause(runningJob.id, !runningJob.paused)
  };
  const primary =
    next.kind === 'running'
      ? pause
      : next.kind === 'start' || next.kind === 'repeat'
        ? start(next.ids)
        : next.kind === 'folder'
          ? copyAll
          : null;
  const secondary = next.kind === 'folder' ? exportAll : copyAll;

  return (
    <>
      <main className={`workspace transcription-workspace${entering ? ' page-enter' : ''}`}>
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
            tool="transcription"
            onSkipped={message => addToast(message, 'warning')}
            disabled={!connected || importing || !binaryReady}
            importing={importing}
            spacious={jobs.length === 0}
            chooseFiles={() => void chooseFiles()}
            addDroppedFiles={files => void addDroppedFiles(files)}
            addDroppedFilePaths={
              canUseLocalPaths ? paths => void addDroppedFilePaths(paths) : undefined
            }
            title={t('transcriptionDropTitle')}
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
          <BatchBar
            label={t('transcriptionQueueTitle')}
            connected={connected}
            ids={selectableIds}
            selected={selected}
            onSelected={ids => {
              setSelected(ids);
              lastSelectedIndex.current = null;
            }}
            total={{
              count: jobs.length,
              phrase: t(fileCountKey(language, jobs.length), { count: jobs.length })
            }}
            counts={{
              active: counts.processing,
              completed: counts.completed,
              failed: counts.failed
            }}
            primary={primary}
            secondary={secondary}
            stop={
              stoppable
                ? {
                    label: t('batchStop'),
                    icon: <Ban {...batchIcon} />,
                    disabled: !connected,
                    run: () => void stopAll()
                  }
                : null
            }
            extra={
              copySelected && (
                <Button
                  color="neutral"
                  variant="outline"
                  disabled={copySelected.disabled}
                  loading={copySelected.loading}
                  title={copySelected.label}
                  aria-label={copySelected.label}
                  onClick={copySelected.run}
                >
                  {copySelected.icon}
                  <span className="action-label">{copySelected.label}</span>
                </Button>
              )
            }
            remove={{
              disabled: removableSelected.length === 0,
              run: () => void removeSelected()
            }}
            clear={{
              label: t('transcriptionClearFinished'),
              disabled: finishedJobs.length === 0,
              run: () => void clearFinished()
            }}
            progress={progress}
          />
        )}

        {/* Not a live region — see the compressor queue. A list that announces itself on
            every progress tick is a screen reader that cannot be interrupted. */}
        <FileList className="transcription-list">
          {visibleJobs.map((job, index) => (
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
          ))}
        </FileList>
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

/**
 * How much of the current run is over, or null while nothing runs.
 *
 * The page remembers which files have been at work since the queue last stood still, so
 * earlier results are not counted. Weighted by duration where it is known: a ten-minute file
 * and a ten-second one are not the same share of the wait.
 */
function useRunProgress(jobs: readonly TranscriptionJob[]) {
  const [run, setRun] = useState<ReadonlySet<string>>(new Set());
  const active = jobs.filter(job => job.status === 'processing' || job.status === 'queued');
  if (active.some(job => !run.has(job.id))) setRun(new Set([...run, ...active.map(job => job.id)]));
  else if (!active.length && run.size) setRun(new Set());
  if (!active.length) return null;
  const members = jobs.filter(
    job => (run.has(job.id) && job.status !== 'cancelled') || active.includes(job)
  );
  let total = 0;
  let done = 0;
  for (const job of members) {
    const weight = job.durationSeconds ?? 60;
    total += weight;
    if (job.status === 'processing') done += (weight * (job.progress ?? 0)) / 100;
    else if (job.status !== 'queued') done += weight;
  }
  return {
    value: total > 0 ? Math.min(99, (done / total) * 100) : 0,
    paused: active.some(job => job.paused === true),
    done: members.length - active.length,
    total: members.length
  };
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
