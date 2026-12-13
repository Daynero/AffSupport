import { it, expect, vi } from 'vitest';
import { createAnalyticsDb } from './support/analytics-pglite';
import { getInspect } from '../scripts/analytics/queries';
import { sanitizeAnalyticsProperties } from '../apps/web/src/analytics/events';
import { studioAttempt } from '../apps/web/src/inserts/diagnostics';
const track = vi.hoisted(() => vi.fn());
vi.mock('../apps/web/src/analytics/service', () => ({ analytics: { track } }));

it('keeps a local render unfinished until the delivery signal arrives', async () => {
  const db = await createAnalyticsDb();
  const id = crypto.randomUUID();
  const trace = studioAttempt('local', crypto.randomUUID(), id);
  trace('processing');
  trace('processing');
  trace('saved', 'success');
  trace('failed', 'failed');
  try {
    expect(track).toHaveBeenCalledTimes(3);
    for (const [index, [event, properties]] of track.mock.calls.entries()) {
      if (index === 2) {
        const before = await getInspect(id);
        expect(before.found && before.terminal).toBeNull();
      }
      const clean = sanitizeAnalyticsProperties(properties, event);
      expect(clean.flow_step).toBe('studio_local');
      await db.db.query(
        'insert into public.analytics_events(user_id,event_name,flow_id,attempt_id,properties,occurred_at,created_at) values($1,$2,$3::uuid,$3::text,$4,$5,$6)',
        [
          'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
          event,
          id,
          JSON.stringify(clean),
          '2026-10-01T10:00:0' + index + 'Z',
          index === 2 ? '2026-10-01T10:05:00Z' : '2026-10-01T10:00:01Z'
        ]
      );
    }
    const result = await getInspect(id);
    if (!result.found) throw new Error('Expected studio evidence');
    expect(result.capability).toBe('team.studio_local');
    expect(result.terminal?.event).toBe('operation_completed');
    expect(result.events.at(-1)?.properties.action_identifier).toBe('saved');
  } finally {
    await db.close();
  }
}, 60000);
