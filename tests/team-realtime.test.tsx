// @vitest-environment jsdom
import React from 'react';
import { act, cleanup, renderHook } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { getSupabaseClient } from '../apps/web/src/lib/supabase';
import {
  REALTIME_CATCH_UP_SPREAD_MS,
  REALTIME_REJOIN_MS,
  REALTIME_REREAD_MS,
  useTeamRealtime
} from '../apps/web/src/team/useTeamRealtime';
import { TeamProvider, useTeam } from '../apps/web/src/team/TeamContext';
import type { TeamContextSnapshot } from '../apps/web/src/api/team';
import { DEFAULT_ROLE_PERMISSIONS } from '@video-compressor/shared';
import { useTasks } from '../apps/web/src/team/tasks/useTasks';
import { useFolderPage } from '../apps/web/src/team/explorer/useFolderPage';

vi.mock('../apps/web/src/lib/supabase', () => ({ getSupabaseClient: vi.fn() }));

type Callback = (payload?: { new?: { event_kind?: string } }) => void;
let events: Map<string, Callback>;
let status: (value: string) => void;
let removeChannel: ReturnType<typeof vi.fn>;

beforeEach(() => {
  vi.useFakeTimers();
  events = new Map();
  const channel = {
    on: vi.fn((_: string, filter: { table: string }, callback: Callback) => {
      events.set(filter.table, callback);
      return channel;
    }),
    subscribe: vi.fn((callback: (value: string) => void) => {
      status = callback;
      return channel;
    })
  };
  removeChannel = vi.fn().mockResolvedValue(undefined);
  vi.mocked(getSupabaseClient).mockReturnValue({
    channel: vi.fn().mockReturnValue(channel),
    removeChannel
  } as unknown as ReturnType<typeof getSupabaseClient>);
});
afterEach(() => {
  cleanup();
  localStorage.clear();
  vi.useRealTimers();
  vi.resetAllMocks();
});

