// @vitest-environment jsdom
import { act, cleanup, renderHook, waitFor } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import {
  resetVariantRunsForTests,
  stopVariantRuns,
  useSpaceCatalogVariantRunner,
  variantRunsHere,
  type SpaceCatalogVariantsDeps
} from '../apps/web/src/team/product-catalog/spaceCatalogVariants';

/**
 * 096: a canceled quick batch or row stops this computer's runs of its variations at once,
 * instead of leaving them to finish for 5–90 s — but only runs no other live session waits for,
 * a later request of the same set starts clean, and a stop is never shown as a failure.
 */

const TEAM = '09600000-0000-4000-8000-000000000001';
const SET = '09600000-0000-4000-8000-000000000002';
const grant = (purpose: string) => ({
  ticket: 't'.repeat(43),
  purpose,
  expiresAt: '2026-12-21T12:00:00.000Z',
  maxRangeBytes: 33554432,
  maxUses: 10
});

function fakes(answer: 'run' | 'background' = 'run') {
  const held = new Map<string, (state: string) => void>();
  let runs = 0;
  const deps: SpaceCatalogVariantsDeps = {
    run: vi.fn(async ({ index }) =>
      answer === 'background'
        ? { state: 'background' as const }
        : {
            state: 'run' as const,
            index,
            operationId: `op-${index}-${++runs}`,
            sourceGrant: grant('process_input'),
            finalizeGrant: grant('finalize'),
            defaults: { automaticEndFrame: true }
          }
    ) as never,
    agent: vi.fn(async () => ({ restitch: 'yes' as const, together: false })),
    pause: vi.fn(async () => undefined),
    prepareScreens: vi.fn(),
    ensureImages: vi.fn(),
    process: vi.fn(
      request =>
        new Promise(resolve =>
          held.set(request.operationId, state =>
            resolve({
              operationId: request.operationId,
              state,
              materialId: state === 'succeeded' ? 'out' : null
            } as never)
          )
        )
    ) as never,
    cancel: vi.fn(async () => undefined),
    stop: vi.fn(async (operationId: string) => held.get(operationId)?.('canceled')),
    remember: vi.fn()
  };
  return { deps, held };
}

function runner(deps: SpaceCatalogVariantsDeps, active = true) {
  const onStopped = vi.fn();
  const onMade = vi.fn();
  const owner = {};
  const hook = renderHook(
    ({ on }: { on: boolean }) =>
      useSpaceCatalogVariantRunner({
        active: on,
        teamId: TEAM,
        sets: on ? [{ setId: SET, count: 1 }] : [],
        onMade,
        onStopped,
        deps,
        owner
      }),
    { initialProps: { on: active } }
  );
  return { hook, onStopped, onMade, owner };
}

/** Lets every promise already queued run, with React's effects flushed: a stop is synchronous. */
const settle = () =>
  act(async () => {
    for (let i = 0; i < 20; i++) await Promise.resolve();
  });

afterEach(() => {
  cleanup();
  resetVariantRunsForTests();
});

it('stops a canceled set’s run only once no other live session waits for that set', async () => {
  const mine = fakes();
  const neighbour = fakes('background');
  const a = runner(mine.deps);
  const b = runner(neighbour.deps);
  await waitFor(() => expect(mine.held.size).toBe(1));
  // The quick window cancels its row and lets go of the set; the neighbour still lists it.
  stopVariantRuns(TEAM, [SET], a.owner);
  a.hook.rerender({ on: false });
  await settle();
  expect(mine.deps.stop).not.toHaveBeenCalled();
  // The neighbour cancels too: nobody waits, the run stops on this computer and on the server.
  stopVariantRuns(TEAM, [SET], b.owner);
  await waitFor(() => expect(mine.deps.stop).toHaveBeenCalledWith('op-0-1'));
  expect(mine.deps.cancel).toHaveBeenCalledWith(TEAM, 'op-0-1');
});

it('leaves the run going when the neighbour that kept it is then closed in the ordinary way', async () => {
  const mine = fakes();
  const neighbour = fakes('background');
  const a = runner(mine.deps);
  const b = runner(neighbour.deps);
  await waitFor(() => expect(mine.held.size).toBe(1));
  stopVariantRuns(TEAM, [SET], a.owner);
  a.hook.rerender({ on: false });
  // B is closed, not canceled: the background goes on making what B was waiting for.
  b.hook.rerender({ on: false });
  b.hook.unmount();
  await settle();
  expect(mine.deps.stop).not.toHaveBeenCalled();
  expect(mine.deps.cancel).not.toHaveBeenCalled();
});

