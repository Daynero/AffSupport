/**
 * Pick a video, pick a photo, press start.
 *
 * Built out of the free tools' own parts: the `DropZone`, the settings panel with its summary,
 * the `BatchBar`, the `FileRow`, and the compressor's `ImageEmbeddingSection` for the pictures,
 * the final video and its length. The screens are the compressor's library, read and written
 * through the compressor's own endpoints; the end kind and its range are this tool's own.
 *
 * What only this tool has is the destination row (it can overwrite the original, which the
 * compressor cannot) and the line that says what was found and what will come out.
 */

import { useToolActive, useToolOpened } from '../tools/tool-active';
import { useIntakeHeight } from '../components/useIntakeHeight';
import { SettingsBody, SettingsPanelHeader } from '../components/SettingsPanelHeader';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Ban, Eraser, Files, FolderOpen, Play, RefreshCw, Plus, Replace } from 'lucide-react';
import type {
  AgentSettings,
  ImageEmbeddingSettings,
  ImageEmbeddingSettingsPatch,
  ImageSlot,
  StitchDestination,
  StitchJob,
  StitchOperation,
  StitchSettings,
  StitcherState
} from '@video-compressor/shared';
import { imageSelectionSupported, STITCHER_END_VIDEO_CAPABILITY } from '@video-compressor/shared';
import { useAgent } from '../AgentContext';
import { fileCountKey, useI18n, type Translate } from '../i18n';
import { analytics } from '../analytics/service';
import { observeStitchInput, recordStitchInputFailure } from './input-diagnostics';
import { analyticsRunId, toolJobActivityEvents } from '../analytics/tools';
import { stitchFailureError } from '../analytics/errors';
import { compactPath } from '../format';
import { DropZone } from '../components/DropZone';
import {
  compressorDuration,
  EmbeddingFitField,
  finalDurationBounds,
  finalDurationSummary,
  onScale,
  ImageEmbeddingSection,
  type FinalDurationBinding
} from '../components/ImageEmbeddingSection';
import { useEndVideoPoolSession } from '../lib/end-video-pool-session';
import { BatchBar } from '../components/BatchBar';
import { FileList } from '../tools/FileList';
import { batchNext } from '../components/batch-next';
import { useSettingsOpen } from '../components/useSettingsOpen';
import { ReconnectAction } from '../components/ReconnectAction';
import { isLinkBreak, overLink } from '../api/over-link';
import { toggleSelection } from '../queue-ui';
import { ICON_SIZE, ICON_STROKE } from '../components/icons';
import { OPERATION_KEYS, StitchRow } from './StitchRow';
import { StitcherProvider, useStitcher } from './StitcherContext';
import {
  addStitchFiles,
  cancelStitch,
  clearFinishedStitches,
  fetchCompressorState,
  fetchStitcherState,
  openStitchOutput,
  removeScreenImage,
  removeScreenVideo,
  removeStitch,
  repeatStitch,
  resolveDroppedVideo,
  revealStitchOutput,
  selectStitchFolder,
  selectStitchSources,
  startStitchJobs,
  updateCompressorSettings,
  uploadScreenImage,
  uploadScreenVideo
} from './api';
import { Alert, Collapse, HelpTip, Input, RadioGroup } from '../components/ui/index';

export default function StitcherPage() {
  return (
    <StitcherProvider>
      <Stitcher />
    </StitcherProvider>
  );
}

/**
 * The page itself, without its provider.
 *
 * Exported so a test can mount it against a snapshot instead of a running local app — the
 * same seam every other store in this app offers through its `*ContextOverride`.
 */
