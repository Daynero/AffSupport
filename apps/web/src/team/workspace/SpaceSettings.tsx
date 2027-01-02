import './space-settings.css';
import { Suspense, useCallback, useEffect, useRef, useState, type ReactNode } from 'react';
import { CircleUserRound, Link2 } from 'lucide-react';
import { ICON_SIZE, ICON_STROKE } from '../../components/icons';
import { initials } from '../../components/UserAvatar';
import { Button, Link, Separator, Skeleton, Tabs } from '../../components/ui/index';
import { isR2Space } from '../../api/space-storage';
import { useI18n } from '../../i18n';
import { recoverableLazy } from '../../lib/recoverable-lazy';
import { useTeam } from '../TeamContext';
import type { MemberManagementClient } from '../members/MemberList';
import type { InvitationPanelClient } from '../members/InvitationPanel';
import type { LeaveSpaceClient } from '../members/LeaveSpacePanel';
import type { TeamAuditClient } from './HistoryDialog';
import { DriveConnectionPanel, type DrivePanelClient } from '../drive/DriveConnectionPanel';
import { RestitchDefaultsSection, type RestitchDefaultsClient } from './RestitchDefaultsSection';
import { readRestitchRow } from './restitch/restitch-row';
import { prefetchRestitchSettings } from './restitch/restitch-settings-cache';
import { TaskLabelsSection, type TaskLabelsSectionClient } from '../labels/TaskLabelsSection';
import { TeamPreferencesSection, type TeamPreferencesClient } from './TeamPreferencesSection';
import { SpaceNameSection, type SpaceNameClient } from './SpaceNameSection';
import { SpaceRemovalSection } from './SpaceRemovalSection';
import type { SpaceRemovalClient } from '../lobby/SpaceRemovalDialog';
import { CatalogSettingsSection, type CatalogSettingsClient } from './CatalogSettingsSection';
import { PoolSkeleton, PoolSkeletons } from '../pool/PoolSkeleton';
import { poolPieces } from '../pool/refusal';
import { SpaceTariffSection } from '../tariffs/SpaceTariffSection';
import { CatalogVideoR2UsageSection } from '../tariffs/CatalogVideoR2UsageSection';
import type { TeamSettingsTab } from '../routes';
import { insertsReview, useGivenInserts } from '../inserts/givenStore';
import type { FolderPickerClient } from '../catalog/FolderPicker';
import type { StorageHealth } from '@video-compressor/shared';

/* A team's pool, or the tariff as it is: known once the pool of an R2 space is read. */
const { Component: SpacePlanSection } = recoverableLazy(
  poolPieces,
  pieces => pieces.SpacePlanSection
);

/* What a space gives to the Studio of its team: only the spaces of a team load it. */
const { Component: TeamInsertsTab, preload: preloadTeamInserts } = recoverableLazy(
  () => import('../inserts/TeamInsertsTab'),
  module => module.TeamInsertsTab
);

export interface SharePreferenceSettingsClient {
  getLibrarySharePreference?: (
    teamId: string
  ) => Promise<{ allowLinkOnCopy: boolean; remembered: boolean }>;
  resetLibrarySharePreference: (teamId: string) => Promise<boolean>;
}

export type SpaceSettingsClient = MemberManagementClient &
  InvitationPanelClient &
  LeaveSpaceClient &
  TeamAuditClient &
  DrivePanelClient & {
    resetLibrarySharePreference: SharePreferenceSettingsClient['resetLibrarySharePreference'];
    getLibrarySharePreference?: SharePreferenceSettingsClient['getLibrarySharePreference'];
  } & RestitchDefaultsClient &
  TaskLabelsSectionClient &
  TeamPreferencesClient &
  CatalogSettingsClient &
  SpaceNameClient &
  SpaceRemovalClient;

/**
 * The remembered answer to "open this file to anyone with the link?" (024).
 *
 * It was a whole card with a paragraph and a reset button, shown whether or not anything had
 * been remembered. Now it is one line under the storage card, and only while a choice is kept:
 * what copying a link does today, and "Ask again".
 */
