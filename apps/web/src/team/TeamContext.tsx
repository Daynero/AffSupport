import type { GlobalImageReadiness } from '@video-compressor/shared';
import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
  type ReactNode
} from 'react';
import { useOptionalAuth } from '../auth/AuthContext';
import { createReadCoordinator, withReadDeadline } from './readCoordinator';
import { invalidateSpaceReads } from '../api/space-reads';
import { privateCacheEpoch, privateClientId, setPrivateCacheScope } from './private-cache-scope';
import type { TeamPermissionFlag, TeamPermissions } from '@video-compressor/shared';
import { requestSpaceAccessRecheck, type TeamContextSnapshot } from '../api/team';
import { navigateTo, useBrowserRoute } from '../lib/navigation';
import { buildTeamRoute, teamResolverRoute } from './routes';
import {
  useTeamRealtime,
  type TeamRealtimeDomain,
  type TeamRealtimeState
} from './useTeamRealtime';
import { CatalogFreshness, CatalogFreshnessContext } from './catalog/CatalogFreshness';
import { useWakeCatalogSync } from './useWakeCatalogSync';
import { retainSpaceCache } from './storage/spaceCache';
import { renewSpaceUsage, spaceOnR2 } from './storage/spaceSignals';

const ACTIVE_TEAM_STORAGE_KEY = 'wishly.active-team.v1';

export interface TeamContextValue {
  globalImagePolicy?: GlobalImageReadiness | null;
  teams: TeamContextSnapshot[];
  activeTeamId: string | null;
  activeTeam: TeamContextSnapshot | null;
  permissions: TeamPermissions | null;
  loading: boolean;
  error: string | null;
  revision: number;
  accessRevision?: number;
  tasksRevision?: number;
  membersRevision?: number;
  accountsRevision?: number;
  updaterRevision?: number;
  storageRevision?: number;
  /** 059 — creative ranks changed; only the rank reads follow it. */
  ranksRevision?: number;
  realtimeState: TeamRealtimeState;
  /** Channel/read health, independent of an ordinary catalog cache invalidation. */
  realtimeConnectionState: TeamRealtimeState;
  /**
   * Set when a realtime event says this membership ended mid-session. The
   * surface reacts by explaining and returning to the lobby; a silent bounce is
   * what this replaces (FR-019).
   */
  membershipLostTeamId: string | null;
  /** The name the lost space had: it is no longer in `teams`. */
  membershipLostName?: string | null;
  acknowledgeMembershipLoss: () => void;
  /** True once the user has an explicitly entered, still-valid space. */
  hasEnteredSpace: boolean;
  setActiveTeamId: (teamId: string | null) => void;
  /** Enter a space and persist the choice (lobby → workspace). */
  enterSpace: (teamId: string) => void;
  /** Leave the current space back to the lobby ("Change space"). */
  leaveSpace: () => void;
  replaceTeams: (teams: TeamContextSnapshot[]) => void;
  refreshTeams: () => Promise<void>;
  notifyStateChanged: () => void;
  retryRealtime: () => void;
  can: (permission: TeamPermissionFlag) => boolean;
}

const TeamContext = createContext<TeamContextValue | null>(null);

function persistedTeamId(): string | null {
  if (typeof window === 'undefined') return null;
  const value = window.localStorage.getItem(ACTIVE_TEAM_STORAGE_KEY);
  return value && /^[0-9a-f-]{36}$/i.test(value) ? value : null;
}

/**
 * The device-local "space you were last in", read as it stood before this
 * session started changing it. The entry resolver needs the *remembered* value,
 * not the live one, or entering a space by URL would immediately look like a
 * remembered preference and the two rules would be indistinguishable.
 */
export function readRememberedSpaceId(): string | null {
  return persistedTeamId();
}

