import { useEffect } from 'react';
import type { PowerSample } from '@video-compressor/shared';
import { useOptionalAgent } from '../AgentContext';
import { usePower } from './power';

/**
 * How much of this computer Soty itself is using, live, for the header's power button.
 *
 * Soty's, not the machine's. The button used to show the whole computer's load, so it read
 * 59% while Soty sat idle and the panel under it said "Soty is not working — 1.5%": two
 * figures, one button, and the larger one was somebody else's browser. The figure here is
 * the throttle's own sample — the agent plus every process it started and their
 * descendants (FFmpeg, speech recognition, a recording browser), as a share of every core
 * together — so the button and the panel cannot disagree, and an idle Soty reads near 0%.
 *
 * Graphics are left out on purpose. The agent can read only the whole device's graphics
 * figure, and the panel names it as the computer's; a button with no words on it cannot.
 *
 * Asked for only from an agent that offers the multiplexed stream: that stream parks while
 * the tab is hidden, and parking is what lets the agent stop measuring. An older agent's
 * per-tool stream would keep sampling behind a hidden tab, so there the button stays the
 * plain bolt it always was. While Soty is idle the measurement costs the agent nothing but
 * its own counter — it shells out to the process table only while it has children.
 */

/**
 * A sample older than this is not about now.
 *
 * The agent keeps its last sample after the last viewer leaves, and the first snapshot a
 * page fetches carries it — an export finished an hour ago would otherwise light the button
 * at its old figure until the first fresh tick. The agent and this page share a clock: the
 * agent runs on this computer.
 */
export const SOTY_LOAD_FRESH_MS = 5_000;

export interface SotyLoad {
  /** Soty's share of every core together, 0–100, whole percent: the figure on the button. */
  percent: number;
  /** The same share to one decimal, as the panel says it. */
  sharePercent: number;
  sampledAt: string;
}

export function useSotyLoad(): SotyLoad | null {
  const agent = useOptionalAgent();
  const { state, status, watch } = usePower();
  const live = Boolean(
    agent?.connection === 'connected' && agent.capabilities?.includes('event-stream')
  );

  // The header is on screen for as long as the page is; the panel's own watch adds nothing
  // when it opens, because the subscription is refcounted on both sides of the wire.
  useEffect(() => (live ? watch() : undefined), [live, watch]);

  if (!live || status !== 'ready' || !state) return null;
  return sotyLoadFrom(state.sample, Date.now());
}

/** Null whenever there is no current figure: still measuring, unavailable, or stale. */
export function sotyLoadFrom(sample: PowerSample, nowMs: number): SotyLoad | null {
  if (sample.availability !== 'ok') return null;
  const sampledAtMs = Date.parse(sample.sampledAt);
  if (!Number.isFinite(sampledAtMs) || nowMs - sampledAtMs > SOTY_LOAD_FRESH_MS) return null;
  const share = Number.isFinite(sample.systemSharePercent)
    ? Math.min(100, Math.max(0, sample.systemSharePercent))
    : 0;
  return {
    percent: Math.round(share),
    sharePercent: Math.round(share * 10) / 10,
    sampledAt: sample.sampledAt
  };
}