export function SharePreferenceSettings({
  teamId,
  client
}: {
  teamId: string;
  client: SharePreferenceSettingsClient;
}) {
  const { t } = useI18n();
  const [kept, setKept] = useState<{ allowLinkOnCopy: boolean } | null>(null);
  const [resetting, setResetting] = useState(false);
  const [failed, setFailed] = useState(false);

  useEffect(() => {
    if (!client.getLibrarySharePreference) return;
    let active = true;
    void client
      .getLibrarySharePreference(teamId)
      .then(value => {
        if (active) setKept(value.remembered ? { allowLinkOnCopy: value.allowLinkOnCopy } : null);
      })
      .catch(() => undefined);
    return () => {
      active = false;
    };
  }, [client, teamId]);

  if (!kept) return null;

  const reset = async () => {
    setResetting(true);
    setFailed(false);
    try {
      await client.resetLibrarySharePreference(teamId);
      setKept(null);
    } catch {
      setFailed(true);
    } finally {
      setResetting(false);
    }
  };

  return (
    <div
      className="team-share-preference"
      role="group"
      aria-label={t('creativeLibraryShareSettingsTitle')}
    >
      <Link2 size={16} strokeWidth={ICON_STROKE} aria-hidden="true" />
      <p>
        {t(kept.allowLinkOnCopy ? 'creativeLibraryShareKeptAllow' : 'creativeLibraryShareKeptDeny')}
      </p>
      <Button type="button" variant="ghost" loading={resetting} onClick={() => void reset()}>
        {t('creativeLibraryShareAskAgain')}
      </Button>
      {failed && (
        <span className="team-inline-error" role="alert">
          {t('creativeLibraryShareResetFailed')}
        </span>
      )}
    </div>
  );
}

/**
 * Secondary management surface. Re-parents the existing 001 panels — the Drive
 * connection (owner) and audit (owner/admin) among them — each shown per its
 * existing permission gate. Kept off the default workspace so the primary view
 * stays content-first.
 *
 * Members are not here (024, FR-047). They were a tab of this dialog *and* a
 * section of the workspace — the same two panels, reached two ways, and free to
 * drift apart. The section survives, because people are something you go to;
 * an old `?settings=1&tab=members` link is turned into that section by the
 * route parser.
 */