export function Stitcher() {
  // The batch bar pins itself right under the intake, by the intake's real height.
  const intakeRef = useIntakeHeight();
  const { t, language } = useI18n();
  const { connection, capabilities, reconnect } = useAgent();
  const { state, applyState, stateError } = useStitcher();
  const connected = connection === 'connected';
  const canPick = capabilities.includes('native-file-picker');
  const canDropPaths = capabilities.includes('local-file-paths');
  const videoCapable = capabilities.includes(STITCHER_END_VIDEO_CAPABILITY);
  useEndVideoPoolSession(videoCapable);

  const [operation, setOperation] = useState<StitchOperation>('restitch');
  const [selected, setSelected] = useState<ReadonlySet<string>>(new Set());
  const [lastSelectedIndex, setLastSelectedIndex] = useState<number | null>(null);
  const [compressor, setCompressor] = useState<AgentSettings | null>(null);
  const [message, setMessage] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const { updateSettings: updateStitchSettings } = useStitcher();
  // What was just chosen, until the agent has answered: a start and the next press must see it,
  // and a refused save must take it back from the screen.
  const [unsaved, setUnsaved] = useState<Partial<StitchSettings>>({});
  const saving = useRef(0);
  const settings: StitchSettings | null = state && { ...state.settings, ...unsaved };
  const jobs = useMemo(() => state?.jobs ?? [], [state]);
  const previousAnalyticsJobs = useRef<StitchJob[] | null>(null);
  /** Ends with the page: what waits for Soty to come back stops waiting. */
  const lifetime = useRef<AbortController | null>(null);
  useEffect(() => {
    const controller = new AbortController();
    lifetime.current = controller;
    return () => controller.abort();
  }, []);

  useEffect(() => {
    for (const event of toolJobActivityEvents(
      'stitcher',
      previousAnalyticsJobs.current,
      jobs,
      {
        started: ['queued', 'running'],
        completed: ['done'],
        failed: ['failed'],
        cancelled: ['cancelled']
      },
      // 033 FR-007: the agent's code and the stage it names, never the row's text.
      (job, runId) => stitchFailureError(job, runId)
    )) {
      analytics.track(event.name, event.properties);
      // The stitcher's own terminal beside the generic one, on the same `run_id` as its
      // `stitch_started` (031 FR-050).
      if (event.name === 'operation_completed' || event.name === 'operation_failed') {
        analytics.track(
          event.name === 'operation_completed' ? 'stitch_completed' : 'stitch_failed',
          {
            tool_identifier: 'stitcher',
            file_count: 1,
            ...(event.properties.run_id ? { run_id: event.properties.run_id } : {})
          }
        );
      }
    }
    previousAnalyticsJobs.current = jobs;
  }, [jobs]);

  useToolOpened('stitcher', t('pageTitleStitcher'));

  // The pictures and durations are shared with the compressor: read again on each return from it.
  const onScreen = useToolActive();
  useEffect(() => {
    if (!connected || !onScreen) return;
    let active = true;
    void observeStitchInput('settings_read', crypto.randomUUID(), fetchCompressorState)
      .then(queue => {
        if (active) setCompressor(queue.settings);
      })
      .catch(() => {});
    return () => {
      active = false;
    };
  }, [connected, onScreen]);

  const handleError = (error: unknown) => {
    setMessage(messageFor(error, t));
    if (error instanceof Error && error.message === 'CONNECTION_FAILED') reconnect();
  };

  const updateEmbedding = (patch: ImageEmbeddingSettingsPatch) => {
    void updateCompressorSettings({ imageEmbedding: patch })
      .then(queue => setCompressor(queue.settings))
      .catch(handleError);
  };

  const uploadImages = async (slot: ImageSlot, files: File[]) => {
    for (const file of files) setCompressor((await uploadScreenImage(slot, file)).settings);
  };

  const removeImage = async (slot: ImageSlot, id: string) => {
    setCompressor((await removeScreenImage(slot, id)).settings);
  };

  const uploadEndVideos = async (files: File[]) => {
    for (const file of files) setCompressor((await uploadScreenVideo(file)).settings);
  };

  const removeEndVideo = async (id: string) => {
    setCompressor((await removeScreenVideo(id)).settings);
  };

  /** Adds files to the list, selects what arrived, and says what was refused and why. */
  const addFiles = useCallback(
    async (paths: string[], flowId = crypto.randomUUID()) => {
      if (!paths.length) return;
      setBusy(true);
      setMessage(null);
      try {
        const before = new Set((state?.jobs ?? []).map(job => job.id));
        // Safe to send twice: a path that already has a row waiting to be started gets no other.
        const { state: next, refused } = await observeStitchInput('input_probe', flowId, () =>
          overLink(() => addStitchFiles(paths), { signal: lifetime.current?.signal })
        );
        applyState(next);
        const added = next.jobs.filter(job => !before.has(job.id)).map(job => job.id);
        if (added.length) setSelected(current => new Set([...current, ...added]));
        for (const refusal of refused)
          recordStitchInputFailure('input_probe', flowId, refusal.diagnosticCode ?? refusal.reason);
        if (refused.length) setMessage(refusalMessage(refused[0]!.reason, t));
      } catch (error) {
        handleError(error);
      } finally {
        setBusy(false);
      }
    },
    [state, applyState, t]
  );

  const take = (paths: string[]) => void addFiles(paths.map(value => value.replace(/\/$/u, '')));

  /**
   * A real drop from the file manager carries the file's contents, not its path, so the
   * agent is asked to find the original on disk. Only if it cannot is the user sent to the
   * button — a copy in a temp folder would make "beside the original" a lie.
   */
  const takeDropped = async (files: File[]) => {
    const flowId = crypto.randomUUID();
    const signal = lifetime.current?.signal;
    setBusy(true);
    try {
      // One file the agent cannot place must not lose the rest of the drop: each is
      // resolved on its own, and only what could not be found is reported.
      const found: string[] = [];
      let lost: unknown = null;
      for (const file of files) {
        try {
          found.push(
            ...(await observeStitchInput('drop_resolve', flowId, () =>
              overLink(() => resolveDroppedVideo(file), { signal })
            ))
          );
        } catch (error) {
          lost = error;
          // Soty was waited for already; every next file would only wait as long again.
          if (isLinkBreak(error) || signal?.aborted) break;
        }
      }
      if (found.length) await addFiles(found, flowId);
      if (lost) {
        const code = lost instanceof Error ? lost.message : '';
        setMessage(
          code === 'STITCH_DROPPED_NOT_FOUND' ? t('stitcherDropUnknown') : messageFor(lost, t)
        );
      }
    } finally {
      setBusy(false);
    }
  };

  const choose = async () => {
    const flowId = crypto.randomUUID();
    try {
      const { paths } = await observeStitchInput('picker', flowId, selectStitchSources, result =>
        result.paths.length ? 'success' : 'cancelled'
      );
      await addFiles(paths, flowId);
    } catch (error) {
      handleError(error);
    }
  };

  /** A started row has had its press: left selected, it would offer itself again once done. */
  const deselect = (ids: string[]) => {
    setSelected(current => new Set([...current].filter(id => !ids.includes(id))));
    setLastSelectedIndex(null);
  };

  const run = async (ids: string[]) => {
    setBusy(true);
    setMessage(null);
    try {
      // Explicitly, `unsaved` included: a save may still be travelling.
      const { state: next, failures } =
        videoCapable && settings
          ? await startStitchJobs(ids, operation, {
              endKind: settings.endKind ?? 'image',
              finalDurationRangeSeconds: settings.finalDurationRangeSeconds ?? null
            })
          : await startStitchJobs(ids, operation);
      applyState(next);
      deselect(ids);
      if (failures.length) setMessage(planFailureMessage(failures[0]!.error, t));
      // One start per accepted job, carrying the id its terminal will carry (031 FR-050).
      const refused = new Set(failures.map(failure => failure.id));
      for (const id of ids.filter(one => !refused.has(one))) {
        const runId = analyticsRunId(id);
        analytics.track('stitch_started', {
          tool_identifier: 'stitcher',
          file_count: 1,
          ...(runId ? { run_id: runId } : {})
        });
      }
    } catch (error) {
      handleError(error);
    } finally {
      setBusy(false);
    }
  };

  const chooseFolder = async () => {
    const { path } = await selectStitchFolder();
    if (path) await saveSettings({ destination: { kind: 'folder', path } });
  };

  const saveSettings = async (patch: Partial<StitchSettings>) => {
    saving.current += 1;
    setUnsaved(current => ({ ...current, ...patch }));
    try {
      await updateStitchSettings(patch);
    } catch (error) {
      handleError(error);
    } finally {
      saving.current -= 1;
      if (!saving.current) setUnsaved({});
    }
  };

  const startable = useMemo(
    () => jobs.filter(job => job.status !== 'queued' && job.status !== 'running'),
    [jobs]
  );
  const startableIds = useMemo(() => startable.map(job => job.id), [startable]);
  // A row that has gone, or has started, is no longer part of the selection.
  const picked = useMemo(
    () => new Set(startableIds.filter(id => selected.has(id))),
    [startableIds, selected]
  );
  const active = jobs.length - startable.length;
  const done = jobs.filter(job => job.status === 'done');
  const failed = jobs.filter(job => job.status === 'failed');
  const ready = startable.filter(job => job.status === 'ready').map(job => job.id);
  const empty = jobs.length === 0;
  const progress = useRunProgress(jobs);
  const next = batchNext({
    // Rows can join a queue that is already going, so only an explicit choice counts as «next».
    running: active > 0 && !ready.some(id => picked.has(id)),
    selected: picked,
    ready,
    repeatable: startable.filter(job => job.status !== 'ready').map(job => job.id),
    failed: jobs
      .filter(job => job.status === 'failed' || job.status === 'cancelled')
      .map(job => job.id),
    done: done.length
  });
  // Results lie beside their originals, so «the folder» is the one of the latest result.
  const latest = done.at(-1);
  const folder = latest
    ? {
        label: t('openResultsFolder'),
        icon: <FolderOpen size={18} strokeWidth={1.75} aria-hidden="true" />,
        disabled: !connected,
        run: () => void revealStitchOutput(latest.id).catch(handleError)
      }
    : null;
  const start = (ids: string[]) => {
    // «Retry» promises the same thing again; with another operation chosen it says which.
    const again =
      next.kind === 'repeat' &&
      ids.every(id => jobs.find(job => job.id === id)?.operation === operation);
    return {
      label: `${t(again ? 'retry' : OPERATION_KEYS[operation])} (${ids.length})`,
      icon: again ? (
        <RefreshCw size={18} strokeWidth={1.75} aria-hidden="true" />
      ) : (
        <Play size={18} strokeWidth={1.75} aria-hidden="true" />
      ),
      disabled: !connected || busy,
      loading: busy,
      run: () => void run(ids)
    };
  };

  const settle = (call: Promise<{ state: StitcherState }>) =>
    call.then(({ state: next }) => applyState(next)).catch(handleError);
  /** The queue moves on while a press travels: a row that has just ended needs no stopping. */
  const cancelOrOutrun = (id: string) =>
    cancelStitch(id).catch(error => {
      if (OUTRUN_CODES.has(codeOf(error))) return fetchStitcherState();
      throw error;
    });
  const stop = (id: string) => settle(cancelOrOutrun(id));
  const remove = async (id: string) => {
    try {
      applyState((await removeStitch(id)).state);
    } catch (error) {
      // Gone already is what was asked for; started meanwhile is worth a word.
      if (codeOf(error) === 'STITCH_JOB_RUNNING') setMessage(t('activeJobsNotRemoved'));
      else if (codeOf(error) !== 'STITCH_JOB_UNKNOWN') handleError(error);
    }
  };
  const repeat = (id: string) => {
    deselect([id]);
    void settle(repeatStitch(id));
  };
  const stopAll = async () => {
    const signal = lifetime.current?.signal;
    let failure: unknown = null;
    // The waiting ones first: stopping the running one would only start the next.
    const order = (['queued', 'running'] as const).flatMap(status =>
      jobs.filter(job => job.status === status)
    );
    for (const { id } of order) {
      try {
        applyState((await overLink(() => cancelOrOutrun(id), { signal })).state);
      } catch (error) {
        // One row that could not be stopped leaves the others to be stopped all the same.
        failure ??= error;
        if (isLinkBreak(error) || signal?.aborted) break;
      }
    }
    if (failure && !signal?.aborted) handleError(failure);
  };
  const removePicked = async () => {
    for (const id of picked) await remove(id);
  };

  return (
    <main className="workspace stitcher-page">
      {/* The inventory's alert, as the other tools say it (070 T069): a raw panel ran the
          title into the tool's tagline ("Soty від'єднаноТе саме відео…") over the hexagons. */}
      {!connected && (
        <Alert
          className="blocking-message"
          color="neutral"
          variant="subtle"
          live="alert"
          title={t('agentDisconnected')}
          action={<ReconnectAction surface="stitcher" />}
        >
          {t('stitcherSubtitle')}
        </Alert>
      )}
      {connected && stateError && (
        <Alert
          className="blocking-message"
          color="neutral"
          variant="subtle"
          live="alert"
          title={t('linkStateNotRead')}
          action={<ReconnectAction surface="stitcher" />}
        />
      )}

      <section ref={intakeRef} className="add-files-section" aria-label={t('stitcherChoose')}>
        <DropZone
          tool="stitcher"
          onSkipped={setMessage}
          disabled={!connected || busy}
          importing={busy}
          spacious={empty}
          chooseFiles={() => void choose()}
          addDroppedFiles={files => void takeDropped(files)}
          addDroppedFilePaths={canDropPaths ? take : undefined}
          title={t('stitcherDropTitle')}
          formats={t('stitcherDropFormats')}
          importingLabel={t('stitcherInspecting')}
          t={t}
        />
        {!canPick && connected && <p className="stitch-note">{t('stitcherPickerUnavailable')}</p>}
        {message && (
          <p className="stitch-note is-error" role="alert">
            {message}
          </p>
        )}
      </section>

      {settings && (
        <StitchSettingsPanel
          empty={empty}
          settings={settings}
          compressor={compressor}
          operation={operation}
          onOperation={setOperation}
          updateSettings={saveSettings}
          updateEmbedding={updateEmbedding}
          uploadImages={uploadImages}
          removeImage={removeImage}
          uploadEndVideos={videoCapable ? uploadEndVideos : undefined}
          removeEndVideo={videoCapable ? removeEndVideo : undefined}
          chooseFolder={() => void chooseFolder()}
          disabled={!connected}
          t={t}
        />
      )}

      {!empty && (
        <BatchBar
          label={t('stitcherQueueTitle')}
          connected={connected}
          ids={startableIds}
          selected={picked}
          onSelected={ids => {
            setSelected(ids);
            setLastSelectedIndex(null);
          }}
          total={{
            count: jobs.length,
            phrase: t(fileCountKey(language, jobs.length), { count: jobs.length })
          }}
          counts={{ active, completed: done.length, failed: failed.length }}
          primary={
            next.kind === 'start' || next.kind === 'repeat'
              ? start(next.ids)
              : next.kind === 'folder'
                ? folder
                : null
          }
          secondary={next.kind === 'repeat' ? folder : null}
          stop={
            active > 0
              ? {
                  label: t('batchStop'),
                  icon: <Ban size={18} strokeWidth={1.75} aria-hidden="true" />,
                  disabled: !connected,
                  run: () => void stopAll()
                }
              : null
          }
          remove={{ disabled: picked.size === 0, run: () => void removePicked() }}
          clear={{
            disabled: startable.length === ready.length,
            run: () => void settle(clearFinishedStitches())
          }}
          progress={progress}
        />
      )}

      <FileList label={t('stitcherQueueTitle')}>
        {[...jobs].reverse().map((job, index) => (
          <StitchRow
            key={job.id}
            job={job}
            operation={operation}
            language={language}
            disabled={!connected}
            selected={picked.has(job.id)}
            onSelected={(checked, shiftKey) => {
              const update = toggleSelection(
                selected,
                job.id,
                checked,
                startableIds,
                lastSelectedIndex,
                shiftKey
              );
              setSelected(update.selected);
              setLastSelectedIndex(update.lastIndex ?? index);
            }}
            onCancel={() => void stop(job.id)}
            onStart={() => void run([job.id])}
            onReveal={() => void revealStitchOutput(job.id).catch(handleError)}
            onOpen={() => void openStitchOutput(job.id).catch(handleError)}
            onRepeat={() => repeat(job.id)}
            onRemove={() => void remove(job.id)}
            t={t}
          />
        ))}
      </FileList>
    </main>
  );
}

