import { useOptionalAgent } from '../../AgentContext';
import { cleanDeliverySupported } from '@video-compressor/shared';
import { useCallback, useEffect, useMemo } from 'react';
import type { TeamMaterialRow, TeamPermissions } from '@video-compressor/shared';
import { teamApi } from '../../api/team';
import { downloadTeamFileWithAgent } from '../../api/client';
import { deletedManyKey, useI18n } from '../../i18n';
import { useToasts } from '../../components/toast';
import { teamErrorMessageFor } from '../errors';
import { isR2Space, spaceStorageApi } from '../../api/space-storage';
import { trashAppliedDespite } from './trashTruth';
import { keptInTrash, keptWords, type DeletionTold } from '../deletionAnswer';
import { downloadMaterial } from '../materials/download-material';
import { createRestoreBatch } from '../materials/restore-batch';
import { captureCatalogMutationOwner } from '../catalog-updater/captureCatalogMutationOwner';
import { trashMaterialWithTail, type TailClient } from '../materials/tail';
import type { MaterialActionsClient } from '../catalog/material-actions-client';
import { trackMaterialAction } from '../materials/materialActionAnalytics';
import { moveWorkspaceMaterials } from './moveCoordinator';
import { ROOT_DROP, TRASH_DROP } from './materialDrag';
import { useExplorerTrashAsk } from './useExplorerTrashAsk';
import { markRowsWorking, pruneRowsWorking, releaseRowsWorking } from './workingRows';
import type { useOptionalWorkspaceOperations } from './WorkspaceOperationsProvider';
import type { useExplorer } from './ExplorerProvider';
import type { useFolderPage } from './useFolderPage';

/**
 * What the bin needs of a thing: a folder row or a search result (070, T024). A folder's provider
 * id, when there is one, keeps a file inside a folder that goes too from being trashed twice.
 */
export type TrashableMaterial = Pick<TeamMaterialRow, 'id' | 'name' | 'category'> & {
  kind: string;
  parentFolderId?: string | null;
  driveFileId?: string;
  companionKind?: string | null;
};

type TrashOptions = { permanent?: boolean } & Partial<DeletionTold>;

/**
 * What the explorer does to files it already has, out of `ExplorerShell` (070, FR-001): the
 * tail client every file operation goes through, a drag onto a folder, saving an original to
 * this computer, the trash with its way back, and a tag's colour.
 */
