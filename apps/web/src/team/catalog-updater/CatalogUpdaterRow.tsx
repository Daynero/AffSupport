import { TeamApiError } from '../../api/team';
import type { ReactNode } from 'react';
import { Check, LoaderCircle, RefreshCw, RotateCcw, Settings, Square } from 'lucide-react';
import type {
  CatalogUpdateSchedule,
  TeamAnalyticsStorage,
  TeamPermissions
} from '@video-compressor/shared';
import type { CatalogRegistryRow, CatalogUpdaterInterval } from '../../api/team';
import { Alert, Button, Checkbox, IconButton } from '../../components/ui/index';
import { ICON_SIZE, ICON_STROKE } from '../../components/icons';
import { useI18n } from '../../i18n';
import { teamErrorMessageFor } from '../errors';
import { CatalogFixButton } from '../catalogFixActions';
import { CatalogBackgroundStalledNote } from './CatalogBackgroundStalledNote';
import {
  catalogDriveStanding,
  catalogRowActivity,
  catalogSettingsLock,
  catalogVideosAutoStopped,
  catalogVideosStoppable
} from './catalogRowActivity';
import { CatalogIconControls } from './CatalogIconControls';
import { CatalogIdentity } from './CatalogIdentity';
import { CatalogProgressRow } from './CatalogProgressRow';
import { CatalogCopyAddressButton } from './CatalogCopyAddressButton';
import { CatalogRowWordCell } from './CatalogRowWordCell';
import { catalogRowWord } from './catalogRowWord';
import { CatalogRowPublicationNote } from './CatalogRowPublicationNote';
import type { CatalogUpdaterDialogClient } from './CatalogUpdaterDialog';
import { catalogNameParts } from './catalogRowState';
import { UpdaterIntervalPicker } from './UpdaterIntervalPicker';
import { UpdaterRowActions } from './UpdaterRowActions';
import type { CatalogField, useCatalogInlineChanges, Value } from './useCatalogInlineChanges';
import type { CatalogReinsertBlocker } from '../../api/space-storage';
import {
  REINSERT_BLOCKER_WORDS,
  REINSERT_ROW_WORDS,
  type CatalogPreviousVideo,
  type ReinsertRowState
} from './reinsert/useCatalogReinsert';

/** What every row of the manager shares, built once per render of the list (070, T056). */
export interface CatalogRowContext {
  teamId: string;
  client: CatalogUpdaterDialogClient;
  mayRun: boolean;
  permissions: TeamPermissions | null | undefined;
  storageKind: TeamAnalyticsStorage | null;
  clockOffsetMs: number;
  editorPending: boolean;
  busyIds: ReadonlySet<string>;
  /** Rows just asked to update, before the server has answered (091): they read «У черзі». */
  queuedIds: ReadonlySet<string>;
  inline: ReturnType<typeof useCatalogInlineChanges>;
  when: (iso: string) => string;
  shortWhen: (iso: string) => string;
  createdDate: Intl.DateTimeFormat;
  changeField: (row: CatalogRegistryRow, field: CatalogField, value: Value) => void;
  saveSchedule: (
    row: CatalogRegistryRow,
    interval: CatalogUpdaterInterval | null,
    schedule: CatalogUpdateSchedule | null
  ) => Promise<void>;
  videoR2For: (
    catalogId: string,
    locked?: string,
    kind?: 'video' | 'image'
  ) => Parameters<typeof CatalogIconControls>[0]['videoR2'];
  onReveal?: (row: CatalogRegistryRow) => void;
  /** Everything a row opens, run or stops — the dialog owns the windows. */
  open: (
    what: 'configure' | 'history' | 'rename' | 'publication' | 'videoCatalogs',
    row: CatalogRegistryRow
  ) => void;
  run: (row: CatalogRegistryRow) => void;
  stop: (row: CatalogRegistryRow) => void;
  /**
   * This catalog's re-stitching cannot run: the space has both screens off, and a run, a schedule
   * or the server's own round was refused for it (2026-11-25). The row says so, with the way there.
   */
  restitchOff: (row: CatalogRegistryRow) => boolean;
  openRestitchSettings: () => void;
  reload: () => void;
  /**
   * 088 «Replace inserts», where this person may use it on this computer: which catalogs offer
   * it, what holds one, the word the row shows while its video is made, reviewed or replaced,
   * and the window on that video. And «Swap video» (088 / 091), which needs no app on this
   * computer: whether the space has it, which catalogs offer it, the video a catalog showed
   * before, and the window on these catalogs taking another video.
   */
  reinsert?: {
    offers: (row: CatalogRegistryRow) => boolean;
    blockerOf: (row: CatalogRegistryRow) => CatalogReinsertBlocker | null;
    stateOf: (row: CatalogRegistryRow) => ReinsertRowState;
    open: (row: CatalogRegistryRow) => void;
    swapAvailable: boolean;
    swapOffers: (row: CatalogRegistryRow) => boolean;
    previousVideoOf: (row: CatalogRegistryRow) => CatalogPreviousVideo | null;
    openSwap: (
      rows: readonly CatalogRegistryRow[],
      replacement: { materialId: string; name: string }
    ) => void;
  };
}