it('does not take a canceled set up again on a render that still lists it', async () => {
  const mine = fakes();
  const a = runner(mine.deps);
  await waitFor(() => expect(mine.held.size).toBe(1));
  stopVariantRuns(TEAM, [SET], a.owner);
  // The window's list still names the set for a render before its row reads canceled.
  a.hook.rerender({ on: true });
  await waitFor(() => expect(mine.deps.stop).toHaveBeenCalledWith('op-0-1'));
});

it('says nothing of a stop: no stop code, no made, and no new run of the set', async () => {
  const mine = fakes();
  const a = runner(mine.deps);
  await waitFor(() => expect(mine.held.size).toBe(1));
  stopVariantRuns(TEAM, [SET], a.owner);
  a.hook.rerender({ on: false });
  await waitFor(() => expect(mine.deps.stop).toHaveBeenCalledTimes(1));
  await settle();
  expect(a.onStopped).not.toHaveBeenCalled();
  expect(a.onMade).not.toHaveBeenCalled();
  expect(mine.deps.run).toHaveBeenCalledTimes(1);
});

it('starts the same set clean when it is asked for again after a stop', async () => {
  const first = fakes();
  const a = runner(first.deps);
  await waitFor(() => expect(first.held.size).toBe(1));
  stopVariantRuns(TEAM, [SET], a.owner);
  a.hook.rerender({ on: false });
  await waitFor(() => expect(first.deps.stop).toHaveBeenCalledTimes(1));
  // Asked again: the server is asked anew, and the new run is not stopped by the old request.
  const again = fakes();
  const b = runner(again.deps);
  await waitFor(() => expect(again.deps.run).toHaveBeenCalled());
  await waitFor(() => expect(again.held.size).toBe(1));
  again.held.get('op-0-1')?.('succeeded');
  await waitFor(() => expect(b.onMade).toHaveBeenCalled());
  expect(again.deps.stop).not.toHaveBeenCalled();
  expect(b.onStopped).not.toHaveBeenCalled();
});

it('closes a run the server opens after the stop, without handing it to Soty', async () => {
  const mine = fakes();
  // The server's answer is on its way when the person cancels.
  let answer: (() => void) | null = null;
  const run = mine.deps.run;
  mine.deps.run = vi.fn(
    (request: Parameters<typeof run>[0]) =>
      new Promise(resolve => {
        answer = () => resolve(run(request));
      })
  ) as never;
  const a = runner(mine.deps);
  await waitFor(() => expect(answer).not.toBeNull());
  stopVariantRuns(TEAM, [SET], a.owner);
  a.hook.rerender({ on: false });
  await settle();
  answer!();
  await waitFor(() => expect(mine.deps.cancel).toHaveBeenCalledWith(TEAM, 'op-0-1'));
  expect(mine.deps.process).not.toHaveBeenCalled();
  expect(a.onStopped).not.toHaveBeenCalled();
});

it('takes a canceled set up again in the same session once it left the list and came back', async () => {
  const mine = fakes();
  const a = runner(mine.deps);
  await waitFor(() => expect(mine.held.size).toBe(1));
  stopVariantRuns(TEAM, [SET], a.owner);
  a.hook.rerender({ on: false });
  await waitFor(() => expect(mine.deps.stop).toHaveBeenCalledTimes(1));
  // The same set is listed again by this window (a retried row): it starts clean.
  a.hook.rerender({ on: true });
  await waitFor(() => expect(mine.held.has('op-0-2')).toBe(true));
});

it('knows that this page is making a set with Soty here only while the run goes on (prod 21.12)', async () => {
  const mine = fakes();
  runner(mine.deps);
  expect(variantRunsHere([SET])).toBe(false);
  await waitFor(() => expect(mine.held.size).toBe(1));
  // A long stitch on a busy Mac: the server hears nothing, the page knows it is being made.
  expect(variantRunsHere([SET])).toBe(true);
  expect(variantRunsHere(['09600000-0000-4000-8000-000000000009'])).toBe(false);
  expect(variantRunsHere([])).toBe(false);
  mine.held.get('op-0-1')!('succeeded');
  await waitFor(() => expect(variantRunsHere([SET])).toBe(false));
});