export function useExplorerFileOps({
  teamId,
  actionsClient,
  page,
  currentFolderId,
  permissions,
  workspaceOperations,
  changed,
  clearSelection,
  select,
  nodeOf,
  pathTo,
  inTrash
}: {
  teamId: string;
  actionsClient: MaterialActionsClient;
  page: ReturnType<typeof useFolderPage>;
  currentFolderId: string | null;
  permissions: TeamPermissions | null;
  workspaceOperations: ReturnType<typeof useOptionalWorkspaceOperations>;
  changed: () => void;
  clearSelection: () => void;
  select: ReturnType<typeof useExplorer>['select'];
  nodeOf: ReturnType<typeof useExplorer>['nodeOf'];
  pathTo: ReturnType<typeof useExplorer>['pathTo'];
  inTrash: boolean | undefined;
}) {
  const agent = useOptionalAgent();
  const { t, language } = useI18n();
  const { push, update, dismiss } = useToasts();
  /*
   * Every file operation in this screen goes through the tail module, and it
   * needs exactly these four. Built once so a drag, a paste, a menu and a
   * delete cannot drift apart in what they remember to carry.
   */
  const tailClient = useMemo<TailClient>(
    () => ({
      copyMaterial: input => teamApi.copyMaterial(input),
      moveMaterial: input => actionsClient.moveMaterial(input),
      renameMaterial: input => actionsClient.renameMaterial(input),
      trashMaterial: input => actionsClient.trashMaterial(input)
    }),
    [actionsClient]
  );

  /** What the tail module needs to know about a row the drag only names by id. */
  const rowFor = useCallback(
    (materialId: string) => {
      const row = page.rows.find(candidate => candidate.id === materialId);
      return {
        id: materialId,
        name: row?.name ?? '',
        category: row?.category ?? null,
        sourceFolderId: row?.parentFolderId ?? currentFolderId ?? null
      };
    },
    [currentFolderId, page.rows]
  );

  /** A drag onto a folder in the tree: move, and offer the way back (FR-026). */
  const moveTo = useCallback(
    async (folderDriveId: string | null, materialIds: string[]) => {
      if (!permissions?.edit) return;
      const previous = currentFolderId ?? null;
      const progressToast = push({
        tone: 'info',
        sticky: true,
        progress: 'indeterminate',
        text: t('teamExplorerPastingMove', { done: 0, total: materialIds.length })
      });
      const outcome = await moveWorkspaceMaterials({
        teamId,
        items: materialIds.map(rowFor),
        destinationFolderId: folderDriveId,
        conflictMode: 'keep_both',
        client: tailClient,
        onProgress: state =>
          update(progressToast, {
            progress: state.progress,
            text: t('teamExplorerPastingMove', { done: state.completed, total: state.total })
          })
      });
      dismiss(progressToast);
      if (outcome.error) {
        push({ tone: 'error', text: teamErrorMessageFor(outcome.error, t) });
        if (outcome.completed > 0) changed();
        return;
      }
      changed();
      clearSelection();
      const target =
        (folderDriveId ? nodeOf(folderDriveId)?.name : null) ?? t('teamExplorerRootLabel');
      push({
        tone: 'success',
        text: `${t('teamToastMoved')} → ${target}`,
        action: {
          label: t('teamExplorerMovedUndo'),
          run: () => void moveTo(previous, materialIds)
        }
      });
    },
    [
      changed,
      clearSelection,
      currentFolderId,
      dismiss,
      nodeOf,
      permissions?.edit,
      push,
      rowFor,
      t,
      tailClient,
      teamId,
      update
    ]
  );

  /**
   * The original, saved to this computer.
   *
   * The same two doors the row menu already uses: the paired app when the cloud says the file
   * is its business, the browser otherwise. Repeated here rather than reached for through the
   * row menu's hook, because the card is not a row and has no menu to borrow from.
   */
  const downloadOriginal = useCallback(
    async (row: TeamMaterialRow) => {
      try {
        // Clean, like every other everyday download (073): the one door decides browser or
        // Soty by size and removes the metadata on whichever side holds the bytes.
        const delivery = await downloadMaterial({
          teamId,
          materialId: row.id,
          fileName: row.name,
          metadata: 'clean',
          askAgentDestination:
            agent?.teamWorkspaceAvailability === 'ready' &&
            cleanDeliverySupported(agent.toolContracts ?? {}),
          requestDownload: (team, id, consumer) => teamApi.requestDownload(team, id, consumer),
          downloadWithAgent: input => downloadTeamFileWithAgent(input)
        });
        if (delivery === 'agent_saved') {
          push({ tone: 'success', text: t('teamRestitchDelivered', { name: row.name }) });
        }
      } catch (cause) {
        push({ tone: 'error', text: teamErrorMessageFor(cause, t) });
      }
    },
    [agent, push, t, teamId]
  );

  /*
   * A trashed video takes its transcript with it, without asking (owner,
   * 2026-09-02). 012 asked the question because a transcript might have been
   * shared; it never is — each video owns one, and a copy gets its own — so the
   * question only stood between a person and the tidy-up they had already
   * asked for. Both files are recoverable from the trash.
   */
  /** Rows going to the trash from the keyboard or the selection bar, with the way back. */
  /** «Видалено» for one, «Видалено N елементів» for several; «назавжди» for a delete for good. */
  const deletedText = useCallback(
    (count: number, forever: boolean) =>
      forever
        ? count === 1
          ? t('teamToastDeletedForever')
          : t('deleteForeverDone', { count })
        : count === 1
          ? t('teamToastDeleted')
          : t(deletedManyKey(language, count), { count }),
    [language, t]
  );
  /**
   * How a delete of several ends: the same words and the same way back as a delete of one
   * (090, FR-023). The group's panel shows the work; when it is over the state is read, and what
   * is in the trash is told once, with «Скасувати». What did not go stays in the panel.
   */
  const tellDeleted = useCallback(
    async (ids: readonly string[]) => {
      if (!isR2Space(teamId) || ids.length === 0) return;
      const owner = captureCatalogMutationOwner(() => true);
      let gone: string[];
      try {
        const found = await spaceStorageApi.readMaterials(teamId, ids);
        gone = found.filter(item => item.lifecycle === 'trashed').map(item => item.id);
      } catch {
        return;
      }
      if (gone.length === 0 || !owner.current()) return;
      const restore = createRestoreBatch({
        materialIds: gone,
        current: owner.current,
        restore: (materialId, idempotencyKey) =>
          actionsClient.restoreMaterial({ teamId, materialId, idempotencyKey, ...owner.options() }),
        failed: cause => {
          changed();
          push({ tone: 'error', text: teamErrorMessageFor(cause, t) });
        },
        completed: () => {
          changed();
          push({ tone: 'success', text: t('teamToastRestored') });
        }
      });
      push({
        tone: 'success',
        text: deletedText(gone.length, false),
        action: { label: t('teamUndo'), run: () => void restore.run() }
      });
    },
    [actionsClient, changed, deletedText, push, t, teamId]
  );
  const trashNow = useCallback(
    async (
      rows: readonly TrashableMaterial[],
      options: TrashOptions | undefined,
      applied: (ids: readonly string[]) => void
    ) => {
      const permanent = options?.permanent === true;
      // Deleted for good is one atomic call per row, with nothing to undo: the durable trash
      // group (receipts, retry) is for the trash.
      if (workspaceOperations?.bulkTrash && !permanent) {
        const ids = rows.map(row => row.id);
        await workspaceOperations.bulkTrash
          .start(rows, tailClient, () => {
            select(null);
            clearSelection();
            changed();
            void tellDeleted(ids);
          })
          // Taken by the server: the work goes on in its panel, and the rows keep their mark until
          // the folder stops listing them.
          .then(() => applied(ids))
          .catch(async cause => {
            // The start may have been applied although its answer was an error: say what is true.
            if (
              await trashAppliedDespite(
                teamId,
                rows.map(row => row.id),
                cause
              )
            ) {
              applied(ids);
              select(null);
              clearSelection();
              changed();
              push({ tone: 'success', text: deletedText(rows.length, false) });
              return;
            }
            push({ tone: 'error', text: teamErrorMessageFor(cause, t) });
          });
        return;
      }
      const owner = captureCatalogMutationOwner(() => true);
      if (!owner.current()) return;
      const trashed: string[] = [];
      const failures: unknown[] = [];
      // Deleted for good is only what the server says is gone (20270221110000).
      let kept = 0;
      const keptCounts = { held: 0, untoldCatalogs: 0 };
      const progressToast = push({
        tone: 'info',
        sticky: true,
        text: t('teamToastDeleting'),
        progress: 'indeterminate'
      });
      const selectedFolders = new Set(
        rows.flatMap(row => (row.kind === 'folder' && row.driveFileId ? [row.driveFileId] : []))
      );
      // For good, catalogs go first: a video deleted before its chosen catalog would take it
      // along, and the catalog's own call would then find nothing.
      const ordered = permanent
        ? [...rows].sort(
            (a, b) =>
              Number(b.companionKind === 'product_catalog') -
              Number(a.companionKind === 'product_catalog')
          )
        : rows;
      for (const row of ordered) {
        if (
          row.parentFolderId &&
          pathTo(row.parentFolderId).some(folder => selectedFolders.has(folder.driveFileId))
        )
          continue;
        try {
          // The transcript goes with its video, here as everywhere else.
          if (!owner.current()) {
            dismiss(progressToast);
            return;
          }
          try {
            const counts = await trashMaterialWithTail({
              owner,
              teamId,
              material: { id: row.id, name: row.name, category: row.category },
              client: tailClient,
              ...(permanent ? { permanent: true, withCatalogs: options?.withCatalogs } : {})
            });
            if (permanent && keptInTrash(counts)) {
              kept += 1;
              keptCounts.held += counts?.held ?? 0;
              keptCounts.untoldCatalogs += counts?.untoldCatalogs ?? 0;
            }
          } catch (cause) {
            // A timeout whose write went through is a delete (FR-023).
            const applied = await trashAppliedDespite(teamId, [row.id], cause, { permanent });
            if (!applied) throw cause;
            if (permanent && applied === 'trashed') kept += 1;
          }
          if (!owner.current()) {
            dismiss(progressToast);
            return;
          }
          trashed.push(row.id);
        } catch (cause) {
          if (!owner.current()) {
            dismiss(progressToast);
            return;
          }
          failures.push(cause);
          continue;
        }
      }
      dismiss(progressToast);
      // One error, once, after the last attempt: never one per row, never before the end.
      if (failures.length > 0) push({ tone: 'error', text: teamErrorMessageFor(failures[0], t) });
      if (trashed.length === 0) return;
      applied(trashed);
      select(null);
      clearSelection();
      changed();
      if (permanent) {
        if (trashed.length > kept) {
          push({ tone: 'success', text: deletedText(trashed.length - kept, true) });
        }
        if (kept > 0) {
          // «Nothing was erased» is said only when nothing was.
          const counts = { ...keptCounts, deleted: trashed.length - kept };
          push({ tone: 'info', text: await keptWords(t, counts, options?.standing) });
        }
        return;
      }
      const restore = createRestoreBatch({
        materialIds: trashed,
        current: owner.current,
        restore: (materialId, idempotencyKey) =>
          actionsClient.restoreMaterial({ teamId, materialId, idempotencyKey, ...owner.options() }),
        failed: cause => {
          changed();
          push({ tone: 'error', text: teamErrorMessageFor(cause, t) });
        },
        completed: () => {
          changed();
          push({ tone: 'success', text: t('teamToastRestored') });
        }
      });
      push({
        tone: 'success',
        text: deletedText(trashed.length, false),
        action: { label: t('teamUndo'), run: () => void restore.run() }
      });
    },
    [
      actionsClient,
      workspaceOperations,
      deletedText,
      dismiss,
      changed,
      clearSelection,
      pathTo,
      push,
      select,
      t,
      tailClient,
      teamId,
      tellDeleted
    ]
  );
  /**
   * The press of «Delete», answered at once (090, FR-023): the chosen rows wear the «Working»
   * mark and the selection goes, before the server has said a word. When the work did not go
   * through the rows are given back; when it did, they leave with the next read of the folder.
   */
  const trashRows = useCallback(
    async (rows: readonly TrashableMaterial[], options?: TrashOptions) => {
      if (!permissions?.delete) return;
      const ids = rows.map(row => row.id);
      markRowsWorking(ids);
      select(null);
      clearSelection();
      const gone = new Set<string>();
      try {
        await trashNow(rows, options, done => done.forEach(id => gone.add(id)));
      } finally {
        releaseRowsWorking(ids.filter(id => !gone.has(id)));
        // Rows that went are dropped as the page stops listing them; a read that never comes
        // must not leave a mark on a file that is back (an Undo), so it ends on its own.
        if (gone.size > 0) setTimeout(() => releaseRowsWorking([...gone]), 60_000);
      }
    },
    [clearSelection, permissions?.delete, select, trashNow]
  );
  useEffect(() => {
    // While the folder is being read its rows are not the answer yet.
    if (!page.loading) pruneRowsWorking(new Set(page.rows.map(row => row.id)));
  }, [page.loading, page.rows]);

  /** In an R2 space every way to the trash, the drag included, asks first. */
  const { askTrash, dialog: trashDialog } = useExplorerTrashAsk({
    teamId,
    permissions,
    inTrash,
    trashRows
  });

  /**
   * Where a drop can land (FR-029): a folder of the tree or the list, «Усі файли» (the root), and the
   * trash. The last two are named by the words from `materialDrag`, so every place that takes a drop
   * speaks to this one door. Nothing is draggable for a reader who may not move files.
   */
  const dropMaterials = useMemo(
    () =>
      permissions?.edit || permissions?.delete
        ? (target: string, ids: string[]) => {
            const rowOf = (id: string) => page.rows.find(candidate => candidate.id === id);
            if (target === TRASH_DROP) {
              if (!permissions?.delete) return;
              trackMaterialAction({ action: 'trash', surface: 'drag', count: ids.length, teamId });
              askTrash(
                ids.map(id => {
                  const row = rowOf(id);
                  return {
                    id,
                    name: row?.name ?? '',
                    category: row?.category ?? null,
                    kind: row?.kind ?? 'file',
                    parentFolderId: row?.parentFolderId ?? null,
                    ...(row?.driveFileId ? { driveFileId: row.driveFileId } : {}),
                    ...(row?.companionKind ? { companionKind: row.companionKind } : {})
                  };
                })
              );
              return;
            }
            if (!permissions?.edit) return;
            const destination = target === ROOT_DROP ? null : target;
            // A folder cannot go into itself or into what it holds.
            const forbidden = new Set<string>(
              destination ? [destination, ...pathTo(destination).map(node => node.driveFileId)] : []
            );
            const movable = ids.filter(id => {
              const row = rowOf(id);
              return !(row?.kind === 'folder' && row.driveFileId && forbidden.has(row.driveFileId));
            });
            if (movable.length === 0) return;
            // The drag is the person's choice; the undo toast calls `moveTo` itself and is not one.
            trackMaterialAction({
              action: 'move_drag',
              surface: 'drag',
              count: movable.length,
              teamId
            });
            void moveTo(destination, movable);
          }
        : undefined,
    [askTrash, moveTo, page.rows, pathTo, permissions?.delete, permissions?.edit, teamId]
  );

  return { tailClient, dropMaterials, downloadOriginal, trashRows, askTrash, trashDialog };
}
