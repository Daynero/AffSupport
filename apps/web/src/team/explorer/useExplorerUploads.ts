import { useCallback, useMemo, useRef, useState } from 'react';
import { type TeamPermissions } from '@video-compressor/shared';
import { teamApi } from '../../api/team';
import { selectNativeDirectory } from '../../api/client';
import { useAgentMode } from '../../lib/agent-mode';
import { useI18n, type TranslationKey } from '../../i18n';
import { useToasts } from '../../components/toast';
import { teamErrorCodeOf, teamErrorMessageFor } from '../errors';
import { uploadTeamFile } from '../catalog/material-actions-client';
import { isR2Space } from '../../api/space-storage';
import type { UploadConflictChoice, UploadConflictRequest } from './UploadConflictDialog';
import {
  buildLocalManifest,
  buildNativeDirectoryManifest,
  type LocalDirectoryHandle,
  type LocalManifest,
  type LocalManifestSource
} from './localManifest';
import type {
  useOptionalWorkspaceOperations,
  WorkspaceUploadRequest
} from './WorkspaceOperationsProvider';
import {
  catalogNameKey,
  confirmWorkspaceCatalog,
  findFolderConflicts
} from './catalogPostcondition';
import {
  keepBothCandidates,
  keepBothFileName,
  keepBothName,
  renamedFile,
  withRootRenamed,
  withoutRoot
} from './folderClash';
import type { useExplorer } from './ExplorerProvider';
import type { useFolderPage } from './useFolderPage';
import type { UploadFile } from './ExplorerDropZone';
import type { ExplorerShellClient } from './ExplorerShell';
import {
  isVideoUpload,
  rememberVideoChoice,
  savedVideoChoice,
  type UploadVideoChoice
} from './uploadVideoChoice';
import { prepareTrimmedUpload } from './trimmedUpload';
import { openSpaceStorage, spaceStorageNotice } from '../storage/SpaceStorageWarning';
import { useStorageWords } from '../storage/useSpaceStorage';
import {
  batchSummary,
  pendingKind,
  visiblePending,
  type PendingUpload,
  type UploadTally
} from './pendingUploadState';

/** How long a finished placeholder waits for its real row before it goes anyway. */
const SETTLE_MS = 3000;

/** The one question a drop with videos in it waits on (070): how many, and the answer. */
export interface UploadVideoQuestion {
  /** Which drop is asking; a new one is a new question, not the old one changed. */
  id: number;
  /** The space asking: the answer is kept for it. */
  teamId: string;
  videos: number;
  /** `null` is Esc: the whole drop is called off, nothing goes up. */
  settle: (choice: UploadVideoChoice | null) => void;
}

/**
 * Files into the open folder, out of `ExplorerShell` (070, FR-001): a drop or a pick of loose
 * files, a dropped or picked folder through the space's upload groups, and the one name
 * collision the upload is waiting on — and a new, empty folder.
 */
/**
 * Why a whole upload failed, when every file failed for the same known reason (070 T069): a
 * Drive that answered 403 to each file said "check the result and try again" with no result
 * to check. A mixed or unknown failure keeps that sentence.
 */
function failedReason(
  group: { items: ReadonlyArray<{ state: string; errorCode: string | null }> },
  t: (key: TranslationKey) => string
): string {
  const codes = new Set(
    group.items.filter(item => item.state === 'failed').map(item => item.errorCode ?? '')
  );
  const [code] = [...codes];
  if (codes.size !== 1 || !code) return t('teamExplorerUploadIncomplete');
  const reason = teamErrorMessageFor({ code }, t);
  return reason === t('teamErrorUnknown') ? t('teamExplorerUploadIncomplete') : reason;
}

