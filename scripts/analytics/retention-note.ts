import type { ResolvedPeriod } from './types';

/** Analytics events are kept this long; older days survive only as daily totals. */
export const ANALYTICS_EVENT_RETENTION_DAYS = 30;

/** Commands that do not read `analytics_events`, so a long period means nothing for them. */
const NOT_EVENT_COMMANDS = new Set([
  'vady',
  'token',
  'startup',
  'database-performance',
  'database-health',
  'database-tables',
  'database-retention'
]);

/**
 * A line to tell the reader when the window they asked for reaches past what is kept: events older
 * than 30 days are removed every night (their daily totals stay), so a 90-day or `all` read is
 * really a 30-day read. Null when the window fits.
 */
export function retentionNote(
  command: string | undefined,
  period: Pick<ResolvedPeriod, 'start' | 'end'>,
  now = Date.now()
): string | null {
  if (!command || NOT_EVENT_COMMANDS.has(command)) return null;
  const horizon = now - (ANALYTICS_EVENT_RETENTION_DAYS + 1) * 24 * 3_600_000;
  const reachesBack = period.start === null || Date.parse(period.start) < horizon;
  if (!reachesBack) return null;
  return `Note: events older than ${ANALYTICS_EVENT_RETENTION_DAYS} days are removed every night (only daily totals stay), so nothing older is in this answer, and anything that needs an event from that time (a return after 30 days, a «missing» audit) is understated or overstated.`;
}
