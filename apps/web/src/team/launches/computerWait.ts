import { useEffect, useRef, useState } from 'react';
import { isRecord } from '@video-compressor/shared';
import { useRestitchExecutor } from './useRestitchExecutor';
import { variantRunsHere } from '../product-catalog/spaceCatalogVariants';

/**
 * Whether the variations are waiting for a person's computer (perf, 2026-12-07).
 *
 * The server never gives up on them — the computer wakes and the work goes on — so the screen
 * must not spin as if it were working: it says it is waiting, and after thirty quiet minutes
 * that the computer does not answer. With no computer at all it says so at once.
 */
export type ComputerWait = 'waiting' | 'silent';

/** A set younger than this may simply not have been looked at yet. */
export const COMPUTER_QUEUED_MS = 60_000;
/** The server has not heard from the computer for this long. */
export const COMPUTER_UNHEARD_MS = 2 * 60_000;
/** No server word: nothing was made for this long. A video takes a while, so it is longer. */
export const COMPUTER_UNCHANGED_MS = 3 * 60_000;
export const COMPUTER_SILENT_MS = 30 * 60_000;

/** The server stopped the work after a week without the computer (`stoppedFor`, 20261230670000). */
export const stoppedForSilence = (work: unknown): boolean =>
  (work as { stoppedFor?: { code?: unknown } | null } | null | undefined)?.stoppedFor?.code ===
  'AGENT_STALLED';

/** The server's word on that computer (20261230630000); absent from older servers. */
export interface ComputerPresence {
  waitingSince: string | null;
  seenAt: string | null;
  /** The server's clock at the read, so the browser's own cannot lie. */
  now: string;
}

export function parseComputerPresence(value: unknown): ComputerPresence | null {
  if (!isRecord(value)) return null;
  const moment = (item: unknown): item is string =>
    typeof item === 'string' && Number.isFinite(Date.parse(item));
  const optional = (item: unknown) => item === null || moment(item);
  if (!moment(value.now) || !optional(value.waitingSince) || !optional(value.seenAt)) return null;
  return {
    waitingSince: value.waitingSince as string | null,
    seenAt: value.seenAt as string | null,
    now: value.now
  };
}

/**
 * Several rows wait for one person's computer: it was heard when any of them heard it, and the
 * work has waited since the oldest of them.
 */
export function mergeComputerPresence(
  rows: readonly { computer?: unknown }[]
): ComputerPresence | null {
  const all = rows.flatMap(row => parseComputerPresence(row.computer) ?? []);
  if (!all.length) return null;
  const moments = (key: keyof ComputerPresence) =>
    all
      .flatMap(presence => presence[key] ?? [])
      .sort((left, right) => Date.parse(left) - Date.parse(right));
  return {
    waitingSince: moments('waitingSince')[0] ?? null,
    seenAt: moments('seenAt').pop() ?? null,
    now: moments('now').pop()!
  };
}

/** The server's reading of that computer, `elapsedMs` after it was taken. */
export function serverWait(presence: ComputerPresence, elapsedMs: number): ComputerWait | null {
  if (!presence.waitingSince) return null;
  const now = Date.parse(presence.now) + elapsedMs;
  const waited = now - Date.parse(presence.waitingSince);
  // Never seen: it has been quiet for as long as the work has waited.
  const quiet = presence.seenAt ? now - Date.parse(presence.seenAt) : null;
  if (waited <= COMPUTER_QUEUED_MS || (quiet !== null && quiet <= COMPUTER_UNHEARD_MS)) return null;
  return Math.min(waited, quiet ?? waited) > COMPUTER_SILENT_MS ? 'silent' : 'waiting';
}

export const unchangedWait = (ms: number): ComputerWait | null =>
  ms > COMPUTER_SILENT_MS ? 'silent' : ms > COMPUTER_UNCHANGED_MS ? 'waiting' : null;

/**
 * `pending` — variations are still to be made; `made` — changes whenever one is, which is the
 * only sign of life an older server gives.
 */
export function useComputerWait(input: {
  teamId: string;
  pending: boolean;
  made: string;
  presence?: ComputerPresence | null;
  /** The sets the variations belong to: one this page is making with Soty here is not waited for. */
  setIds?: readonly string[];
}): ComputerWait | null {
  const executor = useRestitchExecutor(input.teamId, input.pending);
  const changed = useRef({ made: input.made, at: Date.now() });
  if (changed.current.made !== input.made) changed.current = { made: input.made, at: Date.now() };
  const readAt = useRef({ now: '', at: 0 });
  if (input.presence && readAt.current.now !== input.presence.now)
    readAt.current = { now: input.presence.now, at: Date.now() };
  const [, tick] = useState(0);
  useEffect(() => {
    if (!input.pending) return;
    // A quiet screen is exactly when nothing else would draw it again.
    const timer = window.setInterval(() => tick(value => value + 1), 30_000);
    return () => window.clearInterval(timer);
  }, [input.pending]);
  if (!input.pending) return null;
  // This computer is the one making them, right now: nothing to open, nothing to wait for.
  if (input.setIds && variantRunsHere(input.setIds)) return null;
  // Soty open here does the work itself; with no computer at all nothing ever will.
  if (executor === 'none') return 'waiting';
  if (input.presence?.waitingSince)
    return serverWait(input.presence, Date.now() - readAt.current.at);
  return executor === 'background' ? unchangedWait(Date.now() - changed.current.at) : null;
}
