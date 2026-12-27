import type { LaunchSeed } from './launchSeed';

/**
 * Who opens a quick launch over the screen it was asked from. The space puts itself here while it
 * is up (QuickLaunchLayer); without it the quick form opens on the Launches page.
 *
 * It used to always go there: the task closed, the Launches page came up behind, and only then
 * the form over it — three screens for one window (owner, 2026-12-22).
 *
 * A module of its own: the space's first screen needs this much, and not how a launch is seeded.
 */
let layer: { teamId: string; open: (seed: LaunchSeed) => void } | null = null;
export function hostQuickLaunch(teamId: string, open: (seed: LaunchSeed) => void): () => void {
  const mine = { teamId, open };
  layer = mine;
  return () => {
    if (layer === mine) layer = null;
  };
}

/** Opens the form over this space's screen; false when the space is not up to do it. */
export function quickLaunchOver(teamId: string, seed: LaunchSeed): boolean {
  if (layer?.teamId !== teamId) return false;
  layer.open(seed);
  return true;
}
