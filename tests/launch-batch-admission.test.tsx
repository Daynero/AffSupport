// @vitest-environment jsdom
import React, { StrictMode } from 'react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { LaunchBatch } from '../apps/web/src/team/launches/LaunchBatch.js';
import { launchBatchApi } from '../apps/web/src/api/launch-batches.js';
import { rememberSpaceBackend } from '../apps/web/src/api/space-storage.js';
import { teamPoolApi } from '../apps/web/src/api/team-pool.js';
import { clearTeamPoolReads } from '../apps/web/src/team/pool/useTeamPool.js';
import { calmShare, shareView } from './fixtures/team-share.js';
import { setPrivateCacheScope } from '../apps/web/src/team/private-cache-scope.js';
import {
  launchBatchAdmission,
  launchObservedGeneration
} from '../apps/web/src/team/launches/analytics.js';
import { batchCommand, batchReceipt, batchUuid } from './fixtures/launch-batches.js';
import type { LaunchBatchCommand } from '@video-compressor/shared';
vi.mock('../apps/web/src/team/launches/analytics.js', () => ({
  launchBatchAdmission: vi.fn(),
  launchObservedGeneration: vi.fn()
}));
function props(command: LaunchBatchCommand | null = batchCommand()) {
  return {
    teamId: batchUuid(1),
    actorId: batchUuid(2),
    command,
    enabled: true,
    reconcileEpoch: 0,
    onSubmitted: vi.fn(),
    onChange: vi.fn(),
    onOpen: vi.fn(),
    onPendingChange: vi.fn(),
    onSubmissionPendingChange: vi.fn(),
    onBatches: vi.fn()
  };
}
beforeEach(() => {
  localStorage.clear();
  vi.clearAllMocks();
  setPrivateCacheScope(batchUuid(2), 'team');
  vi.spyOn(launchBatchApi, 'read').mockResolvedValue(null);
  vi.spyOn(launchBatchApi, 'submit').mockImplementation(async command => batchReceipt(command));
  vi.spyOn(launchBatchApi, 'list').mockResolvedValue({
    items: [],
    hasMore: false,
    nextCursor: null
  });
  vi.spyOn(launchBatchApi, 'cancel').mockImplementation(async (_team, key) => ({
    ...batchReceipt(),
    requestKey: key,
    cancelRequestedAt: new Date().toISOString()
  }));
});
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  setPrivateCacheScope(null, '');
});
it('accepts four account intents in one immutable command under StrictMode, without browser media workers', async () => {
  const input = props();
  render(
    <StrictMode>
      <LaunchBatch {...input} />
    </StrictMode>
  );
  await waitFor(() => expect(input.onSubmitted).toHaveBeenCalledWith(input.command!.requestKey));
  expect(launchBatchApi.submit).toHaveBeenCalledOnce();
  expect(launchBatchApi.submit).toHaveBeenCalledWith(input.command, expect.any(AbortSignal));
  expect(
    await screen.findByRole('button', {
      name: 'Nutra Balance · g1 · Ad account 781 · Preparing launch…'
    })
  ).toBeTruthy();
  expect(screen.queryByRole('button', { name: /check status/i })).toBeNull();
  expect(
    localStorage.getItem(`soty:launch-batch-outbox:${input.actorId}:${input.teamId}`)
  ).toBeNull();
});
it('shows eight ready children beside two refused/deleted children and can open each result', async () => {
  const command = batchCommand(10),
    receipt = batchReceipt(command, 'succeeded');
  receipt.items = receipt.items.map((item, n) =>
    n < 2
      ? {
          ...item,
          admission: 'refused',
          generationId: null,
          generation: null,
          errorCode: 'NOT_FOUND'
        }
      : item
  );
  vi.mocked(launchBatchApi.submit).mockResolvedValue(receipt);
  const input = props(command);
  render(<LaunchBatch {...input} />);
  await waitFor(() => expect(input.onSubmitted).toHaveBeenCalledOnce());
  expect(screen.getByText('Batch · 10 of 10 finished')).toBeTruthy();
  expect(await screen.findAllByRole('button', { name: / · Ready$/ })).toHaveLength(8);
  fireEvent.click(
    screen.getByRole('button', { name: 'Nutra Balance · g3 · Ad account 783 · Ready' })
  );
  expect(input.onOpen).toHaveBeenCalledWith(command.items[2].launchId);
  expect(launchBatchApi.cancel).not.toHaveBeenCalled();
});
it('restores server batches on re-entry without another generate command', async () => {
  vi.mocked(launchBatchApi.list).mockResolvedValue({
    items: [batchReceipt()],
    hasMore: false,
    nextCursor: null
  });
  const input = props(null);
  render(<LaunchBatch {...input} />);
  await screen.findByRole('button', { name: /Nutra Balance · g1/ });
  expect(launchBatchApi.submit).not.toHaveBeenCalled();
  expect(input.onPendingChange).toHaveBeenLastCalledWith(true);
});
it('keeps pending video work observable after the parent catalog has succeeded', async () => {
  const receipt = batchReceipt(undefined, 'succeeded');
  receipt.items[0].generation!.videoGeneration = {
    setId: batchUuid(900),
    state: 'preparing',
    requestedCount: 5,
    registeredCount: 2
  };
  vi.mocked(launchBatchApi.list).mockResolvedValue({
    items: [receipt],
    hasMore: false,
    nextCursor: null
  });
  const input = props(null);
  render(<LaunchBatch {...input} />);
  await screen.findByRole('button', { name: /Nutra Balance · g1.*Preparing launch/ });
  expect(input.onPendingChange).toHaveBeenLastCalledWith(true);
  expect(screen.getByText(/Videos ready: 2 of 5/i)).toBeTruthy();
});
it('does not duplicate admission analytics as generation state versions change', async () => {
  const receipt = batchReceipt();
  vi.mocked(launchBatchApi.list).mockResolvedValue({
    items: [receipt],
    hasMore: false,
    nextCursor: null
  });
  const input = props(null),
    view = render(<LaunchBatch {...input} />);
  await screen.findByRole('button', { name: /Nutra Balance · g1/ });
  expect(launchBatchAdmission).toHaveBeenCalledTimes(4);
  vi.mocked(launchBatchApi.list).mockResolvedValue({
    items: [
      {
        ...receipt,
        items: receipt.items.map(item => ({
          ...item,
          generation: { ...item.generation!, stateVersion: '2' }
        }))
      }
    ],
    hasMore: false,
    nextCursor: null
  });
  view.rerender(<LaunchBatch {...input} reconcileEpoch={1} />);
  await waitFor(() => expect(launchObservedGeneration).toHaveBeenCalledTimes(8));
  expect(launchBatchAdmission).toHaveBeenCalledTimes(4);
});
it('cancels by one stable request, retains completed siblings and confirms cancellation automatically', async () => {
  vi.mocked(launchBatchApi.list).mockResolvedValue({
    items: [batchReceipt()],
    hasMore: false,
    nextCursor: null
  });
  const input = props(null);
  render(<LaunchBatch {...input} />);
  const button = await screen.findByRole('button', { name: /cancel unfinished/i });
  fireEvent.click(button);
  fireEvent.click(button);
  await waitFor(() => expect(launchBatchApi.cancel).toHaveBeenCalledOnce());
  expect(vi.mocked(launchBatchApi.cancel).mock.calls[0]?.slice(0, 2)).toEqual([
    input.teamId,
    batchCommand().requestKey
  ]);
  await act(async () => {});
  expect(screen.getByRole('button', { name: /canceling/i }).hasAttribute('disabled')).toBe(true);
});
it('hides finished batches while the list is filtered and keeps work in progress', async () => {
  const finished = batchReceipt(batchCommand(2, 5), 'succeeded');
  finished.id = batchUuid(6);
  const running = batchReceipt(batchCommand(1, 7));
  running.id = batchUuid(8);
  running.items[0]!.offer = 'Still Running';
  vi.mocked(launchBatchApi.list).mockResolvedValue({
    items: [running, finished],
    hasMore: true,
    nextCursor: { createdAt: '2026-11-13T09:00:00.000Z', id: batchUuid(9) }
  });
  const input = props(null);
  const view = render(<LaunchBatch {...input} showSettled={false} />);
  await screen.findByRole('button', { name: /Still Running/ });
  expect(screen.queryByRole('button', { name: /Nutra Balance/ })).toBeNull();
  // History pagination belongs to the unfiltered view.
  expect(screen.queryByRole('button', { name: /earlier/i })).toBeNull();
  view.rerender(<LaunchBatch {...input} />);
  expect(await screen.findAllByText(/1 of 1|2 of 2/)).toHaveLength(2);
});
it.each(['share', 'none'] as const)(
  'launches of a batch that ran out of room leave one way out under them (%s)',
  async scope => {
    const receipt = batchReceipt(undefined, 'failed');
    receipt.items[0] = {
      ...receipt.items[0]!,
      admission: 'refused',
      errorCode: 'STORAGE_QUOTA_EXCEEDED',
      generationId: null,
      generation: null
    };
    receipt.items[1]!.generation!.errorCode = 'STORAGE_QUOTA_EXCEEDED';
    vi.mocked(launchBatchApi.list).mockResolvedValue({
      items: [receipt],
      hasMore: false,
      nextCursor: null
    });
    const input = props(null);
    rememberSpaceBackend(input.teamId, 'r2');
    clearTeamPoolReads();
    const read = vi
      .spyOn(teamPoolApi, 'read')
      .mockResolvedValue(scope === 'share' ? shareView(calmShare()) : { pool: false });
    const ask = vi.spyOn(teamPoolApi, 'ask').mockResolvedValue(shareView(calmShare()));
    const view = render(<LaunchBatch {...input} />);
    await screen.findByRole('button', { name: /Nutra Balance · g1/ });
    await waitFor(() => expect(read).toHaveBeenCalled());
    if (scope === 'share') {
      fireEvent.click(await screen.findByRole('button', { name: 'Ask for more' }));
      fireEvent.click(screen.getByRole('button', { name: '+20 GB' }));
      expect(ask).toHaveBeenCalledWith(input.teamId, 'storage', 20);
      expect(view.container.querySelectorAll('.share-ask')).toHaveLength(1);
      expect(view.container.textContent).toContain('Not enough room in your share.');
    } else {
      await act(async () => {});
      expect(screen.queryByRole('button', { name: /Ask for/u })).toBeNull();
      expect(view.container.textContent).not.toMatch(/share/iu);
    }
    rememberSpaceBackend(input.teamId, 'drive');
  }
);
it('renders nothing for a filtered list whose batches have all finished', async () => {
  vi.mocked(launchBatchApi.list).mockResolvedValue({
    items: [batchReceipt(undefined, 'succeeded')],
    hasMore: false,
    nextCursor: null
  });
  const input = props(null);
  const view = render(<LaunchBatch {...input} showSettled={false} />);
  await waitFor(() => expect(input.onBatches).toHaveBeenLastCalledWith([expect.anything()]));
  expect(view.container.querySelector('section')).toBeNull();
});
