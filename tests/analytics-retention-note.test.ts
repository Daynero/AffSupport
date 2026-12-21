import { describe, expect, it } from 'vitest';
import { retentionNote } from '../scripts/analytics/retention-note';

const NOW = Date.parse('2026-12-21T12:00:00.000Z');
const daysAgo = (days: number) => new Date(NOW - days * 24 * 3_600_000).toISOString();

describe('the note on a window longer than the kept 30 days', () => {
  it('stays silent for a window that fits', () => {
    expect(retentionNote('journey', { start: daysAgo(30), end: daysAgo(0) }, NOW)).toBeNull();
    expect(retentionNote('retention', { start: daysAgo(7), end: daysAgo(0) }, NOW)).toBeNull();
  });

  it('says so for 90 days and for all time', () => {
    for (const start of [daysAgo(90), null]) {
      expect(retentionNote('cohorts', { start, end: daysAgo(0) }, NOW)).toMatch(
        /older than 30 days are removed every night/u
      );
    }
  });

  it('says nothing for commands that do not read events', () => {
    for (const command of ['vady', 'database-health', 'database-retention', undefined]) {
      expect(retentionNote(command, { start: null, end: daysAgo(0) }, NOW)).toBeNull();
    }
  });
});
