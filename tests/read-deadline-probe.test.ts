// @vitest-environment jsdom
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
const seam = vi.hoisted(() => ({ track: vi.fn() }));
vi.mock('../apps/web/src/analytics/service', () => ({
  analytics: { track: seam.track, journalContext: () => ({ userId: 'actor' }) }
}));
import { sanitizeAnalyticsProperties } from '../apps/web/src/analytics/events';
import {
  installFetchActivity,
  requestLabel,
  resetFetchActivity
} from '../apps/web/src/lib/fetch-activity';
import { beginReadProbe, resetReadProbe } from '../apps/web/src/lib/read-probe';
import { withReadDeadline } from '../apps/web/src/team/readCoordinator';

const SITE = 'https://project.supabase.co';
const answers: Array<(response: Response) => void> = [];

// One patched transport for the file: it answers only when the test says so.
window.fetch = vi.fn(
  () => new Promise<Response>(resolve => answers.push(resolve))
) as unknown as typeof fetch;
installFetchActivity();

beforeEach(() => {
  vi.useFakeTimers();
  seam.track.mockReset();
  resetReadProbe();
  resetFetchActivity();
  answers.length = 0;
});
afterEach(() => vi.useRealTimers());

/** Runs a read that never answers until its deadline; returns what the deadline reported. */
async function timedOut(inside: () => void = () => {}): Promise<Record<string, unknown>> {
  const never = withReadDeadline(
    () => {
      inside();
      return new Promise<never>(() => {});
    },
    new AbortController().signal,
    10
  );
  const settled = expect(never).rejects.toMatchObject({ code: 'WORKSPACE_READ_TIMEOUT' });
  await vi.advanceTimersByTimeAsync(20);
  await settled;
  const call = seam.track.mock.calls.find(([event]) => event === 'error_occurred');
  expect(call).toBeDefined();
  return call![1] as Record<string, unknown>;
}

it('names the request that never got an answer, how long, and how many were open', async () => {
  const event = await timedOut(() => {
    beginReadProbe().step('request');
    void window.fetch(`${SITE}/rest/v1/rpc/list_team_members?p_team=eq.secret-team-id`);
    void window.fetch(`${SITE}/functions/v1/space-storage/upload`, { method: 'POST' });
  });
  expect(event).toMatchObject({
    error_code: 'WORKSPACE_READ_TIMEOUT',
    source_kind: 'rpc:list_team_members',
    action_identifier: 'awaiting_response',
    attempt_number: 2
  });
  expect(event.duration_ms).toBeGreaterThanOrEqual(10);
  expect(JSON.stringify(event)).not.toContain('secret-team-id');
});

it('says «answered» when the head came and the call did not finish', async () => {
  const event = await timedOut(() => {
    beginReadProbe().step('request');
    void window.fetch(`${SITE}/rest/v1/rpc/list_team_members`);
    answers[0]!(new Response('{}'));
  });
  expect(event).toMatchObject({
    source_kind: 'rpc:list_team_members',
    action_identifier: 'answered'
  });
});

it('says where a call stands before any request went out', async () => {
  expect(await timedOut(() => void beginReadProbe())).toMatchObject({
    source_kind: 'unnamed',
    action_identifier: 'session'
  });
  seam.track.mockReset();
  expect(await timedOut(() => beginReadProbe().step('request'))).toMatchObject({
    action_identifier: 'before_send'
  });
  seam.track.mockReset();
  expect(await timedOut(() => beginReadProbe().step('refresh'))).toMatchObject({
    action_identifier: 'refresh'
  });
});

it('marks a request sent again with a renewed session', async () => {
  const event = await timedOut(() => {
    const probe = beginReadProbe();
    probe.step('request');
    probe.step('retry');
    void window.fetch(`${SITE}/functions/v1/space-storage`);
  });
  expect(event).toMatchObject({
    source_kind: 'fn:space-storage',
    action_identifier: 'retry_awaiting_response'
  });
});

it('reports no request when the read never reached the transport', async () => {
  expect(await timedOut()).toMatchObject({ source_kind: 'none', action_identifier: 'no_request' });
});

it('ignores a request that began before the read, and a finished call', async () => {
  void window.fetch(`${SITE}/rest/v1/rpc/something_else`);
  await vi.advanceTimersByTimeAsync(5);
  const event = await timedOut(() => beginReadProbe().end());
  expect(event).toMatchObject({ source_kind: 'none', action_identifier: 'no_request' });
});

it('names only functions and tables, and everything it reports passes the database guard', async () => {
  expect(requestLabel(`${SITE}/rest/v1/team_tasks?select=*&id=eq.1`)).toBe('rest:team_tasks');
  expect(requestLabel(new URL(`${SITE}/functions/v1/Space-Storage/x`))).toBe('fn:space-storage');
  expect(requestLabel('https://example.com/other')).toBeNull();
  const event = await timedOut(() => {
    beginReadProbe().step('request');
    void window.fetch(`${SITE}/rest/v1/rpc/list_team_members`);
  });
  expect(event.source_kind).toBe('rpc:list_team_members');
  const kept = sanitizeAnalyticsProperties(event as never);
  for (const key of ['source_kind', 'action_identifier', 'duration_ms', 'attempt_number'])
    expect(kept[key as keyof typeof kept], key).toBe(event[key]);
  expect(JSON.stringify(event)).not.toMatch(/token|bearer|oauth|authorization/iu);
});
