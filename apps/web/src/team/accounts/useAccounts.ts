import { useVisibleSerialRead } from '../catalog/useVisibleSerialRead';
import { accountFlowId, emitAccountSignal, type AccountSignal } from './analytics';
import { useCallback, useEffect, useRef, useState } from 'react';
import { withReadDeadline } from '../readCoordinator';
import {
  sortTeamAccounts,
  financeToday,
  type TeamAccountAgentSummary,
  type TeamAccountSummary,
  type TeamAccountLaunchSummary,
  type TeamAccountLaunchAssignment,
  type TeamAgentRunMarker,
  type TeamAgentRunMarkerSnapshot,
  WORKSPACE_READ_CODES
} from '@video-compressor/shared';
import { teamApi } from '../../api/team';
import { accountsWorkspaceApi } from '../../api/team-accounts-workspace';

/** Pauses before each automatic re-read of a failed account list. */
// 092: the first re-read goes at once — a cut read is usually gone by the next request.
const ACCOUNT_READ_RETRY_MS = [0, 1_500, 4_000, 10_000] as const;

function isReadTimeout(cause: unknown): boolean {
  return (
    cause !== null &&
    typeof cause === 'object' &&
    'code' in cause &&
    cause.code === WORKSPACE_READ_CODES[0]
  );
}

/** A dropped connection or a slow answer may pass; a refusal will not. */
function retryableAccountRead(cause: unknown): boolean {
  if (cause === null || typeof cause !== 'object') return true;
  if ('retryable' in cause && cause.retryable === true) return true;
  if (!('code' in cause)) return true;
  return (WORKSPACE_READ_CODES as readonly unknown[]).includes(cause.code);
}

/**
 * The client seam for the accounts section: what `AccountSpace` needs of the
 * API and nothing more, so a test can hand it a stub and a preview a fixture.
 */
export interface AccountsClient {
  listAccounts(teamId: string, options?: { signal?: AbortSignal }): Promise<TeamAccountSummary[]>;
  createAccount(input: {
    teamId: string;
    name: string;
    startsOn?: string;
    timezone?: string;
  }): Promise<TeamAccountSummary>;
  renameAccount(input: {
    teamId: string;
    accountId: string;
    name: string;
  }): Promise<Omit<TeamAccountSummary, 'agents'>>;
  setAccountTwoFactor(input: {
    teamId: string;
    accountId: string;
    seed: string | null;
  }): Promise<void>;
  getAccountTwoFactorCode(input: {
    teamId: string;
    accountId: string;
  }): Promise<{ code: string; expiresInMs: number }>;
  getAccountTwoFactorSeed(input: { teamId: string; accountId: string }): Promise<string | null>;
  deleteAccount(input: { teamId: string; accountId: string }): Promise<true>;
  addAccountAgent(input: {
    teamId: string;
    accountId: string;
    agentId: string;
    note?: string | null;
    timezone?: string;
    startsOn?: string;
  }): Promise<TeamAccountAgentSummary>;
  updateAccountAgent(input: {
    teamId: string;
    agentRowId: string;
    agentId: string;
  }): Promise<TeamAccountAgentSummary>;
  deleteAccountAgent(input: { teamId: string; agentRowId: string }): Promise<true>;
  addAgentRun(input: {
    teamId: string;
    agentRowId: string;
    note: string;
  }): Promise<TeamAccountAgentSummary>;
  updateAgentRun(input: {
    teamId: string;
    runId: string;
    note: string;
  }): Promise<TeamAccountAgentSummary>;
  deleteAgentRun(input: { teamId: string; runId: string }): Promise<TeamAccountAgentSummary>;
  setAgentRunMarker(input: {
    teamId: string;
    runId: string;
    marker: TeamAgentRunMarker | null;
  }): Promise<TeamAccountAgentSummary>;
  clearAgentRunMarkers(input: { teamId: string }): Promise<TeamAgentRunMarkerSnapshot[]>;
  clearAgentRuns(input: { teamId: string; agentRowId: string }): Promise<TeamAccountAgentSummary>;
  attachAgentLabel(input: {
    teamId: string;
    agentRowId: string;
    labelId: string;
  }): Promise<TeamAccountAgentSummary>;
  detachAgentLabel(input: {
    teamId: string;
    agentRowId: string;
    labelId: string;
  }): Promise<TeamAccountAgentSummary>;
}

