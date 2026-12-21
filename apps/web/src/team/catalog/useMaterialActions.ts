import { useOptionalAgent } from '../../AgentContext';
import { cleanDeliverySupported } from '@video-compressor/shared';
import { downloadMaterial, type DownloadMetadata } from '../materials/download-material';
import { requireCompletedFileOperation } from '../materials/file-operation-outcome';
import { captureCatalogMutationOwner } from '../catalog-updater/captureCatalogMutationOwner';
import { WorkspaceMutationJournal } from '../workspace/mutationJournal';
import { withCatalogCommandDeadline as withMutationDeadline } from '../catalog-updater/catalogCommandCoordinator';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { usePrivateCacheEpoch } from '../private-cache-scope';
import { renameMaterialWithTail, trashMaterialWithTail } from '../materials/tail';
import { moveWorkspaceMaterials } from '../explorer/moveCoordinator';
import type {
  MaterialKind,
  TeamAnalyticsAction,
  TeamAnalyticsStorage,
  TranscriptIngestState
} from '@video-compressor/shared';
import {
  completeTeamFileAttempt,
  startTeamFileAttempt,
  teamAnalyticsSizeBucket
} from '../../analytics/service';
import {
  analyticsOutcome,
  reportFileAttemptError,
  retryableError
} from '../../analytics/file-attempt-errors';
export {
  analyticsOutcome,
  reportFileAttemptError,
  retryableError
} from '../../analytics/file-attempt-errors';
import { useToasts } from '../../components/toast';
import { useI18n, type TranslationKey } from '../../i18n';
import { teamErrorMessage } from '../errors';
import { trashAppliedDespite } from '../explorer/trashTruth';
import {
  defaultMaterialActionsClient,
  type MaterialActionsClient,
  type TeamFileUploadInput
} from './material-actions-client';

export type { MaterialActionsClient, TeamFileUploadInput };

/**
 * The little a row action needs to know about a material.
 *
 * Deliberately narrower than `CatalogMaterialItem`: the Files browser lists
 * `TeamMaterialSummary` rows, and requiring the full search shape is what kept
 * file actions confined to the search results (finding F1). Both shapes satisfy
 * this one structurally.
 */
export interface RowMaterial {
  id: string;
  teamId: string;
  name: string;
  kind: MaterialKind;
  category?: string | null;
  parentFolderId?: string | null;
  fileExtension?: string | null;
  sizeBytes?: number | null;
  transcriptIngestState?: TranscriptIngestState;
}

/**
 * Every file operation on one material, with no opinion about how it looks.
 *
 * Splitting this out of the old `MaterialActions` component is what lets a row
 * menu mount its contents only when opened: a list of fifty rows used to mount
 * fifty copies of this state, eight hooks and two file inputs each, whether or
 * not anyone opened them (SC-009).
 *
 * Failures surface as machine codes, never as sentences. The code is the
 * contract; turning it into human copy is the caller's job, through the one
 * mapper in `team/errors.ts` (constitution V, FR-014).
 */
/**
 * What a completed action says out loud.
 *
 * Every mutation confirms; `download` does not, because the file arriving is
 * its own confirmation and a toast for it would be noise (FR-013 asks for one
 * visible outcome per action, not one toast per call).
 */
const SUCCESS_COPY: Partial<Record<TeamAnalyticsAction, TranslationKey>> = {
  upload: 'teamToastUploaded',
  rename: 'teamToastRenamed',
  move: 'teamToastMoved',
  trash: 'teamToastDeleted'
};

/** The same two confirmations, truthful about a folder (090, FR-006). */
const FOLDER_SUCCESS_COPY: Partial<Record<TeamAnalyticsAction, TranslationKey>> = {
  rename: 'teamToastFolderRenamed',
  move: 'teamToastFolderMoved'
};

