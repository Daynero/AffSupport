import { useEffect, useState } from 'react';
import { agentLinkOr } from '../../api/over-link';
import type { AgentQueueItem } from './agentQueueParts';

/**
 * What the file in hand is held up by, for the panel and the file's own mark: no Soty on this
 * computer, a Soty that takes nothing new before its update, or — nothing holds it — that it is
 * being done once more because Soty ended with it.
 */
export type QueueWait = 'away' | 'updating' | 'again';

/** A break shorter than this is over before anybody could read about it. */
export const QUEUE_WAIT_SHOWN_AFTER_MS = 3_000;

/** An update puts the next Soty in place within a minute or so; longer than this, nobody will. */
const UPDATE_AWAY_MS = 3 * 60_000;

export function useQueueWait({
  busy,
  away,
  updating,
  repeats
}: {
  busy: boolean;
  away: boolean;
  updating: boolean;
  repeats: boolean;
}): QueueWait | null {
  const waiting = busy && (away || updating);
  const [long, setLong] = useState(false);
  useEffect(() => {
    setLong(false);
    if (!waiting) return;
    const timer = setTimeout(() => setLong(true), QUEUE_WAIT_SHOWN_AFTER_MS);
    return () => clearTimeout(timer);
  }, [waiting]);
  const [gone, setGone] = useState(false);
  useEffect(() => {
    setGone(false);
    if (!busy || !away) return;
    const timer = setTimeout(() => setGone(true), UPDATE_AWAY_MS);
    return () => clearTimeout(timer);
  }, [busy, away]);
  if (waiting && long) return updating && !gone ? 'updating' : 'away';
  return repeats ? 'again' : null;
}

/** Soty is there but about to update: it takes nothing new, and has not taken this file. */
export function refusedForUpdate(cause: unknown): boolean {
  return cause instanceof Error && cause.message === 'UPDATE_PENDING';
}

const FIRST_PAUSE_MS = 5_000;
const LONGEST_PAUSE_MS = 60_000;

/**
 * The pause before a file refused for an update is offered again. Longer every time: Soty
 * finishes what it has first, and that may be an hour of work. Its return ends the pause early.
 */
export function pauseForUpdate(refusals: number, signal: AbortSignal): Promise<void> {
  return agentLinkOr(Math.min(LONGEST_PAUSE_MS, FIRST_PAUSE_MS * 2 ** (refusals - 1)), signal);
}

/** The file at the head of the queue again, even if "stop after this one" took it off the list. */
export function putBack(
  queue: AgentQueueItem[],
  item: AgentQueueItem,
  repeats: AgentQueueItem['repeats']
): AgentQueueItem[] {
  return [repeats ? { ...item, repeats } : item, ...queue.filter(job => job !== item)];
}