/**
 * How much of what is running now is over, or null while nothing runs.
 *
 * The agent keeps no batch for this tool, so the page remembers which rows have been at work
 * since the queue last stood still; earlier results in the list are not part of it.
 */
function useRunProgress(jobs: readonly StitchJob[]) {
  const [run, setRun] = useState<ReadonlySet<string>>(new Set());
  const active = jobs.filter(job => job.status === 'running' || job.status === 'queued');
  const joined = active.some(job => !run.has(job.id));
  if (joined) setRun(new Set([...run, ...active.map(job => job.id)]));
  else if (!active.length && run.size) setRun(new Set());
  if (!active.length) return null;
  // A cancelled row is neither done nor to be done.
  const total =
    jobs.filter(job => run.has(job.id) && job.status !== 'cancelled').length || active.length;
  const done = total - active.length;
  // The agent gives no share of one file, so until the first is over there is nothing to measure.
  return { value: done ? (done / total) * 100 : null, paused: false, done, total };
}

/* ── Settings ──────────────────────────────────────────────────────────────
   The destination row sits above the galleries, in the same shelf the
   compressor gives its own settings row; the galleries, the fit mode and the
   durations are the compressor's component, unchanged. */

function StitchSettingsPanel({
  empty,
  settings,
  compressor,
  operation,
  onOperation,
  updateSettings,
  updateEmbedding,
  uploadImages,
  removeImage,
  uploadEndVideos,
  removeEndVideo,
  chooseFolder,
  disabled,
  t
}: {
  empty: boolean;
  settings: StitchSettings;
  compressor: AgentSettings | null;
  operation: StitchOperation;
  onOperation: (next: StitchOperation) => void;
  updateSettings: (patch: Partial<StitchSettings>) => Promise<void>;
  updateEmbedding: (patch: ImageEmbeddingSettingsPatch) => void;
  uploadImages: (slot: ImageSlot, files: File[]) => Promise<void>;
  removeImage: (slot: ImageSlot, id: string) => Promise<void>;
  /** Both given means the agent takes a video end and a from–to length. */
  uploadEndVideos?: (files: File[]) => Promise<void>;
  removeEndVideo?: (id: string) => Promise<void>;
  chooseFolder: () => void;
  disabled: boolean;
  t: Translate;
}) {
  const { toolContracts } = useAgent();
  const [open, toggleOpen] = useSettingsOpen('stitcher', empty);
  const videoCapable = Boolean(uploadEndVideos && removeEndVideo);
  const screens = operation !== 'unstitch';
  // The pictures are the compressor's; what the end is and how long it lasts are this tool's.
  const embedding: ImageEmbeddingSettings | null = compressor && {
    ...compressor.imageEmbedding,
    endKind: videoCapable ? settings.endKind : undefined
  };
  const update = (patch: ImageEmbeddingSettingsPatch) => {
    const { endKind, ...rest } = patch;
    if (endKind) void updateSettings({ endKind });
    if (Object.keys(rest).length) updateEmbedding(rest);
  };
  // Two ends dragged together are still a range: only the button turns it into an exact length.
  const [keepRange, setKeepRange] = useState(false);
  const duration =
    compressor &&
    stitchDuration(
      settings,
      compressorDuration(compressor.imageEmbedding, videoCapable, updateEmbedding),
      videoCapable,
      keepRange,
      next => {
        setKeepRange(next.finalDurationMode !== 'custom');
        void updateSettings({ finalDurationRangeSeconds: finalDurationBounds(onScale(next)) });
      }
    );

  return (
    <section
      className={`settings-panel ${open ? '' : 'is-collapsed'}`.trim()}
      aria-labelledby="stitcher-settings-title"
      data-knowledge-place="stitcher"
    >
      <SettingsPanelHeader
        title={t('stitcherSettingsTitle')}
        titleId="stitcher-settings-title"
        bodyId="stitcher-settings-body"
        open={open}
        onToggle={toggleOpen}
        summary={
          <>
            <span>
              <span className="settings-summary-key">{t('saveResults')}</span>
              {destinationLabel(settings.destination, t)}
            </span>
            {screens && embedding && duration && embedding.endEnabled !== false && (
              <span>
                <span className="settings-summary-key">{t('endKindLabel')}</span>
                {finalDurationSummary(t, embedding.endKind === 'video', duration.value)}
              </span>
            )}
          </>
        }
      />

      <SettingsBody id="stitcher-settings-body" open={open}>
        <div className="embedding-settings-row">
          <div className="field-group">
            <div className="field-label">
              <span>{t('stitcherOperation')}</span>
              <HelpTip label={t('stitcherOperationHint')}>{t('stitcherOperationHint')}</HelpTip>
            </div>
            <RadioGroup
              className="fit-mode-pictos"
              variant="pictos"
              label={t('stitcherOperation')}
              value={operation}
              disabled={disabled}
              onChange={onOperation}
              options={[
                {
                  value: 'restitch',
                  label: t('stitcherOpRestitch'),
                  icon: <Replace size={ICON_SIZE} strokeWidth={ICON_STROKE} aria-hidden="true" />
                },
                {
                  value: 'stitch',
                  label: t('stitcherOpStitch'),
                  icon: <Plus size={ICON_SIZE} strokeWidth={ICON_STROKE} aria-hidden="true" />
                },
                {
                  value: 'unstitch',
                  label: t('stitcherOpUnstitch'),
                  icon: <Eraser size={ICON_SIZE} strokeWidth={ICON_STROKE} aria-hidden="true" />
                }
              ]}
            />
            <span className="optimal-summary">{t(OPERATION_KEYS[operation])}</span>
          </div>

          <div className="field-group">
            <div className="field-label">
              <span>{t('saveResults')}</span>
              <HelpTip label={t('stitcherDestinationHint')}>{t('stitcherDestinationHint')}</HelpTip>
            </div>
            <div className="output-control-row">
              <RadioGroup
                className="fit-mode-pictos"
                variant="pictos"
                label={t('saveResults')}
                value={settings.destination.kind}
                disabled={disabled}
                /* Choosing a folder opens the picker; the destination follows
                   from what comes back, so a cancelled picker changes nothing. */
                onChange={kind => {
                  if (kind === 'folder') chooseFolder();
                  else void updateSettings({ destination: { kind } });
                }}
                options={[
                  {
                    value: 'beside',
                    label: t('nextToOriginals'),
                    icon: <Files size={ICON_SIZE} strokeWidth={ICON_STROKE} aria-hidden="true" />
                  },
                  {
                    value: 'folder',
                    label: t('chooseFolder'),
                    icon: (
                      <FolderOpen size={ICON_SIZE} strokeWidth={ICON_STROKE} aria-hidden="true" />
                    )
                  },
                  {
                    value: 'overwrite',
                    label: t('stitcherDestinationOverwrite'),
                    icon: <Replace size={ICON_SIZE} strokeWidth={ICON_STROKE} aria-hidden="true" />
                  }
                ]}
              />
              <Input
                className="suffix-input"
                width="narrow"
                size="sm"
                type="text"
                maxLength={60}
                placeholder="_stitched"
                title={t('outputSuffixLabel')}
                aria-label={t('outputSuffixLabel')}
                value={settings.outputSuffix}
                disabled={disabled}
                onChange={event => void updateSettings({ outputSuffix: event.target.value })}
              />
            </div>
            <span className="optimal-summary output-mode-summary">
              {destinationLabel(settings.destination, t)}
            </span>
            {settings.destination.kind === 'folder' && (
              <span className="selected-folder" title={settings.destination.path}>
                {compactPath(settings.destination.path)}
              </span>
            )}
          </div>

          {screens && embedding && (
            <EmbeddingFitField settings={embedding} disabled={disabled} update={update} t={t} />
          )}
        </div>

        {embedding && duration && (
          <Collapse open={screens}>
            <ImageEmbeddingSection
              explicitChoiceAllowed={imageSelectionSupported(toolContracts)}
              settings={embedding}
              disabled={disabled}
              update={update}
              uploadImages={uploadImages}
              removeImage={removeImage}
              videoTail={videoCapable}
              uploadEndVideos={uploadEndVideos}
              removeEndVideo={removeEndVideo}
              duration={duration}
              onValidityChange={ignoreValidity}
              optional={false}
              fitElsewhere
              t={t}
            />
          </Collapse>
        )}
      </SettingsBody>
    </section>
  );
}

