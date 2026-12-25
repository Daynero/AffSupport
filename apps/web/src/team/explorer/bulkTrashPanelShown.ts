import { useEffect, useState } from 'react';
import type { BulkTrashGroup } from '@video-compressor/shared';

/**
 * How long a delete may run before its panel appears (090, FR-023). Under this the toast
 * «Видалено N · Скасувати» is the whole answer; the panel is for work a person would otherwise
 * wonder about. Two seconds is where a short wait starts to feel like one.
 */
export const BULK_TRASH_PANEL_DELAY_MS = 2000;

/**
 * Whether the panel of a bulk delete is on screen. It is, once the work has run longer than
 * `BULK_TRASH_PANEL_DELAY_MS` without finishing, or as soon as something did not go through
 * (a failed or uncertain item) or the group carries a note about a changed file — and it stays
 * once shown, so a panel that appeared is never withdrawn under the reader's eyes. A delete that
 * is quick and clean is never shown.
 *
 * Pure so that every host of the panel (the explorer, and later the catalog manager) reads the
 * same rule; the clock is the caller's.
 */
export function bulkTrashPanelShown(
  group: Pick<BulkTrashGroup, 'items'>,
  elapsedMs: number,
  options: { hasNotes?: boolean } = {}
): boolean {
  if (options.hasNotes) return true;
  if (group.items.some(item => item.state === 'failed' || item.state === 'unknown')) return true;
  const finished = group.items.every(item => item.state === 'confirmed');
  return !finished && elapsedMs >= BULK_TRASH_PANEL_DELAY_MS;
}

/**
 * `bulkTrashPanelShown` with a clock: counts from the moment the group first appears here, wakes
 * once at the delay, and keeps the answer «yes» once it has been given. Without `enabled` the
 * panel is always shown, as it was before the rule.
 */
export function useBulkTrashPanelShown(
  group: Pick<BulkTrashGroup, 'items'>,
  enabled: boolean,
  options: { hasNotes?: boolean } = {}
): boolean {
  const [startedAt] = useState(() => Date.now());
  const [latched, setLatched] = useState(false);
  const [, wake] = useState(0);
  const now = bulkTrashPanelShown(group, Date.now() - startedAt, options);
  useEffect(() => {
    if (now) setLatched(true);
  }, [now]);
  const waiting = enabled && !latched && !now;
  useEffect(() => {
    if (!waiting) return;
    const timer = setTimeout(
      () => wake(count => count + 1),
      Math.max(0, BULK_TRASH_PANEL_DELAY_MS - (Date.now() - startedAt))
    );
    return () => clearTimeout(timer);
  }, [waiting, startedAt]);
  return !enabled || latched || now;
}
