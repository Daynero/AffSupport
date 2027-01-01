import { useEffect, useRef, useState } from 'react';
import type { TeamPermissions } from '@video-compressor/shared';
import type { CatalogRegistryRow } from '../../api/team';
import { isR2Space } from '../../api/space-storage';
import { TeamApiError, teamApi } from '../../api/team';
import type { useToasts } from '../../components/toast';
import { deletedManyKey, useI18n } from '../../i18n';
import { teamErrorMessageFor } from '../errors';
import { BulkTrashPanel } from '../explorer/BulkTrashPanel';
import { BULK_TRASH_PANEL_DELAY_MS } from '../explorer/bulkTrashPanelShown';
import { keptInTrash, keptMessage, type DeletionTold } from '../deletionEffect';
import { createRestoreBatch } from '../materials/restore-batch';
import { useOptionalWorkspaceOperations } from '../explorer/WorkspaceOperationsProvider';
import type { captureCatalogMutationOwner } from './captureCatalogMutationOwner';

/** Delete groups already told with a toast, and when each was first seen here. */
const toastedGroups = new Set<string>();
const seenGroups = new Map<string, { at: number; bad: boolean }>();

type Owner = ReturnType<typeof captureCatalogMutationOwner>;

/**
 * Deleting catalogs from the manager (out of its dialog, 070 T056): through the space's bulk
 * trash when there is one — the manager reports those receipts itself, with catalog names — and
 * one by one otherwise.
 */
