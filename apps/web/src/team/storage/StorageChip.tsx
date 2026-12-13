import { DRIVE_SYNC_ENABLED } from '../../api/space-storage';
import { useId, useRef, useState } from 'react';
import {
  CircleAlert,
  CircleCheck,
  Clock3,
  FolderSync,
  Image,
  RefreshCw,
  Settings2
} from 'lucide-react';
import { ICON_SIZE, ICON_STROKE } from '../../components/icons';
import type {
  CatalogCoverageState,
  CatalogNextAction,
  StorageHealth,
  TeamStorageAttentionReason
} from '@video-compressor/shared';
import { Modal } from '../../components/Modal';
import { useToasts } from '../../components/toast';
import { useI18n, type TranslationKey } from '../../i18n';
import { internalLink } from '../../lib/navigation';
import { teamErrorMessageFor } from '../errors';
import { useOptionalBackgroundRender } from '../explorer/BackgroundRenderProvider';
import type { DriveRootResult } from '../../api/team';
import { rememberDriveAuthorization } from '../drive/authorizationReturn';
import { WorkspaceChip, type ChipTone } from '../workspace/WorkspaceChip';
import {
  Alert,
  Button,
  PermissionState,
  Separator,
  Switch,
  uiClasses
} from '../../components/ui/index';

/**
 * One chip, one state, on every team screen (011, FR-031). Click for the
 * detail: what is happening, who can fix it, and the one action that does.
 */
export interface StorageChipClient {
  resyncDrive?: (teamId: string) => Promise<unknown>;
  startDriveOAuth?: (teamId: string) => Promise<{ authorizationUrl: string; expiresAt: string }>;
  restoreRoot?: (teamId: string) => Promise<DriveRootResult>;
}

const ATTENTION_CHIP: Record<TeamStorageAttentionReason, TranslationKey> = {
  needs_reauth: 'teamStorageChipNeedsReauth',
  root_missing: 'teamStorageChipRootMissing',
  permission_lost: 'teamStorageChipPermissionLost',
  quota: 'teamStorageChipQuota',
  sync_failed: 'teamStorageChipSyncFailed'
};

const ATTENTION_BODY: Record<TeamStorageAttentionReason, TranslationKey> = {
  needs_reauth: 'teamStorageBodyNeedsReauth',
  root_missing: 'teamStorageBodyRootMissing',
  permission_lost: 'teamStorageBodyPermissionLost',
  quota: 'teamStorageBodyQuota',
  sync_failed: 'teamStorageBodySyncFailed'
};

const COVERAGE_COPY: Record<CatalogCoverageState, TranslationKey> = {
  unknown: 'teamStorageCoverageUnknown',
  complete: 'teamStorageCoverageComplete',
  partial: 'teamStorageCoveragePartial',
  permission_limited: 'teamStorageCoveragePermission'
};

const NEXT_ACTION_COPY: Record<Exclude<CatalogNextAction, 'none'>, TranslationKey> = {
  wait: 'teamStorageNextWait',
  retry: 'teamStorageNextRetry',
  reconnect: 'teamStorageNextReconnect',
  restore_root: 'teamStorageNextRestore',
  grant_access: 'teamStorageNextGrant',
  connect: 'teamStorageNextConnect'
};

export function ago(iso: string, t: ReturnType<typeof useI18n>['t']): string {
  const parsed = Date.parse(iso);
  if (Number.isNaN(parsed)) return '';
  const minutes = Math.max(0, Math.round((Date.now() - parsed) / 60_000));
  if (minutes < 1) return t('teamStorageJustNow');
  if (minutes < 60) return t('teamStorageMinutesAgo', { count: minutes });
  return t('teamStorageHoursAgo', { count: Math.round(minutes / 60) });
}

export function chipCopy(
  health: StorageHealth,
  t: ReturnType<typeof useI18n>['t'],
  /* Previews held on this computer (024): the chip said "preparing previews" while the person
     had just pressed pause, so the one control in the panel looked like it did nothing. */
  renderPaused?: boolean
): string {
  if (health.kind === 'connected' && health.syncHealth === 'delayed')
    return t('teamStorageChipDelayed');
  if (health.kind === 'connected' && health.coverage === 'permission_limited')
    return t('teamStorageChipPermissionLost');
  if (health.kind === 'connected' && health.coverage === 'partial')
    return t('teamStorageChipPartial');
  switch (health.kind) {
    case 'connected':
      return t('teamStorageChipConnected', { ago: ago(health.lastReconciledAt, t) });
    case 'indexing':
      return health.totalFolders === null
        ? t('teamStorageChipIndexingOpen', {
            files: health.files,
            folders: Math.max(0, health.indexedFolders)
          })
        : t('teamStorageChipIndexing', {
            done: health.indexedFolders,
            total: health.totalFolders,
            files: health.files
          });
    case 'preparing':
      if (renderPaused) return t('teamStorageChipRenderPaused');
      return t('teamStorageChipPreparing', {
        ready: health.ready,
        total: health.ready + health.pending
      });
    case 'waiting_provider':
      return t('teamStorageChipWaiting');
    case 'attention':
      return t(ATTENTION_CHIP[health.reason]);
    case 'disconnected':
      return t('teamStorageChipDisconnected');
  }
}