describe('team Realtime invalidation', () => {
  it('keeps catalog bursts out of task, member, account and team-list reads', async () => {
    const team: TeamContextSnapshot = {
      id: '21000000-0000-4000-8000-000000000001',
      name: 'Team',
      role: 'owner',
      permissions: DEFAULT_ROLE_PERMISSIONS.owner,
      connectionState: 'connected'
    };
    window.history.replaceState(null, '', `/team/${team.id}`);
    localStorage.setItem('wishly.active-team.v1', team.id);
    const client = { listTeams: vi.fn(async () => [team]), listTasks: vi.fn(async () => []) };
    const view = renderHook(
      () => {
        const context = useTeam();
        useTasks({ teamId: team.id, revision: context.tasksRevision, client: client as never });
        return context;
      },
      {
        wrapper: ({ children }) => (
          <TeamProvider initialTeams={[team]} client={client}>
            {children}
          </TeamProvider>
        )
      }
    );
    await act(async () => {});
    act(() => status('SUBSCRIBED'));
    await act(async () => vi.advanceTimersByTimeAsync(1001));
    const before = {
      catalog: view.result.current.revision,
      tasks: view.result.current.tasksRevision,
      members: view.result.current.membersRevision,
      accounts: view.result.current.accountsRevision,
      taskReads: client.listTasks.mock.calls.length,
      reads: client.listTeams.mock.calls.length
    };
    for (let i = 0; i < 10; i++) {
      act(() => events.get('team_catalog_events')?.());
      await act(async () => vi.advanceTimersByTimeAsync(1000));
    }
    expect(view.result.current.revision).toBe(before.catalog + 10);
    expect(view.result.current.tasksRevision).toBe(before.tasks);
    expect(view.result.current.membersRevision).toBe(before.members);
    expect(view.result.current.accountsRevision).toBe(before.accounts);
    expect(client.listTeams).toHaveBeenCalledTimes(before.reads);
    expect(client.listTasks).toHaveBeenCalledTimes(before.taskReads);
    act(() => events.get('team_membership_access_signals')?.());
    await act(async () => vi.advanceTimersByTimeAsync(0));
    expect(view.result.current.membersRevision).toBe(before.members! + 1);
    expect(client.listTeams).toHaveBeenCalledTimes(before.reads + 1);
  });

  it('isolates file completion from updater reads and refreshes connection metadata separately', async () => {
    const team: TeamContextSnapshot = {
      id: '21000000-0000-4000-8000-000000000001',
      name: 'Team',
      role: 'owner',
      permissions: DEFAULT_ROLE_PERMISSIONS.owner,
      connectionState: 'connected'
    };
    window.history.replaceState(null, '', `/team/${team.id}`);
    localStorage.setItem('wishly.active-team.v1', team.id);
    const client = { listTeams: vi.fn(async () => [team]) };
    const view = renderHook(() => useTeam(), {
      wrapper: ({ children }) => (
        <TeamProvider initialTeams={[team]} client={client}>
          {children}
        </TeamProvider>
      )
    });
    await act(async () => {});
    act(() => status('SUBSCRIBED'));
    await act(async () => vi.advanceTimersByTimeAsync(1001));
    const before = {
      updater: view.result.current.updaterRevision!,
      storage: view.result.current.storageRevision!,
      tasks: view.result.current.tasksRevision,
      members: view.result.current.membersRevision,
      reads: client.listTeams.mock.calls.length
    };
    for (const event_kind of ['folder_indexed', 'thumbnail_ready']) {
      act(() => events.get('team_catalog_events')?.({ new: { event_kind } }));
      await act(async () => vi.advanceTimersByTimeAsync(1000));
    }
    expect(view.result.current.storageRevision).toBe(before.storage + 2);
    expect(view.result.current.updaterRevision).toBe(before.updater);
    expect(client.listTeams).toHaveBeenCalledTimes(before.reads);
    act(() => events.get('team_catalog_events')?.({ new: { event_kind: 'storage_state' } }));
    await act(async () => vi.advanceTimersByTimeAsync(1000));
    expect(client.listTeams).toHaveBeenCalledTimes(before.reads + 1);
    expect(view.result.current.updaterRevision).toBe(before.updater);
    expect(view.result.current.tasksRevision).toBe(before.tasks);
    expect(view.result.current.membersRevision).toBe(before.members);
    for (const event_kind of ['sync_state', 'upserted', 'future_kind']) {
      act(() => events.get('team_catalog_events')?.({ new: { event_kind } }));
      await act(async () => vi.advanceTimersByTimeAsync(1000));
    }
    expect(view.result.current.updaterRevision).toBe(before.updater + 3);
  });

  it('urgently rereads current permissions from an own-row signal without catalog traffic', async () => {
    const onRefetch = vi.fn().mockResolvedValue(undefined);
    renderHook(() => useTeamRealtime({ teamId: 'team-1', onRefetch }));
    expect(events.has('team_membership_access_signals')).toBe(true);
    act(() => events.get('team_membership_access_signals')?.());
    await act(async () => vi.advanceTimersByTimeAsync(0));
    expect(onRefetch).toHaveBeenCalledOnce();
  });

  it('subscribes to catalog inserts so history cleanup does not refetch the workspace', () => {
    renderHook(() => useTeamRealtime({ teamId: 'team-1', onRefetch: vi.fn() }));
    const client = vi.mocked(getSupabaseClient).mock.results.at(-1)?.value;
    const channel = client ? vi.mocked(client.channel).mock.results[0]?.value : null;
    expect(channel.on).toHaveBeenCalledWith(
      'postgres_changes',
      expect.objectContaining({ table: 'team_catalog_events', event: 'INSERT' }),
      expect.any(Function)
    );
  });
  it('keeps the workspace stale when teams refresh but its catalog read fails, then recovers on retry', async () => {
    const team: TeamContextSnapshot = {
      id: '21000000-0000-4000-8000-000000000001',
      name: 'Team',
      role: 'owner',
      permissions: DEFAULT_ROLE_PERMISSIONS.owner,
      connectionState: 'connected'
    };
    window.history.replaceState(null, '', `/team/${team.id}`);
    localStorage.setItem('wishly.active-team.v1', team.id);
    const client = {
      listTeams: vi.fn(async () => [team]),
      listFolderPage: vi.fn().mockRejectedValue(new Error('offline'))
    };
    const view = renderHook(
      () => {
        const context = useTeam();
        const page = useFolderPage({
          teamId: team.id,
          client,
          parentFolderId: null,
          revision: context.revision
        });
        return { context, page };
      },
      {
        wrapper: ({ children }) => (
          <TeamProvider initialTeams={[team]} client={client}>
            {children}
          </TeamProvider>
        )
      }
    );
    act(() => status('SUBSCRIBED'));
    await act(async () => vi.advanceTimersByTimeAsync(1_000));
    expect(client.listTeams).toHaveBeenCalled();
    expect(view.result.current.page.error).toBe(true);
    expect(view.result.current.context.realtimeState).toBe('reconnecting');
    expect(view.result.current.context.realtimeConnectionState).toBe('connected');
    client.listFolderPage.mockResolvedValue({ rows: [], total: 0, next: null });
    act(() => view.result.current.context.retryRealtime());
    act(() => status('SUBSCRIBED'));
    await act(async () => vi.advanceTimersByTimeAsync(1_000));
    expect(view.result.current.page.error).toBe(false);
    expect(view.result.current.context.realtimeState).toBe('connected');
    expect(view.result.current.context.realtimeConnectionState).toBe('connected');
    window.history.replaceState(null, '', '/');
  });
  it('subscribes only to published catalog and operation events and catches the subscribe race', async () => {
    const onRefetch = vi.fn().mockResolvedValue(undefined);
    const { result } = renderHook(() => useTeamRealtime({ teamId: 'team-1', onRefetch }));
    expect([...events.keys()].sort()).toEqual([
      'team_account_workspace_signals',
      'team_catalog_events',
      'team_catalog_image_imports',
      'team_catalog_image_storage_signals',
      'team_catalog_video_r2_signals',
      'team_launch_signals',
      'team_launch_workspace_signals',
      'team_membership_access_signals',
      'team_operations'
    ]);
    act(() => status('SUBSCRIBED'));
    expect(result.current).toBe('connecting');
    await act(async () => vi.advanceTimersByTimeAsync(1_000));
    expect(onRefetch).toHaveBeenCalledTimes(1);
    expect(result.current).toBe('connected');
  });

  it('coalesces account and Launch workspace invalidations without adding a second subscription', async () => {
    const onRefetch = vi.fn().mockResolvedValue(undefined);
    const { result, unmount } = renderHook(() => useTeamRealtime({ teamId: 'team-1', onRefetch }));
    const client = vi.mocked(getSupabaseClient).mock.results[0]?.value;
    if (!client) throw new Error('Supabase fixture missing');
    act(() => status('SUBSCRIBED'));
    await act(async () => vi.advanceTimersByTimeAsync(1_000));
    expect(result.current).toBe('connected');
    act(() => {
      events.get('team_launch_workspace_signals')!();
      events.get('team_account_workspace_signals')!();
      events.get('team_account_workspace_signals')!();
    });
    await act(async () => vi.advanceTimersByTimeAsync(1_000));
    expect(onRefetch).toHaveBeenCalledTimes(2);
    expect(client.channel).toHaveBeenCalledTimes(1);
    unmount();
    expect(removeChannel).toHaveBeenCalledTimes(1);
  });
  it('rereads quota after private cleanup or sibling-workspace owner-budget changes on the same channel', async () => {
    let charged = 100;
    let visibleUsed = 100;
    const onRefetch = vi.fn(async () => {
      visibleUsed = charged;
    });
    const view = renderHook(() => useTeamRealtime({ teamId: 'team-1', onRefetch }));
    const client = vi.mocked(getSupabaseClient).mock.results[0]?.value;
    act(() => status('SUBSCRIBED'));
    await act(async () => vi.advanceTimersByTimeAsync(1000));
    // No public import/pool mutation occurs when a private purge completes.
    charged = 0;
    act(() => events.get('team_catalog_image_storage_signals')!());
    await act(async () => vi.advanceTimersByTimeAsync(1000));
    expect(visibleUsed).toBe(0);
    // A different workspace shares this owner's account allowance.
    charged = 250;
    act(() => events.get('team_catalog_image_storage_signals')!());
    await act(async () => vi.advanceTimersByTimeAsync(1000));
    expect(visibleUsed).toBe(250);
    expect(onRefetch).toHaveBeenCalledTimes(3);
    expect(client?.channel).toHaveBeenCalledOnce();
    view.unmount();
  });

  it('shows a launch step at once after quiet, and gathers steps that follow each other', async () => {
    const onRefetch = vi.fn(async () => {});
    const view = renderHook(() => useTeamRealtime({ teamId: 'team-1', onRefetch }));
    act(() => status('SUBSCRIBED'));
    await act(async () => vi.advanceTimersByTimeAsync(5_000));
    onRefetch.mockClear();
    act(() => events.get('team_launch_signals')!());
    await act(async () => vi.advanceTimersByTimeAsync(150));
    expect(onRefetch).toHaveBeenCalledTimes(1);
    act(() => events.get('team_launch_signals')!());
    await act(async () => vi.advanceTimersByTimeAsync(150));
    expect(onRefetch).toHaveBeenCalledTimes(1);
    await act(async () => vi.advanceTimersByTimeAsync(850));
    expect(onRefetch).toHaveBeenCalledTimes(2);
    view.unmount();
  });

  it('does not let an older catalog response clear a newer invalidation', async () => {
    const team: TeamContextSnapshot = {
      id: '21000000-0000-4000-8000-000000000002',
      name: 'Team',
      role: 'owner',
      permissions: DEFAULT_ROLE_PERMISSIONS.owner,
      connectionState: 'connected'
    };
    window.history.replaceState(null, '', `/team/${team.id}`);
    localStorage.setItem('wishly.active-team.v1', team.id);
    const empty = { rows: [], total: 0, next: null };
    const client = {
      listTeams: vi.fn(async () => [team]),
      listFolderPage: vi.fn().mockResolvedValue(empty)
    };
    const view = renderHook(
      () => {
        const context = useTeam();
        useFolderPage({
          teamId: team.id,
          client,
          parentFolderId: null,
          revision: context.revision
        });
        return context;
      },
      {
        wrapper: ({ children }) => (
          <TeamProvider initialTeams={[team]} client={client}>
            {children}
          </TeamProvider>
        )
      }
    );
    act(() => status('SUBSCRIBED'));
    await act(async () => vi.advanceTimersByTimeAsync(1_000));
    expect(view.result.current.realtimeState).toBe('connected');
    let first!: (value: typeof empty) => void;
    let second!: (value: typeof empty) => void;
    client.listFolderPage
      .mockImplementationOnce(
        () =>
          new Promise(resolve => {
            first = resolve;
          })
      )
      .mockImplementationOnce(
        () =>
          new Promise(resolve => {
            second = resolve;
          })
      );
    act(() => events.get('team_catalog_events')!());
    await act(async () => vi.advanceTimersByTimeAsync(1_000));
    act(() => events.get('team_catalog_events')!());
    await act(async () => vi.advanceTimersByTimeAsync(1_000));
    await act(async () => first(empty));
    expect(view.result.current.realtimeState).toBe('reconnecting');
    await act(async () => second(empty));
    expect(view.result.current.realtimeState).toBe('connected');
    window.history.replaceState(null, '', '/');
  });

  it('coalesces duplicate/out-of-order events and re-reads after an event during a read', async () => {
    let finishFirst!: () => void;
    const first = new Promise<void>(resolve => {
      finishFirst = resolve;
    });
    const onRefetch = vi.fn().mockReturnValueOnce(first).mockResolvedValue(undefined);
    renderHook(() => useTeamRealtime({ teamId: 'team-1', onRefetch }));
    act(() => status('SUBSCRIBED'));
    await act(async () => vi.advanceTimersByTimeAsync(1_000));
    expect(onRefetch).toHaveBeenCalledTimes(1);
    act(() => {
      events.get('team_catalog_events')!();
      events.get('team_catalog_events')!();
      events.get('team_operations')!();
    });
    act(() => finishFirst());
    await act(async () => vi.advanceTimersByTimeAsync(1_000));
    expect(onRefetch).toHaveBeenCalledTimes(2);
  });

  it('catches up after reconnect and visibility, then removes the channel on exit', async () => {
    const onRefetch = vi.fn().mockResolvedValue(undefined);
    const { result, unmount } = renderHook(() => useTeamRealtime({ teamId: 'team-1', onRefetch }));
    act(() => status('SUBSCRIBED'));
    await act(async () => vi.advanceTimersByTimeAsync(1_000));
    act(() => status('CHANNEL_ERROR'));
    expect(result.current).toBe('reconnecting');
    act(() => status('SUBSCRIBED'));
    // Every open tab comes back at once; each waits its own part of the spread.
    await act(async () => vi.advanceTimersByTimeAsync(REALTIME_CATCH_UP_SPREAD_MS.visible + 1_000));
    expect(onRefetch).toHaveBeenCalledTimes(2);
    Object.defineProperty(document, 'visibilityState', { configurable: true, value: 'visible' });
    act(() => document.dispatchEvent(new Event('visibilitychange')));
    await act(async () => vi.advanceTimersByTimeAsync(1_000));
    expect(onRefetch).toHaveBeenCalledTimes(3);
    unmount();
    expect(removeChannel).toHaveBeenCalledTimes(1);
  });

  it('keeps the channel stale until a failed authoritative read is retried successfully', async () => {
    const onRefetch = vi
      .fn()
      .mockRejectedValueOnce(new Error('temporary catalog read failure'))
      .mockResolvedValue(undefined);
    const { result } = renderHook(() => useTeamRealtime({ teamId: 'team-1', onRefetch }));
    act(() => status('SUBSCRIBED'));
    await act(async () => vi.advanceTimersByTimeAsync(1_000));
    expect(result.current).toBe('reconnecting');
    await act(async () => vi.advanceTimersByTimeAsync(1_000));
    expect(onRefetch).toHaveBeenCalledTimes(2);
    expect(result.current).toBe('connected');
  });

  it('goes on asking, ever slower, after the quick repeats of a failed read', async () => {
    const onRefetch = vi.fn().mockRejectedValue(new Error('server away'));
    const { result } = renderHook(() => useTeamRealtime({ teamId: 'team-1', onRefetch }));
    act(() => status('SUBSCRIBED'));
    await act(async () => vi.advanceTimersByTimeAsync(3_000));
    expect(onRefetch).toHaveBeenCalledTimes(3);
    expect(result.current).toBe('reconnecting');
    // The server is back; nothing in the space changes and nobody touches the tab.
    onRefetch.mockResolvedValue(undefined);
    await act(async () => vi.advanceTimersByTimeAsync(REALTIME_REREAD_MS[0] + 1_000));
    expect(onRefetch).toHaveBeenCalledTimes(4);
    expect(result.current).toBe('connected');
  });

  it('makes the channel anew soon after the network is back, not at the end of its pause', async () => {
    const onRefetch = vi.fn().mockResolvedValue(undefined);
    renderHook(() => useTeamRealtime({ teamId: 'team-1', onRefetch }));
    const made = () => vi.mocked(vi.mocked(getSupabaseClient)()!.channel).mock.calls.length;
    const first = made();
    act(() => status('CLOSED'));
    act(() => window.dispatchEvent(new Event('online')));
    await act(async () => vi.advanceTimersByTimeAsync(2_000));
    expect(made()).toBe(first + 1);
  });

  it('remounts the subscription on an explicit retry without reloading the page', async () => {
    const onRefetch = vi.fn().mockResolvedValue(undefined);
    const { rerender } = renderHook(
      ({ retryNonce }) => useTeamRealtime({ teamId: 'team-1', onRefetch, retryNonce }),
      { initialProps: { retryNonce: 0 } }
    );
    act(() => status('CHANNEL_ERROR'));
    rerender({ retryNonce: 1 });
    expect(removeChannel).toHaveBeenCalledTimes(1);
    act(() => status('SUBSCRIBED'));
    await act(async () => vi.advanceTimersByTimeAsync(1_000));
    expect(onRefetch).toHaveBeenCalledTimes(1);
  });

  it('makes a closed channel anew by itself, backing off, and stops once it subscribes', async () => {
    const onRefetch = vi.fn().mockResolvedValue(undefined);
    const { result } = renderHook(() => useTeamRealtime({ teamId: 'team-1', onRefetch }));
    const made = () => vi.mocked(vi.mocked(getSupabaseClient)()!.channel).mock.calls.length;
    act(() => status('SUBSCRIBED'));
    await act(async () => vi.advanceTimersByTimeAsync(1_000));
    expect(result.current).toBe('connected');
    const first = made();
    // Supabase does not rejoin a closed channel; nobody has to press the chip for it.
    act(() => status('CLOSED'));
    expect(result.current).toBe('reconnecting');
    await act(async () => vi.advanceTimersByTimeAsync(REALTIME_REJOIN_MS[0]));
    expect(made()).toBe(first + 1);
    expect(removeChannel).toHaveBeenCalledTimes(1);
    act(() => status('TIMED_OUT'));
    // The second try waits longer, whatever part of its pause was given away.
    await act(async () => vi.advanceTimersByTimeAsync(REALTIME_REJOIN_MS[0]));
    expect(made()).toBe(first + 1);
    await act(async () => vi.advanceTimersByTimeAsync(REALTIME_REJOIN_MS[1]));
    expect(made()).toBe(first + 2);
    act(() => status('SUBSCRIBED'));
    await act(async () => vi.advanceTimersByTimeAsync(REALTIME_REJOIN_MS[3]));
    expect(result.current).toBe('connected');
    expect(made()).toBe(first + 2);
  });

  it('counts a delivered change as a live channel even without a fresh SUBSCRIBED (production 2026-12-10)', async () => {
    const onRefetch = vi.fn().mockResolvedValue(undefined);
    const { result } = renderHook(() => useTeamRealtime({ teamId: 'team-1', onRefetch }));
    const made = () => vi.mocked(vi.mocked(getSupabaseClient)()!.channel).mock.calls.length;
    act(() => status('SUBSCRIBED'));
    await act(async () => vi.advanceTimersByTimeAsync(1_000));
    const first = made();
    act(() => status('CHANNEL_ERROR'));
    expect(result.current).toBe('reconnecting');
    // Supabase rejoined by itself and a Launch step arrives.
    act(() => events.get('team_launch_signals')!());
    await act(async () => vi.advanceTimersByTimeAsync(1_000));
    expect(result.current).toBe('connected');
    // Nothing is torn down under a channel that works.
    await act(async () => vi.advanceTimersByTimeAsync(REALTIME_REJOIN_MS[3]));
    expect(made()).toBe(first);
    expect(removeChannel).not.toHaveBeenCalled();
  });

  it('drops a removed membership after an authoritative team read', async () => {
    const team: TeamContextSnapshot = {
      id: '21000000-0000-4000-8000-000000000001',
      name: 'Team',
      role: 'owner',
      permissions: DEFAULT_ROLE_PERMISSIONS.owner,
      connectionState: 'connected'
    };
    localStorage.setItem('wishly.active-team.v1', team.id);
    const client = {
      listTeams: vi.fn().mockResolvedValueOnce([team]).mockResolvedValueOnce([]),
      isTeamPaused: vi.fn().mockResolvedValue(false)
    };
    const { result } = renderHook(() => useTeam(), {
      wrapper: ({ children }) => (
        <TeamProvider initialTeams={[team]} client={client} realtime={false}>
          {children}
        </TeamProvider>
      )
    });
    await act(async () => {
      await Promise.resolve();
    });
    await act(async () => {
      await result.current.refreshTeams();
    });
    expect(result.current.membershipLostTeamId).toBe(team.id);
    expect(result.current.membershipLostName).toBe('Team');
    expect(result.current.activeTeam).toBeNull();
  });
});

