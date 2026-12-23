import { useCallback, useEffect, useRef, useState } from 'react';
import {
  CATALOG_IMAGE_LIMITS,
  type CatalogImageCapabilities,
  type CatalogImageImportEntry,
  type CatalogImageGrant,
  type CatalogImageImportJob,
  type CatalogImageImportList,
  type CatalogImageInventory,
  type CatalogImageDictionaryPage,
  type CatalogImageDictionaryEntry,
  type CatalogImageStorage,
  type CatalogImageLibraryPage
} from '@video-compressor/shared';
import { TeamApiError } from '../../api/team';
import { isR2Space } from '../../api/space-storage';
import { uploadCatalogImage, type CatalogImageClient } from '../../api/team-catalog-images';
import { useTeam } from '../TeamContext';
import { useCatalogRead } from '../catalog/CatalogFreshness';
import { analytics } from '../../analytics/service';

function imageInputSignal(
  event:
    | 'operation_started'
    | 'operation_stage_completed'
    | 'operation_completed'
    | 'operation_failed'
    | 'operation_cancelled',
  flowId: string,
  stage: string,
  source: 'local' | 'drive' | 'space',
  jobId?: string,
  code?: string
) {
  try {
    analytics.track(event, {
      flow_id: flowId,
      feature_identifier: 'catalog_images',
      flow_step: 'catalog_image_import',
      action_identifier: stage,
      source_kind: source,
      ...(jobId ? { run_id: jobId } : {}),
      ...(code ? { error_code: code } : {})
    });
  } catch {
    /* Diagnostics never change input delivery. */
  }
}
type ImagePoolAction = 'remove' | 'revoke';
function imagePoolSignal(
  stage: 'requested' | 'accepted' | 'failed' | 'result_visible',
  flowId: string,
  publicationId: string,
  action: ImagePoolAction,
  code?: string
) {
  try {
    analytics.track(
      stage === 'requested'
        ? 'operation_started'
        : stage === 'accepted'
          ? 'operation_stage_completed'
          : stage === 'failed'
            ? 'operation_failed'
            : 'operation_completed',
      {
        flow_id: flowId,
        run_id: publicationId,
        feature_identifier: 'catalog_images',
        flow_step: 'catalog_image_pool',
        action_identifier: `${action}_${stage}`,
        ...(code ? { error_code: code } : {})
      }
    );
  } catch {
    /* Diagnostics never change pool mutation behavior. */
  }
}

export interface QueuedCatalogImage {
  key: string;
  file: File;
}
const terminal = (job: CatalogImageImportJob) =>
  ['completed', 'partial', 'failed', 'cancelled', 'expired'].includes(job.state);

function waitForImageCapacity(signal: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    const abort = () => {
      clearTimeout(timer);
      signal.removeEventListener('abort', abort);
      reject(new DOMException('Aborted', 'AbortError'));
    };
    const timer = setTimeout(() => {
      signal.removeEventListener('abort', abort);
      resolve();
    }, 5000);
    signal.addEventListener('abort', abort, { once: true });
    if (signal.aborted) abort();
  });
}

/** Retry only refused capacity admission. The same grant intent is retained throughout. */
export async function requestCatalogImageGrant(
  client: CatalogImageClient,
  jobId: string,
  entry: CatalogImageImportEntry,
  requestKey: string,
  signal: AbortSignal,
  onWaiting: (waiting: boolean) => void
): Promise<CatalogImageGrant> {
  let waiting = false;
  try {
    for (let attempt = 0; ; attempt += 1) {
      if (signal.aborted) throw new DOMException('Aborted', 'AbortError');
      try {
        return await client.grant(jobId, entry.id, {
          generation: entry.grantGeneration ?? 0,
          requestKey
        });
      } catch (cause) {
        if (
          !(cause instanceof TeamApiError) ||
          cause.code !== 'IMAGE_UPLOAD_CAPACITY_BUSY' ||
          attempt >= 48
        )
          throw cause;
        if (!waiting) {
          waiting = true;
          onWaiting(true);
        }
        await waitForImageCapacity(signal);
      }
    }
  } finally {
    if (waiting) onWaiting(false);
  }
}