export function SpaceSettings({
  teamId,
  client,
  health,
  initialTab,
  onTabChange,
  onBeforeCloseChange,
  onBack,
  onOpenAccount
}: {
  teamId: string;
  client: SpaceSettingsClient;
  health?: StorageHealth | null;
  /** Which room to open in, when something sent the reader to a particular one. */
  initialTab?: TeamSettingsTab | null;
  /** The room now open — so the address names it, and a reload comes back to it. */
  onTabChange?: (tab: TeamSettingsTab) => void;
  /** Hands the dialog the question "may this close now?", asked before it does. */
  onBeforeCloseChange?: (guard: () => boolean) => void;
  onBack: () => void;
  /** The way to «My settings» (092): leaves this window as closing does, then opens /account. */
  onOpenAccount?: () => void;
}) {
  const { t } = useI18n();
  const { activeTeam, notifyStateChanged, refreshTeams, replaceTeams, teams } = useTeam();
  const [revision, setRevision] = useState(0);
  // An unsaved default or a running picture upload keeps the reader in the Catalog or the re-stitch
  // tab until they say to leave it: a click elsewhere should not cost either silently.
  const [draft, setDraft] = useState({ dirty: false, saving: false });
  const allowLeave = useCallback(
    () => !draft.saving && (!draft.dirty || window.confirm(t('catalogUpdaterDiscardDraft'))),
    [draft, t]
  );
  // The re-stitch tab draws only what it has read (owner 2026-12-07); reading it as the settings
  // open means the tab usually has it by the time it is picked.
  const ownsSpace = activeTeam?.role === 'owner';
  useEffect(() => {
    if (activeTeam) prefetchRestitchSettings(client, teamId, ownsSpace, readRestitchRow);
  }, [client, teamId, ownsSpace, activeTeam]);
  useEffect(() => {
    onBeforeCloseChange?.(allowLeave);
    return () => onBeforeCloseChange?.(() => true);
  }, [allowLeave, onBeforeCloseChange]);
  const given = useGivenInserts(teamId);
  const keepsInserts = given?.team === true && given.manage;
  const insertsChanged = insertsReview.use(keepsInserts ? teamId : null).value?.changed === true;
  useEffect(() => {
    if (keepsInserts) void preloadTeamInserts();
  }, [keepsInserts]);
  const [asked, setTab] = useState<TeamSettingsTab>(initialTab ?? 'general');
  // Until the space has said whether it has inserts, a link to them waits on their room.
  const inserts = keepsInserts || (given === undefined && asked === 'inserts');
  // The rest of the settings are not a content manager's.
  const only = given?.content === true && keepsInserts;
  const tab = only ? 'inserts' : asked === 'inserts' && !inserts ? 'general' : asked;
  const every: { id: TeamSettingsTab; label: string; badge?: ReactNode }[] = [
    { id: 'general' as const, label: t('teamSettingsTabGeneral') },
    { id: 'tags' as const, label: t('teamSettingsTabTags') },
    { id: 'restitch' as const, label: t('teamSettingsTabRestitch') },
    { id: 'product-catalog' as const, label: t('teamSettingsTabProductCatalog') },
    {
      id: 'inserts' as const,
      label: t('teamSettingsTabTeam'),
      badge: insertsChanged ? (
        <span className="team-settings-tab-dot" role="img" aria-label={t('teamInsertsChanged')} />
      ) : undefined
    }
  ];
  const tabs = every.filter(({ id }) => (id === 'inserts' ? inserts : !only));
  const sectionRef = useRef<HTMLElement>(null);
  const changed = () => {
    setRevision(value => value + 1);
    notifyStateChanged();
  };

  return (
    <section
      ref={sectionRef}
      className="team-space-settings"
      aria-labelledby="team-space-settings-title"
    >
      {/* Title and tab strip travel together: the strip used to scroll away on
          the first turn of the wheel, leaving a long panel with nothing saying
          which settings section it belonged to. */}
      <div className="team-space-settings-bar">
        <header className="team-space-settings-header">
          <h2 id="team-space-settings-title">{t('teamSpaceSettings')}</h2>
          <Button
            type="button"
            variant="secondary"
            onClick={() => {
              if (allowLeave()) onBack();
            }}
          >
            {t('teamSpaceSettingsBack')}
          </Button>
        </header>
        {activeTeam && (
          <div className="team-space-settings-owner">
            <span className="team-space-settings-tile" aria-hidden="true">
              {initials(activeTeam.name, null)}
            </span>
            <span className="team-space-settings-owner-name">{activeTeam.name}</span>
          </div>
        )}

        {/*
         * Four focused rooms rather than one wall.
         *
         * Every panel used to sit in a single two-column grid: link sharing
         * beside the whole re-stitch editor, members under it, the space's
         * history at the bottom of a page nobody scrolled to. The dialog was
         * taller than any screen and the re-stitch controls — the densest thing
         * in the product — were squeezed into half its width, where their labels
         * broke mid-word. Each subject gets the dialog's full width now.
         */}
        <div className="team-space-settings-nav">
          <Tabs
            className="team-space-tabs team-settings-tabs"
            label={t('teamSettingsTabsLabel')}
            value={tab}
            onChange={next => {
              if (!allowLeave()) return;
              setTab(next);
              onTabChange?.(next);
              // A new room opens at its top, not at the depth the last one was read to.
              sectionRef.current?.closest('.modal')?.scrollTo({ top: 0 });
            }}
            panelId={id => `team-settings-panel-${id}`}
            items={tabs}
          />
          {onOpenAccount && (
            <>
              <Separator orientation="vertical" />
              {/* The other settings, the person's own (092): one click out for whoever came
                  here looking for them. */}
              <Link
                variant="standalone"
                className="team-space-settings-account"
                href="/account"
                leading={
                  <CircleUserRound size={ICON_SIZE} strokeWidth={ICON_STROKE} aria-hidden="true" />
                }
                onClick={event => {
                  if (event.metaKey || event.ctrlKey || event.shiftKey || event.button !== 0)
                    return;
                  event.preventDefault();
                  if (allowLeave()) onOpenAccount();
                }}
              >
                {t('account')}
              </Link>
            </>
          )}
        </div>
      </div>

      <div
        /* Two columns only where two panels genuinely balance. General is three
           short cards and history and re-stitch are one panel each; side by side
           they left half the dialog's width empty. */
        className={`team-space-settings-grid is-single${tab === 'tags' ? ' is-tags' : ''}`}
        role="tabpanel"
        id={`team-settings-panel-${tab}`}
        aria-labelledby={`tab-${tab}`}
      >
        {tab === 'general' && (
          <>
            {activeTeam?.role === 'owner' && <SpaceNameSection teamId={teamId} client={client} />}
            {isR2Space(teamId) ? (
              <Suspense
                fallback={
                  activeTeam?.role === 'owner' ? <PoolSkeletons /> : <PoolSkeleton of="plan" />
                }
              >
                <SpacePlanSection
                  teamId={teamId}
                  spaceName={activeTeam?.name ?? ''}
                  owner={activeTeam?.role === 'owner'}
                  client={client}
                />
              </Suspense>
            ) : (
              activeTeam?.role === 'owner' && (
                <SpaceTariffSection teamId={teamId} spaceName={activeTeam.name} client={client} />
              )
            )}
            {activeTeam?.role === 'owner' && <CatalogVideoR2UsageSection teamId={teamId} />}
            {/* How team mode behaves, first: it is what a person opens these
                settings to change. */}
            <TeamPreferencesSection teamId={teamId} client={client} />
            {/* 057: a space on Soty storage has no Drive folder to connect (2026-12-03: its
                settings offered «Connect Google Drive»). */}
            {activeTeam?.role === 'owner' && activeTeam.storageBackend !== 'r2' && (
              <DriveConnectionPanel
                key={`drive:${teamId}`}
                teamId={teamId}
                client={client}
                health={health}
                revision={revision}
                onConnected={() => {
                  changed();
                  replaceTeams(
                    teams.map(team =>
                      team.id === teamId ? { ...team, connectionState: 'connected' as const } : team
                    )
                  );
                  void refreshTeams();
                }}
              />
            )}
            <SharePreferenceSettings teamId={teamId} client={client} />
            {/* Last, as the settings of every product people know keep it (2026-11-25). */}
            <SpaceRemovalSection teamId={teamId} client={client} />
          </>
        )}

        {/* Three sets, one room: the tags a task, an agent and a file or folder carry are
            made the same way and read in different places. */}
        {tab === 'tags' && (
          <>
            <TaskLabelsSection teamId={teamId} client={client} revision={revision} />
            <TaskLabelsSection teamId={teamId} client={client} revision={revision} scope="agent" />
            <TaskLabelsSection
              teamId={teamId}
              client={client}
              revision={revision}
              scope="material"
            />
          </>
        )}

        {tab === 'restitch' && (
          <RestitchDefaultsSection
            teamId={teamId}
            client={client}
            readRow={readRestitchRow}
            onDraftChange={setDraft}
            onManageCrew={
              keepsInserts
                ? () => {
                    if (!allowLeave()) return;
                    setTab('inserts');
                    onTabChange?.('inserts');
                  }
                : undefined
            }
          />
        )}

        {tab === 'product-catalog' && (
          <CatalogSettingsSection
            key={teamId}
            teamId={teamId}
            client={client}
            onDraftChange={setDraft}
          />
        )}

        {tab === 'inserts' && keepsInserts && (
          <Suspense fallback={<Skeleton shape="row" count={3} label={t('teamSettingsTabTeam')} />}>
            <TeamInsertsTab
              key={teamId}
              teamId={teamId}
              client={client as unknown as FolderPickerClient & SpaceSettingsClient}
            />
          </Suspense>
        )}
      </div>
    </section>
  );
}