export function useMaterialActions(input: {
  teamId: string;
  material: RowMaterial;
  client?: MaterialActionsClient;
  storageKind?: TeamAnalyticsStorage | null;
  surface?: 'material' | 'catalog_manager';
  /** Folder a new version or an upload lands in; null when unknown. */
  destinationFolderId?: string | null;
  /** Called after any operation that changed something on the server. */
  onChanged: () => void;
}) {
  const {
    teamId,
    material,
    client = defaultMaterialActionsClient,
    storageKind = null,
    surface = 'material',
    destinationFolderId = null,
    onChanged
  } = input;

  const agent = useOptionalAgent();
  const { t } = useI18n();
  const { push, update, dismiss } = useToasts();
  const currentScope = useRef({ teamId, materialId: material.id, client });
  currentScope.current = { teamId, materialId: material.id, client };
  const captureOwner = useCallback(
    () =>
      captureCatalogMutationOwner(
        () =>
          currentScope.current.teamId === teamId &&
          currentScope.current.materialId === material.id &&
          currentScope.current.client === client
      ),
    [teamId, material.id, client]
  );
  /** What the tail module needs of this material, stable across renders. */
  const tailMaterial = useMemo(
    () => ({ id: material.id, name: material.name, category: material.category ?? null }),
    [material.category, material.id, material.name]
  );
  const [busy, setBusy] = useState(false);
  const [errorCode, setErrorCode] = useState<string | null>(null);
  const [conflictFile, setConflictFile] = useState<File | null>(null);
  const privateEpoch = usePrivateCacheEpoch();
  useEffect(() => {
    setBusy(false);
    setErrorCode(null);
    setConflictFile(null);
  }, [privateEpoch, teamId, material.id, client]);
  const attemptNumbers = useRef<Partial<Record<TeamAnalyticsAction, number>>>({});

  /**
   * The single place an outcome becomes visible.
   *
   * The old component put `Error.message` — the raw machine code — straight
   * into the page, and said nothing at all on success (findings S1, S2). Both
   * now go through the one mapper and the one channel.
   */
  const report = useCallback(
    (action: TeamAnalyticsAction, code: string | null, successKey?: TranslationKey | null) => {
      if (code) {
        // A taken name is told in the rename field, where it can be fixed (FR-026).
        if (action === 'rename' && code === 'NAME_CONFLICT' && material.kind === 'folder') return;
        // A file's action never speaks in the words of the finance screen («Draft saved»): a code
        // that only that screen has words for is told as the file not being reachable.
        const said = teamErrorMessage(code, t);
        push({
          tone: 'error',
          text: said === t('financeError') ? teamErrorMessage('DRIVE_UNAVAILABLE', t) : said
        });
        return;
      }
      // `null` means the caller is raising its own confirmation — the trash
      // path does, because its toast carries the Undo.
      const success =
        successKey === undefined
          ? ((material.kind === 'folder' ? FOLDER_SUCCESS_COPY[action] : undefined) ??
            SUCCESS_COPY[action])
          : successKey;
      if (success) push({ tone: 'success', text: t(success) });
    },
    [material.kind, push, t]
  );

  const beginAttempt = useCallback(
    (action: TeamAnalyticsAction, sizeBytes = material.sizeBytes ?? null) => {
      const attemptNumber = (attemptNumbers.current[action] ?? 0) + 1;
      attemptNumbers.current[action] = attemptNumber;
      return startTeamFileAttempt({
        action,
        surface,
        storageKind: storageKind ?? 'unknown',
        sizeBucket: teamAnalyticsSizeBucket(sizeBytes),
        cacheState: 'unknown',
        attemptNumber
      });
    },
    [material.sizeBytes, storageKind, surface]
  );

  /**
   * Runs one operation, reporting its analytics attempt either way.
   *
   * Resolves to the failing code rather than throwing, so a caller can react to
   * a specific one (an undo racing a purge, a name conflict) without a try/catch
   * around every call site.
   */
  const run = useCallback(
    async (
      action: TeamAnalyticsAction,
      work: () => Promise<unknown>,
      successKey?: TranslationKey | null,
      owner?: ReturnType<typeof captureCatalogMutationOwner>
    ): Promise<string | null> => {
      if (owner && !owner.current()) return 'PERMISSION_DENIED';
      const attempt = beginAttempt(action);
      setBusy(true);
      setErrorCode(null);
      try {
        const delivered = await work();
        if (owner && !owner.current()) return 'PERMISSION_DENIED';
        if (attempt)
          completeTeamFileAttempt(attempt, {
            outcome: 'success',
            retryable: false,
            ...(action === 'download' &&
            (delivered === 'browser_handoff' || delivered === 'agent_saved')
              ? { delivery: delivered }
              : {})
          });
        onChanged();
        // A file Soty saved on this computer says where, once it is there (FR-025). The app
        // opens the folder itself when it finishes, so there is nothing to offer beyond the words.
        if (action === 'download' && delivered === 'agent_saved')
          push({ tone: 'success', text: t('teamToastSavedToDownloads') });
        else report(action, null, successKey);
        return null;
      } catch (caught) {
        if (owner && !owner.current()) return errorCodeOf(caught);
        if (attempt) {
          completeTeamFileAttempt(attempt, {
            outcome: analyticsOutcome(caught),
            retryable: retryableError(caught)
          });
          reportFileAttemptError(attempt, caught);
        }
        const code = errorCodeOf(caught);
        setErrorCode(code);
        report(action, code);
        return code;
      } finally {
        if (!owner || owner.current()) setBusy(false);
      }
    },
    [beginAttempt, onChanged, push, report, t]
  );

  const upload = useCallback(
    async (
      file: File,
      conflictMode: TeamFileUploadInput['conflictMode'],
      exactReplacement: string | null = null,
      versionOf: string | null = null
    ): Promise<string | null> => {
      const uploadDestination = material.kind === 'folder' ? material.id : destinationFolderId;
      if (!uploadDestination) {
        setErrorCode('INVALID_INPUT');
        return 'INVALID_INPUT';
      }
      const attempt = beginAttempt('upload', file.size);
      setBusy(true);
      setErrorCode(null);
      try {
        await client.uploadFile({
          teamId,
          destinationFolderId: uploadDestination,
          file,
          conflictMode,
          replaceMaterialId: exactReplacement,
          versionOfMaterialId: versionOf
        });
        if (attempt) completeTeamFileAttempt(attempt, { outcome: 'success', retryable: false });
        setConflictFile(null);
        onChanged();
        report('upload', null);
        return null;
      } catch (caught) {
        if (attempt) {
          completeTeamFileAttempt(attempt, {
            outcome: analyticsOutcome(caught),
            retryable: retryableError(caught)
          });
          reportFileAttemptError(attempt, caught);
        }
        const code = errorCodeOf(caught);
        // A name clash is a question for the person, not a failure: hold the
        // file so they can answer keep-both or replace, and say nothing yet.
        if (code === 'NAME_CONFLICT') {
          setConflictFile(file);
        } else {
          setErrorCode(code);
          report('upload', code);
        }
        return code;
      } finally {
        setBusy(false);
      }
    },
    [
      beginAttempt,
      client,
      destinationFolderId,
      material.id,
      material.kind,
      onChanged,
      report,
      teamId
    ]
  );

  /*
   * Clean by default; "Download with metadata" is the original, byte for byte (073). Both go
   * through the one door that picks the browser or Soty by size and cleans on whichever side
   * holds the bytes.
   */
  const deliver = useCallback(
    (metadata: DownloadMetadata) =>
      run('download', () =>
        downloadMaterial({
          teamId,
          materialId: material.id,
          fileName: material.name,
          metadata,
          askAgentDestination:
            agent?.teamWorkspaceAvailability === 'ready' &&
            (metadata === 'original' || cleanDeliverySupported(agent.toolContracts ?? {})),
          requestDownload: (team, id, consumer) => client.requestDownload(team, id, consumer),
          downloadWithAgent: input => client.downloadWithAgent(input)
        })
      ),
    [agent, client, material.id, material.name, run, teamId]
  );
  const download = useCallback(() => deliver('clean'), [deliver]);
  const downloadWithMetadata = useCallback(() => deliver('original'), [deliver]);

  // Rename, move and trash all take the material's tail with them, and all of
  // them ask the same module how (012 T008/T009, generalized 2026-09-02): the
  // rule lives in one place so a surface cannot forget half of it.
  const rename = useCallback(
    (newName: string) =>
      run('rename', () =>
        renameMaterialWithTail({
          teamId,
          material: tailMaterial,
          newName,
          conflictMode: 'cancel',
          client
        })
      ),
    [client, run, tailMaterial, teamId]
  );

  const move = useCallback(
    (folderId: string) =>
      run('move', async () => {
        const progressToast = push({
          tone: 'info',
          sticky: true,
          text: t('teamExplorerPastingMove', { done: 0, total: 1 }),
          progress: 'indeterminate'
        });
        try {
          const outcome = await moveWorkspaceMaterials({
            teamId,
            items: [{ ...tailMaterial, sourceFolderId: material.parentFolderId ?? null }],
            // The picker names the space root with a `'root'` sentinel; the move
            // API expects `null` there. Passing the literal string moves nothing.
            destinationFolderId: folderId === 'root' ? null : folderId,
            conflictMode: 'cancel',
            client,
            onProgress: state => update(progressToast, { progress: state.progress })
          });
          if (outcome.error) throw outcome.error;
        } finally {
          dismiss(progressToast);
        }
      }),
    [client, dismiss, material.parentFolderId, push, run, t, tailMaterial, teamId, update]
  );

  const restore = useCallback(
    (owner = captureOwner()) =>
      run(
        'trash',
        async () => {
          const options = owner.options();
          const journal = new WorkspaceMutationJournal(
            'restore',
            options.expectedActorId,
            teamId,
            localStorage
          );
          const intent = journal.acquire([material.id]);
          const result = requireCompletedFileOperation(
            await withMutationDeadline(
              () =>
                client.restoreMaterial({
                  teamId,
                  materialId: material.id,
                  idempotencyKey: intent.id,
                  ...owner.options()
                }),
              new AbortController().signal
            )
          );
          if (result.materialId !== null && result.materialId !== material.id)
            throw new Error('INVALID_RESPONSE');
          if (owner.current()) journal.confirmed(intent.id);
          return result;
        },
        'teamToastRestored',
        owner
      ),
    [captureOwner, client, material.id, run, teamId]
  );

  /**
   * Trashing asks nothing and offers Undo instead.
   *
   * A confirmation before a reversible action is friction charged for nothing:
   * it costs a click every time to prevent a mistake that costs one click to
   * fix (FR-028). Undo retains the original actor and a durable restore identity;
   * an uncertain acknowledgement cannot authorize a replacement request.
   */
  const trash = useCallback(
    /**
     * `forever`: a catalog of a space on Soty storage does not wait in the trash — the server
     * deletes it for good right after (20261227220000). There is nothing to undo, and the toast
     * said «У кошику» with an Undo that could only fail (click test, 2026-12-05).
     */
    async (options?: { forever?: boolean; permanent?: boolean }) => {
      const owner = captureOwner();
      const permanent = Boolean(options?.permanent);
      const code = await run(
        'trash',
        async () => {
          // «Видаляємо…» is the one state between the click and the one outcome.
          const progressToast = push({
            tone: 'info',
            sticky: true,
            text: t('teamToastDeleting'),
            progress: 'indeterminate'
          });
          try {
            await trashMaterialWithTail({
              teamId,
              material: tailMaterial,
              client,
              owner,
              ...(permanent ? { permanent: true } : {})
            });
          } catch (cause) {
            // A timeout whose write went through is a delete, not an error (FR-023).
            if (!(await trashAppliedDespite(teamId, [tailMaterial.id], cause, { permanent })))
              throw cause;
          } finally {
            dismiss(progressToast);
          }
        },
        null,
        owner
      );
      if (code) return code;
      if (!owner.current()) return 'PERMISSION_DENIED';
      if (options?.forever || options?.permanent)
        push({
          tone: 'success',
          text: t('productCatalogRemovedForever', { name: tailMaterial.name })
        });
      else
        push({
          tone: 'success',
          text: t('teamToastDeleted'),
          action: { label: t('teamUndo'), run: () => void restore(owner) }
        });
      return null;
    },
    [captureOwner, client, dismiss, push, restore, run, t, tailMaterial, teamId]
  );

  return {
    busy,
    errorCode,
    clearError: useCallback(() => setErrorCode(null), []),
    conflictFile,
    clearConflict: useCallback(() => setConflictFile(null), []),
    upload,
    download,
    downloadWithMetadata,
    rename,
    move,
    trash,
    restore
  };
}

function errorCodeOf(error: unknown) {
  return error instanceof Error ? error.message : 'PROCESS_FAILED';
}