export function useCatalogImageImport(teamId: string, client: CatalogImageClient) {
  const { revision } = useTeam();
  const beginRead = useCatalogRead(teamId);
  const [capabilities, setCapabilities] = useState<CatalogImageCapabilities | null>(null);
  const [inventory, setInventory] = useState<CatalogImageInventory | null>(null);
  const [dictionary, setDictionary] = useState<CatalogImageDictionaryPage | null>(null);
  const [storage, setStorage] = useState<CatalogImageStorage | null>(null);
  const [storageError, setStorageError] = useState<unknown>(null);
  const [library, setLibrary] = useState<CatalogImageLibraryPage | null>(null);
  const [libraryError, setLibraryError] = useState<unknown>(null);
  const [libraryLoading, setLibraryLoading] = useState(false);
  const libraryRead = useRef(false);
  const mutationActive = useRef(false);
  const batchFlow = useRef<{ id: string; kind: ImagePoolAction } | null>(null);
  const [bulkProgress, setBulkProgress] = useState<{ done: number; total: number } | null>(null);
  const [bulkResult, setBulkResult] = useState<{
    requested: number;
    accepted: number;
    failed: number;
    unattempted: number;
  } | null>(null);
  useEffect(() => {
    if (!bulkResult || !batchFlow.current) return;
    const flow = batchFlow.current;
    batchFlow.current = null;
    try {
      analytics.track('operation_completed', {
        flow_id: flow.id,
        feature_identifier: 'catalog_images',
        flow_step: 'catalog_image_pool',
        action_identifier: `batch_${flow.kind}_result_visible`,
        file_count: bulkResult.accepted,
        outcome: bulkResult.failed ? 'failure' : 'success'
      });
    } catch {
      /* Diagnostics must not change management. */
    }
  }, [bulkResult]);
  const [pendingRevocations, setPendingRevocations] = useState<ReadonlySet<string>>(new Set());
  const [pendingPoolResults, setPendingPoolResults] = useState<
    Array<{
      teamId: string;
      flowId: string;
      publicationId: string;
      entryId: string;
      revision: number;
      action: ImagePoolAction;
    }>
  >([]);

  const [revocationRequested, setRevocationRequested] = useState(false);
  const [imports, setImports] = useState<CatalogImageImportList | null>(null);
  const [job, setJob] = useState<CatalogImageImportJob | null>(null);
  const [files, setFiles] = useState<QueuedCatalogImage[]>([]);
  const [folder, setFolder] = useState<{ id: string; name: string } | null>(null);
  const [busy, setBusy] = useState(false);
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [error, setError] = useState<unknown>(null);
  const [readError, setReadError] = useState<unknown>(null);
  const [uploadedBytes, setUploadedBytes] = useState(0);
  /** The files last sent and the import they went to: the queue is emptied once they are there. */
  const [sent, setSent] = useState<{
    jobId: string | null;
    files: readonly QueuedCatalogImage[];
  } | null>(null);
  const [sentBytes, setSentBytes] = useState<ReadonlyMap<string, number>>(new Map());
  const [waitingUploads, setWaitingUploads] = useState(0);
  const [inputDelivery, setInputDelivery] = useState<{
    phase: 'idle' | 'preparing' | 'uploading' | 'delivered' | 'attention';
    jobId: string | null;
  }>({ phase: 'idle', jobId: null });
  const active = useRef(0);
  const read = useRef({ pending: false, dirty: false });
  const selected = useRef<string | null>(null);
  const intent = useRef(crypto.randomUUID());
  const transfer = useRef<AbortController | null>(null);
  const actionKeys = useRef(new Map<string, string>());
  const observedFlows = useRef(new Map<string, string>());
  const inputFailureJob = useRef<string | null>(null);
  const choiceError = useRef<TeamApiError | null>(null);
  const libraryNow = useRef(library);
  libraryNow.current = library;
  const actionKey = (key: string) => {
    const existing = actionKeys.current.get(key);
    if (existing) return existing;
    const fresh = crypto.randomUUID();
    actionKeys.current.set(key, fresh);
    return fresh;
  };
  const acceptJob = useCallback(
    (next: CatalogImageImportJob) => {
      if (next.teamId !== teamId) throw new TeamApiError('INVALID_RESPONSE', false);
      selected.current = next.id;
      setJob(previous =>
        previous?.id === next.id &&
        (previous.revision > next.revision ||
          // The same reading, only its first page: the pages already read stay.
          (previous.revision === next.revision && previous.entries.length > next.entries.length))
          ? previous
          : next
      );
      // An authoritative successful terminal supersedes a lost upload reply.
      // Partial progress alone cannot establish delivery of the remaining files.
      if (next.state === 'completed' && inputFailureJob.current === next.id) {
        inputFailureJob.current = null;
        setFiles([]);
        setInputDelivery({ phase: 'delivered', jobId: next.id });
        setError((previous: unknown) =>
          previous instanceof TeamApiError &&
          ['IMAGE_WRITE_UNCERTAIN', 'IMAGE_DICTIONARY_COMMIT_FAILED'].includes(previous.code)
            ? null
            : previous
        );
      }
    },
    [teamId]
  );

  const refresh = useCallback(async () => {
    if (read.current.pending) {
      read.current.dirty = true;
      return;
    }
    const generation = active.current;
    const stamp = beginRead();
    read.current.pending = true;
    setRefreshing(true);
    try {
      const caps = await client.capabilities(teamId);
      if (generation !== active.current) return;
      setCapabilities(caps);
      // Recovery reads remain available when admission is off, including jobs
      // that stopped before the team's first ready R2 publication.
      const [found, summary, page] = await Promise.all([
        client.listImports(teamId),
        client.inventory(teamId),
        client.dictionary(teamId)
      ]);
      if (generation !== active.current) return;
      if (found.items.some(item => item.teamId !== teamId))
        throw new TeamApiError('INVALID_RESPONSE', false);
      setImports(found);
      setDictionary(page);
      setInventory(previous =>
        previous && previous.revision > summary.revision ? previous : summary
      );
      // These reads must not hide a usable pool when storage management is unavailable.
      const [usage, archived] = await Promise.allSettled([
        client.readStorage(teamId),
        caps.canManage ? client.readLibrary(teamId) : Promise.resolve(null)
      ]);
      if (generation !== active.current) return;
      if (usage.status === 'fulfilled') {
        setStorage(usage.value);
        setStorageError(null);
      } else setStorageError(usage.reason);
      if (archived.status === 'fulfilled') {
        let page = archived.value;
        // A library already read past its first page is read again as far: cut back to that
        // page, it would take a person's selection with it.
        const had = libraryNow.current;
        if (page && had && had.items.length > page.items.length) {
          const items = new Map(page.items.map(item => [item.id, item]));
          const cursors = new Set<string>();
          while (page.hasMore && page.nextCursor && !cursors.has(page.nextCursor)) {
            cursors.add(page.nextCursor);
            page = await client.readLibrary(teamId, page.nextCursor);
            if (generation !== active.current) return;
            for (const item of page.items) items.set(item.id, item);
          }
          page = { ...page, items: [...items.values()] };
        }
        setLibrary(page);
        setLibraryError(null);
      } else setLibraryError(archived.reason);
      const id =
        selected.current ?? found.items.find(item => !terminal(item))?.id ?? found.items[0]?.id;
      if (id) {
        const detail = await client.getImport(id);
        if (generation !== active.current) return;
        acceptJob(detail);
      }
      setReadError(null);
      if (usage.status === 'rejected' || archived.status === 'rejected') stamp.fail();
      else stamp.succeed();
      return true;
    } catch (cause) {
      if (generation === active.current) {
        setReadError(cause);
        setStorageError(cause);
        setLibraryError(cause);
        stamp.fail();
      }
    } finally {
      if (generation === active.current) {
        setLoading(false);
        setRefreshing(false);
        read.current.pending = false;
        if (read.current.dirty) {
          read.current.dirty = false;
          void refresh();
        }
      }
    }
  }, [acceptJob, beginRead, client, teamId]);

  useEffect(() => {
    active.current += 1;
    read.current = { pending: false, dirty: false };
    selected.current = null;
    intent.current = crypto.randomUUID();
    actionKeys.current.clear();
    observedFlows.current.clear();
    inputFailureJob.current = null;
    setCapabilities(null);
    setInventory(null);
    setDictionary(null);
    setStorage(null);
    setStorageError(null);
    setLibrary(null);
    setLibraryError(null);
    setLibraryLoading(false);
    libraryRead.current = false;
    mutationActive.current = false;
    setBulkProgress(null);
    setBulkResult(null);
    batchFlow.current = null;
    setPendingRevocations(new Set());
    setPendingPoolResults([]);
    setImports(null);
    setJob(null);
    setRevocationRequested(false);
    setFiles([]);
    setSent(null);
    setFolder(null);
    setBusy(false);
    setWaitingUploads(0);
    setInputDelivery({ phase: 'idle', jobId: null });
    setLoading(true);
    setError(null);
    setReadError(null);
    void refresh();
    return () => {
      active.current += 1;
      transfer.current?.abort();
    };
  }, [teamId, client, refresh]);
  const previousRevision = useRef(revision);
  useEffect(() => {
    if (!dictionary || pendingPoolResults.length === 0) return;
    const visible = pendingPoolResults.filter(
      result =>
        result.teamId === teamId &&
        dictionary.revision >= result.revision &&
        !dictionary.items.some(entry => entry.id === result.entryId)
    );
    for (const result of visible)
      imagePoolSignal('result_visible', result.flowId, result.publicationId, result.action);
    if (visible.length)
      setPendingPoolResults(previous =>
        previous.filter(result => !visible.some(done => done.flowId === result.flowId))
      );
  }, [dictionary, pendingPoolResults, teamId]);
  useEffect(() => {
    if (previousRevision.current !== revision) {
      previousRevision.current = revision;
      void refresh();
    }
  }, [revision, refresh]);
  // A folder import runs on the server: nothing in the space's revision says when it moves, so
  // an unfinished job is read again every few seconds (it stayed at «Готово: 0 із 16» while the
  // server had finished all of them).
  // Not one awaiting reconciliation: the server checks that on its own schedule, and a person's
  // «Перевірити стан» reads it.
  const unfinishedJobId =
    job && !terminal(job) && job.state !== 'awaiting_reconciliation' ? job.id : null;
  useEffect(() => {
    if (!unfinishedJobId) return;
    const timer = setInterval(() => void refresh(), 3000);
    return () => clearInterval(timer);
  }, [unfinishedJobId, refresh]);
  useEffect(() => {
    if (!job || !terminal(job)) return;
    const flow = observedFlows.current.get(job.id);
    if (!flow) return;
    observedFlows.current.delete(job.id);
    imageInputSignal(
      job.state === 'cancelled'
        ? 'operation_cancelled'
        : job.state === 'failed'
          ? 'operation_failed'
          : 'operation_completed',
      flow,
      job.state,
      job.sourceKind,
      job.id
    );
  }, [job]);

  /** A refusal of the choice itself: it is said beside the choice and leaves with its window. */
  const refuseChoice = (code: ConstructorParameters<typeof TeamApiError>[0]) => {
    choiceError.current = new TeamApiError(code, false);
    setError(choiceError.current);
  };
  const forgetChoiceError = () =>
    setError((previous: unknown) => (previous === choiceError.current ? null : previous));
  const queueFiles = (incoming: readonly File[]) => {
    if (busy || incoming.length === 0) return;
    const all = [...files, ...incoming.map(file => ({ key: crypto.randomUUID(), file }))];
    if (
      all.length > CATALOG_IMAGE_LIMITS.maxFiles ||
      all.reduce((sum, item) => sum + item.file.size, 0) > CATALOG_IMAGE_LIMITS.maxJobBytes
    ) {
      refuseChoice('IMAGE_QUOTA_EXCEEDED');
      return;
    }
    if (incoming.some(file => file.size === 0 || file.size > CATALOG_IMAGE_LIMITS.maxBytes)) {
      refuseChoice('IMAGE_TOO_LARGE');
      return;
    }
    if (incoming.some(file => !/\.(?:png|jpe?g|webp)$/iu.test(file.name))) {
      refuseChoice('IMAGE_UNSUPPORTED_FORMAT');
      return;
    }
    setFolder(null);
    setFiles(all);
    inputFailureJob.current = null;
    setInputDelivery({ phase: 'idle', jobId: null });
    setError(null);
    intent.current = crypto.randomUUID();
  };
  const removeFile = (key: string) => {
    if (busy) return;
    setFiles(current => current.filter(item => item.key !== key));
    intent.current = crypto.randomUUID();
  };
  const chooseFolder = (next: { id: string; name: string }) => {
    if (busy) return;
    setFiles([]);
    setFolder(next);
    inputFailureJob.current = null;
    setInputDelivery({ phase: 'idle', jobId: null });
    setError(null);
    intent.current = crypto.randomUUID();
  };

  const clearFolder = () => {
    if (busy) return;
    setFolder(null);
    intent.current = crypto.randomUUID();
  };

  const allEntries = async (first: CatalogImageImportJob): Promise<CatalogImageImportEntry[]> => {
    const entries = [...first.entries];
    let page = first;
    const cursors = new Set<string>();
    while (page.hasMore) {
      if (
        !page.nextCursor ||
        cursors.has(page.nextCursor) ||
        entries.length >= CATALOG_IMAGE_LIMITS.maxFiles
      )
        throw new TeamApiError('INVALID_RESPONSE', false);
      cursors.add(page.nextCursor);
      page = await client.getImport(first.id, page.nextCursor);
      if (page.id !== first.id || page.teamId !== teamId)
        throw new TeamApiError('INVALID_RESPONSE', false);
      entries.push(...page.entries);
    }
    return entries;
  };

  const start = async (loadDriveSources?: () => Promise<readonly string[]>) => {
    if (
      busy ||
      !capabilities?.enabled ||
      !capabilities.importEnabled ||
      !capabilities.canManage ||
      (!folder && !loadDriveSources && files.length === 0)
    )
      return;
    const generation = active.current;
    const abort = new AbortController();
    transfer.current = abort;
    setBusy(true);
    setError(null);
    setUploadedBytes(0);
    setWaitingUploads(0);
    setInputDelivery({ phase: 'preparing', jobId: null });
    inputFailureJob.current = null;
    const flowId = intent.current;
    // 057: a folder of an R2 space is the space's own files, never Drive.
    const sourceKind =
      folder || loadDriveSources ? (isR2Space(teamId) ? 'space' : 'drive') : 'local';
    setSent(sourceKind === 'local' ? { jobId: null, files } : null);
    setSentBytes(new Map());
    imageInputSignal('operation_started', flowId, 'requested', sourceKind);
    let current: CatalogImageImportJob | null = null;
    try {
      const sourceMaterialIds = loadDriveSources
        ? [...new Set(await loadDriveSources())]
        : folder
          ? [folder.id]
          : [];
      if (generation !== active.current || abort.signal.aborted) return;
      if (loadDriveSources && sourceMaterialIds.length === 0)
        throw new TeamApiError('IMAGE_SOURCE_UNAVAILABLE', false);
      if (sourceMaterialIds.length > 100) throw new TeamApiError('IMAGE_QUOTA_EXCEEDED', false);
      // A discovered waiting import can resume after explicit file reselection.
      const resumableJob =
        sourceKind === 'local' &&
        job?.sourceKind === 'local' &&
        !terminal(job) &&
        job.state !== 'collecting'
          ? job
          : null;
      // Read further pages only after explicit reselection/start. A waiting
      // source can sort after the first hundred already-ready entries.
      const resumeEntries = resumableJob ? await allEntries(resumableJob) : [];
      if (generation !== active.current || abort.signal.aborted) return;
      const resume =
        resumableJob &&
        resumeEntries.some(
          entry =>
            entry.state === 'waiting_source' &&
            files.some(
              item => item.file.name === entry.displayName && item.file.size === entry.declaredSize
            )
        );
      const begin = () =>
        client.beginImport({
          teamId,
          sourceKind,
          idempotencyKey: intent.current,
          ...(sourceKind !== 'local' ? { sourceMaterialIds } : {})
        });
      current = resume && resumableJob ? await client.getImport(resumableJob.id) : await begin();
      if (!resume && ['cancelled', 'failed', 'expired'].includes(current.state)) {
        // The key of an import that is already over answers with that import: it would take no
        // file, and the choice would be cleared as if it had been sent.
        if (generation !== active.current || abort.signal.aborted) return;
        intent.current = crypto.randomUUID();
        current = await begin();
      }
      if (generation !== active.current || abort.signal.aborted) return;
      acceptJob(current);
      setInputDelivery({
        phase: sourceKind === 'local' ? 'uploading' : 'delivered',
        jobId: current.id
      });
      if (sourceKind === 'local') setSent({ jobId: current.id, files });
      observedFlows.current.set(current.id, flowId);
      imageInputSignal(
        'operation_stage_completed',
        flowId,
        'accepted',
        current.sourceKind,
        current.id
      );
      if (sourceKind !== 'local') {
        setFolder(null);
        intent.current = crypto.randomUUID();
        return;
      }
      const selectedFiles = files;
      if (current.state === 'collecting') {
        for (
          let index = 0;
          index < selectedFiles.length;
          index += CATALOG_IMAGE_LIMITS.manifestPage
        ) {
          const page = selectedFiles.slice(index, index + CATALOG_IMAGE_LIMITS.manifestPage);
          current = await client.appendManifest(current.id, {
            pageKey: `${intent.current}:${index}`,
            entries: page.map(item => ({
              clientFileKey: item.key,
              name: item.file.name,
              declaredSize: item.file.size,
              declaredMime: item.file.type
            }))
          });
          if (generation !== active.current || abort.signal.aborted) return;
          acceptJob(current);
        }
        current = await client.seal(current.id, {
          revision: current.revision,
          manifestCount: selectedFiles.length
        });
      }
      const entries = await allEntries(current);
      const work = entries.filter(entry => entry.state === 'waiting_source');
      const fileFor = new Map<string, QueuedCatalogImage>();
      for (const entry of work) {
        const byKey = selectedFiles.find(item => item.key === entry.clientFileKey);
        const candidates = selectedFiles.filter(
          item => item.file.name === entry.displayName && item.file.size === entry.declaredSize
        );
        const found = byKey ?? (candidates.length === 1 ? candidates[0] : undefined);
        if (!found) throw new TeamApiError('IMAGE_LOCAL_SOURCE_REQUIRED', false);
        fileFor.set(entry.id, found);
      }
      const progress = new Map<string, number>();
      const importId = current.id;
      let next = 0;
      let failure: unknown = null;
      const send = async () => {
        while (!failure && !abort.signal.aborted) {
          const entry = work[next++];
          if (!entry) return;
          try {
            const item = fileFor.get(entry.id);
            if (!item) throw new TeamApiError('IMAGE_LOCAL_SOURCE_REQUIRED', false);
            const grantGeneration = entry.grantGeneration ?? 0;
            const grant = await requestCatalogImageGrant(
              client,
              importId,
              entry,
              actionKey(`grant:${entry.id}:${grantGeneration}`),
              abort.signal,
              waiting => {
                if (generation === active.current)
                  setWaitingUploads(count => Math.max(0, count + (waiting ? 1 : -1)));
              }
            );
            if (generation !== active.current || abort.signal.aborted) return;
            await uploadCatalogImage(grant, item.file, {
              signal: abort.signal,
              onProgress: bytes => {
                progress.set(entry.id, bytes);
                if (generation !== active.current) return;
                setUploadedBytes([...progress.values()].reduce((a, b) => a + b, 0));
                setSentBytes(current => new Map(current).set(item.key, bytes));
              }
            });
            if (generation !== active.current || abort.signal.aborted) return;
            const snapshot = await client.delivered(importId, entry.id, {
              grantGeneration: grant.generation,
              requestKey: actionKey(`delivered:${entry.id}:${grant.generation}`)
            });
            if (generation === active.current) acceptJob(snapshot);
          } catch (cause) {
            failure ??= cause;
          }
        }
      };
      await Promise.all(Array.from({ length: CATALOG_IMAGE_LIMITS.uploadConcurrency }, send));
      if (failure) throw failure;
      if (generation === active.current && !abort.signal.aborted) {
        imageInputSignal(
          'operation_stage_completed',
          flowId,
          'input_delivered',
          'local',
          current.id
        );
        setFiles([]);
        setInputDelivery({ phase: 'delivered', jobId: current.id });
        intent.current = crypto.randomUUID();
      }
    } catch (cause) {
      if (current) observedFlows.current.delete(current.id);
      if (!abort.signal.aborted)
        imageInputSignal(
          'operation_failed',
          flowId,
          'input_delivery',
          sourceKind,
          current?.id,
          cause instanceof TeamApiError ? cause.code : 'UNKNOWN'
        );
      if (generation === active.current && !abort.signal.aborted) {
        inputFailureJob.current = current?.id ?? null;
        setInputDelivery({ phase: 'attention', jobId: current?.id ?? null });
        setError(cause);
      }
    } finally {
      if (generation === active.current) {
        setBusy(false);
        transfer.current = null;
        // A lost reply is reconciled by reading; it never causes a blind re-upload.
        await refresh();
      }
    }
  };

  const runJobAction = async (kind: 'cancel' | 'retry') => {
    if (!job || (busy && kind !== 'cancel')) return;
    const generation = active.current;
    try {
      // Every delivered file and every step of the server moves the revision on: a cancel needs
      // the current one, not the one the screen was drawn from, and may still be overtaken.
      const cancel = async (attempt = 1): Promise<CatalogImageImportJob> => {
        const current = await client.getImport(job.id);
        if (generation !== active.current || terminal(current)) return current;
        try {
          return await client.cancel(job.id, {
            revision: current.revision,
            idempotencyKey: actionKey(`cancel:${job.id}:${current.revision}`)
          });
        } catch (cause) {
          if (attempt < 4 && cause instanceof TeamApiError && cause.code === 'WRONG_STATE')
            return cancel(attempt + 1);
          throw cause;
        }
      };
      const snapshot =
        kind === 'cancel'
          ? await cancel()
          : await client.retry(job.id, {
              idempotencyKey: actionKey(`retry:${job.id}:${job.revision}`)
            });
      if (generation !== active.current) return;
      if (kind === 'cancel') {
        transfer.current?.abort();
        // The same files sent again are a new import, not the cancelled one.
        intent.current = crypto.randomUUID();
      }
      if (kind === 'retry') setInputDelivery({ phase: 'idle', jobId: null });
      acceptJob(snapshot);
      await refresh();
    } catch (cause) {
      if (generation === active.current) setError(cause);
    }
  };
  const selectJob = async (id: string) => {
    const generation = active.current;
    try {
      const next = await client.getImport(id);
      if (generation === active.current) acceptJob(next);
    } catch (cause) {
      if (generation === active.current) setError(cause);
    }
  };
  const moreJobs = async () => {
    if (!imports?.nextCursor) return;
    const generation = active.current;
    try {
      const page = await client.listImports(teamId, imports.nextCursor);
      if (generation === active.current)
        setImports(previous =>
          previous
            ? {
                ...page,
                items: [
                  ...previous.items,
                  ...page.items.filter(item => !previous.items.some(old => old.id === item.id))
                ]
              }
            : page
        );
    } catch (cause) {
      if (generation === active.current) setError(cause);
    }
  };
  const moreEntries = async () => {
    if (!job?.nextCursor || job.entries.length >= CATALOG_IMAGE_LIMITS.maxFiles) return;
    const generation = active.current;
    try {
      const page = await client.getImport(job.id, job.nextCursor);
      if (generation !== active.current || page.id !== selected.current) return;
      acceptJob({
        ...page,
        entries: [
          ...job.entries,
          ...page.entries.filter(entry => !job.entries.some(old => old.id === entry.id))
        ]
      });
    } catch (cause) {
      if (generation === active.current) setError(cause);
    }
  };
  const morePictures = async () => {
    if (!dictionary?.nextCursor) return;
    const generation = active.current;
    try {
      const page = await client.dictionary(teamId, dictionary.nextCursor);
      if (generation === active.current)
        setDictionary(previous =>
          previous
            ? {
                ...page,
                items: [
                  ...previous.items,
                  ...page.items.filter(item => !previous.items.some(old => old.id === item.id))
                ]
              }
            : page
        );
    } catch (cause) {
      if (generation === active.current) setError(cause);
    }
  };
  const moreLibrary = async () => {
    if (!library?.nextCursor || !capabilities?.canManage) return;
    const generation = active.current;
    try {
      const page = await client.readLibrary(teamId, library.nextCursor);
      if (generation === active.current) {
        setLibrary(previous =>
          previous
            ? {
                ...page,
                items: [
                  ...previous.items,
                  ...page.items.filter(item => !previous.items.some(old => old.id === item.id))
                ]
              }
            : page
        );
        setLibraryError(null);
      }
    } catch (cause) {
      if (generation === active.current) setLibraryError(cause);
    }
  };
  // A complete bounded snapshot makes search and selection apply to the whole space.
  // No writes occur here; a partial/failed scan remains explicitly incomplete.
  const loadAllLibrary = async () => {
    if (libraryRead.current || !capabilities?.canManage) return;
    const generation = active.current;
    const stamp = beginRead();
    libraryRead.current = true;
    setLibraryLoading(true);
    setLibraryError(null);
    try {
      let page = await client.readLibrary(teamId);
      const items = new Map(page.items.map(item => [item.id, item]));
      const cursors = new Set<string>();
      for (;;) {
        if (generation !== active.current) return;
        const read = { ...page, items: [...items.values()] };
        // Read again, the list does not shrink to its first page on the way.
        setLibrary(previous =>
          page.hasMore && previous && previous.items.length > read.items.length ? previous : read
        );
        if (!page.hasMore) {
          if (items.size !== page.total) throw new TeamApiError('INVALID_RESPONSE', false);
          stamp.succeed();
          break;
        }
        if (!page.nextCursor || cursors.has(page.nextCursor) || cursors.size >= 100)
          throw new TeamApiError('INVALID_RESPONSE', false);
        cursors.add(page.nextCursor);
        page = await client.readLibrary(teamId, page.nextCursor);
        for (const item of page.items) items.set(item.id, item);
      }
    } catch (cause) {
      if (generation === active.current) {
        setLibraryError(cause);
        stamp.fail();
      }
    } finally {
      if (generation === active.current) {
        libraryRead.current = false;
        setLibraryLoading(false);
      }
    }
  };
  const continueImport = async () => {
    if (!job || busy || !capabilities?.importEnabled || !capabilities.canManage) return;
    const generation = active.current;
    setBusy(true);
    setError(null);
    try {
      const next = await client.continueImport(job.id, {
        idempotencyKey: actionKey(`continue:${job.id}`)
      });
      if (generation !== active.current) return;
      acceptJob(next);
      await refresh();
    } catch (cause) {
      if (generation === active.current) setError(cause);
    } finally {
      if (generation === active.current) setBusy(false);
    }
  };
  const batchChangePictures = async (
    entries: readonly CatalogImageDictionaryEntry[],
    kind: ImagePoolAction
  ) => {
    if (busy || mutationActive.current || !capabilities?.canManage || !entries.length) return;
    const targets = [...new Map(entries.map(entry => [entry.publicationId, entry])).values()];
    const generation = active.current;
    mutationActive.current = true;
    setBusy(true);
    setError(null);
    setBulkResult(null);
    if (targets.length > 1) {
      batchFlow.current = { id: crypto.randomUUID(), kind };
      try {
        analytics.track('operation_started', {
          flow_id: batchFlow.current.id,
          feature_identifier: 'catalog_images',
          flow_step: 'catalog_image_pool',
          action_identifier: `batch_${kind}_requested`,
          file_count: targets.length
        });
      } catch {
        /* Diagnostics must not change management. */
      }
    }
    let accepted = 0;
    let failed = 0;
    setBulkProgress({ done: 0, total: targets.length });
    try {
      for (const entry of targets) {
        if (generation !== active.current) break;
        const flowId = crypto.randomUUID();
        imagePoolSignal('requested', flowId, entry.publicationId, kind);
        try {
          const input = {
            revision: entry.revision,
            idempotencyKey: actionKey(`${kind}:${entry.id}:${entry.revision}`)
          };
          const page =
            kind === 'remove'
              ? await client.remove(entry.id, input)
              : await client.revoke(entry.publicationId, input);
          imagePoolSignal('accepted', flowId, entry.publicationId, kind);
          if (generation !== active.current) break;
          accepted += 1;
          setDictionary(page);
          setPendingPoolResults(previous => [
            ...previous,
            {
              teamId,
              flowId,
              publicationId: entry.publicationId,
              entryId: entry.id,
              revision: page.revision,
              action: kind
            }
          ]);
          if (kind === 'revoke') {
            setRevocationRequested(true);
            setPendingRevocations(previous => new Set([...previous, entry.publicationId]));
          }
          setBulkProgress({ done: accepted, total: targets.length });
        } catch (cause) {
          failed = 1;
          imagePoolSignal(
            'failed',
            flowId,
            entry.publicationId,
            kind,
            cause instanceof TeamApiError ? cause.code : 'UNKNOWN'
          );
          if (generation === active.current) setError(cause);
          // Stop on an uncertain reply. Never replay it or silently proceed with the rest.
          break;
        }
      }
    } finally {
      if (generation === active.current) {
        const result = {
          requested: targets.length,
          accepted,
          failed,
          unattempted: targets.length - accepted - failed
        };
        if (batchFlow.current) {
          try {
            analytics.track('operation_stage_completed', {
              flow_id: batchFlow.current.id,
              feature_identifier: 'catalog_images',
              flow_step: 'catalog_image_pool',
              action_identifier: `batch_${kind}_accepted`,
              file_count: accepted
            });
          } catch {
            /* Diagnostics must not change management. */
          }
        }
        setBulkResult(result);
        await refresh();
        // Restore the full searchable library after readback, rather than jumping to page one.
        await loadAllLibrary();
        mutationActive.current = false;
        setBusy(false);
        setBulkProgress(null);
      }
    }
    return {
      requested: targets.length,
      accepted,
      failed,
      unattempted: targets.length - accepted - failed
    };
  };
  const changePicture = (entry: CatalogImageDictionaryEntry, kind: ImagePoolAction) =>
    batchChangePictures([entry], kind);
  return {
    capabilities,
    inventory,
    dictionary,
    storage,
    storageError,
    library,
    libraryError,
    libraryLoading,
    loadAllLibrary,
    batchChangePictures,
    bulkProgress,
    bulkResult,
    clearBulkResult: () => setBulkResult(null),
    pendingRevocations,
    revocationRequested,
    imports,
    job,
    files,
    folder,
    busy,
    loading,
    refreshing,
    error: error ?? readError,
    readError,
    uploadedBytes,
    sent,
    sentBytes,
    waitingUploads,
    inputDelivery,
    totalBytes: files.reduce((sum, item) => sum + item.file.size, 0),
    queueFiles,
    removeFile,
    chooseFolder,
    clearFolder,
    forgetChoiceError,
    start,
    refresh,
    selectJob,
    moreJobs,
    moreEntries,
    morePictures,
    moreLibrary,
    continueImport,
    removePicture: (entry: CatalogImageDictionaryEntry) => changePicture(entry, 'remove'),
    revokePicture: (entry: CatalogImageDictionaryEntry) => changePicture(entry, 'revoke'),
    cancel: () => runJobAction('cancel'),
    retry: () => runJobAction('retry')
  };
}