const ignoreValidity = () => {};

/**
 * The stitcher's own range where the agent takes one and one was chosen; otherwise the
 * compressor's preset, which is what the agent then uses.
 */
function stitchDuration(
  settings: StitchSettings,
  preset: FinalDurationBinding,
  ownRange: boolean,
  keepRange: boolean,
  onChange: FinalDurationBinding['onChange']
): FinalDurationBinding {
  // The stitcher holds a final for an hour at most, whatever an older preset says.
  const shown = onScale(preset.value);
  if (!ownRange) return { ...preset, value: shown };
  const own = settings.finalDurationRangeSeconds;
  return {
    value: own
      ? {
          finalDurationMode: own[0] === own[1] && !keepRange ? 'custom' : 'random-centered',
          customFinalDurationSeconds: Math.round((own[0] + own[1]) / 120) * 60,
          finalDurationRangeSeconds: own
        }
      : shown,
    onChange
  };
}

/** A refusal from the add route, in the user's language. */
function refusalMessage(reason: string, t: Translate): string {
  if (reason === 'video-codec') return t('stitcherUnsupportedVideoCodec');
  if (reason === 'audio-codec') return t('stitcherUnsupportedAudioCodec');
  if (reason === 'variable-frame-rate') return t('stitcherUnsupportedVariableFrameRate');
  if (reason === 'container') return t('stitcherUnsupportedContainer');
  return t('stitcherUnsupportedUnreadable');
}