it('does not label unavailable access as removal when the pause probe fails', async () => {
  const team: TeamContextSnapshot = {
    id: '21000000-0000-4000-8000-000000000009',
    name: 'Team',
    role: 'owner',
    permissions: DEFAULT_ROLE_PERMISSIONS.owner,
    connectionState: 'connected'
  };
  localStorage.setItem('wishly.active-team.v1', team.id);
  const client = {
    listTeams: vi.fn().mockResolvedValueOnce([team]).mockResolvedValueOnce([]),
    isTeamPaused: vi.fn().mockRejectedValue(new Error('unavailable'))
  };
  const { result } = renderHook(() => useTeam(), {
    wrapper: ({ children }) => (
      <TeamProvider initialTeams={[team]} client={client} realtime={false}>
        {children}
      </TeamProvider>
    )
  });
  await act(async () => {});
  await act(async () => result.current.refreshTeams());
  expect(result.current.activeTeam).toBeNull();
  expect(result.current.membershipLostTeamId).toBeNull();
});

describe('delivery does not wait for membership (028, release C)', () => {
  it('a realtime refetch bumps the materials revision before awaiting membership, and a failed membership read still delivers it', async () => {
    const team: TeamContextSnapshot = {
      id: '21000000-0000-4000-8000-000000000002',
      name: 'Team',
      role: 'owner',
      permissions: DEFAULT_ROLE_PERMISSIONS.owner,
      connectionState: 'connected'
    };
    window.history.replaceState(null, '', `/team/${team.id}`);
    localStorage.setItem('wishly.active-team.v1', team.id);
    let releaseTeams!: () => void;
    const client = {
      listTeams: vi
        .fn()
        .mockResolvedValueOnce([team])
        .mockImplementationOnce(
          () =>
            new Promise<TeamContextSnapshot[]>(resolve => {
              releaseTeams = () => resolve([team]);
            })
        )
        .mockRejectedValueOnce(new Error('membership offline')),
      listFolderPage: vi.fn().mockResolvedValue({ rows: [], total: 0, next: null })
    };
    const view = renderHook(() => useTeam(), {
      wrapper: ({ children }) => (
        <TeamProvider client={client as never} initialTeams={[team]}>
          {children}
        </TeamProvider>
      )
    });
    await act(async () => {
      status('SUBSCRIBED');
      await vi.advanceTimersByTimeAsync(1_100);
    });
    // The membership read is still pending; the revision has already moved.
    const after = view.result.current.revision;
    expect(after).toBeGreaterThan(0);
    await act(async () => {
      releaseTeams();
      await Promise.resolve();
    });
    await act(async () => {
      events.get('team_catalog_events')?.();
      await vi.advanceTimersByTimeAsync(1_100);
    });
    expect(view.result.current.revision).toBeGreaterThan(after);
  });

  it('an unsubscribed channel of the previous team never invalidates the new team', async () => {
    const onRefetch = vi.fn();
    const view = renderHook(({ teamId }) => useTeamRealtime({ teamId, onRefetch }), {
      initialProps: { teamId: 'team-a' }
    });
    const oldStatus = status;
    const oldEvent = events.get('team_catalog_events')!;
    view.rerender({ teamId: 'team-b' });
    expect(removeChannel).toHaveBeenCalledTimes(1);
    oldStatus('SUBSCRIBED');
    oldEvent();
    await act(async () => {
      await vi.advanceTimersByTimeAsync(1_100);
    });
    expect(onRefetch).not.toHaveBeenCalled();
  });
});

