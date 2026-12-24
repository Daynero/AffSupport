import { Fragment, useEffect, useRef } from 'react';
import { Button, Card, Badge, Empty } from '../../components/ui/index';
import { useI18n, type TranslationKey } from '../../i18n';
import type { launchApi } from '../../api/launches';
export type LaunchHistoryRow =
  | Awaited<ReturnType<typeof launchApi.history>>[number]
  | Awaited<ReturnType<typeof launchApi.draftSnapshots>>[number];
export function LaunchHistory({
  rows,
  editable,
  disabled,
  confirming,
  changes,
  unsaved,
  decisionBusy,
  savePending,
  onView,
  onRestore,
  onSave,
  onDiscard,
  onCancel
}: {
  rows: LaunchHistoryRow[];
  editable: boolean;
  disabled: boolean;
  /** The row whose restore waits for a yes. */
  confirming: string | null;
  /** The fields the restore asked for would change. */
  changes: TranslationKey[];
  /** Edits on screen that are not saved yet. */
  unsaved: boolean;
  decisionBusy: boolean;
  savePending: boolean;
  onView: (id: string) => void;
  onRestore: (row: LaunchHistoryRow) => void;
  onSave: () => void;
  onDiscard: () => void;
  onCancel: () => void;
}) {
  const { t, language } = useI18n();
  // Asked for at a row far down the list, the question comes to that row and takes the focus.
  const confirmationRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (confirming === null) return;
    confirmationRef.current?.focus({ preventScroll: true });
    confirmationRef.current?.scrollIntoView?.({ behavior: 'smooth', block: 'nearest' });
  }, [confirming]);
  const confirmation = confirming !== null && (
    <div ref={confirmationRef} tabIndex={-1}>
      <Card role="section" title={t('launchesRestore')}>
        <p>
          {changes.length > 0
            ? t('launchesRestoreChanges', {
                fields: changes.map(label => t(label)).join(', ')
              })
            : t('launchesRestoreSame')}
        </p>
        {unsaved && <p>{t('launchesRestoreUnsaved')}</p>}
        <div className="flex flex-wrap gap-2">
          {(unsaved || savePending || changes.length > 0) && (
            <Button variant="success" disabled={!editable || decisionBusy} onClick={onSave}>
              {t(unsaved || savePending ? 'launchesSaveRestore' : 'launchesRestore')}
            </Button>
          )}
          {(unsaved || savePending) && (
            <Button
              variant="ghost"
              disabled={!editable || decisionBusy || savePending}
              onClick={onDiscard}
            >
              {t('launchesDiscardRestore')}
            </Button>
          )}
          <Button variant="ghost" disabled={decisionBusy || savePending} onClick={onCancel}>
            {t('launchesCancel')}
          </Button>
        </div>
      </Card>
    </div>
  );
  return (
    <>
      {!rows.some(row => row.id === confirming) && confirmation}
      {rows.length === 0 && <Empty size="sm" title={t('launchesHistoryEmpty')} />}
      {rows.map(row => {
        const date = new Date(row.createdAt);
        const label = Number.isFinite(date.getTime())
          ? new Intl.DateTimeFormat(language, { dateStyle: 'short', timeStyle: 'short' }).format(
              date
            )
          : '—';
        return (
          <Fragment key={row.id}>
            <div className="flex flex-wrap gap-2">
              {row.kind === 'draft' ? (
                <>
                  <Button variant="ghost" disabled>
                    {label}
                  </Button>
                  <Badge color="neutral">{t('launchesDraft')}</Badge>
                </>
              ) : (
                <>
                  <Button
                    variant="ghost"
                    disabled={disabled || (row.kind === 'generated' && row.state !== 'succeeded')}
                    onClick={() => onView(row.id)}
                  >
                    #{row.revisionNo} · {label}
                  </Button>
                  <Badge
                    color={
                      row.kind === 'manual' || row.state === 'succeeded' ? 'success' : 'warning'
                    }
                  >
                    {t(
                      row.kind === 'manual'
                        ? 'launchesManual'
                        : row.state === 'succeeded'
                          ? 'launchesReady'
                          : row.state === 'canceled'
                            ? 'teamOperationCanceled'
                            : 'launchesNeedsAttention'
                    )}
                  </Badge>
                </>
              )}
              {editable && (
                <Button color="neutral" disabled={disabled} onClick={() => onRestore(row)}>
                  {t('launchesRestore')}
                </Button>
              )}
            </div>
            {row.id === confirming && confirmation}
          </Fragment>
        );
      })}
    </>
  );
}