/** What changes something: the reads go without a signal of their own. */
type RetainedOperation = Exclude<
  keyof AccountsClient,
  'listAccounts' | 'getAccountTwoFactorCode' | 'getAccountTwoFactorSeed'
>;

type AgentWriteOperation =
  | 'updateAccountAgent'
  | 'addAgentRun'
  | 'updateAgentRun'
  | 'deleteAgentRun'
  | 'setAgentRunMarker'
  | 'clearAgentRuns'
  | 'attachAgentLabel'
  | 'detachAgentLabel';
type AgentWriteInput<K extends AgentWriteOperation> = Omit<
  Parameters<AccountsClient[K]>[0],
  'teamId'
>;

const defaultClient: AccountsClient = teamApi;

function creationDay(
  startsOn: string | undefined,
  timezone: string | undefined
): AccountSignal['day'] {
  if (!startsOn) return undefined;
  const today = financeToday(timezone);
  const previous = new Date(`${today}T00:00:00Z`);
  previous.setUTCDate(previous.getUTCDate() - 1);
  return startsOn === today
    ? 'today'
    : startsOn === previous.toISOString().slice(0, 10)
      ? 'previous'
      : 'historical';
}

// Account state belongs to the mounted auth/team scope; no cross-user module cache.

function replaceAccount(
  accounts: TeamAccountSummary[],
  accountId: string,
  update: (account: TeamAccountSummary) => TeamAccountSummary
): TeamAccountSummary[] {
  return sortTeamAccounts(
    accounts.map(account => (account.id === accountId ? update(account) : account))
  );
}

/**
 * The accounts of a space, kept live.
 *
 * Every mutation applies the row the server returned straight into local state,
 * so the person who made the change sees it at once; the realtime channel is
 * for everyone else, and for the rare case where a write raced a read. The
 * list is small — tens of accounts, a few agents each — so there is no paging
 * and no partial refetch: a change anywhere re-reads the whole list.
 */
