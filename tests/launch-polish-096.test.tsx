// @vitest-environment jsdom
import React from 'react';
import { cleanup, render } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import type { LaunchSummary } from '@video-compressor/shared';
import { LaunchCard } from '../apps/web/src/team/launches/LaunchCard';
import { keepUnchangedLaunches } from '../apps/web/src/team/launches/LaunchGridCard';
import { buildTeamRoute, emptyTeamRouteQuery, parseTeamRoute } from '../apps/web/src/team/routes';
import { spaceHistoryMove } from '../apps/web/src/team/workspace/history-rules';

afterEach(cleanup);

function summary(patch: Partial<LaunchSummary> = {}): LaunchSummary {
  return {
    id: 'launch-one',
    version: '1',
    launchDate: null,
    offer: 'Offer',
    social: 'g1',
    creativeAlias: 'v5',
    method: 'catalog',
    workStatus: 'todo',
    assigneeId: null,
    budgets: [],
    generationState: 'running',
    ...patch
  };
}

function generation(progress: { completed: number; total: number } | null, video?: number) {
  return {
    id: 'generation-one',
    state: 'running' as const,
    stage: 'catalog_planning' as const,
    stateVersion: '1',
    progress: progress && { ...progress, unit: 'step', source: 'server' },
    errorCode: null,
    childOperationIds: [],
    ...(video === undefined
      ? {}
      : {
          videoGeneration: {
            registeredCount: video,
            requestedCount: 4
          } as never
        })
  };
}

it('keeps every launch that did not change as the object already on screen (096)', () => {
  const a = summary({ id: 'a' });
  const b = summary({ id: 'b', offer: 'Before' });
  const old = [a, b];
  expect(keepUnchangedLaunches(old, [{ ...a }, { ...b }])).toBe(old);
  const next = keepUnchangedLaunches(old, [{ ...a }, { ...b, offer: 'After' }]);
  expect(next[0]).toBe(a);
  expect(next[1]).not.toBe(b);
  expect(next[1]!.offer).toBe('After');
  expect(keepUnchangedLaunches([], [a])).toEqual([a]);
});

it('never takes a card’s bar back within one generation (096)', () => {
  const bar = () =>
    Number(document.querySelector('[role="progressbar"]')?.getAttribute('aria-valuenow'));
  const view = render(
    <LaunchCard value={summary({ generation: generation(null, 4) })} onOpen={vi.fn()} />
  );
  expect(bar()).toBe(100);
  // The videos are made; the catalog's own count starts from nothing — the bar stays.
  view.rerender(
    <LaunchCard
      value={summary({ generation: generation({ completed: 1, total: 4 }) })}
      onOpen={vi.fn()}
    />
  );
  expect(bar()).toBe(100);
  // Another generation starts from its own beginning.
  view.rerender(
    <LaunchCard
      value={summary({
        generation: { ...generation({ completed: 1, total: 4 }), id: 'generation-two' }
      })}
      onOpen={vi.fn()}
    />
  );
  expect(bar()).toBe(25);
});

it('gives the quick window an address that opens as an entry and closes as a step back (096)', () => {
  const spaceId = 'c0960000-0000-4000-8000-000000000001';
  const list = { spaceId, section: 'launches' as const, query: emptyTeamRouteQuery() };
  const quick = { ...list, query: { ...list.query, quick: true } };
  const path = buildTeamRoute(quick);
  expect(path).toContain('quick=1');
  const parsed = parseTeamRoute(path);
  expect(parsed?.kind === 'space' && parsed.query.quick).toBe(true);
  const options = { folderEntryPushes: true };
  expect(spaceHistoryMove(list, quick, options)).toBe('push');
  expect(spaceHistoryMove(quick, list, options)).toBe('close');
  // A launch open over the list is the window: the two are never in one address.
  expect(buildTeamRoute({ ...quick, query: { ...quick.query, launchId: 'new' } })).not.toContain(
    'quick'
  );
});
