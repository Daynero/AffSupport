import { catalogEventDomains } from './catalogEventDomains';
import { memberAttempt } from './members/diagnostics';
import { realtimeTopic } from '../lib/realtimeTopic';
import { useEffect, useState } from 'react';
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
  useEffect(() => {
    const supabase = getSupabaseClient();
    if (!enabled || !supabase || !teamId) {
      setState('disabled');
      return;
    }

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
    const workspace: RealtimeChannel = supabase
      .channel(realtimeTopic(`team-workspace:${teamId}`))
      .on(
        'postgres_changes',
        { event: '*', schema: 'public', table: 'team_operations', filter: `team_id=eq.${teamId}` },
        () => refetch(catalogEventDomains(undefined))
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
        () => refetch(catalogEventDomains(undefined))
      )
      .on(
        'postgres_changes',
        {
          event: '*',
          schema: 'public',
          table: 'team_catalog_image_storage_signals',
          filter: `team_id=eq.${teamId}`
        },
        () => refetch(catalogEventDomains(undefined))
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
        () => refetch(catalogEventDomains(undefined))
      )
      .on(
        'postgres_changes',
        {
          event: '*',
          schema: 'public',
          table: 'team_launch_signals',
          filter: `team_id=eq.${teamId}`
        },
        () => refetch('launches')
      )
      .on(
        'postgres_changes',
        {
          event: '*',
          schema: 'public',
          table: 'team_launch_workspace_signals',
          filter: `team_id=eq.${teamId}`
        },
        () => refetch('launches')
      )
      .on(
        'postgres_changes',
        {
          event: '*',
          schema: 'public',
          table: 'team_account_workspace_signals',
          filter: `team_id=eq.${teamId}`
        },
        () => refetch('accounts')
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
        refetch();
      } else if (status === 'CHANNEL_ERROR' || status === 'TIMED_OUT') {
        subscribed = false;
        setState('reconnecting');
      } else if (status === 'CLOSED') {
        subscribed = false;
        setState('reconnecting');
      }
    });

    const onVisibility = () => {
      if (document.visibilityState === 'visible') refetch();
    };
    document.addEventListener('visibilitychange', onVisibility);
    setState('connecting');
    return () => {
      active = false;
      document.removeEventListener('visibilitychange', onVisibility);
      if (refetchTimer !== null) {
        window.clearTimeout(refetchTimer);
        refetchTimer = null;
      }
      void supabase.removeChannel(channel);
    };
  }, [enabled, onRefetch, retryNonce, teamId, r2]);

  return state;
}