it('keeps bulk-trash invalidation urgent when it arrives during an authoritative read', async () => {
  let finish: () => void = () => {};
  const pending = new Promise<void>(resolve => {
    finish = resolve;
  });
  const onRefetch = vi.fn().mockReturnValueOnce(pending).mockResolvedValue(undefined);
  renderHook(() => useTeamRealtime({ teamId: 'team-1', onRefetch }));
  act(() => status('SUBSCRIBED'));
  await act(async () => vi.advanceTimersByTimeAsync(1000));
  expect(onRefetch).toHaveBeenCalledTimes(1);
  act(() => events.get('team_catalog_events')!({ new: { event_kind: 'bulk_trash_changed' } }));
  await act(async () => {
    finish();
    await Promise.resolve();
  });
  await act(async () => vi.advanceTimersByTimeAsync(1));
  expect(onRefetch).toHaveBeenCalledTimes(2);
});
it('preempts an ordinary pending debounce for a hosted bulk-trash receipt', async () => {
  const onRefetch = vi.fn().mockResolvedValue(undefined);
  renderHook(() => useTeamRealtime({ teamId: 'team-1', onRefetch }));
  act(() => status('SUBSCRIBED'));
  act(() => events.get('team_catalog_events')!({ new: { event_kind: 'bulk_trash_changed' } }));
  await act(async () => vi.advanceTimersByTimeAsync(1));
  expect(onRefetch).toHaveBeenCalledTimes(1);
});