export function useExplorerUploads({
  teamId,
  client,
  currentFolderId,
  nodeOf,
  explorer,
  page,
  permissions,
  workspaceOperations,
  retryGroupId,
  onRetryComplete,
  onChanged,
  changed,
  onFolderCreated,
  canTrim = false
}: {
  teamId: string;
  client: ExplorerShellClient;
  currentFolderId: string | null;
  nodeOf: ReturnType<typeof useExplorer>['nodeOf'];
  explorer: ReturnType<typeof useExplorer>;
  page: ReturnType<typeof useFolderPage>;
  permissions: TeamPermissions | null;
  workspaceOperations: ReturnType<typeof useOptionalWorkspaceOperations>;
  retryGroupId?: string | null;
  onRetryComplete?: () => void;
  onChanged?: () => void;
  changed: () => void;
  /** The new-folder window closes once the folder exists. */
  onFolderCreated: () => void;
  /**
   * Whether the videos of a drop can have their stitching cut (070): the person may process
   * here and the local app can run the re-stitch. Without it there is one answer, and no
   * question is asked.
   */
  canTrim?: boolean;
  /** The trims a drop asked for, once its videos are in the space. */
}) {
  const { t, language } = useI18n();
  // The scale's words, read by the upload when it runs (a fresh object each render).
  const words = useStorageWords();
  const storageWords = useRef(words);
  storageWords.current = words;
  const { push, update, dismiss } = useToasts();
  /** How many files are still going up; the zone stays lit while any is. */
  const [uploading, setUploading] = useState(0);
  /*
   * What is on its way into a folder, as placeholders (090, FR-024). They stand from the moment
   * the files are chosen or dropped, and a finished one waits a moment for its real row, so the
   * list does not jump when the server catches up.
   */
  const [pending, setPending] = useState<PendingUpload[]>([]);
  const pendingSeq = useRef(0);
  const addPending = useCallback(
    (entries: Array<Pick<PendingUpload, 'name' | 'kind' | 'folderId'> & { grouped?: boolean }>) => {
      const made = entries.map(entry => ({
        ...entry,
        id: `pending-${++pendingSeq.current}`,
        state: 'queued' as const
      }));
      setPending(current => [...current, ...made]);
      return made.map(item => item.id);
    },
    []
  );
  const patchPending = useCallback((id: string, patch: Partial<PendingUpload>) => {
    setPending(current => current.map(item => (item.id === id ? { ...item, ...patch } : item)));
  }, []);
  const removePending = useCallback((ids: readonly string[]) => {
    setPending(current => current.filter(item => !ids.includes(item.id)));
  }, []);
  const settlePending = useCallback(
    (ids: readonly string[]) => {
      setPending(current =>
        current.map(item => (ids.includes(item.id) ? { ...item, state: 'done' as const } : item))
      );
      window.setTimeout(() => removePending(ids), SETTLE_MS);
    },
    [removePending]
  );
  const rowNames = useMemo(
    () => new Set(page.rows.map(row => row.name.toLocaleLowerCase())),
    [page.rows]
  );
  const placeholders = useMemo(
    () =>
      visiblePending(pending, {
        folderId: currentFolderId,
        rowNames,
        groups: workspaceOperations?.groups,
        teamId
      }),
    [currentFolderId, pending, rowNames, teamId, workspaceOperations?.groups]
  );
  /**
   * The name collision the drop is waiting on, and the promise the upload loop
   * is parked on until it is answered. One at a time: a drop of ten files with
   * ten collisions asks once and offers to apply that answer to the rest.
   */
  const [conflict, setConflict] = useState<{
    request: UploadConflictRequest;
    settle: (choice: UploadConflictChoice, forRest: boolean) => void;
  } | null>(null);

  /** The question about the videos in a drop, while it waits for an answer (070). */
  const [videoQuestion, setVideoQuestion] = useState<UploadVideoQuestion | null>(null);
  /**
   * Asks once for the space. No videos, or nothing but "original" possible: no question. The
   * answer is kept per space (090, FR-024) and changed in the upload menu, so the question is
   * not asked again with every drop.
   */
  /* A second drop while the first is still being asked about waits its turn, like the name
     collisions do: one question on screen, each answer for its own drop. */
  const questionTurn = useRef<Promise<unknown>>(Promise.resolve());
  const questionCount = useRef(0);
  const askAboutVideos = useCallback(
    (videos: number): Promise<UploadVideoChoice | null> => {
      if (videos === 0 || !canTrim) return Promise.resolve('original');
      const kept = savedVideoChoice(teamId);
      if (kept) return Promise.resolve(kept);
      const asked = questionTurn.current.then(
        () =>
          new Promise<UploadVideoChoice | null>(resolve => {
            setVideoQuestion({
              id: ++questionCount.current,
              teamId,
              videos,
              settle: choice => {
                setVideoQuestion(null);
                if (choice) rememberVideoChoice(teamId, choice);
                resolve(choice);
              }
            });
          })
      );
      questionTurn.current = asked;
      return asked;
    },
    [canTrim, teamId]
  );

  /** Files dropped on the content area, or picked from the "Add files" input. */
  const upload = useCallback(
    async (files: FileList | File[] | UploadFile[]) => {
      const list: UploadFile[] = Array.from(files as ArrayLike<File | UploadFile>).map(item =>
        'file' in item
          ? (item as UploadFile)
          : {
              file: item as File,
              relativePath: (item as File).webkitRelativePath || (item as File).name
            }
      );
      if (list.length === 0 || !permissions?.upload) return;
      // The files are in the folder as placeholders before anything is asked or sent.
      const rootOf = (item: UploadFile) =>
        item.relativePath.split('/').filter(Boolean)[0] ?? item.file.name;
      const isNested = (item: UploadFile) =>
        item.relativePath.split('/').filter(Boolean).length > 1;
      const roots = new Map<string, UploadFile & { nested: boolean }>();
      for (const item of list) {
        const known = roots.get(rootOf(item));
        roots.set(rootOf(item), {
          ...(known ?? item),
          nested: Boolean(known?.nested) || isNested(item)
        });
      }
      const rootIds = new Map<string, string>();
      const made = addPending(
        [...roots.entries()].map(([name, item]) => ({
          name,
          kind: pendingKind(name, item.file.type, item.nested),
          folderId: currentFolderId
        }))
      );
      [...roots.keys()].forEach((name, index) => rootIds.set(name, made[index]!));
      const idOf = (item: UploadFile) => rootIds.get(rootOf(item))!;
      const tally: UploadTally = { total: list.length, uploaded: 0, skipped: 0, failed: 0 };
      const reasons = new Set<string>();
      let lastName = list[0]!.file.name;
      const videoChoice = await askAboutVideos(
        list.filter(item => isVideoUpload(item.file.name, item.file.type)).length
      );
      if (!videoChoice) {
        removePending(made);
        return;
      }
      // 057 (US9.4): an R2 space says, before a byte moves, what the drop will take once it is
      // 80 % full — and holds back a drop that cannot fit, which the server would refuse anyway.
      const notice = await spaceStorageNotice(
        teamId,
        list.reduce((sum, item) => sum + item.file.size, 0),
        storageWords.current
      );
      if (notice) {
        push({
          tone: notice.level === 'warning' ? 'warning' : 'error',
          text: `${notice.title}. ${notice.text}`,
          ...(notice.level === 'full' ? { sticky: true } : {}),
          action: { label: t('spaceStorageFreeUp'), run: () => openSpaceStorage(teamId) }
        });
        if (notice.level === 'full') {
          removePending(made);
          return;
        }
      }
      // No folder open means the space root, which the server resolves from the
      // connection. Inferring it from the first top-level folder refused every
      // upload into an empty space — with a message about Drive being
      // unavailable, which it was not.
      const destination = currentFolderId;
      const folderCache = new Map<string, string>();
      const folderFor = async (relativePath: string) => {
        const parts = relativePath.split('/').filter(Boolean).slice(0, -1);
        let parent = destination;
        let key = '';
        for (const part of parts) {
          key = `${key}/${part}`;
          const cached = folderCache.get(key);
          if (cached) {
            parent = cached;
            continue;
          }
          const created = await teamApi.ensureUploadFolder(teamId, {
            name: part,
            parentMaterialId: parent
          });
          folderCache.set(key, created.materialId);
          parent = created.materialId;
        }
        return parent;
      };
      /*
       * Each file says it is being sent from the moment it is dropped.
       *
       * A drop used to do nothing visible: the highlight left with the pointer
       * and the next thing on screen was a message, seconds later, that said
       * only "try again in a moment". A person could not tell whether the drop
       * had even been taken. One notice per file now carries its whole life —
       * sent, landed, or refused with the reason and the file's own name — and
       * the zone stays lit while any of them is in flight.
       */
      /*
       * What the folder already holds, by name. The rows are already on screen,
       * so the question can be asked before a byte moves — and the material id
       * is right there, which is what makes "replace" a new version of that
       * file rather than a second one beside it.
       */
      const byName = new Map(page.rows.map(row => [row.name.toLocaleLowerCase(), row]));
      let forAll: UploadConflictChoice | null = null;
      let alreadyThere = false;
      setUploading(count => count + list.length);
      for (const [index, item] of list.entries()) {
        const file = item.file;
        lastName = file.name;
        let fileDestination: string | null;
        try {
          fileDestination = await folderFor(item.relativePath);
        } catch (cause) {
          setUploading(count => Math.max(0, count - 1));
          tally.failed += 1;
          reasons.add(teamErrorMessageFor(cause, t));
          if (!isNested(item)) removePending([idOf(item)]);
          continue;
        }
        const clash = byName.get(file.name.toLocaleLowerCase());
        let choice: UploadConflictChoice = 'keep_both';
        if (clash) {
          choice =
            forAll ??
            (await new Promise<UploadConflictChoice>(resolve => {
              setConflict({
                request: {
                  fileName: file.name,
                  existingMaterialId: clash.id,
                  remaining: list.length - index - 1
                },
                settle: (answer, forRest) => {
                  if (forRest) forAll = answer;
                  setConflict(null);
                  resolve(answer);
                }
              });
            }));
        }
        if (choice === 'skip') {
          setUploading(count => Math.max(0, count - 1));
          // Passing a name over is the person's own answer: counted apart, never an error.
          tally.skipped += 1;
          if (!isNested(item)) removePending([idOf(item)]);
          continue;
        }
        const trimming = videoChoice === 'trim' && isVideoUpload(file.name, file.type);
        // The cut runs first and says so (owner, 2026-12-04): the placeholder reads "Processing".
        patchPending(idOf(item), { state: trimming ? 'preparing' : 'sending' });
        try {
          const prepared = trimming ? await prepareTrimmedUpload(file) : file;
          // Soty storage keeps a second file under the same name: "keep both" names it (2).
          const source =
            clash && choice === 'keep_both' && isR2Space(teamId) && prepared instanceof File
              ? renamedFile(prepared, keepBothFileName(file.name, new Set(byName.keys())))
              : prepared;
          if (trimming) patchPending(idOf(item), { state: 'sending' });
          const uploaded = await uploadTeamFile({
            teamId,
            destinationFolderId: fileDestination,
            file: source,
            conflictMode: 'keep_both',
            replaceMaterialId: null,
            // Replacing is a new version of the file already there: it keeps
            // its place, its tags and what came before it.
            versionOfMaterialId: choice === 'replace' && clash ? clash.id : null
          });
          if (isR2Space(teamId) && uploaded.reused) alreadyThere = true;
          tally.uploaded += 1;
          if (!isNested(item)) settlePending([idOf(item)]);
        } catch (cause) {
          tally.failed += 1;
          reasons.add(teamErrorMessageFor(cause, t));
          if (!isNested(item)) removePending([idOf(item)]);
        } finally {
          setUploading(count => Math.max(0, count - 1));
          // Each file lands on its own: what has arrived is on screen before
          // the next one starts, rather than the whole drop appearing at the
          // end of the last transfer.
          changed();
        }
      }
      // A dropped folder is one placeholder for all its files: it goes when they have all gone.
      const folderIds = [...roots.entries()]
        .filter(([, root]) => root.nested)
        .map(([name]) => rootIds.get(name)!);
      if (tally.uploaded > 0) settlePending(folderIds);
      else removePending(folderIds);
      // One line for the whole batch, not one per file (090, FR-024).
      const [onlyReason] = reasons;
      const summary =
        tally.total === 1 && alreadyThere && tally.uploaded === 1
          ? {
              tone: 'info' as const,
              text: t('teamExplorerUploadAlreadyPresent', { name: lastName })
            }
          : batchSummary(
              tally,
              {
                name: lastName,
                reason:
                  reasons.size === 1 && onlyReason ? onlyReason : t('teamExplorerUploadIncomplete')
              },
              language,
              t
            );
      push(summary);
    },
    [
      addPending,
      askAboutVideos,
      changed,
      currentFolderId,
      language,
      page.rows,
      patchPending,
      permissions?.upload,
      push,
      removePending,
      settlePending,
      t,
      teamId
    ]
  );

  const uploadDrop = useCallback(
    async (sources: LocalManifestSource[], preparedManifest?: LocalManifest) => {
      if (!permissions?.upload || (sources.length === 0 && !preparedManifest)) return;
      if (!workspaceOperations) {
        if (preparedManifest) throw new Error('DIRECTORY_INTAKE_UNAVAILABLE');
        // Standalone Explorer instances retain their original upload path.
        const files = await Promise.all(
          sources
            .filter(
              (source): source is Extract<LocalManifestSource, { kind: 'file' }> =>
                source.kind === 'file'
            )
            .map(source => source.file)
        );
        await upload(files);
        return;
      }
      // Capture the destination before any asynchronous directory enumeration.
      const retryGroup = retryGroupId
        ? workspaceOperations.groups.find(group => group.id === retryGroupId)
        : null;
      if (retryGroupId && !retryGroup) {
        push({ tone: 'error', text: t('teamErrorUnknown') });
        return;
      }
      const destination = retryGroup?.destination ?? {
        driveFolderId: currentFolderId,
        materialId: currentFolderId ? (nodeOf(currentFolderId)?.id ?? null) : null
      };
      // What was chosen stands in the folder at once, by name (090, FR-024); a retry names nothing.
      const placeholderIds = new Map<string, string>();
      if (!retryGroup) {
        const named = sources.map(source => {
          if (source.kind === 'file')
            return {
              name: source.file.name,
              kind: pendingKind(source.file.name, source.file.type, false)
            };
          if (source.kind === 'directory_handle')
            return { name: source.handle.name, kind: pendingKind(source.handle.name, null, true) };
          return {
            name: source.entry.name,
            kind: pendingKind(source.entry.name, null, source.entry.isDirectory)
          };
        });
        const fromManifest = (preparedManifest?.roots ?? []).map(root => ({
          name: root.name,
          kind: pendingKind(root.name, null, root.kind === 'directory')
        }));
        const entries = [...named, ...fromManifest];
        const ids = addPending(
          entries.map(entry => ({ ...entry, folderId: destination.driveFolderId, grouped: true }))
        );
        entries.forEach((entry, index) => placeholderIds.set(entry.name, ids[index]!));
      }
      let placeholdersSettled = false;
      let skippedFolders = 0;
      let forAll: UploadConflictChoice | null = null;
      let conflictQueue = Promise.resolve();
      /*
       * A top-level folder the destination already has a name for is asked
       * about once, as a folder (owner, 2026-12-04): keep both, merge, or skip.
       * Returns null when nothing is left to send.
       */
      const settleFolderClashes = async (
        dropped: LocalManifest,
        folderId: string | null
      ): Promise<LocalManifest | null> => {
        const roots = dropped.roots.filter(root => root.kind === 'directory');
        if (!roots.length) return dropped;
        const existing = await findFolderConflicts(
          client,
          teamId,
          folderId,
          roots.flatMap(root => [root.name, ...keepBothCandidates(root.name)])
        );
        const taken = new Set(existing.keys());
        const clashing = roots.filter(root => existing.has(catalogNameKey(root.name)));
        let result = dropped;
        let forFolders: UploadConflictChoice | null = null;
        for (const [index, root] of clashing.entries()) {
          const choice =
            forFolders ??
            (await new Promise<UploadConflictChoice>(resolve => {
              setConflict({
                request: {
                  subject: 'folder',
                  fileName: root.name,
                  existingMaterialId: existing.get(catalogNameKey(root.name))!,
                  remaining: clashing.length - index - 1
                },
                settle: (answer, forRest) => {
                  if (forRest) forFolders = answer;
                  setConflict(null);
                  resolve(answer);
                }
              });
            }));
          if (choice === 'skip') {
            result = withoutRoot(result, root.name);
            // The person's own answer, counted in the batch line and not told on its own.
            skippedFolders += 1;
            const placeholder = placeholderIds.get(root.name);
            if (placeholder) removePending([placeholder]);
          } else if (choice === 'keep_both') {
            const name = keepBothName(root.name, taken);
            taken.add(catalogNameKey(name));
            result = withRootRenamed(result, root.name, name);
          }
          // 'replace' on a folder is a merge: the drop goes in as it is.
        }
        return result.entries.length ? result : null;
      };
      const enumeration = new AbortController();
      setUploading(count => count + 1);
      const preparingToast = push({
        tone: 'info',
        sticky: true,
        text: t('teamOperationRunning'),
        stageLabel: t('teamWorkspaceStagePreparing'),
        progress: 'indeterminate',
        action: { label: t('teamOperationCancel'), run: () => enumeration.abort() }
      });
      let lastPreparationUpdate = 0;
      try {
        const listed =
          preparedManifest ??
          (await buildLocalManifest(sources, {
            onProgress: counts => {
              const now = performance.now();
              if (counts.files + counts.directories > 1 && now - lastPreparationUpdate < 150)
                return;
              lastPreparationUpdate = now;
              update(preparingToast, {
                detail: t('teamWorkspaceDiscovered', {
                  files: counts.files,
                  folders: counts.directories
                })
              });
            },
            signal: enumeration.signal
          }));
        if (enumeration.signal.aborted || listed.issues.some(issue => issue.code === 'CANCELED'))
          return;
        update(preparingToast, {
          detail: t('teamWorkspaceDiscovered', {
            files: listed.totalFiles,
            folders: listed.totalDirectories
          })
        });
        dismiss(preparingToast);
        // A retry re-sends the same folders it already made; only a fresh drop is asked.
        const manifest = retryGroup
          ? listed
          : await settleFolderClashes(listed, destination.driveFolderId);
        if (!manifest) {
          push({
            tone: 'info',
            text: t('teamExplorerUploadSkipped', { name: listed.roots[0]?.name ?? '' })
          });
          return;
        }
        const videoChoice = await askAboutVideos(
          manifest.entries.filter(
            entry => entry.kind === 'file' && isVideoUpload(entry.relativePath, entry.mimeType)
          ).length
        );
        if (!videoChoice) return;
        let remainingConflicts = manifest.totalFiles;
        const request: WorkspaceUploadRequest = {
          teamId,
          destination,
          manifest,
          ...(videoChoice === 'trim'
            ? {
                prepareFile: async (source, signal) => {
                  if (!isVideoUpload(source.name, source.type)) return source;
                  return prepareTrimmedUpload(source, signal);
                },
                preparation: {
                  label: 'teamTrimQueueTitle' as const,
                  applies: source => isVideoUpload(source.name, source.type)
                }
              }
            : {}),
          findConflicts: (folderId, names) => findFolderConflicts(client, teamId, folderId, names),
          onConflict: async ({ name, existingMaterialId }) => {
            const previous = conflictQueue;
            let release!: () => void;
            conflictQueue = new Promise<void>(resolve => {
              release = resolve;
            });
            await previous;
            try {
              remainingConflicts = Math.max(0, remainingConflicts - 1);
              if (forAll) return forAll;
              return await new Promise<UploadConflictChoice>(resolve => {
                setConflict({
                  request: { fileName: name, existingMaterialId, remaining: remainingConflicts },
                  settle: (choice, rest) => {
                    if (rest) forAll = choice;
                    setConflict(null);
                    resolve(choice);
                  }
                });
              });
            } finally {
              release();
            }
          },
          confirmCatalog: async expected => {
            await confirmWorkspaceCatalog(client, teamId, expected);
            // The initiating view may have unmounted during the upload. Its
            // refresh is best-effort; the independent check above is the proof.
            await Promise.allSettled([page.reloadStrict(), explorer.refreshStrict()]);
            onChanged?.();
          }
        };
        const group = retryGroup
          ? await workspaceOperations.retryUploadGroup(retryGroup.id, request)
          : await workspaceOperations.startUploadGroup(request);
        if (retryGroup && group.state === 'succeeded') onRetryComplete?.();
        const singleFileReused =
          group.state === 'succeeded' && group.items.length === 1 && group.items[0]?.reused;
        const fileKeys = new Set(
          manifest.entries.filter(entry => entry.kind === 'file').map(entry => entry.relativePath)
        );
        const files = group.items.filter(item => fileKeys.has(item.relativePath));
        const tally: UploadTally = {
          total: files.length + skippedFolders,
          uploaded: files.filter(item => item.state === 'succeeded').length,
          skipped:
            files.filter(item => item.state === 'skipped' && !item.errorCode).length +
            skippedFolders,
          failed: files.filter(
            item => item.state !== 'succeeded' && !(item.state === 'skipped' && !item.errorCode)
          ).length
        };
        if (tally.uploaded > 0) {
          placeholdersSettled = true;
          settlePending([...placeholderIds.values()]);
        }
        const name = manifest.roots[0]?.name ?? '';
        const one =
          group.state === 'succeeded' && manifest.roots.length === 1 && tally.skipped === 0;
        if (group.state === 'canceled') push({ tone: 'warning', text: t('teamWorkspaceCanceled') });
        else if (group.state === 'failed' && tally.uploaded === 0)
          push({ tone: 'error', text: failedReason(group, t) });
        else if (one)
          // A dropped folder, or one file: named, as before.
          push({
            tone: singleFileReused ? 'info' : 'success',
            text: t(
              singleFileReused ? 'teamExplorerUploadAlreadyPresent' : 'teamExplorerUploadedOne',
              {
                name
              }
            )
          });
        else push(batchSummary(tally, { name, reason: failedReason(group, t) }, language, t));
      } catch (cause) {
        push({
          tone: 'error',
          text:
            retryGroup && cause instanceof Error && cause.message === 'RESELECTION_MISMATCH'
              ? t('teamWorkspaceReselectMismatch')
              : teamErrorMessageFor(cause, t)
        });
      } finally {
        if (!placeholdersSettled) removePending([...placeholderIds.values()]);
        dismiss(preparingToast);
        setUploading(count => Math.max(0, count - 1));
      }
    },
    [
      addPending,
      askAboutVideos,
      currentFolderId,
      client,
      dismiss,
      explorer,
      language,
      nodeOf,
      onChanged,
      onRetryComplete,
      page,
      permissions?.upload,
      push,
      removePending,
      retryGroupId,
      settlePending,
      t,
      teamId,
      update,
      upload,
      workspaceOperations
    ]
  );

  const agentReady = useAgentMode() === 'ready';
  const pickFolder = useCallback(async () => {
    const picker = (window as Window & { showDirectoryPicker?: () => Promise<unknown> })
      .showDirectoryPicker;
    if (!picker) {
      // No directory picker in this browser. Soty on the computer reads the folder for it;
      // without Soty the folder still comes in whole by being dropped on the page (077).
      // A plain folder input is not offered: it loses empty folders (026).
      if (!agentReady) {
        push({ tone: 'info', text: t('teamExplorerFolderDropInstead') });
        return;
      }
      try {
        const selection = await selectNativeDirectory();
        if (selection.kind === 'selected')
          await uploadDrop([], buildNativeDirectoryManifest(selection));
      } catch {
        push({ tone: 'error', text: t('teamExplorerFolderUnsupported') });
      }
      return;
    }
    try {
      const handle = (await picker()) as LocalDirectoryHandle;
      await uploadDrop([{ kind: 'directory_handle', handle }]);
    } catch (error) {
      if ((error as { name?: string }).name !== 'AbortError')
        push({ tone: 'error', text: t('teamExplorerFolderReadFailed') });
    }
  }, [agentReady, push, t, uploadDrop]);

  const createFolder = useCallback(
    async (name: string) => {
      try {
        const parentMaterialId = currentFolderId ? nodeOf(currentFolderId)?.id : null;
        if (currentFolderId && !parentMaterialId) throw new Error('FOLDER_NOT_FOUND');
        // An R2 space makes the folder with `create_folder` (057, T029); Drive keeps its route.
        if (isR2Space(teamId)) await teamApi.createFolder(teamId, { name, parentMaterialId });
        else
          await teamApi.ensureUploadFolder(teamId, {
            name,
            parentMaterialId
          });
        onFolderCreated();
        changed();
      } catch (cause) {
        // A name that is taken is said in the dialog's own field (090, FR-026); a toast beside
        // it would say the same thing twice.
        if (teamErrorCodeOf(cause) !== 'NAME_CONFLICT')
          push({ tone: 'error', text: teamErrorMessageFor(cause, t) });
        throw cause;
      }
    },
    [changed, currentFolderId, nodeOf, onFolderCreated, push, t, teamId]
  );

  return {
    upload,
    uploadDrop,
    pickFolder,
    createFolder,
    uploading,
    conflict,
    videoQuestion,
    /** The open folder's uploads as placeholders, already without any whose row has arrived. */
    pending: placeholders
  };
}