/** A row the planner refused, in the user's language. */
function planFailureMessage(error: string, t: Translate): string {
  if (error === 'nothing-to-remove') return t('stitcherNothingToRemove');
  if (error === 'no-screens') return t('stitcherNoScreensChosen');
  return refusalMessage(error, t);
}

function destinationLabel(destination: StitchDestination, t: Translate): string {
  if (destination.kind === 'beside') return t('nextToOriginals');
  if (destination.kind === 'overwrite') return t('stitcherDestinationOverwrite');
  return t('chooseFolder');
}

/** The answers to a stop that came after the run had ended by itself. */
const OUTRUN_CODES = new Set(['STITCH_JOB_FINISHED', 'STITCH_JOB_UNKNOWN']);

function codeOf(error: unknown): string {
  return error instanceof Error ? error.message : '';
}

/** One sentence per machine code, chosen here so the agent never sends prose. */
function messageFor(error: unknown, t: Translate): string {
  const code = codeOf(error);
  const reason = (error as { reason?: string } | null)?.reason;
  if (code === 'STITCH_NOTHING_TO_REMOVE') return t('stitcherNothingToRemove');
  if (code === 'STITCH_NO_SCREENS_CHOSEN') return t('stitcherNoScreensChosen');
  if (code === 'MEDIA_TOOL_UNAVAILABLE') return t('stitcherFailedTool');
  if (code === 'STITCH_SOURCE_UNSUPPORTED') {
    if (reason === 'video-codec') return t('stitcherUnsupportedVideoCodec');
    if (reason === 'audio-codec') return t('stitcherUnsupportedAudioCodec');
    if (reason === 'variable-frame-rate') return t('stitcherUnsupportedVariableFrameRate');
    if (reason === 'container') return t('stitcherUnsupportedContainer');
    return t('stitcherUnsupportedUnreadable');
  }
  if (code === 'STITCH_PATH_INVALID') return t('stitcherFailedPath');
  if (code === 'STITCH_VIDEO_UNKNOWN') return t('stitcherFailedEndVideo');
  if (code === 'STITCH_DURATION_INVALID') return t('stitcherFailedDuration');
  return t('stitcherFailedTool');
}
