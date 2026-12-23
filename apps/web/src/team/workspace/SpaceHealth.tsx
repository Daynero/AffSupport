import { useRef, useState, type MouseEvent, type ReactNode } from 'react';
import { CircleCheck, CircleDashed, TriangleAlert } from 'lucide-react';
import type { StorageHealth } from '@video-compressor/shared';
import { useOptionalAgent } from '../../AgentContext';
import { agentLocalUrl } from '../../api/client';
import type { BackgroundRecoveryStatus } from '../../api/recovery';
import type { CatalogUpdaterState } from '../../api/team';
import { ReconnectAction } from '../../components/ReconnectAction';
import { ICON_SIZE, ICON_STROKE } from '../../components/icons';
import { Button, Popover, Spinner, StorageMeter, uiClasses } from '../../components/ui/index';
import { useI18n, type TranslationKey } from '../../i18n';
import { useUpdaterSummary } from '../catalog-updater/CatalogUpdaterChip';
import { useOptionalBackgroundRender } from '../explorer/BackgroundRenderProvider';
import { useOptionalLibraryProcessing } from '../library/LibraryProcessingProvider';
import { ago, chipCopy, StorageChip, type StorageChipClient } from '../storage/StorageChip';
import { SpaceStorageDialog } from '../storage/SpaceStorageDialog';
import { spaceOnR2 } from '../storage/spaceSignals';
import {
  STORAGE_CATEGORY_LABEL,
  STORAGE_LEVEL_LABEL,
  storageLevelOf,
  useSpaceStorage,
  useStorageWords
} from '../storage/useSpaceStorage';
import { useTeam } from '../TeamContext';
import { useAgentLock } from '../../agent-lock/AgentLockProvider';
import { agentActionKind } from '../../lib/agent-mode';
import { AgentLinkChip } from './AgentLinkChip';
import { BackgroundWorkChip } from './BackgroundWorkChip';
import { RealtimeChip } from './RealtimeChip';
import { BackgroundRepairButton } from '../catalog-updater/BackgroundRecoveryNotice';
import { UpdateSotyAction, useUpdateSotyText } from '../catalog-updater/updateSoty';
import {
  backgroundIssue,
  canRepairBackground,
  storageStale,
  useSpaceHealth,
  type HealthSource,
  type HealthTone
} from './useSpaceHealth';
import { WorkspaceChip } from './WorkspaceChip';

/** How many chips the header gives the space's health at most (070, R3). */
const MAX_CHIPS = 2;

const SOURCE_NAME: Record<HealthSource, TranslationKey> = {
  storage: 'spaceHealthStorage',
  agent: 'spaceHealthAgent',
  realtime: 'spaceHealthRealtime',
  updater: 'spaceHealthUpdater',
  work: 'spaceHealthWork'
};

const ROW_ORDER: readonly HealthSource[] = ['storage', 'agent', 'realtime', 'work', 'updater'];

type Shown = { source: HealthSource } | { group: HealthSource[] };

export interface SpaceHealthProps {
  teamId: string;
  client: StorageChipClient;
  storage: StorageHealth | null;
  staleSince: number | null;
  onRefreshStorage: () => Promise<void> | void;
  isOwner: boolean;
  canManage: boolean;
  settingsHref: string;
  /** The storage detail, held in the address (`storage=1`). */
  storageOpen: boolean;
  onStorageOpenChange: (open: boolean) => void;
  updater: CatalogUpdaterState | null;
  updaterOffsetMs: number;
  /** The space's background work, as the banner reads it. */
  background?: { status: BackgroundRecoveryStatus | null; errorCode: string | null };
  updaterHref: string;
  onUpdaterNavigate: (event: MouseEvent<HTMLAnchorElement>) => void;
  /** Opens the batch that is running. */
  onOpenProcess: () => void;
}

/**
 * The storage row's status. The row is already named "Storage", so where the
 * chip's sentence starts with that word the row says only the rest of it: the
 * panel read «Сховище — Сховище актуальне · щойно» (070, phase 5). The states
 * whose sentence does not repeat the name are the chip's own words.
 */
function storageRowCopy(
  health: StorageHealth,
  t: ReturnType<typeof useI18n>['t'],
  renderPaused?: boolean
): string {
  if (health.kind === 'connected' && health.syncHealth === 'delayed')
    return t('spaceHealthStorageDelayed');
  if (health.kind === 'connected' && health.coverage === 'partial')
    return t('spaceHealthStoragePartial');
  if (health.kind === 'connected' && health.coverage !== 'permission_limited')
    return t('spaceHealthStorageCurrent', { ago: ago(health.lastReconciledAt, t) });
  if (health.kind === 'disconnected') return t('spaceHealthStorageDisconnected');
  return chipCopy(health, t, renderPaused);
}

