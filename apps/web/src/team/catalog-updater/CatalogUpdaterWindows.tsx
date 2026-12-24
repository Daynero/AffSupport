import type { Dispatch, RefObject, SetStateAction } from 'react';
import type { TeamPermissions } from '@video-compressor/shared';
import { TeamApiError, type CatalogRegistryRow } from '../../api/team';
import { Alert, Button } from '../../components/ui/index';
import { useI18n } from '../../i18n';
import { CatalogBulkEditor } from './CatalogBulkEditor';
import type { CatalogBulkUndoReceipt } from './CatalogBulkUndo';
import { CatalogCard } from './CatalogCard';
import { CatalogStateLine } from './CatalogStateLine';
import { CatalogContentHistory } from './content/CatalogContentHistory';
import { catalogContentStoreFor } from './content/catalogContentStore';
import { CATALOG_FIELDS } from './CatalogIconControls';
import { CatalogStatusDetails } from './CatalogStatusDetails';
import type { CatalogUpdaterDialogClient } from './CatalogUpdaterDialog';
import type { CatalogRowContext } from './CatalogUpdaterRow';
import { CatalogWindow } from './CatalogWindow';
import { catalogRowActivity, catalogSettingsLock } from './catalogRowActivity';
import { catalogRowWord } from './catalogRowWord';
import { catalogSwitchLine } from './catalogSwitchLine';
import type { captureCatalogMutationOwner } from './captureCatalogMutationOwner';
import { readCatalogSnapshot } from './readCatalogSnapshot';
import { intervalLabel } from './UpdaterIntervalPicker';
import type { useCatalogCommands } from './useCatalogCommands';
import type { CatalogField, useCatalogInlineChanges } from './useCatalogInlineChanges';

type Setter<T> = Dispatch<SetStateAction<T>>;

/**
 * The windows the catalog manager opens over its list — one catalog's card, its update history,
 * the settings of a selection, the recent changes — out of the dialog (070, T056). The dialog
 * keeps which one is open; these draw it, all in one frame (`CatalogWindow`, 091 wave 2b).
 */
export interface CatalogUpdaterWindowsProps {
  teamId: string;
  client: CatalogUpdaterDialogClient;
  /** What every row shares: the card reads its state, its toggles and its actions from it. */
  ctx: CatalogRowContext;
  rows: readonly CatalogRegistryRow[];
  rowsById: ReadonlyMap<string, CatalogRegistryRow>;
  /** The catalogs the settings window was opened for: a filter does not take them out of it. */
  bulkRows: readonly CatalogRegistryRow[];
  onBulkReceipts: (receipts: CatalogBulkUndoReceipt[]) => void;
  mayRun: boolean;
  permissions: TeamPermissions | null | undefined;
  clockOffsetMs: number;
  busyIds: ReadonlySet<string>;
  busyRef: { current: Set<string> };
  inline: ReturnType<typeof useCatalogInlineChanges>;
  commands: ReturnType<typeof useCatalogCommands>;
  owner: ReturnType<typeof captureCatalogMutationOwner>;
  when: (iso: string) => string;
  shortWhen: (iso: string) => string;
  guard: (action: () => void) => void;
  expandedCatalogId: string | null;
  setExpandedCatalogId: Setter<string | null>;
  historyCatalogId: string | null;
  setHistoryCatalogId: Setter<string | null>;
  bulkOpen: boolean;
  setBulkOpen: Setter<boolean>;
  bulkMode: 'all' | 'schedule';
  recentOpen: boolean;
  setRecentOpen: Setter<boolean>;
  recentReturnTarget: { current: { catalogId?: string; field?: CatalogField } | null };
  setEditorDirty: Setter<boolean>;
  setEditorPending: Setter<boolean>;
  setEditorUncertain: Setter<boolean>;
  setReplaceVideoCatalogId: Setter<string | null>;
  listRef: RefObject<HTMLTableElement | null>;
  registryReload: () => void;
  onChanged?: () => void;
  /** The catalogs among these whose re-stitching cannot run in this space (2026-11-25). */
  refuseWithoutRestitch?: (catalogIds: string[]) => Promise<string[]>;
  /** Stop a catalog's running update (072, П5: offered where its settings are locked). */
  stopRow?: (row: CatalogRegistryRow) => void;
}

