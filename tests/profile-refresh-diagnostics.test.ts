// @vitest-environment jsdom
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { sanitizeAnalyticsProperties } from '../apps/web/src/analytics/events';
import { installFetchActivity, resetFetchActivity } from '../apps/web/src/lib/fetch-activity';
import { readProbeClock, resetReadProbe } from '../apps/web/src/lib/read-probe';
import { observeProfileSync, seeProfileRead } from '../apps/web/src/auth/profile-sync-analytics';

const SITE = 'https://project.supabase.co';
window.fetch = vi.fn(() => new Promise<Response>(() => {})) as unknown as typeof fetch;
installFetchActivity();

beforeEach(() => {
  resetReadProbe();
  resetFetchActivity();
});
afterEach(() => {
  Object.defineProperty(document, 'visibilityState', { configurable: true, value: 'visible' });
  Object.defineProperty(navigator, 'onLine', { configurable: true, value: true });
});

function failedProperties(seen: ReturnType<typeof seeProfileRead>): Record<string, unknown> {
  const sent: Array<Record<string, unknown>> = [];
  const tracker = {
    trackForActor: (_actor: string, event: string, properties: Record<string, unknown>) => {
      if (event === 'operation_failed') sent.push(properties);
    }
  };
  observeProfileSync('actor', 'refresh', 'focus', tracker as never).failed(
    'PROFILE_REFRESH_TIMEOUT',
    seen
  );
  return sent[0]!;
}

it('says where a profile read hung, how many requests were out, and where the page was', () => {
  const began = readProbeClock();
  void window.fetch(`${SITE}/rest/v1/profiles?select=*&id=eq.1`);
  void window.fetch(`${SITE}/rest/v1/rpc/list_team_members`);
  const properties = failedProperties(seeProfileRead(began));
  expect(properties).toMatchObject({
    flow_step: 'auth_profile_refresh',
    source_kind: 'focus',
    error_fingerprint: 'auth:library:PROFILE_REFRESH_TIMEOUT',
    action_identifier: 'awaiting_response',
    attempt_number: 2,
    feature_identifier: 'profile_visible_online'
  });
  // Every added field passes the closed list the database guard repeats.
  const kept = sanitizeAnalyticsProperties({
    event_name: 'operation_failed',
    ...properties
  } as never) as Record<string, unknown>;
  for (const key of ['action_identifier', 'attempt_number', 'feature_identifier'])
    expect(kept[key]).toBe(properties[key]);
});

it('tells a sleeping or offline page from a slow line, and a read that sent nothing', () => {
  Object.defineProperty(document, 'visibilityState', { configurable: true, value: 'hidden' });
  Object.defineProperty(navigator, 'onLine', { configurable: true, value: false });
  const properties = failedProperties(seeProfileRead(readProbeClock()));
  expect(properties).toMatchObject({
    action_identifier: 'no_request',
    attempt_number: 1,
    feature_identifier: 'profile_hidden_offline'
  });
});

it('adds nothing to a failure that was not a timeout', () => {
  const properties = failedProperties(null);
  expect(properties).not.toHaveProperty('action_identifier');
  expect(properties).not.toHaveProperty('feature_identifier');
});