export function StorageChip({
  teamId,
  health,
  client,
  isOwner,
  canManage,
  settingsHref,
  onRefresh,
  open: openProp,
  onOpenChange,
  staleSince = null,
  showChip = true
}: {
  teamId: string;
  health: StorageHealth | null;
  /** The last successful health read, when a later one failed (028). */
  staleSince?: number | null;
  client: StorageChipClient;
  isOwner: boolean;
  canManage: boolean;
  /** Where the full storage panel lives (the settings dialog's address). */
  settingsHref: string;
  onRefresh?: () => Promise<void> | void;
  /**
   * The detail, held by the caller when it is in the address (024, FR-050):
   * "the Drive needs reconnecting — look" is a link worth sending, and a reload
   * in the middle of reading it should not close it. Uncontrolled without.
   */
  open?: boolean;
  onOpenChange?: (open: boolean) => void;
  /**
   * Whether the chip itself is drawn (070, US5). The space's health decides which
   * of its sources earn a chip; the detail stays mounted either way, so its
   * address (`storage=1`) opens it from the health panel too.
   */
  showChip?: boolean;
}) {
  const { t } = useI18n();
  const { push } = useToasts();
  const render = useOptionalBackgroundRender();
  const [localOpen, setLocalOpen] = useState(false);
  const open = openProp ?? localOpen;
  const setOpen = (next: boolean) => (onOpenChange ? onOpenChange(next) : setLocalOpen(next));
  const [busy, setBusy] = useState(false);
  /* A full re-read of the Drive, asked for twice on a healthy space (024): the button says
     "Check now", works on one press, and walks ten thousand files — the owner pressed it by
     accident and then watched a spinner he could not stop. */
  const [confirmingResync, setConfirmingResync] = useState(false);
  const [authorizationUrl, setAuthorizationUrl] = useState<string | null>(null);
  const titleId = useId();
  /*
   * How long the indexing has been going (024).
   *
   * The chip counted files and folders and nothing else, so a walk through a large Drive read as
   * a spinner with no end — the owner asked, fairly, whether it would spin forever. The count of
   * minutes is the one thing that says it is a job with a length.
   */
  const indexingSince = useRef<number | null>(null);
  if (health?.kind === 'indexing') indexingSince.current ??= Date.now();
  else indexingSince.current = null;
  const indexingMinutes =
    indexingSince.current === null ? 0 : Math.floor((Date.now() - indexingSince.current) / 60_000);
  if (!health) return null;
  const staleMinutes =
    staleSince === null ? null : Math.max(0, Math.floor((Date.now() - staleSince) / 60_000));
  const stale = staleMinutes !== null && staleMinutes >= 2;

  /* The chip's colour is the state's role, so storage needing attention is the
     same amber as anything else that needs attention (021, T084). */
  const tone: ChipTone =
    stale ||
    health.kind === 'attention' ||
    /* No storage at all is not "fine" in green (070, US5): a person has to connect one. */
    health.kind === 'disconnected' ||
    health.syncHealth === 'delayed' ||
    health.coverage === 'partial' ||
    health.coverage === 'permission_limited'
      ? 'warn'
      : health.kind === 'indexing' ||
          health.kind === 'preparing' ||
          health.kind === 'waiting_provider'
        ? 'busy'
        : 'ok';
  const busyState =
    health.kind === 'indexing' || health.kind === 'preparing' || health.kind === 'waiting_provider';

  const run = async (action: () => Promise<unknown>, done: TranslationKey) => {
    setBusy(true);
    try {
      await action();
      push({ tone: 'success', text: t(done) });
      await onRefresh?.();
    } catch (cause) {
      push({ tone: 'error', text: teamErrorMessageFor(cause, t) });
    } finally {
      setBusy(false);
    }
  };

  const reconnect = async () => {
    if (!client.startDriveOAuth) return;
    setBusy(true);
    try {
      // Google's redirect cannot say which space this was for, so the press
      // says it: the return reads this instead of guessing (authorizationReturn).
      rememberDriveAuthorization(teamId, 'space');
      const started = await client.startDriveOAuth(teamId);
      setAuthorizationUrl(started.authorizationUrl);
      // Go where the press was aimed. Asking Google for the address used to
      // leave the person looking at a second, differently-worded button they
      // had to find and press before anything happened — a toll rather than a
      // step. `location.assign` is not gated on user activation (unlike
      // `window.open`, which is what popup blockers are for), so an address
      // that arrives after an await is still free to navigate. The address
      // stays in state as well: a browser that refuses to leave the page must
      // leave a link behind rather than a dead end.
      location.assign(started.authorizationUrl);
    } catch (cause) {
      push({ tone: 'error', text: teamErrorMessageFor(cause, t) });
    } finally {
      setBusy(false);
    }
  };

  const fixerCopy =
    health.kind === 'attention'
      ? health.fixer === 'owner'
        ? isOwner
          ? null
          : t('teamStorageFixerOwner')
        : canManage
          ? null
          : t('teamStorageFixerManager')
      : null;

  return (
    <>
      {/* Healthy storage is the default and says nothing (024, FR-094): "storage
          up to date · 64 hours ago" was the header's permanent first word. The
          chip speaks when there is something to know; the detail stays one
          address away (`storage=1`) and in the settings. */}
      {showChip &&
        (stale ||
          health.kind !== 'connected' ||
          health.syncHealth === 'delayed' ||
          health.coverage === 'partial' ||
          health.coverage === 'permission_limited') && (
          <WorkspaceChip
            tone={tone}
            busy={busyState && !stale}
            className="team-storage-chip"
            label={
              stale
                ? t('teamStorageChipStale', { count: staleMinutes ?? 0 })
                : chipCopy(health, t, render?.paused)
            }
            opensDialog
            onPress={() => setOpen(true)}
          >
            {stale
              ? t('teamStorageChipStale', { count: staleMinutes ?? 0 })
              : chipCopy(health, t, render?.paused)}
          </WorkspaceChip>
        )}
      {open && (
        <Modal
          labelledBy={titleId}
          size="sm"
          className="team-storage-detail"
          onClose={() => setOpen(false)}
          closeLabel={t('teamClose')}
        >
          <h3 id={titleId} className="team-storage-detail-heading">
            {t('teamStorageDetailTitle')}
          </h3>
          <Alert
            className="team-storage-detail-summary"
            color={tone === 'warn' ? 'warning' : tone === 'busy' ? 'info' : 'success'}
            variant="subtle"
            live="none"
            icon={
              tone === 'warn' ? (
                <CircleAlert size={ICON_SIZE} strokeWidth={ICON_STROKE} />
              ) : tone === 'busy' ? (
                <FolderSync size={ICON_SIZE} strokeWidth={ICON_STROKE} />
              ) : (
                <CircleCheck size={ICON_SIZE} strokeWidth={ICON_STROKE} />
              )
            }
            title={chipCopy(health, t, render?.paused)}
          >
            {health.kind === 'attention'
              ? t(ATTENTION_BODY[health.reason])
              : health.kind === 'waiting_provider'
                ? t('teamStorageBodyWaiting')
                : health.kind === 'indexing'
                  ? t('teamStorageBodyIndexing')
                  : health.kind === 'preparing'
                    ? t(render?.paused ? 'teamStorageBodyRenderPaused' : 'teamStorageBodyPreparing')
                    : health.coverage
                      ? t(COVERAGE_COPY[health.coverage])
                      : null}
          </Alert>
          <div className="team-storage-detail-info">
            {stale && (
              <p className="team-storage-detail-note" role="status">
                {t('teamStorageBodyStale', { count: staleMinutes ?? 0 })}
              </p>
            )}
            {health.kind !== 'connected' && health.coverage && (
              <p className="team-storage-detail-note">{t(COVERAGE_COPY[health.coverage])}</p>
            )}
            {health.nextAction && health.nextAction !== 'none' && (
              <p className="team-storage-detail-next">{t(NEXT_ACTION_COPY[health.nextAction])}</p>
            )}
            {health.lastConfirmedAt !== undefined && (
              <p className="team-storage-detail-meta">
                <Clock3 size={ICON_SIZE} strokeWidth={ICON_STROKE} aria-hidden="true" />
                <span>
                  {health.lastConfirmedAt
                    ? t('teamStorageLastConfirmed', { ago: ago(health.lastConfirmedAt, t) })
                    : t('teamStorageNeverConfirmed')}
                </span>
              </p>
            )}
            {health.kind === 'indexing' && (
              <>
                <p className="team-storage-detail-note">
                  {indexingMinutes > 0
                    ? t('teamStorageIndexingElapsed', { count: indexingMinutes })
                    : t('teamStorageIndexingServerSide')}
                </p>
                <p className="team-storage-detail-note">{t('teamStorageIndexingCannotStop')}</p>
              </>
            )}
          </div>
          {/* Not a failure — a boundary. Whoever is reading this cannot fix
              the storage, and saying so in red reads as something they did
              wrong (FR-004). */}
          {fixerCopy && <PermissionState message={fixerCopy} />}
          {render?.available && (
            <div className="team-storage-detail-previews">
              <Image size={ICON_SIZE} strokeWidth={ICON_STROKE} aria-hidden="true" />
              <div className="team-storage-detail-preview-copy">
                <span id={`${titleId}-previews`}>{t('teamStorageLocalPreviews')}</span>
                <p id={`${titleId}-preview-note`} className="team-storage-detail-note">
                  {t('teamStorageLocalPreviewsHint')}
                </p>
              </div>
              <Switch
                checked={!render.paused}
                onChange={enabled => render.setPaused(!enabled)}
                aria-labelledby={`${titleId}-previews`}
                aria-describedby={`${titleId}-preview-note`}
              />
            </div>
          )}
          {confirmingResync && (
            <Alert color="warning" variant="subtle" live="status">
              {t('teamStorageResyncConfirm')}
            </Alert>
          )}
          <Separator />
          <div className="team-storage-detail-footer">
            {isOwner && (
              <a
                className={uiClasses('button', {
                  color: 'neutral',
                  variant: 'outline',
                  size: 'sm'
                })}
                href={settingsHref}
                onClick={event => {
                  setOpen(false);
                  internalLink(event, settingsHref);
                }}
              >
                <Settings2 size={ICON_SIZE} strokeWidth={ICON_STROKE} aria-hidden="true" />
                {t('teamStorageOpenSettings')}
              </a>
            )}
            <div className="team-storage-detail-actions">
              <Button color="neutral" variant="outline" size="sm" onClick={() => setOpen(false)}>
                {t('teamClose')}
              </Button>

              {health.kind === 'attention' &&
                health.reason === 'needs_reauth' &&
                isOwner &&
                !authorizationUrl &&
                client.startDriveOAuth && (
                  <Button
                    color="primary"
                    variant="solid"
                    loading={busy}
                    onClick={() => void reconnect()}
                  >
                    {t('teamStorageReconnect')}
                  </Button>
                )}
              {authorizationUrl && (
                <a
                  className={uiClasses('button', {
                    color: 'primary',
                    variant: 'solid',
                    size: 'md'
                  })}
                  href={authorizationUrl}
                  rel="noreferrer"
                >
                  {t('teamDriveAuthorize')}
                </a>
              )}
              {health.kind === 'attention' &&
                health.reason === 'root_missing' &&
                isOwner &&
                client.restoreRoot && (
                  <Button
                    color="primary"
                    variant="solid"
                    loading={busy}
                    onClick={() =>
                      void run(() => client.restoreRoot!(teamId), 'teamDriveRootRestored')
                    }
                  >
                    {t('teamDriveRestoreRoot')}
                  </Button>
                )}
              {(health.kind === 'connected' ||
                health.kind === 'preparing' ||
                (health.kind === 'attention' && health.reason === 'sync_failed')) &&
                DRIVE_SYNC_ENABLED &&
                canManage &&
                client.resyncDrive && (
                  <Button
                    color="primary"
                    variant="solid"
                    size="sm"
                    loading={busy}
                    onClick={() => {
                      // After a failed sync the re-read is the fix, so it stays one press.
                      if (health.kind !== 'attention' && !confirmingResync) {
                        setConfirmingResync(true);
                        return;
                      }
                      setConfirmingResync(false);
                      void run(() => client.resyncDrive!(teamId), 'teamToastResyncQueued');
                    }}
                  >
                    <RefreshCw size={ICON_SIZE} strokeWidth={ICON_STROKE} aria-hidden="true" />
                    {t(confirmingResync ? 'teamStorageResyncYes' : 'teamStorageCheckNow')}
                  </Button>
                )}
            </div>
          </div>
        </Modal>
      )}
    </>
  );
}
