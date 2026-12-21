import { catalogHasOneVideo, type TeamPermissions } from '@video-compressor/shared';
import { isR2Space } from '../../api/space-storage';
import { TeamApiError, type CatalogRegistryRow } from '../../api/team';
import { Button, Input } from '../../components/ui/index';
import { useEffect, useState } from 'react';
import { useToasts } from '../../components/toast';
import { useI18n } from '../../i18n';
import { CatalogFixButton, catalogCodeMessage } from '../catalogFixActions';
import { teamErrorMessageFor } from '../errors';
import { copyCatalogAddress } from '../product-catalog/copyCatalogAddress';
import { catalogManagerRoute } from '../routes';
import { useCreateTaskForThing } from '../tasks/useCreateTaskForThing';
import { CatalogWindow, ReasonButton } from './CatalogWindow';
import { CatalogIconControls } from './CatalogIconControls';
import { catalogWordKey } from './CatalogRowWordCell';
import { CatalogStateLine } from './CatalogStateLine';
import { CatalogSaveIndicator } from './CatalogSaveIndicator';
import { CatalogVideoCountField, useVideoCountDraft } from './CatalogProfileVideoCount';
import type { CatalogRowContext } from './CatalogUpdaterRow';
import { UpdaterIntervalPicker } from './UpdaterIntervalPicker';
import { catalogRowWord } from './catalogRowWord';
import {
  catalogRowActivity,
  catalogSettingsLock,
  lastSuccess,
  needsVideo
} from './catalogRowActivity';
import { REINSERT_BLOCKER_WORDS } from './reinsert/useCatalogReinsert';
import { catalogVideoLinkPending } from './UpdaterRowActions';
import { useCatalogFileActions } from './useCatalogFileActions';

/** A menu item's reason, where a tooltip can say it. */
const noteText = (note: unknown): string | undefined =>
  typeof note === 'string' ? note : undefined;

/**
 * One catalog's card (091, wave 2b): the one window the catalog's name, the «Catalog card» item
 * of its menu and its address (`?updater=1&catalog=<id>`) all open. From the top: where it is, what
 * it is now, what it updates and when, its video, the file it is, and last, quietly, deleting it.
 *
 * What it changes it saves at once, by the path the row uses; the one thing with a draft — the
 * number of variations — has the one «Save» at the foot of the window.
 */
