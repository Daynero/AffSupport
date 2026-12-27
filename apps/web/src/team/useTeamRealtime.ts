import { catalogEventDomains } from './catalogEventDomains';
import { memberAttempt } from './members/diagnostics';
import { realtimeTopic } from '../lib/realtimeTopic';
import { useEffect, useRef, useState } from 'react';
import type { RealtimeChannel } from '@supabase/supabase-js';
import { getSupabaseClient } from '../lib/supabase';
import { parseSpaceStorageSignal, publishSpaceStorageSignal } from './storage/spaceSignals';

export type TeamRealtimeDomain =
  | 'catalog'
  | 'storage'
  | 'updater'
  | 'teams'
  | 'accounts'
  | 'launches'
  | 'membership'
  | 'ranks'
  | 'all';

export type TeamRealtimeState = 'disabled' | 'connecting' | 'connected' | 'reconnecting';

/**
 * A channel that errored, timed out or closed and has not subscribed again by itself is made
 * anew after this long, backing off. Supabase rejoins an errored channel on its own, but not a
 * closed one or one whose bindings the server refused: those used to stay «reconnecting» until
 * someone pressed the chip (production 2026-12-10, a Launch's progress said it had lost touch).
 */
export const REALTIME_REJOIN_MS = [10_000, 30_000, 60_000, 120_000] as const;

/**
 * After two quick repeats a read that keeps failing is asked again this often. It used to be
 * asked no more: a server that was away for ten seconds left the space «reconnecting» over a
 * live channel until something in it changed or the tab was left and opened again.
 */
export const REALTIME_REREAD_MS = [5_000, 15_000, 30_000, 60_000] as const;

/**
 * A server that comes back is met by every open tab at once, and each reads its whole space.
 * The catch-up read is spread over this long; a tab nobody looks at waits in the longer line.
 */
export const REALTIME_CATCH_UP_SPREAD_MS = { visible: 3_000, hidden: 15_000 } as const;

/** Up to a third sooner, so tabs that lost the server together do not return together. */
const spread = (ms: number) => ms * (1 - Math.random() / 3);