export function useAccounts({
  teamId,
  revision = 0,
  client = defaultClient,
  from,
  to,
  timezone
}: {
  teamId: string;
  revision?: number;
  client?: AccountsClient;
  from?: string;
  to?: string;
  timezone?: string;
}) {
  const [accounts, setAccounts] = useState<TeamAccountSummary[]>([]);
  const [loading, setLoading] = useState(true);
  const [launchSummaries, setLaunchSummaries] = useState<TeamAccountLaunchSummary[]>([]);
  const [launchAssignments, setLaunchAssignments] = useState<TeamAccountLaunchAssignment[]>([]);
  const [assignmentCoverage, setAssignmentCoverage] = useState<'complete' | 'partial'>('partial');
  const [launchCoverage, setLaunchCoverage] = useState<'complete' | 'partial'>('complete');
  const [orderVersions, setOrderVersions] = useState({
    socials: '0',
    agents: {} as Record<string, string>
  });
  const [error, setError] = useState<string | null>(null);
  const generation = useRef(0);

  /**
   * How many writes this space has taken from here.
   *
   * Every write also fires a realtime event, which schedules a re-read — and a
   * re-read that *started* before a later write answers with the row as it was
   * before it. Applying that answer puts the old figure back on screen a second
   * after someone typed the new one, and the only tell is that it eventually
   * corrects itself. So a read that spans a write is dropped: the write already
   * applied the row the server returned, and the next event brings a fresh
   * read anyway.
   *
   * A counter rather than a clock: a write and a read can land in the same
   * millisecond, and `Date.now()` cannot tell which came first.
   */
  const writes = useRef(0);
  const overviewApplied = useRef<string[]>([]);
  const appliedSignals = useRef<
    {
      flowId: string;
      operation: RetainedOperation;
      day?: AccountSignal['day'];
    }[]
  >([]);
  const retained = useCallback(
    async <T>(
      operation: RetainedOperation,
      execute: () => Promise<T>,
      day?: AccountSignal['day']
    ): Promise<T> => {
      const flowId = accountFlowId();
      const context = day ? { day } : {};
      emitAccountSignal('retained_action', 'requested', { flowId, operation, ...context });
      try {
        const result = await execute();
        emitAccountSignal('retained_action', 'accepted', {
          flowId,
          operation,
          outcome: 'success',
          ...context
        });
        appliedSignals.current.push({ flowId, operation, ...context });
        return result;
      } catch (error) {
        const code =
          error !== null && typeof error === 'object' && 'code' in error ? error.code : 'UNKNOWN';
        emitAccountSignal('retained_action', 'terminal', {
          flowId,
          operation,
          ...context,
          code,
          outcome: 'failure',
          result: 'failed'
        });
        throw error;
      }
    },
    []
  );
  useEffect(() => {
    // This effect runs after canonical local account state reaches React's commit.
    // This hook can prove accounts only; finance and launch rendering belong to
    // the composition owner and must never be inferred from an account read.
    for (const flowId of overviewApplied.current.splice(0)) {
      emitAccountSignal('overview', 'applied', {
        flowId,
        outcome: 'success',
        result: 'partial',
        coverage: 'accounts_only'
      });
    }
    for (const { flowId, operation, day } of appliedSignals.current.splice(0)) {
      emitAccountSignal('retained_action', 'applied', {
        flowId,
        operation,
        ...(day ? { day } : {}),
        outcome: 'success',
        result: 'complete'
      });
    }
  }, [accounts]);

  /**
   * A failed list read retries by itself before it shows an error.
   *
   * Production sees the overview fail for a moment — a Mac waking, Wi-Fi
   * switching, a session handed to another tab — while the finance read next to
   * it succeeds. The list then sat behind a red "could not load" until someone
   * pressed Retry, although the next read would have worked. The pause shows the
   * loading rows, not an empty list; the error appears only when every retry
   * failed.
   */
  const retry = useRef<{ attempts: number; timer: ReturnType<typeof setTimeout> | null }>({
    attempts: 0,
    timer: null
  });
  const readAgain = useRef<() => Promise<unknown>>(() => Promise.resolve());
  const stopRetry = useCallback((resetAttempts: boolean) => {
    if (retry.current.timer !== null) clearTimeout(retry.current.timer);
    retry.current.timer = null;
    if (resetAttempts) retry.current.attempts = 0;
  }, []);

  const readAccounts = useCallback(
    async (signal: AbortSignal, deferFresh: () => void): Promise<TeamAccountSummary[] | null> => {
      const flowId = accountFlowId();
      let retrying = false;
      emitAccountSignal('overview', 'requested', { flowId, coverage: 'accounts_only' });
      const requestGeneration = ++generation.current;
      const writesBefore = writes.current;
      setLoading(true);
      try {
        const { overview, next } = await withReadDeadline(async child => {
          const overview =
            client === defaultClient && from && to && timezone
              ? await accountsWorkspaceApi.overview(teamId, from, to, timezone, { signal: child })
              : null;
          const next = overview?.accounts ?? (await client.listAccounts(teamId, { signal: child }));
          return { overview, next };
        }, signal);
        if (
          signal.aborted ||
          requestGeneration !== generation.current ||
          writes.current !== writesBefore
        ) {
          if (!signal.aborted && requestGeneration === generation.current) deferFresh();
          emitAccountSignal('overview', 'terminal', {
            flowId,
            result: 'cancelled',
            outcome: 'cancelled',
            coverage: 'accounts_only'
          });
          return null;
        }
        const canonical = sortTeamAccounts(next);
        emitAccountSignal('overview', 'accepted', {
          flowId,
          result: 'partial',
          outcome: 'success',
          coverage: 'accounts_only',
          count: canonical.length
        });
        overviewApplied.current.push(flowId);
        setAccounts(canonical);
        if (overview) {
          setLaunchSummaries(overview.launchSummaries ?? []);
          setLaunchAssignments(overview.launchAssignments ?? []);
          setAssignmentCoverage(overview.assignmentCoverage ?? 'partial');
          setLaunchCoverage(overview.launchCoverage ?? 'partial');
        }
        if (overview)
          setOrderVersions({
            socials: overview.socialOrderVersion,
            agents: overview.agentOrderVersions
          });
        stopRetry(true);
        setError(null);
        return canonical;
      } catch (cause) {
        const cancelled = signal.aborted || requestGeneration !== generation.current;
        emitAccountSignal('overview', 'terminal', {
          flowId,
          result: cancelled ? 'cancelled' : 'failed',
          outcome: cancelled ? 'cancelled' : 'failure',
          code: cancelled
            ? undefined
            : cause !== null && typeof cause === 'object' && 'code' in cause
              ? cause.code
              : 'UNKNOWN',
          coverage: 'accounts_only'
        });
        if (!cancelled) {
          const attempt = retry.current.attempts;
          if (attempt < ACCOUNT_READ_RETRY_MS.length && retryableAccountRead(cause)) {
            retrying = true;
            stopRetry(false);
            retry.current.attempts = attempt + 1;
            // A read that already waited out its whole term is re-read at once too: 1.5–4 s more
            // on top of the 15 s held the skeleton for 19–23 s (092, PERF finding 7).
            retry.current.timer = setTimeout(
              () => {
                retry.current.timer = null;
                void readAgain.current();
              },
              isReadTimeout(cause) ? 0 : ACCOUNT_READ_RETRY_MS[attempt]
            );
          } else {
            setError(cause instanceof Error ? cause.message : 'INVALID_RESPONSE');
          }
        }
        return null;
      } finally {
        if (!retrying && !signal.aborted && requestGeneration === generation.current)
          setLoading(false);
      }
    },
    [client, teamId, from, to, timezone, stopRetry]
  );

  const read = useVisibleSerialRead({
    scopeKey: JSON.stringify([teamId, from, to, timezone]),
    client,
    revision,
    manualWhenHidden: true,
    bindScope: true,
    immediate: true,
    read: readAccounts
  });
  readAgain.current = read;
  // A new scope starts with a full set of retries; leaving it cancels a pending one.
  useEffect(() => () => stopRetry(true), [client, teamId, from, to, timezone, stopRetry]);
  // A list that gave up re-reads when the connection comes back.
  useEffect(() => {
    if (!error) return;
    const online = () => {
      stopRetry(true);
      void read();
    };
    window.addEventListener('online', online);
    return () => window.removeEventListener('online', online);
  }, [error, read, stopRetry]);
  const refetch = useCallback(async () => {
    stopRetry(true);
    return (await read()) ?? null;
  }, [read, stopRetry]);
  useEffect(
    () => () => {
      generation.current += 1;
    },
    [refetch]
  );

  // TeamContext owns the only workspace realtime channel. A local mutation
  // still applies its canonical response immediately; revision refreshes peers.
  const createAccount = useCallback(
    async (name: string, startsOn?: string) => {
      const created = await retained(
        'createAccount',
        () => client.createAccount({ teamId, name, ...(startsOn ? { startsOn, timezone } : {}) }),
        creationDay(startsOn, timezone)
      );
      writes.current += 1;
      setAccounts(current =>
        sortTeamAccounts(
          current.some(item => item.id === created.id) ? current : [...current, created]
        )
      );
      return created;
    },
    [client, retained, teamId, timezone]
  );

  const renameAccount = useCallback(
    async (accountId: string, name: string) => {
      const renamed = await retained('renameAccount', () =>
        client.renameAccount({ teamId, accountId, name })
      );
      writes.current += 1;
      setAccounts(current =>
        replaceAccount(current, accountId, account => ({ ...account, ...renamed }))
      );
      return renamed;
    },
    [client, retained, teamId]
  );

  const deleteAccount = useCallback(
    async (accountId: string) => {
      await retained('deleteAccount', () => client.deleteAccount({ teamId, accountId }));
      writes.current += 1;
      setAccounts(current => current.filter(account => account.id !== accountId));
    },
    [client, retained, teamId]
  );

  const setAccountTwoFactor = useCallback(
    async (accountId: string, seed: string | null) => {
      await retained('setAccountTwoFactor', () =>
        client.setAccountTwoFactor({ teamId, accountId, seed })
      );
      writes.current += 1;
      setAccounts(current =>
        replaceAccount(current, accountId, account => ({
          ...account,
          hasTwoFactor: seed !== null
        }))
      );
    },
    [client, retained, teamId]
  );

  const addAgent = useCallback(
    async (
      accountId: string,
      agentId: string,
      note: string | null,
      timezone?: string,
      startsOn?: string
    ) => {
      const created = await retained(
        'addAccountAgent',
        () =>
          client.addAccountAgent({
            teamId,
            accountId,
            agentId,
            note,
            timezone,
            ...(startsOn ? { startsOn } : {})
          }),
        creationDay(startsOn, timezone)
      );
      writes.current += 1;
      setAccounts(current =>
        replaceAccount(current, accountId, account => ({
          ...account,
          ...(account.startsOn && created.startsOn && created.startsOn < account.startsOn
            ? { startsOn: created.startsOn }
            : {}),
          agents: account.agents.some(agent => agent.id === created.id)
            ? account.agents
            : [...account.agents, created]
        }))
      );
      return created;
    },
    [client, retained, teamId]
  );

  /** Replaces one agent in place with what a write returned. */
  const putAgent = useCallback((updated: TeamAccountAgentSummary) => {
    writes.current += 1;
    setAccounts(current =>
      replaceAccount(current, updated.accountId, account => ({
        ...account,
        agents: account.agents.map(item =>
          item.id === updated.id ? { ...item, ...updated } : item
        )
      }))
    );
    return updated;
  }, []);

  const writeAgent = useCallback(
    async <K extends AgentWriteOperation>(operation: K, input: AgentWriteInput<NoInfer<K>>) => {
      // The closed operation/input pair is checked at every caller; dispatch is
      // the only assertion needed for TypeScript's union of method signatures.
      const invoke = client[operation] as (
        this: AccountsClient,
        input: AgentWriteInput<K> & { teamId: string }
      ) => Promise<TeamAccountAgentSummary>;
      return putAgent(await retained(operation, () => invoke.call(client, { ...input, teamId })));
    },
    [client, putAgent, retained, teamId]
  );
  const updateAgent = useCallback(
    (agent: TeamAccountAgentSummary, agentId: string) =>
      writeAgent('updateAccountAgent', { agentRowId: agent.id, agentId }),
    [writeAgent]
  );
  const addRun = useCallback(
    (agent: TeamAccountAgentSummary, note: string) =>
      writeAgent('addAgentRun', { agentRowId: agent.id, note }),
    [writeAgent]
  );
  const updateRun = useCallback(
    (runId: string, note: string) => writeAgent('updateAgentRun', { runId, note }),
    [writeAgent]
  );
  const deleteRun = useCallback(
    (runId: string) => writeAgent('deleteAgentRun', { runId }),
    [writeAgent]
  );
  /** The colour a press on the run landed on; null clears it. */
  const setRunMarker = useCallback(
    (runId: string, marker: TeamAgentRunMarker | null) =>
      writeAgent('setAgentRunMarker', { runId, marker }),
    [writeAgent]
  );

  /**
   * Takes every marker off the space in one call, and hands back what they
   * were so the toast can put them back one by one.
   */
  const clearMarkers = useCallback(async () => {
    const cleared = await retained('clearAgentRunMarkers', () =>
      client.clearAgentRunMarkers({ teamId })
    );
    writes.current += 1;
    setAccounts(current =>
      current.map(account => ({
        ...account,
        agents: account.agents.map(agent => ({
          ...agent,
          runs: agent.runs.map(run => (run.marker === null ? run : { ...run, marker: null }))
        }))
      }))
    );
    return cleared;
  }, [client, retained, teamId]);

  /** Frees the agent: every run goes at once. */
  const clearRuns = useCallback(
    (agent: TeamAccountAgentSummary) => writeAgent('clearAgentRuns', { agentRowId: agent.id }),
    [writeAgent]
  );
  const attachLabel = useCallback(
    (agent: TeamAccountAgentSummary, labelId: string) =>
      writeAgent('attachAgentLabel', { agentRowId: agent.id, labelId }),
    [writeAgent]
  );
  const detachLabel = useCallback(
    (agent: TeamAccountAgentSummary, labelId: string) =>
      writeAgent('detachAgentLabel', { agentRowId: agent.id, labelId }),
    [writeAgent]
  );

  const deleteAgent = useCallback(
    async (agent: TeamAccountAgentSummary) => {
      await retained('deleteAccountAgent', () =>
        client.deleteAccountAgent({ teamId, agentRowId: agent.id })
      );
      writes.current += 1;
      setAccounts(current =>
        replaceAccount(current, agent.accountId, account => ({
          ...account,
          agents: account.agents.filter(item => item.id !== agent.id)
        }))
      );
    },
    [client, retained, teamId]
  );

  return {
    accounts,
    orderVersions,
    launchSummaries,
    launchAssignments,
    assignmentCoverage,
    launchCoverage,
    loading,
    error,
    refetch,
    createAccount,
    renameAccount,
    deleteAccount,
    setAccountTwoFactor,
    addAgent,
    updateAgent,
    deleteAgent,
    addRun,
    updateRun,
    deleteRun,
    setRunMarker,
    clearMarkers,
    clearRuns,
    attachLabel,
    detachLabel
  };
}