export function TeamProvider({
  children,
  initialTeams = [],
  loading = false,
  client,
  realtime = true
}: {
  children: ReactNode;
  initialTeams?: TeamContextSnapshot[];
  loading?: boolean;
  client?: {
    getGlobalCatalogImageReadiness?: (teamId: string) => Promise<GlobalImageReadiness>;
    listTeams: (options?: { signal?: AbortSignal }) => Promise<TeamContextSnapshot[]>;
    /**
     * 034 — whether a space that just left the list is paused rather than
     * left. A paused space is still this person's (US6.2): it must never be
     * explained as "you were removed".
     */
    isTeamPaused?: (teamId: string) => Promise<boolean>;
  };
  realtime?: boolean;
}) {
  const auth = useOptionalAuth();
  const actor = auth?.user?.id ?? null;
  const actorRef = useRef(actor);
  const teamsReadGeneration = useRef(0);
  const [teams, setTeams] = useState<TeamContextSnapshot[]>(initialTeams);
  const teamsRef = useRef(teams);
  teamsRef.current = teams;
  const [loadingTeams, setLoadingTeams] = useState(Boolean(client));
  if (actorRef.current !== actor) {
    actorRef.current = actor;
    teamsReadGeneration.current += 1;
    setTeams([]);
    setLoadingTeams(Boolean(client));
  }
  const [error, setError] = useState<string | null>(null);
  const [revision, setRevision] = useState(0);
  const [accessRevision, setAccessRevision] = useState(0);
  const [tasksRevision, setTasksRevision] = useState(0);
  const [membersRevision, setMembersRevision] = useState(0);
  const [accountsRevision, setAccountsRevision] = useState(0);
  const [updaterRevision, setUpdaterRevision] = useState(0);
  const [storageRevision, setStorageRevision] = useState(0);
  const [ranksRevision, setRanksRevision] = useState(0);
  const privateAccessScope = JSON.stringify([
    client ? privateClientId(client) : null,
    accessRevision,
    teams
      .map(team => [team.id, team.permissions])
      .sort((left, right) => String(left[0]).localeCompare(String(right[0])))
  ]);
  // Without the rights: they govern a window's buttons (`can`), they never rebuild it over what
  // was typed there. Only a space one may no longer see takes its windows with it.
  const spacesAccess = Object.fromEntries(
    teams.map(team => [
      team.id,
      JSON.stringify([client ? privateClientId(client) : null, team.permissions.view])
    ])
  );
  setPrivateCacheScope(actor, privateAccessScope, spacesAccess);
  useEffect(() => {
    setPrivateCacheScope(actor, privateAccessScope, spacesAccess);
    const epoch = privateCacheEpoch();
    return () => {
      if (privateCacheEpoch() === epoch) setPrivateCacheScope(null, '');
    };
  }, [actor, privateAccessScope]);
  /*
   * 057 (FR-037): once the server has said which spaces this account sees, the cache of any
   * other space — and of any other account — goes. Only a confirmed list counts: an empty list
   * while it is still loading, or after a failed read, says nothing about access.
   */
  useEffect(() => {
    if (!actor || !client || loadingTeams || error) return;
    void retainSpaceCache(
      actor,
      teams.filter(team => team.permissions.view).map(team => team.id)
    );
  }, [actor, client, loadingTeams, error, teams]);
  const catalogFreshness = useMemo(() => new CatalogFreshness(), []);
  const catalogRevision = useSyncExternalStore(
    catalogFreshness.subscribe,
    catalogFreshness.snapshot,
    catalogFreshness.snapshot
  );
  const [realtimeRetryNonce, setRealtimeRetryNonce] = useState(0);
  const [activeTeamId, setActiveTeamIdState] = useState<string | null>(() => persistedTeamId());
  const activeTeamIdRef = useRef(activeTeamId);
  // Leaving a space drops what was read in it (092): coming back reads it afresh.
  if (activeTeamIdRef.current && activeTeamIdRef.current !== activeTeamId)
    invalidateSpaceReads(activeTeamIdRef.current);
  activeTeamIdRef.current = activeTeamId;

  // No implicit `teams[0]` fallback: "no space entered" is a first-class state
  // that renders the lobby. A persisted id that no longer resolves to a team
  // (deleted / membership lost) yields null and is cleared by the sync effect.
  const activeTeam = useMemo(
    () => teams.find(team => team.id === activeTeamId) ?? null,
    [activeTeamId, teams]
  );

  useEffect(() => {
    // Clear a stale persisted selection once teams have loaded; keep an
    // as-yet-unresolved id while the first load is still in flight.
    if (activeTeamId && !loadingTeams && !activeTeam) setActiveTeamIdState(null);
  }, [activeTeam, activeTeamId, loadingTeams]);

  useEffect(() => {
    if (typeof window === 'undefined') return;
    if (activeTeamId) window.localStorage.setItem(ACTIVE_TEAM_STORAGE_KEY, activeTeamId);
    else window.localStorage.removeItem(ACTIVE_TEAM_STORAGE_KEY);
  }, [activeTeamId]);

  const setActiveTeamId = useCallback((teamId: string | null) => {
    if (teamId === null || /^[0-9a-f-]{36}$/i.test(teamId)) setActiveTeamIdState(teamId);
  }, []);

  // Entering and leaving are address changes, not state changes: the URL is the
  // truth about which space is open, and `setActiveTeamId` exists so the
  // resolver can reflect that address back into context — not as a second way in.
  const enterSpace = useCallback((teamId: string) => {
    navigateTo(buildTeamRoute({ spaceId: teamId }));
  }, []);
  // Leaving is a destination, not just an exit: `/team` on its own is the
  // address the resolver answers by entering somewhere, so leaving to it walked
  // straight back in and re-armed the remembered space it had just cleared.
  const leaveSpace = useCallback(() => {
    setActiveTeamId(null);
    navigateTo(teamResolverRoute({ showAll: true }));
  }, [setActiveTeamId]);

  const replaceTeams = useCallback((nextTeams: TeamContextSnapshot[]) => {
    // A read still on its way was asked before this and would put the old list back.
    teamsReadGeneration.current += 1;
    setLoadingTeams(false);
    setTeams(nextTeams);
  }, []);

  const [membershipLost, setMembershipLost] = useState<{ id: string; name: string } | null>(null);
  const membershipLostTeamId = membershipLost?.id ?? null;
  const membershipLostName = membershipLost?.name ?? null;
  const readTeams = useCallback(
    async (signal: AbortSignal) => {
      if (!client) return;
      const generation = ++teamsReadGeneration.current;
      setLoadingTeams(true);
      try {
        const nextTeams = await withReadDeadline(
          child => client.listTeams({ signal: child }),
          signal
        );
        if (signal.aborted || generation !== teamsReadGeneration.current) return;
        const selected = activeTeamIdRef.current;
        const previousTeams = teamsRef.current;
        setTeams(nextTeams);
        const lost = previousTeams.find(team => team.id === selected);
        if (selected && lost && !nextTeams.some(team => team.id === selected)) {
          const paused = client.isTeamPaused
            ? await withReadDeadline(() => client.isTeamPaused!(selected), signal).catch(() => null)
            : null;
          if (signal.aborted || generation !== teamsReadGeneration.current) return;
          if (paused) requestSpaceAccessRecheck();
          else if (paused === false) setMembershipLost({ id: selected, name: lost.name });
        }
        setTeams(nextTeams);
        setError(null);
      } catch (cause) {
        if (signal.aborted || generation !== teamsReadGeneration.current) return;
        setError(cause instanceof Error ? cause.message : 'INVALID_RESPONSE');
        throw cause;
      } finally {
        if (!signal.aborted && generation === teamsReadGeneration.current) setLoadingTeams(false);
      }
    },
    [client, actor]
  );

  const teamsOwner = useMemo(() => createReadCoordinator(readTeams), [readTeams]);
  const refreshTeams = useCallback(
    async (strict = false) => {
      try {
        await teamsOwner.request();
      } catch (cause) {
        if (strict) throw cause;
      }
    },
    [teamsOwner]
  );

  useEffect(() => {
    teamsOwner.start();
    if (client) void refreshTeams();
    return () => {
      teamsReadGeneration.current += 1;
      teamsOwner.stop();
    };
  }, [client, refreshTeams, teamsOwner]);

  const notifyStateChanged = useCallback(() => {
    setRevision(value => value + 1);
    setTasksRevision(value => value + 1);
    setMembersRevision(value => value + 1);
    setAccountsRevision(value => value + 1);
    setUpdaterRevision(value => value + 1);
    setStorageRevision(value => value + 1);
  }, []);
  const retryRealtime = useCallback(() => {
    setRealtimeRetryNonce(value => value + 1);
  }, []);

  const handleRealtimeRefetch = useCallback(
    async (domains: readonly TeamRealtimeDomain[] = ['all']) => {
      if (domains.includes('membership')) {
        setAccessRevision(value => value + 1);
        requestSpaceAccessRecheck();
      }
      const broad = domains.includes('all') || domains.includes('membership');
      const catalog = broad || domains.includes('catalog') || domains.includes('launches');
      const accounts = broad || domains.includes('accounts') || domains.includes('launches');
      // Before any revision moves: a section that reads again on it must reach the server (092).
      const stale = activeTeamIdRef.current;
      if (stale)
        invalidateSpaceReads(
          stale,
          broad
            ? undefined
            : [
                ...(catalog ? (['catalogs', 'files', 'launches'] as const) : []),
                ...(accounts ? (['accounts', 'tasks'] as const) : []),
                ...(domains.includes('updater') ? (['catalogs'] as const) : []),
                ...(domains.includes('storage') ? (['storage', 'files'] as const) : []),
                ...(domains.includes('ranks') ? (['files'] as const) : []),
                ...(domains.includes('teams') ? (['members'] as const) : [])
              ]
        );
      if (stale && broad) renewSpaceUsage(stale);
      if (broad || domains.includes('updater') || domains.includes('launches'))
        setUpdaterRevision(value => value + 1);
      if (broad || domains.includes('storage') || domains.includes('launches'))
        setStorageRevision(value => value + 1);
      if (broad || domains.includes('ranks')) setRanksRevision(value => value + 1);
      const selected = activeTeamIdRef.current;
      if (catalog) {
        if (selected) catalogFreshness.invalidate(selected);
        setRevision(value => value + 1);
      }
      if (accounts) {
        setAccountsRevision(value => value + 1);
        if (selected)
          window.dispatchEvent(new CustomEvent('soty:accounts-finance', { detail: selected }));
      }
      if (broad) {
        setTasksRevision(value => value + 1);
        setMembersRevision(value => value + 1);
      }
      if (broad || domains.includes('teams')) await refreshTeams(true);
    },
    [refreshTeams, catalogFreshness]
  );
  const acknowledgeMembershipLoss = useCallback(() => setMembershipLost(null), []);

  /*
   * A space is open only while it is on the screen (024).
   *
   * Pressing the logo shows the tools again, but the space went on living behind them: its
   * realtime channel stayed subscribed and every change in it woke this tab. The space closes
   * when the address leaves it; which space to reopen is remembered, and `/team` walks back in.
   */
  const insideSpace = useBrowserRoute().startsWith('/team');
  // 057: an R2 space has no Drive feed to wake; its changes arrive as signals (FR-040).
  const activeOnR2 = spaceOnR2(activeTeam?.id, activeTeam);
  const channelState = useTeamRealtime({
    teamId: insideSpace ? (activeTeam?.id ?? null) : null,
    onRefetch: handleRealtimeRefetch,
    retryNonce: realtimeRetryNonce,
    enabled: realtime && insideSpace,
    r2: activeOnR2
  });
  // An open space keeps its Drive feed on the 1-minute cadence (perf 1.4.3).
  useWakeCatalogSync(realtime && insideSpace && !activeOnR2 ? (activeTeam?.id ?? null) : null);
  const realtimeState = useMemo(
    () =>
      channelState === 'connected' && activeTeam && !catalogFreshness.isFresh(activeTeam.id)
        ? 'reconnecting'
        : channelState,
    [channelState, activeTeam, catalogFreshness, catalogRevision]
  );

  const can = useCallback(
    (permission: TeamPermissionFlag) => activeTeam?.permissions[permission] === true,
    [activeTeam]
  );

  const [globalPolicy, setGlobalPolicy] = useState<{
    teamId: string;
    value: GlobalImageReadiness;
  } | null>(null);
  // Retain each space's proven epoch even across failed reads. Per space, not global: a
  // pilot space works in the epoch T0 will open while the others are still a step behind
  // (20261217100000), and one shared mark would hide every other space's answer.
  const globalPolicyWatermark = useRef(new Map<string, { epoch: number; observedAt: number }>());
  useEffect(() => {
    if (!activeTeam || !client?.getGlobalCatalogImageReadiness) return;
    let current = true;
    let readGeneration = 0;
    const controller = new AbortController();
    const revalidate = () => {
      const generation = ++readGeneration;
      void withReadDeadline(
        () => client.getGlobalCatalogImageReadiness!(activeTeam.id),
        controller.signal
      )
        .then(value => {
          if (current && generation === readGeneration) {
            const observedAt = Date.parse(value.observedAt);
            const previous = globalPolicyWatermark.current.get(activeTeam.id) ?? {
              epoch: 0,
              observedAt: 0
            };
            if (
              value.policyEpoch < previous.epoch ||
              (value.policyEpoch === previous.epoch && observedAt < previous.observedAt)
            )
              return;
            globalPolicyWatermark.current.set(activeTeam.id, {
              epoch: value.policyEpoch,
              observedAt
            });
            setGlobalPolicy({ teamId: activeTeam.id, value });
          }
        })
        .catch(() => {
          if (current && generation === readGeneration) setGlobalPolicy(null);
        });
    };
    const foreground = () => {
      if (document.visibilityState === 'visible') revalidate();
    };
    revalidate();
    window.addEventListener('focus', foreground);
    document.addEventListener('visibilitychange', foreground);
    return () => {
      current = false;
      controller.abort();
      window.removeEventListener('focus', foreground);
      document.removeEventListener('visibilitychange', foreground);
    };
  }, [activeTeam?.id, client, revision, storageRevision]);
  const globalImagePolicy = client?.getGlobalCatalogImageReadiness
    ? globalPolicy?.teamId === activeTeam?.id
      ? globalPolicy?.value
      : null
    : undefined;
  const value = useMemo<TeamContextValue>(
    () => ({
      globalImagePolicy,
      teams,
      activeTeamId: activeTeam?.id ?? null,
      activeTeam,
      permissions: activeTeam?.permissions ?? null,
      loading: loading || loadingTeams,
      error,
      revision,
      accessRevision,
      tasksRevision,
      membersRevision,
      accountsRevision,
      updaterRevision,
      storageRevision,
      ranksRevision,
      realtimeState,
      realtimeConnectionState: channelState,
      membershipLostTeamId,
      membershipLostName,
      acknowledgeMembershipLoss,
      hasEnteredSpace: activeTeam !== null,
      setActiveTeamId,
      enterSpace,
      leaveSpace,
      replaceTeams,
      refreshTeams,
      notifyStateChanged,
      retryRealtime,
      can
    }),
    [
      globalImagePolicy,
      acknowledgeMembershipLoss,
      activeTeam,
      can,
      channelState,
      enterSpace,
      error,
      leaveSpace,
      loading,
      loadingTeams,
      membershipLostTeamId,
      membershipLostName,
      notifyStateChanged,
      retryRealtime,
      realtimeState,
      refreshTeams,
      replaceTeams,
      revision,
      accessRevision,
      tasksRevision,
      membersRevision,
      accountsRevision,
      updaterRevision,
      storageRevision,
      ranksRevision,
      setActiveTeamId,
      teams
    ]
  );

  return (
    <CatalogFreshnessContext.Provider value={catalogFreshness}>
      <TeamContext.Provider value={value}>{children}</TeamContext.Provider>
    </CatalogFreshnessContext.Provider>
  );
}

export function TeamContextOverride({
  value,
  children
}: {
  value: TeamContextValue;
  children: ReactNode;
}) {
  return <TeamContext.Provider value={value}>{children}</TeamContext.Provider>;
}

export function useTeam(): TeamContextValue {
  const value = useContext(TeamContext);
  if (!value) throw new Error('useTeam must be used inside TeamProvider');
  return value;
}

export function useOptionalTeam(): TeamContextValue | null {
  return useContext(TeamContext);
}

export function selectEffectivePermissions(value: TeamContextValue): TeamPermissions | null {
  return value.activeTeam?.permissions ?? null;
}

export function selectCan(value: TeamContextValue, permission: TeamPermissionFlag): boolean {
  return value.activeTeam?.permissions[permission] === true;
}

/** Unknown current policy hides legacy controls until the authoritative read completes. */
export function useLegacyCatalogImageSettings(): boolean {
  const policy = useOptionalTeam()?.globalImagePolicy;
  return policy === undefined || policy?.state === 'prepared';
}