export function useCatalogManagerTrash({
  teamId,
  rows,
  permissions,
  owner,
  withBusy,
  setSelected,
  confirmDelete,
  setConfirmDelete,
  reload,
  onChanged,
  push,
  t
}: {
  teamId: string;
  rows: readonly CatalogRegistryRow[];
  permissions: TeamPermissions | null | undefined;
  owner: Owner;
  withBusy: (ids: string[], work: () => Promise<void>) => Promise<void>;
  setSelected: (update: (current: Set<string>) => Set<string>) => void;
  confirmDelete: string[];
  setConfirmDelete: (ids: string[]) => void;
  reload: () => void;
  onChanged?: () => void;
  push: ReturnType<typeof useToasts>['push'];
  t: ReturnType<typeof useI18n>['t'];
}) {
  const { language } = useI18n();
  const workspaceOperations = useOptionalWorkspaceOperations();
  const [trashGroups, setTrashGroups] = useState<Set<string>>(() => new Set());
  const directTrashKeys = useRef(new Map<string, string>());
  const observedTrash = useRef('');
  const registry = { reload };

  const trashRows = rows.map(row => ({
    id: row.catalogId,
    name: row.name,
    category: 'other' as const
  }));
  const managerTrash = workspaceOperations?.bulkTrash;
  const currentCatalogIds = new Set(trashRows.map(row => row.id));
  const receipts =
    managerTrash?.groups.filter(
      group =>
        group.teamId === teamId &&
        (trashGroups.has(group.id) ||
          group.items.some(item => currentCatalogIds.has(item.materialId)))
    ) ?? [];
  // The manager reports these itself, with catalog names; the Files corner leaves them.
  const claimKey = receipts.map(group => group.id).join(',');
  const claimTrash = managerTrash?.claim;
  useEffect(() => {
    if (!claimKey || !claimTrash) return;
    return claimTrash(claimKey.split(','));
  }, [claimKey, claimTrash]);
  const receiptFingerprint = receipts
    .map(
      group =>
        `${group.id}:${group.items
          .map(item => {
            const history =
              managerTrash?.historicalReceipts?.get(group.id)?.get(item.materialId) ??
              item.historicalReceipt;
            return `${item.materialId}:${item.state}:${history ? `${history.state}:${history.memberCount}:${history.matchingCount}:${history.missingCount}` : 'current'}`;
          })
          .join(',')}`
    )
    .join('|');
  useEffect(() => {
    if (!receiptFingerprint || observedTrash.current === receiptFingerprint) return;
    observedTrash.current = receiptFingerprint;
    const confirmed = new Set(
      receipts.flatMap(group =>
        group.items
          .filter(
            item =>
              item.state === 'confirmed' &&
              !managerTrash?.historicalReceipts?.get(group.id)?.has(item.materialId)
          )
          .map(item => item.materialId)
      )
    );
    if (confirmed.size)
      setSelected(current => new Set([...current].filter(id => !confirmed.has(id))));
    registry.reload();
    onChanged?.();
  }, [receiptFingerprint, registry.reload, onChanged]);
  // A quick, clean delete is told once, here, and its panel stays away (090, FR-023): the toast
  // is the whole answer — when the panel never showed (it shows after two seconds, or for a
  // failure, an unknown result or a note). In an R2 space a catalog lies in the trash for seven
  // days, so the toast carries «Undo» and is told however long the work took; a Drive space keeps
  // its short answer without one. What was told is kept outside the hook: a group outlives a
  // mounted manager.
  const toastDeleted = (ids: readonly string[]) => {
    const restore = createRestoreBatch({
      materialIds: ids,
      current: owner.current,
      restore: (materialId, idempotencyKey) =>
        teamApi.restoreMaterial({ teamId, materialId, idempotencyKey, ...owner.options() }),
      failed: error => {
        registry.reload();
        push({ tone: 'error', text: teamErrorMessageFor(error, t) });
      },
      completed: () => {
        registry.reload();
        onChanged?.();
        push({ tone: 'success', text: t('teamToastRestored') });
      }
    });
    push({
      tone: 'success',
      text: t(deletedManyKey(language, ids.length), { count: ids.length }),
      ...(isR2Space(teamId)
        ? { action: { label: t('teamUndo'), run: () => void restore.run() } }
        : {})
    });
  };
  useEffect(() => {
    for (const group of receipts) {
      if (toastedGroups.has(group.id)) continue;
      const seen = seenGroups.get(group.id) ?? { at: Date.now(), bad: false };
      seenGroups.set(group.id, seen);
      if (group.items.some(item => item.state === 'failed' || item.state === 'unknown'))
        seen.bad = true;
      if (!group.items.length || !group.items.every(item => item.state === 'confirmed')) continue;
      toastedGroups.add(group.id);
      const noted = Boolean(managerTrash?.historicalReceipts?.get(group.id)?.size);
      const slow = !isR2Space(teamId) && Date.now() - seen.at >= BULK_TRASH_PANEL_DELAY_MS;
      if (seen.bad || noted || slow) continue;
      toastDeleted(group.items.map(item => item.materialId));
    }
  }, [receiptFingerprint, language, push, t]);
  const deleteSelected = async (permanent = false, told?: DeletionTold) => {
    const detached = new Set(
      rows
        .filter(
          row => confirmDelete.includes(row.catalogId) && row.driveConnection?.state === 'detached'
        )
        .map(row => row.catalogId)
    );
    const ids = confirmDelete.filter(id => !detached.has(id));
    // A catalog in the previous Drive folder cannot be trashed on Drive (Soty has no access to
    // that folder any more): it is taken out of Soty instead (production 2026-11-27).
    if (detached.size) {
      await withBusy([...detached], async () => {
        try {
          for (const catalogId of detached) {
            if (!owner.current()) return;
            await teamApi.forgetDetachedCatalog(teamId, catalogId);
            setSelected(current => new Set([...current].filter(id => id !== catalogId)));
          }
          if (!ids.length) setConfirmDelete([]);
        } catch (error) {
          if (owner.current()) push({ tone: 'error', text: teamErrorMessageFor(error, t) });
        } finally {
          if (owner.current()) {
            registry.reload();
            onChanged?.();
          }
        }
      });
      if (!ids.length || !owner.current()) return;
    }
    await withBusy(ids, async () => {
      // The bulk trash is for the trash: deleted for good is one atomic call per catalog.
      if (managerTrash && !permanent) {
        // A catalog an earlier bulk delete never finished blocks any new one that includes it;
        // the rest go ahead, and the person is told which stayed and why.
        const held = new Set(managerTrash.heldByUnfinished(ids));
        const startIds = ids.filter(id => !held.has(id));
        const heldNames = rows
          .filter(row => held.has(row.catalogId))
          .map(row => (row.name || row.catalogId).slice(0, 40));
        const names = `${heldNames.slice(0, 3).join(', ')}${heldNames.length > 3 ? '…' : ''}`;
        if (!startIds.length) {
          push({ tone: 'error', text: t('teamCatalogTrashHeldAll', { names }) });
          return;
        }
        const group = await managerTrash.start(
          trashRows.filter(row => startIds.includes(row.id)),
          teamApi
        );
        if (!owner.current()) return;
        setTrashGroups(current => new Set([...current, group.id]));
        setConfirmDelete([]);
        if (held.size) {
          push({
            tone: 'warning',
            text: t('teamCatalogTrashHeldSome', {
              started: startIds.length,
              held: held.size,
              names
            })
          });
        }
        return;
      }
      const done: string[] = [];
      let kept = 0;
      try {
        for (const materialId of ids) {
          if (!owner.current()) return;
          const idempotencyKey = directTrashKeys.current.get(materialId) ?? crypto.randomUUID();
          directTrashKeys.current.set(materialId, idempotencyKey);
          const result = await teamApi.trashMaterial({
            teamId,
            materialId,
            idempotencyKey,
            ...(permanent ? { permanent: true, withCatalogs: told?.withCatalogs } : {})
          });
          if (!owner.current()) return;
          if (result.state !== 'succeeded')
            throw new TeamApiError('PROCESS_RESULT_UNCERTAIN', true);
          if (result.materialId !== null && result.materialId !== materialId)
            throw new TeamApiError('INVALID_RESPONSE', false);
          directTrashKeys.current.delete(materialId);
          done.push(materialId);
          if (permanent && keptInTrash(result.deletion)) kept += 1;
          setSelected(current => new Set([...current].filter(id => id !== materialId)));
        }
        setConfirmDelete([]);
      } finally {
        if (owner.current()) {
          if (permanent && done.length > kept) {
            const count = done.length - kept;
            push({
              tone: 'success',
              text: count === 1 ? t('teamToastDeletedForever') : t('deleteForeverDone', { count })
            });
          }
          if (kept > 0) push({ tone: 'info', text: keptMessage(t, undefined) });
          if (!permanent && done.length > 0 && isR2Space(teamId)) toastDeleted(done);
          registry.reload();
          onChanged?.();
        }
      }
    });
  };

  const trashPanels = managerTrash
    ? receipts.map(group => (
        <BulkTrashPanel
          key={group.id}
          group={group}
          historicalReceipts={managerTrash.historicalReceipts?.get(group.id)}
          outOfTime={managerTrash.outOfTime}
          rows={trashRows}
          names={managerTrash.names}
          executing={managerTrash.executing?.has(group.id)}
          quietWhenShort
          uncertain={managerTrash.uncertain}
          onVisible={managerTrash.acknowledgeVisible}
          onDismiss={managerTrash.dismiss}
          onRetry={
            permissions?.delete && managerTrash.owns(group)
              ? () => {
                  void managerTrash
                    .retry(group, trashRows, teamApi)
                    .then(() => registry.reload())
                    .catch(error => push({ tone: 'error', text: teamErrorMessageFor(error, t) }));
                }
              : undefined
          }
        />
      ))
    : null;

  return { managerTrash, receipts, trashPanels, deleteSelected };
}