/**
 * A word in the row that opens what it is about — the run's history, the catalog's settings.
 * The inventory's link button (070, T056): it was a bare `<button>` styled to look like text.
 */
function OutcomeButton({
  quiet = false,
  title,
  onClick,
  children
}: {
  quiet?: boolean;
  title?: string;
  onClick: () => void;
  children: ReactNode;
}) {
  return (
    <Button
      color={quiet ? 'neutral' : 'warning'}
      variant="link"
      size="xs"
      className="catalog-outcome-details"
      title={title}
      onClick={onClick}
    >
      {children}
    </Button>
  );
}

/** One catalog in the manager's list, out of the dialog (070, T056). */
export function CatalogUpdaterRow({
  row,
  ctx,
  selected,
  duplicateName,
  onToggle
}: {
  row: CatalogRegistryRow;
  ctx: CatalogRowContext;
  selected: boolean;
  /** Another catalog has the same name: the row says where this one lives. */
  duplicateName: boolean;
  onToggle: () => void;
}) {
  const { t } = useI18n();
  const actions = {
    configure: () => ctx.open('configure', row),
    history: () => ctx.open('history', row),
    rename: () => ctx.open('rename', row),
    publication: () => ctx.open('publication', row),
    videoCatalogs: () => ctx.open('videoCatalogs', row),
    run: () => ctx.run(row),
    stop: () => ctx.stop(row),
    reload: ctx.reload
  };
  const busy = ctx.busyIds.has(row.catalogId) || ctx.inline.blocked(row.catalogId);
  const restitchOff = ctx.restitchOff(row);
  // 072 П5: one answer for the button, the lock, the bar and its motion.
  const activity = catalogRowActivity(row, Date.now() + ctx.clockOffsetMs);
  const lock = catalogSettingsLock(row, Date.now() + ctx.clockOffsetMs);
  const runningLock =
    lock === 'running'
      ? t('catalogLockedWhileRunning')
      : lock === 'checking'
        ? t('catalogLockedWhileChecking')
        : undefined;
  const otherFolder =
    catalogDriveStanding(row) === 'other_folder'
      ? t('catalogOtherFolderRunHint', { folder: row.driveConnection?.folderName ?? '' })
      : undefined;
  const now = Date.now() + ctx.clockOffsetMs;
  const queued = ctx.queuedIds.has(row.catalogId);
  const word = catalogRowWord(row, now, { queued });
  const state = ctx.inline.states[row.catalogId];
  const next = row.nextRunAt
    ? Date.parse(row.nextRunAt) <= Date.now() + ctx.clockOffsetMs
      ? t('catalogIconsWaiting')
      : ctx.shortWhen(row.nextRunAt)
    : t('catalogIconsNextUnknown');
  const disabledReason = !ctx.mayRun
    ? t('catalogIconsReadOnly')
    : (runningLock ?? (busy || ctx.editorPending ? t('catalogIconsPendingRun') : undefined));
  // A press the server has not answered yet reads as work waiting, with a stop that cannot act.
  const queuedOnly = word.word === 'queued' && !activity.active;
  const showStop = activity.active || queuedOnly;
  // The first videos can be stopped from the row (2026-12-04): handed to a computer that was gone,
  // they stood with a disabled stop and every control locked until the owner was asked.
  const stopsVideos =
    activity.stop === 'videos' &&
    catalogVideosStoppable(row) &&
    Boolean(ctx.client.cancelCatalogInitialVideo);
  const autoStopped = activity.active ? null : catalogVideosAutoStopped(row);
  const reinsertOffered = ctx.reinsert?.offers(row) ?? false;
  // A swap's state is the server's: the row says it with or without the app on this computer.
  const reinsertState =
    reinsertOffered || ctx.reinsert?.swapOffers(row) ? (ctx.reinsert?.stateOf(row) ?? null) : null;
  const reinsertHeld = reinsertOffered ? (ctx.reinsert?.blockerOf(row) ?? null) : null;
  return (
    <CatalogProgressRow
      row={row}
      motion={activity.motion}
      data-catalog-id={row.catalogId}
      onClick={event => {
        if (!ctx.mayRun || !(event.target instanceof Element)) return;
        if (!event.currentTarget.contains(event.target)) return;
        if (
          event.target.closest(
            'button, a, input, label, select, textarea, [role="button"], [role="checkbox"], [contenteditable="true"]'
          )
        )
          return;
        onToggle();
      }}
      className={selected ? 'is-selected' : undefined}
    >
      <td>
        {ctx.mayRun && (
          <Checkbox
            className="catalog-selection-check"
            checked={selected}
            aria-label={t('catalogUpdaterSelectFor', { name: row.name })}
            onChange={onToggle}
          />
        )}
      </td>
      <td className="catalog-name-cell">
        <div className="catalog-name-line">
          <span className="catalog-name-primary">
            <CatalogIdentity
              name={row.name}
              previousNames={row.nameAliases}
              parts={catalogNameParts(row.name)}
              context={`${row.videoName} · ${row.folderName ?? t('catalogUpdaterSpaceRoot')}`}
              sheetUrl={row.sheetUrl}
              onConfigure={actions.configure}
              configureLocked={runningLock}
              onRename={ctx.permissions?.edit ? actions.rename : undefined}
            />
            <span
              className="catalog-save-indicator"
              role="status"
              data-phase={state?.phase}
              aria-label={
                state?.phase === 'pending'
                  ? t('catalogIconsSaving')
                  : state?.phase === 'saved'
                    ? t('catalogIconsSaved')
                    : undefined
              }
              title={
                state?.phase === 'pending'
                  ? t('catalogIconsSaving')
                  : state?.phase === 'saved'
                    ? t('catalogIconsSaved')
                    : undefined
              }
            >
              {state?.phase === 'pending' ? (
                <LoaderCircle
                  size={16}
                  strokeWidth={ICON_STROKE}
                  className="is-spinning"
                  aria-hidden="true"
                />
              ) : state?.phase === 'saved' ? (
                <Check size={16} strokeWidth={ICON_STROKE} aria-hidden="true" />
              ) : null}
            </span>
          </span>
          {Number.isFinite(Date.parse(row.createdAt)) ? (
            <time
              className="catalog-created-at"
              dateTime={row.createdAt}
              aria-label={t('catalogCreatedOn', { date: ctx.when(row.createdAt) })}
              title={t('catalogCreatedOn', { date: ctx.when(row.createdAt) })}
            >
              {ctx.createdDate.format(new Date(row.createdAt))}
            </time>
          ) : (
            <span className="catalog-created-at" title={t('catalogUpdaterUnknownTime')}>
              —
            </span>
          )}
        </div>
        {duplicateName && (
          <small
            title={`${row.videoName} · ${row.folderName ?? t('catalogUpdaterSpaceRoot')} · ${row.catalogId}`}
          >
            {row.folderName ?? row.videoName} · {row.catalogId.slice(-6)}
          </small>
        )}
        {reinsertState && (
          // The window can be closed while the video is made: the row says where it stands, and
          // a press opens the window on it again.
          <OutcomeButton quiet onClick={() => ctx.reinsert?.open(row)}>
            {t(REINSERT_ROW_WORDS[reinsertState])}
          </OutcomeButton>
        )}
        {row.videoPublication && (
          <CatalogRowPublicationNote
            publication={row.videoPublication}
            onOpen={ctx.mayRun ? actions.publication : undefined}
          />
        )}
        {!restitchOff && (activity.motion === 'problem' || activity.motion === 'stalled') && (
          // 072 П5: work that stands says why — now in the word's tooltip and the history — and
          // keeps the way on: the button that repairs it (091).
          <div className="catalog-row-problem">
            {activity.motion === 'stalled' ? (
              <CatalogBackgroundStalledNote teamId={ctx.teamId} onRetried={actions.reload} />
            ) : (
              <CatalogFixButton
                teamId={ctx.teamId}
                code={activity.code}
                onRepaired={actions.reload}
                catalogUrl={row.sheetUrl}
              />
            )}
          </div>
        )}
        {!restitchOff && autoStopped && (
          // The server stopped videos no computer was going to make: the row says so, with the
          // way on — run them again — instead of leaving a catalog that silently has no video.
          <div className="catalog-row-problem">
            {ctx.mayRun && (
              // An update makes videos only when the catalog's profile re-stitches (a fifth of
              // the catalogs created with re-stitch had it off): otherwise the way on is the
              // settings, not a run that would change nothing here.
              <Button
                size="sm"
                color="neutral"
                disabled={busy || ctx.editorPending || Boolean(otherFolder)}
                onClick={() => void (row.profile?.restitch ? actions.run() : actions.configure())}
              >
                {row.profile?.restitch ? t('catalogVideosRunAgain') : t('catalogUpdaterConfigure')}
              </Button>
            )}
          </div>
        )}
        {restitchOff && (
          <Alert
            color="warning"
            live="alert"
            className="catalog-row-restitch-off"
            action={
              <Button size="sm" color="neutral" onClick={ctx.openRestitchSettings}>
                {t('catalogOpenRestitchSettings')}
              </Button>
            }
          >
            {t('catalogRestitchOff')}
          </Alert>
        )}
        {state && ['error', 'conflict', 'unknown'].includes(state.phase) && (
          <div className="catalog-row-error" role="alert">
            {state.phase === 'unknown'
              ? t('catalogIconsUnknown')
              : state.phase === 'conflict'
                ? t('catalogIconsConflict')
                : teamErrorMessageFor({ code: state.code }, t)}
            <Button
              size="sm"
              variant="ghost"
              onClick={() =>
                state.phase === 'unknown'
                  ? void ctx.inline.reconcile(row.catalogId)
                  : ctx.changeField(row, state.field, state.intended)
              }
            >
              {t(state.phase === 'unknown' ? 'catalogIconsCheck' : 'catalogIconsRetryIntent')}
            </Button>
          </div>
        )}
      </td>
      <td className="catalog-word-cell">
        <CatalogRowWordCell
          row={row}
          word={word}
          when={ctx.when}
          shortWhen={ctx.shortWhen}
          onPress={
            word.action === 'configure'
              ? actions.configure
              : ctx.client.listCatalogUpdateAttempts
                ? actions.history
                : undefined
          }
        />
      </td>
      <td>
        {row.profile ? (
          <CatalogIconControls
            profile={row.profile}
            restitchProgress={row.restitchProgress}
            updatePending={row.updatePending}
            restitching={row.updatePending && row.updateStage === 'restitching'}
            name={row.name}
            state={state}
            disabledReason={disabledReason}
            onChange={(field, value) => ctx.changeField(row, field, value)}
            onReadiness={runningLock ? undefined : actions.configure}
            videoR2={ctx.videoR2For(row.catalogId, runningLock, row.profile?.creativeKind)}
            onGrowCount={async value => {
              if (!ctx.mayRun) throw new TeamApiError('PERMISSION_DENIED', false);
              if (busy) throw new TeamApiError('WRONG_STATE', false);
              const confirmed = await ctx.inline.change(row.catalogId, 'growCount', value);
              if (!confirmed) throw new TeamApiError('PROCESS_RESULT_UNCERTAIN', true);
            }}
          />
        ) : (
          <small>{t('catalogUpdaterProfileUnknown')}</small>
        )}
      </td>
      <td className="catalog-schedule-cell">
        <UpdaterIntervalPicker
          clockOffsetMs={ctx.clockOffsetMs}
          value={row.updateInterval}
          label={t('catalogUpdaterIntervalFor', { name: row.name })}
          disabled={
            Boolean(disabledReason) || !row.profile || !ctx.client.patchCatalogUpdateProfile
          }
          nextLabel={row.updateInterval ? next : undefined}
          nextTitle={row.nextRunAt ? ctx.when(row.nextRunAt) : undefined}
          schedule={row.profile?.schedule}
          nextRunAt={row.nextRunAt}
          onSaveSchedule={(interval, schedule) => ctx.saveSchedule(row, interval, schedule)}
          onChange={value => ctx.changeField(row, 'updateInterval', value)}
        />
      </td>
      <td>
        <div className="catalog-row-actions">
          <CatalogCopyAddressButton row={row} teamId={ctx.teamId} />
          {ctx.mayRun && (
            <IconButton
              // Run and stop are different buttons: a native tooltip already on
              // screen would go on saying "Stop this update" over the run button.
              // Stop shows for any work the row shows (072, П5): a catalog whose videos or
              // delivery check were under way showed progress beside «run».
              // One element for run, retry and stop: a press that swaps it would drop the focus.
              color={showStop ? 'error' : 'neutral'}
              variant={showStop ? 'soft' : 'ghost'}
              data-setting-save={
                state?.phase === 'pending' &&
                !ctx.busyIds.has(row.catalogId) &&
                !ctx.editorPending &&
                !row.profile?.reconciliationRequired
                  ? 'true'
                  : undefined
              }
              label={
                !showStop
                  ? (otherFolder ??
                    t(
                      word.action === 'retry'
                        ? 'catalogRetryFor'
                        : word.action === 'configure'
                          ? 'catalogConfigureFor'
                          : 'catalogUpdaterNowFor',
                      { name: row.name }
                    ))
                  : queuedOnly
                    ? t('catalogUpdaterCancelUpdate', { name: row.name })
                    : activity.stop === 'round'
                      ? t('catalogUpdaterCancelUpdate', { name: row.name })
                      : activity.stop === 'verifying'
                        ? t('catalogStopVerifyingHint')
                        : stopsVideos
                          ? t('catalogStopVideosAction')
                          : row.videoGeneration?.state === 'cancel_requested'
                            ? t('catalogStopVideosHint')
                            : t('catalogStopVideosNotYours')
              }
              disabled={
                ctx.editorPending ||
                ctx.inline.blocked(row.catalogId) ||
                (showStop
                  ? queuedOnly
                    ? false
                    : activity.stop === 'round'
                      ? !ctx.client.cancelCatalogUpdate
                      : !stopsVideos
                  : Boolean(row.profile?.reconciliationRequired) || Boolean(otherFolder))
              }
              // A press that is already being answered is held, not disabled: a disabled button
              // drops the focus of the person who just pressed it.
              aria-disabled={queuedOnly || ctx.busyIds.has(row.catalogId) || undefined}
              onClick={() => {
                if (queuedOnly || ctx.busyIds.has(row.catalogId)) return;
                if (showStop) void actions.stop();
                else if (word.action === 'configure') actions.configure();
                else void actions.run();
              }}
            >
              {showStop ? (
                <Square size={ICON_SIZE} strokeWidth={ICON_STROKE} aria-hidden="true" />
              ) : word.action === 'configure' ? (
                <Settings size={ICON_SIZE} strokeWidth={ICON_STROKE} aria-hidden="true" />
              ) : word.action === 'retry' ? (
                <RotateCcw size={ICON_SIZE} strokeWidth={ICON_STROKE} aria-hidden="true" />
              ) : (
                <RefreshCw size={ICON_SIZE} strokeWidth={ICON_STROKE} aria-hidden="true" />
              )}
            </IconButton>
          )}
          {ctx.permissions && (
            <UpdaterRowActions
              storageKind={ctx.storageKind}
              row={row}
              teamId={ctx.teamId}
              permissions={ctx.permissions}
              lockedReason={runningLock}
              onPublication={ctx.mayRun ? actions.publication : undefined}
              onChanged={actions.reload}
              onRename={ctx.permissions.edit ? actions.rename : undefined}
              onReveal={ctx.onReveal}
              onConfigure={row.profile ? actions.configure : undefined}
              onHistory={ctx.client.listCatalogUpdateAttempts ? actions.history : undefined}
              onVideoCatalogs={actions.videoCatalogs}
              onReinsert={reinsertOffered ? () => ctx.reinsert?.open(row) : undefined}
              reinsertNote={
                reinsertHeld && !reinsertState ? t(REINSERT_BLOCKER_WORDS[reinsertHeld]) : undefined
              }
            />
          )}
        </div>
      </td>
    </CatalogProgressRow>
  );
}