/**
 * The header's one word about the space (070, US5, FR-020, FR-021).
 *
 * When everything works it is a single quiet indicator — «Усе працює» — that opens a panel with
 * the five rows. When something needs a person, that source's own chip appears, with its word and
 * its action, at most two of them; the rest are «ще N», which opens the same panel. Work under way
 * is one chip: the job's own when there is one, «Фонова робота · N» when there are several.
 */
export function SpaceHealth(props: SpaceHealthProps) {
  const { t } = useI18n();
  const health = useSpaceHealth({
    storage: props.storage,
    staleSince: props.staleSince,
    updater: props.updater,
    background: props.background
  });
  const [open, setOpen] = useState(false);
  const anchor = useRef<HTMLSpanElement>(null);
  const { activeTeam } = useTeam();
  const onR2 = spaceOnR2(props.teamId, activeTeam);
  // The panel's scale is read as the hand comes to the button, not once the panel is open: it
  // grew by half its height a moment after it appeared (2026-12-23). One read, shared with it.
  const [near, setNear] = useState(false);
  useSpaceStorage(props.teamId, { enabled: onR2 && near });

  // The catalog updater has its own chip beside «Перейти до…» (070, phase 9д): here it is a
  // row of the panel only, so the header never says it twice.
  const attention = health.attention.filter(source => source !== 'updater');
  const busy = health.busy.filter(source => source !== 'updater');
  const entries: Shown[] = [
    ...attention.map(source => ({ source })),
    ...(busy.length === 1 ? [{ source: busy[0]! }] : busy.length > 1 ? [{ group: busy }] : [])
  ];
  const shown = entries.slice(0, MAX_CHIPS);
  const hidden = entries
    .slice(MAX_CHIPS)
    .reduce((count, entry) => count + ('group' in entry ? entry.group.length : 1), 0);
  const chipFor = (source: HealthSource) => shown.some(e => 'source' in e && e.source === source);
  const group = shown.find((entry): entry is { group: HealthSource[] } => 'group' in entry);

  const chips: Record<Exclude<HealthSource, 'storage'>, ReactNode> = {
    agent: <AgentLinkChip />,
    realtime: <RealtimeChip graceElapsed={health.realtimeGraceElapsed} />,
    /* Never one of `shown` (it is filtered out above); the header draws it. */
    updater: null,
    work: (
      <BackgroundWorkChip
        onOpen={props.onOpenProcess}
        blocked={Boolean(
          backgroundIssue(props.background?.status ?? null, props.background?.errorCode ?? null)
        )}
        onBlocked={() => setOpen(true)}
      />
    )
  };

  return (
    <div
      className="team-space-health"
      data-state={shown.length > 0 ? 'chips' : 'quiet'}
      role="group"
      aria-label={t('spaceHealthTitle')}
    >
      {/* Always mounted: its detail is an address, and the panel's row opens it too. */}
      <StorageChip
        teamId={props.teamId}
        health={props.storage}
        client={props.client}
        isOwner={props.isOwner}
        canManage={props.canManage}
        settingsHref={props.settingsHref}
        onRefresh={props.onRefreshStorage}
        staleSince={props.staleSince}
        open={props.storageOpen}
        onOpenChange={props.onStorageOpenChange}
        showChip={chipFor('storage')}
      />
      {/* 057 (US9): an R2 space's storage is its memory — the same address opens its panel. */}
      {onR2 && (
        <SpaceStorageDialog
          teamId={props.teamId}
          open={props.storageOpen}
          onClose={() => props.onStorageOpenChange(false)}
          canDelete={Boolean(activeTeam?.permissions?.delete)}
        />
      )}
      {shown.map(entry =>
        'source' in entry && entry.source !== 'storage' ? (
          <span key={entry.source} className="team-space-health-chip">
            {chips[entry.source]}
          </span>
        ) : null
      )}
      <span
        ref={anchor}
        className="team-space-health-anchor"
        onPointerEnter={() => setNear(true)}
        onFocus={() => setNear(true)}
      >
        {group ? (
          <WorkspaceChip
            tone="busy"
            busy
            opensDialog
            label={t('spaceHealthBusyOpen', { count: group.group.length })}
            onPress={() => setOpen(true)}
          >
            {t('spaceHealthBusy', { count: group.group.length })}
          </WorkspaceChip>
        ) : hidden > 0 ? (
          <WorkspaceChip
            tone="warn"
            opensDialog
            label={t('spaceHealthMoreOpen', { count: hidden })}
            onPress={() => setOpen(true)}
          >
            {t('spaceHealthMore', { count: hidden })}
          </WorkspaceChip>
        ) : shown.length === 0 && health.kind === 'ok' ? (
          <Button
            size="sm"
            variant="ghost"
            color="neutral"
            className="team-space-health-indicator"
            aria-label={t('spaceHealthOkOpen')}
            aria-haspopup="dialog"
            aria-expanded={open}
            leading={<CircleCheck size={ICON_SIZE} strokeWidth={ICON_STROKE} />}
            onClick={() => setOpen(true)}
          >
            {t('spaceHealthOk')}
          </Button>
        ) : shown.length === 0 && health.kind === 'attention' ? (
          <WorkspaceChip
            tone="warn"
            opensDialog
            label={t('spaceHealthAttentionOpen')}
            onPress={() => setOpen(true)}
          >
            {t('spaceHealthAttention')}
          </WorkspaceChip>
        ) : null}
      </span>
      <Popover
        open={open}
        onClose={() => setOpen(false)}
        anchor={anchor}
        placement="bottom-end"
        label={t('spaceHealthTitle')}
        className="team-space-health-popover"
      >
        <HealthPanel
          onR2={onR2}
          tones={health.tones}
          realtimeGraceElapsed={health.realtimeGraceElapsed}
          props={props}
          close={() => setOpen(false)}
        />
      </Popover>
    </div>
  );
}