export function CatalogCard({
  row,
  ctx,
  permissions,
  busyRef,
  onClose,
  onReplaceVideo,
  onDirtyChange,
  stopRow
}: {
  row: CatalogRegistryRow;
  ctx: CatalogRowContext;
  permissions: TeamPermissions;
  busyRef: { current: Set<string> };
  onClose: () => void;
  /** Drive only: the catalog's one video is changed in its own window. */
  onReplaceVideo: () => void;
  /** The variations draft is the one thing here that is not saved at once. */
  onDirtyChange?: (dirty: boolean) => void;
  stopRow?: (row: CatalogRegistryRow) => void;
}) {
  const { t } = useI18n();
  const { push } = useToasts();
  const { teamId, inline } = ctx;
  const profile = row.profile;
  const canPatch = Boolean(profile && ctx.client.patchCatalogUpdateProfile);
  const now = Date.now() + ctx.clockOffsetMs;
  const activity = catalogRowActivity(row, now);
  const lock = catalogSettingsLock(row, now);
  const lockText =
    lock === 'running'
      ? t('catalogLockedWhileRunning')
      : lock === 'checking'
        ? t('catalogLockedWhileChecking')
        : undefined;
  const busy = ctx.busyIds.has(row.catalogId) || inline.blocked(row.catalogId);
  const disabledReason = !ctx.mayRun
    ? t('catalogIconsReadOnly')
    : (lockText ?? (busy || ctx.editorPending ? t('catalogIconsPendingRun') : undefined));
  const word = catalogRowWord(row, now, { queued: ctx.queuedIds.has(row.catalogId) });
  const calmWord = word.word === 'updated' || word.word === 'new';
  const state = inline.states[row.catalogId];
  const files = useCatalogFileActions({
    row,
    teamId,
    permissions,
    storageKind: ctx.storageKind,
    onChanged: ctx.reload,
    onReveal: ctx.onReveal,
    onRename: permissions.edit ? () => ctx.open('rename', row) : undefined
  });
  const { canCreate, create: createTask } = useCreateTaskForThing(teamId, 'catalog');

  const guardWrite = () => {
    if (!ctx.mayRun) throw new TeamApiError('PERMISSION_DENIED', false);
    if (busyRef.current.has(row.catalogId) || inline.blocked(row.catalogId))
      throw new TeamApiError('WRONG_STATE', false);
  };
  const variations = useVideoCountDraft({
    value: profile?.videoVariantCount ?? 1,
    productCount: row.productCount,
    videoCount: profile?.creatives?.length ?? 1,
    disabled: Boolean(disabledReason) || !canPatch,
    onSave: async value => {
      guardWrite();
      await inline.changeFromField(row.catalogId, 'videoVariantCount', value);
    }
  });

  useEffect(() => {
    onDirtyChange?.(variations.dirty);
  }, [variations.dirty]);
  const [creating, setCreating] = useState(false);
  const saving = variations.pending || state?.phase === 'pending';

  const next = row.nextRunAt
    ? Date.parse(row.nextRunAt) <= now
      ? t('catalogIconsWaiting')
      : ctx.shortWhen(row.nextRunAt)
    : t('catalogIconsNextUnknown');
  const updatedAt = lastSuccess(row);
  const sheetOpen = () => window.open(row.sheetUrl, '_blank', 'noopener,noreferrer');
  const download = files.feed ? files.entries.get('download') : undefined;

  const fileButton = (id: string, label?: string) => {
    const entry = files.entries.get(id);
    if (!entry) return null;
    return (
      <ReasonButton
        key={id}
        size="sm"
        variant="outline"
        color="neutral"
        disabled={entry.disabled}
        reason={noteText(entry.note)}
        onClick={() => entry.onSelect?.()}
      >
        {label ?? entry.label}
      </ReasonButton>
    );
  };

  const reinsertOffered = ctx.reinsert?.offers(row) ?? false;
  const reinsertState = reinsertOffered ? (ctx.reinsert?.stateOf(row) ?? null) : null;
  const reinsertHeld = reinsertOffered ? (ctx.reinsert?.blockerOf(row) ?? null) : null;
  // Busy, the catalog says what holds it, in the word the row uses for it.
  const reinsertNote = lock
    ? t(catalogWordKey(word.word))
    : reinsertHeld && !reinsertState
      ? t(REINSERT_BLOCKER_WORDS[reinsertHeld])
      : undefined;
  const addVideo = ctx.mayRun && !lock && catalogVideoLinkPending(row);
  const replaceVideo =
    permissions.edit &&
    ctx.mayRun &&
    !isR2Space(teamId) &&
    (!profile || catalogHasOneVideo(profile));
  const trash = files.entries.get('trash');
  const stopOffered = lock === 'running' && activity.stop === 'round' && ctx.mayRun && stopRow;

  return (
    <CatalogWindow
      title={row.name}
      size="md"
      onClose={onClose}
      closeDisabled={saving}
      footer={
        trash || variations.dirty ? (
          <>
            {trash && (
              <ReasonButton
                size="sm"
                variant="ghost"
                color="error"
                className="is-quiet-end"
                disabled={trash.disabled}
                reason={noteText(trash.note)}
                onClick={() => trash.onSelect?.()}
              >
                {t('catalogMenuDelete')}
              </ReasonButton>
            )}
            {variations.dirty && (
              <>
                <Button
                  color="neutral"
                  variant="ghost"
                  disabled={variations.pending}
                  onClick={variations.reset}
                >
                  {t('teamCancel')}
                </Button>
                <Button
                  color="primary"
                  disabled={!variations.canSave}
                  loading={variations.pending}
                  onClick={() => void variations.save()}
                >
                  {t('catalogUpdaterSaveShort')}
                </Button>
              </>
            )}
          </>
        ) : undefined
      }
    >
      <section className="catalog-card-section" aria-label={t('catalogCardAddress')}>
        <h3>{t('catalogCardAddress')}</h3>
        <div className="catalog-card-line">
          <div className="min-w-0 flex-1">
            <Input
              aria-label={t('catalogCardAddress')}
              value={row.sheetUrl}
              readOnly
              spellCheck={false}
              onFocus={event => event.currentTarget.select()}
            />
          </div>
          <Button
            size="sm"
            variant="outline"
            color="neutral"
            disabled={!row.sheetUrl?.trim()}
            onClick={() =>
              void copyCatalogAddress({ url: row.sheetUrl, feed: files.feed }, { push, t })
            }
          >
            {t('productCatalogCopyLink')}
          </Button>
          <ReasonButton
            size="sm"
            variant="outline"
            color="neutral"
            disabled={download ? download.disabled : !row.sheetUrl?.trim()}
            reason={noteText(download?.note)}
            onClick={() => (download ? download.onSelect?.() : sheetOpen())}
          >
            {t(files.feed ? 'catalogIconsDownloadSheet' : 'catalogIconsOpenSheet')}
          </ReasonButton>
        </div>
      </section>

      <section className="catalog-card-section" aria-label={t('catalogCardState')}>
        <h3>{t('catalogCardState')}</h3>
        <CatalogStateLine
          row={row}
          teamId={teamId}
          word={word}
          when={ctx.when}
          shortWhen={ctx.shortWhen}
          hideCalm
          after={
            <>
              {ctx.client.listCatalogUpdateAttempts && (
                <Button
                  size="sm"
                  variant="ghost"
                  color="neutral"
                  onClick={() => ctx.open('history', row)}
                >
                  {t('catalogUpdaterHistory')}
                </Button>
              )}
              {stopOffered && (
                <Button size="sm" variant="outline" color="neutral" onClick={() => stopRow(row)}>
                  {t('catalogStopUpdate')}
                </Button>
              )}
            </>
          }
        >
          {updatedAt && (
            <span className="text-ink-muted">
              {t('catalogCardUpdatedAt', { date: ctx.when(updatedAt) })}
            </span>
          )}
          {row.updateInterval && calmWord && (
            <span
              className="text-ink-muted"
              title={row.nextRunAt ? ctx.when(row.nextRunAt) : undefined}
            >
              {t('catalogCardNextAt', { date: next })}
            </span>
          )}
        </CatalogStateLine>
      </section>

      {profile && (
        <section className="catalog-card-section" aria-label={t('catalogCardUpdates')}>
          <div className="catalog-card-line">
            <h3>{t('catalogCardUpdates')}</h3>
            <CatalogSaveIndicator state={state} />
          </div>
          <CatalogIconControls
            labeled
            profile={profile}
            restitchProgress={row.restitchProgress}
            updatePending={row.updatePending}
            restitching={row.updatePending && row.updateStage === 'restitching'}
            name={row.name}
            state={state}
            disabledReason={disabledReason}
            onChange={(field, value) => ctx.changeField(row, field, value)}
            onReadiness={ctx.reload}
            videoR2={ctx.videoR2For(row.catalogId, lockText, profile.creativeKind)}
            onGrowCount={async value => {
              guardWrite();
              const confirmed = await inline.change(row.catalogId, 'growCount', value);
              if (!confirmed) throw new TeamApiError('PROCESS_RESULT_UNCERTAIN', true);
            }}
          />
          <div className="catalog-card-line">
            <span>{t('catalogUpdaterWhen')}</span>
            <UpdaterIntervalPicker
              clockOffsetMs={ctx.clockOffsetMs}
              value={row.updateInterval}
              label={t('catalogUpdaterIntervalFor', { name: row.name })}
              disabled={Boolean(disabledReason) || !canPatch}
              nextLabel={row.updateInterval ? next : undefined}
              nextTitle={row.nextRunAt ? ctx.when(row.nextRunAt) : undefined}
              schedule={profile.schedule}
              nextRunAt={row.nextRunAt}
              onSaveSchedule={(interval, schedule) => ctx.saveSchedule(row, interval, schedule)}
              onChange={value => ctx.changeField(row, 'updateInterval', value)}
            />
          </div>
          {needsVideo(row) && profile.restitchStatus === 'blocked' && (
            // The way on follows the code (072, П5): a refused re-stitch goes to its settings, a
            // computer that is gone to background work, Drive to Drive.
            <div className="catalog-card-line">
              <span className="catalog-result-attention">
                {t('catalogIconsReadinessWarning')}{' '}
                {profile.restitchBlockedCode && catalogCodeMessage(profile.restitchBlockedCode, t)}
              </span>
              <CatalogFixButton
                teamId={teamId}
                code={profile.restitchBlockedCode ?? 'RESTITCH_INVALID'}
                onRepaired={ctx.reload}
                catalogUrl={row.sheetUrl}
              />
            </div>
          )}
          {state && ['error', 'conflict', 'unknown'].includes(state.phase) && (
            <div className="catalog-row-error catalog-card-line" role="alert">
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
                    ? void inline.reconcile(row.catalogId)
                    : ctx.changeField(row, state.field, state.intended)
                }
              >
                {t(state.phase === 'unknown' ? 'catalogIconsCheck' : 'catalogIconsRetryIntent')}
              </Button>
            </div>
          )}
        </section>
      )}

      <section className="catalog-card-section" aria-label={t('catalogCardVideo')}>
        <h3>{t('catalogCardVideo')}</h3>
        {profile && profile.creativeKind !== 'image' && (
          <CatalogVideoCountField draft={variations} />
        )}
        <div className="catalog-card-line">
          {reinsertOffered && (
            <>
              <Button
                size="sm"
                variant="outline"
                color="neutral"
                disabled={Boolean(reinsertNote)}
                onClick={() => ctx.reinsert?.open(row)}
              >
                {t('catalogReinsertAction')}
              </Button>
              {reinsertNote && <span className="text-ink-muted">{reinsertNote}</span>}
            </>
          )}
          {addVideo && (
            <Button
              size="sm"
              variant="outline"
              color="neutral"
              onClick={() => ctx.open('publication', row)}
            >
              {t('catalogPublicationTitle')}
            </Button>
          )}
          {replaceVideo && (
            <Button
              size="sm"
              variant="outline"
              color="neutral"
              disabled={ctx.editorPending}
              onClick={onReplaceVideo}
            >
              {t('catalogReplaceVideoTitle')}
            </Button>
          )}
        </div>
      </section>

      <section className="catalog-card-section" aria-label={t('catalogCardFile')}>
        <h3>{t('catalogCardFile')}</h3>
        <div className="catalog-card-line">
          {fileButton('rename', t('catalogMenuRename'))}
          {fileButton('tags')}
          {fileButton('note')}
          {fileButton('move')}
          {fileButton('showInFolder', t('catalogMenuShowInFolder'))}
          {fileButton('addToTask')}
          {canCreate && (
            <Button
              size="sm"
              variant="outline"
              color="neutral"
              loading={creating}
              onClick={() => {
                if (creating) return;
                setCreating(true);
                void createTask({
                  name: row.name,
                  address: new URL(
                    catalogManagerRoute(teamId, row.catalogId),
                    window.location.origin
                  ).href
                }).finally(() => setCreating(false));
              }}
            >
              {t('materialActionCreateTask')}
            </Button>
          )}
        </div>
      </section>
      {files.dialogs}
    </CatalogWindow>
  );
}
