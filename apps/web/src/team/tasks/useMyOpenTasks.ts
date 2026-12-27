import { useEffect, useRef, useState } from 'react';
import type { RealtimeChannel } from '@supabase/supabase-js';
import type { MyOpenTeamTasks } from '@video-compressor/shared';
import { getSupabaseClient } from '../../lib/supabase';
import { realtimeTopic } from '../../lib/realtimeTopic';
import { onTasksWritten } from './taskChangeEvents';

/**
 * What is on me in this space, kept current (089).
 *
 * The person the work is given to had no way to learn a task had arrived but to open the board and
 * look; authors told them in a messenger. The count goes on the Tasks tab, and a task given to me
 * by somebody else is announced once — also one given while Soty was closed, the next time the
 * space is opened.
 *
 * «Once» is kept per person and space in this browser, as the moment of the newest task already
 * announced. A browser that has never seen the space starts from now: a release does not greet
 * everyone with a task they were given last week.
 */

export type MyOpenTasksClient = {
  myOpenTasks: (teamId: string, signal?: AbortSignal) => Promise<MyOpenTeamTasks>;
};

export type ArrivedTask = NonNullable<MyOpenTeamTasks['latest']>;

const REFRESH_PAUSE_MS = 800;
const announcedKey = (teamId: string, userId: string) => `soty.tasks.announced.${teamId}.${userId}`;

function readAnnounced(key: string): number | null {
  try {
    const stored = Date.parse(window.localStorage.getItem(key) ?? '');
    return Number.isFinite(stored) ? stored : null;
  } catch {
    return null;
  }
}

function writeAnnounced(key: string, at: number): void {
  try {
    window.localStorage.setItem(key, new Date(at).toISOString());
  } catch {
    // Private mode: the task may be announced again after a reload, never lost.
  }
}

export function useMyOpenTasks(input: {
  teamId: string | null;
  userId: string | null;
  client: MyOpenTasksClient;
  /** Off for a client that is not the live space (tests, an isolated data source). */
  live?: boolean;
  onArrived: (task: ArrivedTask) => void;
}): number {
  const { teamId, userId, client, live = true } = input;
  const [count, setCount] = useState(0);
  const arrived = useRef(input.onArrived);
  arrived.current = input.onArrived;
  // Read through a ref: a caller that builds its client inline must not restart the watch.
  const clientRef = useRef(client);
  clientRef.current = client;

  useEffect(() => {
    setCount(0);
    if (!teamId || !userId) return;
    const key = announcedKey(teamId, userId);
    let active = true;
    let timer: ReturnType<typeof setTimeout> | null = null;
    let controller: AbortController | null = null;

    const read = async () => {
      controller?.abort();
      controller = new AbortController();
      try {
        const mine = await clientRef.current.myOpenTasks(teamId, controller.signal);
        if (!active) return;
        setCount(mine.count);
        const seen = readAnnounced(key);
        const latest = mine.latest;
        const at = latest ? Date.parse(latest.assignedAt) : NaN;
        if (seen === null) {
          writeAnnounced(key, Number.isFinite(at) ? Math.max(at, Date.now()) : Date.now());
          return;
        }
        if (latest && Number.isFinite(at) && at > seen) {
          writeAnnounced(key, at);
          arrived.current(latest);
        }
      } catch {
        // The figure is a convenience: a failed read keeps the last one and asks again later.
      }
    };
    const soon = () => {
      if (!active) return;
      if (timer) clearTimeout(timer);
      timer = setTimeout(() => {
        timer = null;
        if (document.visibilityState === 'visible') void read();
      }, REFRESH_PAUSE_MS);
    };

    void read();
    const visible = () => {
      if (document.visibilityState === 'visible') soon();
    };
    document.addEventListener('visibilitychange', visible);
    // This browser's own writes: no round trip through Realtime, and no dependence on it.
    const offWritten = onTasksWritten(soon);

    const supabase = live ? getSupabaseClient() : null;
    const channel: RealtimeChannel | null = supabase
      ? supabase
          .channel(realtimeTopic(`team-my-tasks:${teamId}`))
          .on(
            'postgres_changes',
            { event: '*', schema: 'public', table: 'team_tasks', filter: `team_id=eq.${teamId}` },
            soon
          )
          .subscribe()
      : null;

    return () => {
      active = false;
      if (timer) clearTimeout(timer);
      controller?.abort();
      document.removeEventListener('visibilitychange', visible);
      offWritten();
      if (channel) void supabase?.removeChannel(channel);
    };
  }, [teamId, userId, live]);

  return count;
}