function ToneIcon({ tone }: { tone: HealthTone }) {
  if (tone === 'busy') return <Spinner size="sm" />;
  const Icon = tone === 'attention' ? TriangleAlert : tone === 'ok' ? CircleCheck : CircleDashed;
  return <Icon size={ICON_SIZE} strokeWidth={ICON_STROKE} aria-hidden="true" />;
}

/** The five rows: what each source is doing, said in words, with the one action that fits. */
function HealthPanel({
  onR2,
  tones: baseTones,
  realtimeGraceElapsed,
  props,
  close
}: {
  onR2: boolean;
  tones: Record<HealthSource, HealthTone>;
  realtimeGraceElapsed: boolean;
  props: SpaceHealthProps;
  close: () => void;
}) {
  const { t } = useI18n();
  const { realtimeState, retryRealtime } = useTeam();
  const agent = useOptionalAgent();
  const agentLock = useAgentLock();
  const agentKind = agent
    ? agentActionKind({
        connection: agent.settledConnection ?? agent.connection,
        availability: agent.teamWorkspaceAvailability
      })
    : 'connect';
  const render = useOptionalBackgroundRender();
  const batch = useOptionalLibraryProcessing();
  const updater = useUpdaterSummary(props.updater, props.updaterOffsetMs);
  const issue = backgroundIssue(
    props.background?.status ?? null,
    props.background?.errorCode ?? null
  );
  const updateText = useUpdateSotyText();
  const smallButton = uiClasses('button', { color: 'neutral', variant: 'outline', size: 'xs' });
  const storage = useSpaceStorage(props.teamId, { enabled: onR2 });
  const words = useStorageWords();
  const storageLevel = storageLevelOf(storage.summary);
  // 057: an R2 space's storage row is its memory; a full space needs a person.
  const tones: Record<HealthSource, HealthTone> = onR2
    ? {
        ...baseTones,
        storage: !storage.summary
          ? 'idle'
          : storageLevel === 'critical' || storageLevel === 'full'
            ? 'attention'
            : 'ok'
      }
    : baseTones;

  const rows: Record<HealthSource, { status: string; detail?: ReactNode; action?: ReactNode }> = {
    storage: onR2
      ? {
          status: storage.summary
            ? words.summaryLine(storage.summary)
            : t('spaceHealthStorageUnknown'),
          ...(storage.summary
            ? {
                detail: (
                  <StorageMeter
                    summaryHidden
                    className="team-space-health-storage"
                    level={storageLevel}
                    segments={storage.summary.segments.map(segment => ({
                      category: segment.category,
                      label: t(STORAGE_CATEGORY_LABEL[segment.category]),
                      bytes: Number(segment.bytes)
                    }))}
                    reservedBytes={Number(storage.summary.reservedBytes)}
                    capacityBytes={Number(storage.summary.capacityBytes)}
                    formatBytes={words.bytes}
                    formatShare={words.share}
                    labels={{
                      name: t('spaceStorageTitle'),
                      summary: words.summaryLine(storage.summary),
                      reserved: t('spaceStorageReserved'),
                      free: t('spaceStorageFree'),
                      ...(storageLevel === 'ok'
                        ? {}
                        : { level: t(STORAGE_LEVEL_LABEL[storageLevel]) })
                    }}
                  />
                )
              }
            : {}),
          action: (
            <Button
              size="xs"
              variant="outline"
              color="neutral"
              onClick={() => {
                close();
                props.onStorageOpenChange(true);
              }}
            >
              {t('spaceHealthDetails')}
            </Button>
          )
        }
      : {
          status: !props.storage
            ? t('spaceHealthStorageUnknown')
            : storageStale(props.staleSince)
              ? t('spaceHealthStorageStale', {
                  count: Math.floor((Date.now() - props.staleSince!) / 60_000)
                })
              : storageRowCopy(props.storage, t, render?.paused),
          action: props.storage ? (
            <Button
              size="xs"
              variant="outline"
              color="neutral"
              onClick={() => {
                close();
                props.onStorageOpenChange(true);
              }}
            >
              {t('spaceHealthDetails')}
            </Button>
          ) : undefined
        },
    agent: {
      status:
        !agent || agentLock.mode === 'pending'
          ? t('lookingForAgent')
          : agentLock.mode === 'ready'
            ? // The row is "Soty on this computer"; "Soty connected" said the name twice.
              t('spaceHealthAgentConnected')
            : agentLock.mode === 'none'
              ? // Not a fault (077): the row says what is locked, and its button says how.
                t('spaceHealthAgentNone')
              : agentLock.mode === 'lost'
                ? t('agentDisconnected')
                : agentKind === 'update'
                  ? t('localAppUpdateTitle')
                  : agentKind === 'blocked'
                    ? t('linkBrowserBlocked')
                    : agentKind === 'account'
                      ? t('entitlementBlocked')
                      : t('linkConnectSoty'),
      action: !agent ? undefined : agentLock.mode === 'none' ? (
        <Button
          size="xs"
          variant="outline"
          color="neutral"
          onClick={() => {
            close();
            agentLock.explain();
          }}
        >
          {t('agentChipNoneAction')}
        </Button>
      ) : tones.agent !== 'attention' ? undefined : agentKind === 'blocked' ? (
        <a className={smallButton} href={agentLocalUrl()}>
          {t('linkOpenInSoty')}
        </a>
      ) : agentLock.mode === 'lost' || agentKind === 'connect' ? (
        /* The same surface as the chip it stands in for (070, T031): a reconnect pressed
           here is counted where the header's reconnects always were. */
        <ReconnectAction surface="team_shell" size="xs" />
      ) : undefined
    },
    realtime: {
      status:
        realtimeState === 'connected'
          ? t('spaceHealthRealtimeOk')
          : realtimeState === 'disabled'
            ? t('teamRealtimeDisabled')
            : !realtimeGraceElapsed
              ? t('spaceHealthRealtimeWaiting')
              : t(
                  realtimeState === 'connecting'
                    ? 'teamRealtimeConnecting'
                    : 'teamRealtimeReconnecting'
                ),
      action:
        tones.realtime === 'attention' && realtimeState !== 'disabled' ? (
          <Button size="xs" variant="outline" color="neutral" onClick={retryRealtime}>
            {t('spaceHealthRetry')}
          </Button>
        ) : undefined
    },
    work: {
      status:
        batch?.phase === 'running'
          ? t('teamBatchChip', {
              done: batch.done,
              total: Math.max(
                batch.total,
                batch.done + batch.skipped + batch.failed + (batch.activeKind ? 1 : 0),
                1
              )
            })
          : issue === 'update'
            ? updateText
            : issue
              ? t('spaceHealthBackgroundSetup')
              : tones.work === 'attention'
                ? t('teamWorkspaceSessionOnly')
                : t('spaceHealthWorkIdle'),
      action:
        issue === 'update' ? (
          <UpdateSotyAction />
        ) : issue &&
          canRepairBackground(
            props.background?.status ?? null,
            props.background?.errorCode ?? null
          ) ? (
          <BackgroundRepairButton teamId={props.teamId} />
        ) : batch?.phase === 'running' ? (
          <Button
            size="xs"
            variant="outline"
            color="neutral"
            onClick={() => {
              close();
              props.onOpenProcess();
            }}
          >
            {t('spaceHealthOpen')}
          </Button>
        ) : undefined
    },
    updater: {
      status: updater
        ? [updater.scheduled, updater.status].filter(Boolean).join(' · ')
        : t('spaceHealthUpdaterIdle'),
      action: (
        <a
          className={smallButton}
          href={props.updaterHref}
          onClick={event => {
            close();
            props.onUpdaterNavigate(event);
          }}
        >
          {t('spaceHealthOpen')}
        </a>
      )
    }
  };

  return (
    <div className="team-space-health-panel">
      <p className="team-space-health-heading">{t('spaceHealthTitle')}</p>
      <ul className="team-space-health-rows">
        {ROW_ORDER.map(source => (
          <li key={source} className="team-space-health-row" data-tone={tones[source]}>
            <span className="team-space-health-icon">
              <ToneIcon tone={tones[source]} />
            </span>
            <span className="team-space-health-copy">
              <strong>{t(SOURCE_NAME[source])}</strong>
              <span>{rows[source].status}</span>
            </span>
            {rows[source].action}
            {rows[source].detail && (
              <div className="team-space-health-detail">{rows[source].detail}</div>
            )}
          </li>
        ))}
      </ul>
    </div>
  );
}
