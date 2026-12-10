// @vitest-environment jsdom
import React from 'react';
import { render, renderHook } from '@testing-library/react';
import { expect, it } from 'vitest';
import {
  CatalogRowStage,
  useSteadyStage
} from '../apps/web/src/team/catalog-updater/CatalogRowStage';
import {
  catalogRestitchCount,
  catalogRowProgress
} from '../apps/web/src/team/catalog-updater/CatalogProgressRow';
import { parseCatalogManagerRuntime } from '../apps/web/src/api/catalog-manager-runtime';
import { uk } from '../apps/web/src/locales/uk';
import type { CatalogRegistryRow } from '../apps/web/src/api/team';
import type { TranslationKey } from '../apps/web/src/i18n';

it('keeps a later stage on screen when a poll briefly reads an earlier one', () => {
  // QA round 5: after the video was ready the row flickered between
  // «Перевіряємо таблицю…» and an earlier wording on every poll.
  const { result, rerender } = renderHook(
    ({ identity, label }: { identity: string; label: TranslationKey }) =>
      useSteadyStage(identity, label),
    { initialProps: { identity: 'c:a1', label: 'catalogRunPreparingVideo' as TranslationKey } }
  );
  rerender({ identity: 'c:a1', label: 'catalogUpdaterStageVerifying' });
  expect(result.current).toBe('catalogUpdaterStageVerifying');
  rerender({ identity: 'c:a1', label: 'catalogUpdaterStageBuilding' });
  expect(result.current).toBe('catalogUpdaterStageVerifying');
  rerender({ identity: 'c:a1', label: 'catalogRunVideoWaiting' });
  expect(result.current).toBe('catalogUpdaterStageVerifying');
  rerender({ identity: 'c:a1', label: 'catalogUpdaterStageFinalizing' });
  expect(result.current).toBe('catalogUpdaterStageFinalizing');
});

it('starts over for a new attempt and never holds an unordered wording', () => {
  const { result, rerender } = renderHook(
    ({ identity, label }: { identity: string; label: TranslationKey }) =>
      useSteadyStage(identity, label),
    { initialProps: { identity: 'c:a1', label: 'catalogUpdaterStageVerifying' as TranslationKey } }
  );
  rerender({ identity: 'c:a2', label: 'catalogRunVideoWaiting' });
  expect(result.current).toBe('catalogRunVideoWaiting');
  rerender({ identity: 'c:a2', label: 'catalogVideoCreationCanceling' });
  expect(result.current).toBe('catalogVideoCreationCanceling');
});

it('does not step back to «Checking the sheet» once the round has saved and released its lease', () => {
  // QA round 7: about 6 s before success the row went from «Saving the completed
  // update…» back to «Checking the sheet on Google Drive…»: the delivery check
  // was rendered outside the forward-only stage and the round id had faded.
  const running = {
    catalogId: 'c1',
    updatePending: true,
    updateStage: 'finalizing',
    activeAttemptId: 'a1',
    progressAttemptId: 'a1',
    activeRoundAt: '2026-11-11T18:00:00Z',
    profile: { reconciliationRequired: false, lastResult: 'running' }
  } as unknown as CatalogRegistryRow;
  const view = render(<CatalogRowStage row={running} fallback="catalogUpdaterUpdatingNow" />);
  expect(view.container.textContent).toBe('Saving the completed update…');
  const checking = {
    ...running,
    updatePending: false,
    updateStage: null,
    activeAttemptId: null,
    activeRoundAt: undefined,
    profile: { reconciliationRequired: true, lastResult: 'running' }
  } as unknown as CatalogRegistryRow;
  view.rerender(<CatalogRowStage row={checking} fallback="catalogUpdaterStageVerifying" />);
  expect(view.container.textContent).toBe('Saving the completed update…');
});

it('moves past the video stage once every video of the round is made (1.4.3 next)', () => {
  const base = {
    catalogId: 'c',
    updatePending: true,
    videoGeneration: { setId: 's', requestedCount: 2, registeredCount: 2, state: 'ready' }
  };
  for (const updateStage of ['restitching', 'waiting_video', 'preparing', null])
    expect(catalogRowProgress({ ...base, updateStage } as never).label).toBe(
      'catalogUpdaterStageBuilding'
    );
  expect(catalogRowProgress({ ...base, updateStage: 'verifying' } as never).label).toBe(
    'catalogUpdaterStageVerifying'
  );
});

it('does not call a queued round without re-stitching «building» because its first videos are ready (072)', () => {
  const queued = {
    catalogId: 'c',
    updatePending: true,
    updateStage: 'preparing',
    profile: { restitch: false },
    videoGeneration: { setId: 's', requestedCount: 1, registeredCount: 1, state: 'ready' }
  };
  expect(catalogRowProgress(queued as never).label).toBe('catalogUpdaterStagePreparing');
});