export function useTeamRealtime(input: {
  teamId: string | null;
  onRefetch: (domains?: readonly TeamRealtimeDomain[]) => void | Promise<void>;
  enabled?: boolean;
  retryNonce?: number;
  /**
   * 057: the space keeps its files on R2, so its changes also arrive as
   * `team_space_storage_signals` on this same channel. A Drive space never subscribes.
   */
  r2?: boolean;
}): TeamRealtimeState {
  const { teamId, onRefetch, enabled = true, retryNonce = 0, r2 = false } = input;
  const [state, setState] = useState<TeamRealtimeState>(
    enabled && teamId ? 'connecting' : 'disabled'
  );
  // Bumped by the watchdog below: the channel is made anew, quietly.
  const [rejoin, setRejoin] = useState(0);
  const rejoins = useRef(0);
  // The channel was lost since it last subscribed; outlives the channel that is made anew.
  const lost = useRef(false);
  const pressed = useRef(retryNonce);
  useEffect(() => {
    const supabase = getSupabaseClient();
    if (!enabled || !supabase || !teamId) {
      setState('disabled');
      return;
    }
    // Somebody pressed "try again": one tab, not all of them, and it reads at once.
    if (pressed.current !== retryNonce) lost.current = false;
    pressed.current = retryNonce;

    let active = true;
    let subscribed = false;
    let dirty = false;
    const domains = new Set<TeamRealtimeDomain>();
    let urgentDirty = false;
    let membershipDirty = false;
    let membershipFlowId: string | null = null;
    let refreshing = false;
    let failedReads = 0;
    let refetchTimer: number | null = null;
    let lastFlushAt = 0;
    let watchdog: number | null = null;
    let catchUp: number | null = null;
    const watch = () => {
      if (watchdog !== null) return;
      const delay = REALTIME_REJOIN_MS[Math.min(rejoins.current, REALTIME_REJOIN_MS.length - 1)];
      watchdog = window.setTimeout(() => {
        watchdog = null;
        if (!active || subscribed) return;
        rejoins.current += 1;
        setRejoin(value => value + 1);
      }, spread(delay));
    };
    // An event on the channel is proof that it is joined, whatever its last status said: a
    // rejoin Supabase made by itself delivers changes again before (or without) a SUBSCRIBED.
    const heard = () => {
      if (!active || subscribed) return;
      subscribed = true;
      rejoins.current = 0;
      if (watchdog !== null) window.clearTimeout(watchdog);
      watchdog = null;
    };
    const flush = async () => {
      refetchTimer = null;
      if (!active || refreshing || !dirty) return;
      dirty = false;
      lastFlushAt = Date.now();
      const requestedDomains = [...domains];
      domains.clear();
      urgentDirty = false;
      refreshing = true;
      const attempt = membershipDirty
        ? memberAttempt('member_access_refresh', membershipFlowId ?? crypto.randomUUID())
        : null;
      membershipDirty = false;
      try {
        await onRefetch(requestedDomains);
        if (!active) return;
        attempt?.finish('success');
        if (!membershipDirty) membershipFlowId = null;
        failedReads = 0;
        if (subscribed) setState('connected');
      } catch (cause) {
        if (!active) return;
        attempt?.finish('failure', cause);
        failedReads += 1;
        if (failedReads <= 2) {
          dirty = true;
          requestedDomains.forEach(domain => domains.add(domain));
          if (attempt) membershipDirty = true;
        } else {
          // Everything, once: what was asked for since is part of it. A hidden tab reads when
          // it is looked at again.
          const pause =
            REALTIME_REREAD_MS[Math.min(failedReads - 3, REALTIME_REREAD_MS.length - 1)];
          if (catchUp !== null) window.clearTimeout(catchUp);
          catchUp = window.setTimeout(() => {
            catchUp = null;
            if (document.visibilityState !== 'hidden') refetch();
          }, spread(pause));
        }
        setState('reconnecting');
      } finally {
        refreshing = false;
        // A change delivered during the read must get a later authoritative
        // snapshot; event IDs are not contiguous replay positions.
        if (dirty) schedule(urgentDirty);
      }
    };
    const schedule = (urgent = false) => {
      if (urgent && refetchTimer !== null) {
        window.clearTimeout(refetchTimer);
        refetchTimer = null;
      }
      if (!active || refetchTimer !== null) return;
      // A launch's step is what someone is watching: shown at once when the screen has been
      // quiet, and gathered like every other change while steps follow each other.
      const fresh =
        domains.size === 1 && domains.has('launches') && Date.now() - lastFlushAt >= 1_000;
      refetchTimer = window.setTimeout(() => void flush(), urgent ? 0 : fresh ? 150 : 1_000);
    };
    const refetch = (domain: TeamRealtimeDomain | readonly TeamRealtimeDomain[] = 'all') => {
      if (!active) return;
      dirty = true;
      if (typeof domain === 'string') domains.add(domain);
      else domain.forEach(value => domains.add(value));
      if (!refreshing) schedule();
    };
    /** The read after a break every open tab went through, each in its own moment. */
    const catchUpSoon = () => {
      const line = document.visibilityState === 'hidden' ? 'hidden' : 'visible';
      if (catchUp !== null) window.clearTimeout(catchUp);
      catchUp = window.setTimeout(() => {
        catchUp = null;
        refetch();
      }, Math.random() * REALTIME_CATCH_UP_SPREAD_MS[line]);
    };
    const workspace: RealtimeChannel = supabase
      .channel(realtimeTopic(`team-workspace:${teamId}`))
      .on(
        'postgres_changes',
        { event: '*', schema: 'public', table: 'team_operations', filter: `team_id=eq.${teamId}` },
        () => {
          heard();
          refetch(catalogEventDomains(undefined));
        }
      )
      .on(
        'postgres_changes',
        {
          event: 'INSERT',
          schema: 'public',
          table: 'team_catalog_events',
          // Invalidation signals are append-only; retention deletes are not
          // changes to the user's catalog and must not trigger another read.
          filter: `team_id=eq.${teamId}`
        },
        payload => {
          heard();
          if (
            payload?.new &&
            'event_kind' in payload.new &&
            payload.new.event_kind === 'bulk_trash_changed'
          ) {
            dirty = true;
            catalogEventDomains('bulk_trash_changed').forEach(domain => domains.add(domain));
            urgentDirty = true;
            if (!refreshing) schedule(true);
          } else
            refetch(
              catalogEventDomains(
                payload?.new && 'event_kind' in payload.new ? payload.new.event_kind : undefined
              )
            );
        }
      )
      .on(
        'postgres_changes',
        {
          event: '*',
          schema: 'public',
          table: 'team_catalog_image_imports',
          filter: `team_id=eq.${teamId}`
        },
        () => {
          heard();
          refetch(catalogEventDomains(undefined));
        }
      )
      .on(
        'postgres_changes',
        {
          event: '*',
          schema: 'public',
          table: 'team_catalog_image_storage_signals',
          filter: `team_id=eq.${teamId}`
        },
        () => {
          heard();
          refetch(catalogEventDomains(undefined));
        }
      )
      .on(
        'postgres_changes',
        {
          // 050: the per-catalog mirror of the R2 option and copy state; the
          // private tables behind it are invisible to Realtime (R17).
          event: '*',
          schema: 'public',
          table: 'team_catalog_video_r2_signals',
          filter: `team_id=eq.${teamId}`
        },
        () => {
          heard();
          refetch(catalogEventDomains(undefined));
        }
      )
      .on(
        'postgres_changes',
        {
          event: '*',
          schema: 'public',
          table: 'team_launch_signals',
          filter: `team_id=eq.${teamId}`
        },
        () => {
          heard();
          refetch('launches');
        }
      )
      .on(
        'postgres_changes',
        {
          event: '*',
          schema: 'public',
          table: 'team_launch_workspace_signals',
          filter: `team_id=eq.${teamId}`
        },
        () => {
          heard();
          refetch('launches');
        }
      )
      .on(
        'postgres_changes',
        {
          event: '*',
          schema: 'public',
          table: 'team_account_workspace_signals',
          filter: `team_id=eq.${teamId}`
        },
        () => {
          heard();
          refetch('accounts');
        }
      )
      .on(
        'postgres_changes',
        {
          event: '*',
          schema: 'public',
          table: 'team_membership_access_signals',
          filter: `team_id=eq.${teamId}`
        },
        () => {
          heard();
          if (!active) return;
          membershipFlowId ??= crypto.randomUUID();
          membershipDirty = true;
          domains.add('membership');
          dirty = true;
          urgentDirty = true;
          if (!refreshing) schedule(true);
        }
      );
    /*
     * 057 (R7): an R2 space's own change feed. A signal names the folder it touched, so it goes
     * straight to the screens showing that folder (`spaceSignals`) instead of through the broad
     * catalog read above; a dropped connection is still covered by the full read on SUBSCRIBED.
     */
    const channel: RealtimeChannel = (
      r2
        ? workspace.on(
            'postgres_changes',
            {
              event: 'INSERT',
              schema: 'public',
              table: 'team_space_storage_signals',
              filter: `team_id=eq.${teamId}`
            },
            payload => {
              heard();
              if (!active) return;
              const signal = parseSpaceStorageSignal(payload?.new);
              if (signal && signal.teamId === teamId) publishSpaceStorageSignal(signal);
            }
          )
        : workspace
    ).subscribe(status => {
      if (!active) return;
      if (status === 'SUBSCRIBED') {
        subscribed = true;
        rejoins.current = 0;
        if (watchdog !== null) window.clearTimeout(watchdog);
        watchdog = null;
        if (!lost.current) refetch();
        else {
          lost.current = false;
          catchUpSoon();
        }
      } else if (status === 'CHANNEL_ERROR' || status === 'TIMED_OUT' || status === 'CLOSED') {
        subscribed = false;
        lost.current = true;
        setState('reconnecting');
        watch();
      }
    });

    const onVisibility = () => {
      if (document.visibilityState === 'visible') refetch();
    };
    // The network is back: the pause was counted for a server that did not answer, and may have
    // two minutes left to run.
    const onOnline = () => {
      if (subscribed) {
        catchUpSoon();
        return;
      }
      if (watchdog === null) return;
      window.clearTimeout(watchdog);
      rejoins.current = 0;
      watchdog = window.setTimeout(
        () => {
          watchdog = null;
          if (active && !subscribed) setRejoin(value => value + 1);
        },
        1_000 + Math.random() * 1_000
      );
    };
    document.addEventListener('visibilitychange', onVisibility);
    window.addEventListener('online', onOnline);
    setState('connecting');
    return () => {
      active = false;
      document.removeEventListener('visibilitychange', onVisibility);
      window.removeEventListener('online', onOnline);
      if (catchUp !== null) window.clearTimeout(catchUp);
      if (refetchTimer !== null) {
        window.clearTimeout(refetchTimer);
        refetchTimer = null;
      }
      if (watchdog !== null) window.clearTimeout(watchdog);
      void supabase.removeChannel(channel);
    };
  }, [enabled, onRefetch, retryNonce, teamId, r2, rejoin]);

  return state;
}