export function CatalogUpdaterWindows({
  teamId,
  client,
  ctx,
  rows,
  rowsById,
  bulkRows,
  onBulkReceipts,
  mayRun,
  permissions,
  clockOffsetMs,
  busyIds,
  busyRef,
  inline,
  commands,
  owner,
  when,
  shortWhen,
  guard,
  expandedCatalogId,
  setExpandedCatalogId,
  historyCatalogId,
  setHistoryCatalogId,
  bulkOpen,
  setBulkOpen,
  bulkMode,
  recentOpen,
  setRecentOpen,
  recentReturnTarget,
  setEditorDirty,
  setEditorPending,
  setEditorUncertain,
  setReplaceVideoCatalogId,
  listRef,
  registryReload,
  onChanged,
  refuseWithoutRestitch,
  stopRow
}: CatalogUpdaterWindowsProps) {
  const { t } = useI18n();
  const activityOf = (row: CatalogRegistryRow) =>
    catalogRowActivity(row, Date.now() + clockOffsetMs);
  const lockOf = (row: CatalogRegistryRow) => catalogSettingsLock(row, Date.now() + clockOffsetMs);
  const closeBulk = () =>
    guard(() => {
      setBulkOpen(false);
      setEditorDirty(false);
    });
  return (
    <>
      {rows
        .filter(row => row.catalogId === expandedCatalogId || row.catalogId === historyCatalogId)
        .map(row => (
          <div key={row.catalogId}>
            {expandedCatalogId === row.catalogId && permissions && (
              <CatalogCard
                row={row}
                ctx={ctx}
                permissions={permissions}
                busyRef={busyRef}
                onClose={() =>
                  guard(() => {
                    setExpandedCatalogId(null);
                    setEditorDirty(false);
                    // The card was opened from the row's «…» (or its name): focus goes back to the row.
                    if (historyCatalogId === row.catalogId) return;
                    requestAnimationFrame(() => {
                      if (!owner.current()) return;
                      Array.from(
                        listRef.current?.querySelectorAll<HTMLElement>('[data-catalog-id]') ?? []
                      )
                        .find(element => element.dataset.catalogId === row.catalogId)
                        ?.querySelector<HTMLButtonElement>('.team-updater-row-actions button')
                        ?.focus();
                    });
                  })
                }
                onGone={() => {
                  setExpandedCatalogId(null);
                  setEditorDirty(false);
                  // The row goes with the catalog: the focus stays in the manager, not on a body.
                  requestAnimationFrame(() => {
                    if (!owner.current()) return;
                    const frame = listRef.current?.closest<HTMLElement>('[role="dialog"]');
                    if (frame && !frame.contains(document.activeElement))
                      frame
                        .querySelector<HTMLElement>(
                          'input[type="search"], [role="searchbox"], input, button'
                        )
                        ?.focus();
                  });
                }}
                onReplaceVideo={() => setReplaceVideoCatalogId(row.catalogId)}
                onDirtyChange={setEditorDirty}
                stopRow={stopRow}
              />
            )}
            {historyCatalogId === row.catalogId && client.listCatalogUpdateAttempts && (
              <CatalogWindow
                title={t('catalogUpdaterHistory')}
                size="md"
                onClose={() => {
                  setHistoryCatalogId(null);
                  // Opened from the card: the card is still under it and the modal gives the
                  // focus back to the button that opened this one.
                  if (expandedCatalogId === row.catalogId) return;
                  requestAnimationFrame(() => {
                    if (!owner.current()) return;
                    Array.from(
                      listRef.current?.querySelectorAll<HTMLElement>('[data-catalog-id]') ?? []
                    )
                      .find(element => element.dataset.catalogId === row.catalogId)
                      ?.querySelector<HTMLButtonElement>('.team-updater-row-actions button')
                      ?.focus();
                  });
                }}
              >
                <CatalogStatusDetails
                  teamId={teamId}
                  catalogId={row.catalogId}
                  head={
                    <>
                      <CatalogStateLine
                        row={row}
                        teamId={teamId}
                        word={catalogRowWord(row, Date.now() + clockOffsetMs, {
                          queued: ctx.queuedIds.has(row.catalogId),
                          changing: ctx.changingIds?.has(row.catalogId)
                        })}
                        when={when}
                        shortWhen={shortWhen}
                        hideCalm
                        live
                      />
                      {ctx.content?.offers(row) && (
                        <CatalogContentHistory
                          teamId={teamId}
                          row={row}
                          when={shortWhen}
                          store={catalogContentStoreFor(teamId)}
                          reinsert={ctx.reinsert}
                          onChanged={registryReload}
                        />
                      )}
                    </>
                  }
                  currentProfileVersion={row.profile?.version}
                  activeAttemptId={row.activeAttemptId}
                  currentFailureCode={row.lastUpdateError}
                  driveConnection={row.driveConnection}
                  restitchStatus={
                    row.profile && !row.profile.restitch ? 'off' : row.profile?.restitchStatus
                  }
                  restitchBlockedCode={row.profile?.restitchBlockedCode}
                  checkingDelivery={Boolean(row.profile?.reconciliationRequired)}
                  retryDisabled={
                    inline.blocked(row.catalogId) ||
                    busyIds.has(row.catalogId) ||
                    activityOf(row).active ||
                    Boolean(row.profile?.reconciliationRequired) ||
                    row.driveConnection?.state === 'detached'
                  }
                  load={client.listCatalogUpdateAttempts}
                  onRetry={
                    mayRun
                      ? async sourceAttemptId => {
                          if (
                            !owner.current() ||
                            inline.blocked(row.catalogId) ||
                            commands.blocked(row.catalogId) ||
                            busyRef.current.has(row.catalogId)
                          )
                            throw new TeamApiError('WRONG_STATE', false);
                          // A retry re-stitches like a run: refused here, not left to hang.
                          if ((await refuseWithoutRestitch?.([row.catalogId]))?.length)
                            throw new TeamApiError('RESTITCH_INVALID', false);
                          const outcome = await commands.submit([row.catalogId], sourceAttemptId);
                          if (outcome.kind === 'rejected' || outcome.kind === 'unknown')
                            throw outcome.error;
                        }
                      : undefined
                  }
                />
              </CatalogWindow>
            )}
          </div>
        ))}
      {bulkOpen && client.patchCatalogUpdateProfile && (
        <CatalogBulkEditor
          clockOffsetMs={clockOffsetMs}
          mode={bulkMode}
          onClose={closeBulk}
          notice={running =>
            running > 0 && (
              <Alert color="warning">{t('catalogBulkSkippedRunning', { count: running })}</Alert>
            )
          }
          items={bulkRows
            .filter(row => row.profile)
            .map(row => ({
              catalogId: row.catalogId,
              name: row.name,
              profile: row.profile!,
              productCount: row.productCount,
              interval: row.updateInterval,
              locked: lockOf(row)
                ? ('running' as const)
                : inline.blocked(row.catalogId)
                  ? ('saving' as const)
                  : undefined
            }))}
          save={(id, version, patch) =>
            client.patchCatalogUpdateProfile!(teamId, id, version, patch, owner.options())
          }
          read={(id, options) => readCatalogSnapshot(client, teamId, id, options?.signal)}
          onDirtyChange={setEditorDirty}
          onPendingChange={setEditorPending}
          onUncertainChange={setEditorUncertain}
          onReceipts={onBulkReceipts}
          onSaved={() => {
            if (!owner.current()) return;
            registryReload();
            onChanged?.();
          }}
        />
      )}
      {recentOpen && (
        <CatalogWindow
          title={t('catalogIconsRecent')}
          size="md"
          onClose={() => setRecentOpen(false)}
          footer={
            <Button
              size="sm"
              variant="ghost"
              color="neutral"
              className="is-quiet-end"
              onClick={() => {
                recentReturnTarget.current = {};
                inline.clearUndo();
              }}
            >
              {t('catalogIconsClearRecent')}
            </Button>
          }
        >
          <div className="catalog-recent-list">
            {inline.undo.map(entry => {
              const row = rowsById.get(entry.catalogId);
              const invalid = entry.invalid || row?.profile?.version !== entry.version;
              const label =
                entry.field === 'videoVariantCount'
                  ? t('catalogVideoVariationCount')
                  : entry.field === 'growCount'
                    ? t('catalogGrowCountLabel')
                    : entry.field === 'updateInterval' || entry.field === 'schedule'
                      ? t('catalogIconsSchedule')
                      : t(CATALOG_FIELDS.find(item => item.field === entry.field)!.label);
              return (
                <div key={`${entry.catalogId}-${entry.field}`}>
                  <strong>{row?.name ?? t('catalogUpdaterProfileUnknown')}</strong>
                  <span>
                    {label}:{' '}
                    {typeof entry.after === 'number'
                      ? entry.after
                      : entry.field === 'growCount'
                        ? t('catalogGrowCountRandom')
                        : typeof entry.after === 'boolean'
                          ? t(entry.after ? 'catalogUpdaterBulkOn' : 'catalogUpdaterBulkOff')
                          : intervalLabel(
                              typeof entry.after === 'object' && entry.after !== null
                                ? entry.after.interval
                                : entry.after,
                              t
                            )}
                    {entry.along ? ` · ${catalogSwitchLine(entry.along, t)}` : ''}
                  </span>
                  {invalid && <small>{t('catalogIconsUndoInvalid')}</small>}
                  <Button
                    size="sm"
                    variant="ghost"
                    disabled={
                      inline.states[entry.catalogId]?.phase === 'unknown'
                        ? false
                        : invalid || inline.blocked(entry.catalogId) || !mayRun
                    }
                    onClick={() => {
                      recentReturnTarget.current = {
                        catalogId: entry.catalogId,
                        field: entry.field
                      };
                      if (inline.states[entry.catalogId]?.phase === 'unknown')
                        void inline.reconcile(entry.catalogId);
                      else void inline.undoChange(entry);
                    }}
                  >
                    {t(
                      inline.states[entry.catalogId]?.phase === 'unknown'
                        ? 'catalogIconsCheck'
                        : 'catalogIconsUndo'
                    )}
                  </Button>
                </div>
              );
            })}
          </div>
        </CatalogWindow>
      )}
    </>
  );
}