it('says an R2 round re-stitches and how many videos are ready (2026-12-10)', () => {
  // Production 2026-12-10: the row said «Готуємо оновлення каталогу… · чекає черги» for the whole
  // round while the member's computer re-stitched every creative.
  const round = {
    catalogId: 'c-r2',
    updatePending: true,
    updateStage: 'preparing',
    activeRoundAt: '2026-12-10T09:00:00Z',
    activeAttemptId: 'a1',
    profile: { restitch: true, reconciliationRequired: false, lastResult: 'running' },
    restitchRound: { ready: 2, total: 4 }
  } as unknown as CatalogRegistryRow;
  const progress = catalogRowProgress(round);
  expect(progress.label).toBe('catalogRestitchingVideos');
  expect(progress.count).toEqual({ ready: 2, total: 4 });
  expect(progress.value).toBeCloseTo(0.24);
  const view = render(<CatalogRowStage row={round} fallback="catalogUpdaterUpdatingNow" />);
  expect(view.container.textContent).toBe('Re-stitching videos · 2 of 4');
  // No stage reported yet: the count is the round's report.
  const unstaged = { ...round, updateStage: null, restitchRound: { ready: 3, total: 4 } };
  view.rerender(<CatalogRowStage row={unstaged} fallback="catalogRunVideoWaiting" />);
  expect(view.container.textContent).toBe('Re-stitching videos · 3 of 4');
  // Every video made, the copies still finishing: still this step, all counted.
  view.rerender(
    <CatalogRowStage
      row={{ ...round, restitchRound: { ready: 4, total: 4 } }}
      fallback="catalogUpdaterUpdatingNow"
    />
  );
  expect(view.container.textContent).toBe('Re-stitching videos · 4 of 4');
  // Then the existing stages.
  view.rerender(
    <CatalogRowStage
      row={{
        ...round,
        updateStage: 'building',
        progressAttemptId: 'a1',
        restitchRound: undefined
      }}
      fallback="catalogUpdaterUpdatingNow"
    />
  );
  expect(view.container.textContent).toBe('Building the updated product sheet…');
});

it('counts a Drive round’s re-stitched videos from its video set', () => {
  const round = {
    catalogId: 'c-drive',
    updatePending: true,
    updateStage: 'waiting_video',
    profile: { restitch: true },
    videoGeneration: { setId: 's', requestedCount: 3, registeredCount: 1, state: 'preparing' }
  } as unknown as CatalogRegistryRow;
  expect(catalogRowProgress(round).count).toEqual({ ready: 1, total: 3 });
  const view = render(<CatalogRowStage row={round} fallback="catalogUpdaterUpdatingNow" />);
  expect(view.container.textContent).toBe('Re-stitching videos · 1 of 3');
  // Stopping is said as before.
  expect(
    catalogRowProgress({
      ...round,
      videoGeneration: { ...round.videoGeneration!, state: 'cancel_requested' }
    }).label
  ).toBe('catalogVideoCreationCanceling');
});

it('does not count re-stitches outside a round or for a catalog without re-stitching', () => {
  const r2 = { restitchRound: { ready: 1, total: 2 } };
  expect(catalogRestitchCount({ updatePending: false, ...r2 } as never)).toBeNull();
  expect(
    catalogRestitchCount({ updatePending: true, profile: { restitch: false }, ...r2 } as never)
  ).toBeNull();
  expect(
    catalogRestitchCount({ updatePending: true, updateStage: 'uploading', ...r2 } as never)
  ).toBeNull();
  // First videos of a catalog, no round: they keep their own wording.
  expect(
    catalogRowProgress({
      updatePending: false,
      videoGeneration: { setId: 's', requestedCount: 2, registeredCount: 0, state: 'preparing' }
    } as never).label
  ).toBe('catalogRunPreparingVideo');
});

it('reads the round count from the snapshot and drops what it should not say', () => {
  expect(parseCatalogManagerRuntime({ restitch_round: { ready: 2, total: 4 } })).toEqual({
    restitchRound: { ready: 2, total: 4 }
  });
  expect(
    parseCatalogManagerRuntime({ work_heartbeat_at: null, restitch_round: { ready: 0, total: 1 } })
      .restitchRound
  ).toEqual({ ready: 0, total: 1 });
  for (const bad of [
    null,
    [],
    { ready: 5, total: 4 },
    { ready: 1, total: 0 },
    { ready: '1', total: 2 }
  ])
    expect(parseCatalogManagerRuntime({ restitch_round: bad }).restitchRound).toBeUndefined();
  expect(uk.catalogRestitchingVideosCount).toBe('Перезашиваємо відео · {ready} з {total}');
});
