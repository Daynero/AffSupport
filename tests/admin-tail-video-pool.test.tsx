// @vitest-environment jsdom
import React from 'react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';

const rpc = vi.hoisted(() => vi.fn());
const upload = vi.hoisted(() => vi.fn());
vi.mock('../apps/web/src/lib/supabase', () => ({
  withFreshSession: <T,>(run: () => PromiseLike<T>) => run(),
  requireSupabaseClient: () => ({ rpc })
}));
// The panel also hosts the ready-copies card, which keeps the agent's pool session fresh.
vi.mock('../apps/web/src/lib/end-video-pool-session', () => ({
  sendEndVideoPoolSession: vi.fn(async () => undefined),
  useEndVideoPoolSession: vi.fn()
}));
vi.mock('../apps/web/src/api/tail-pool', async importOriginal => {
  const real = await importOriginal<typeof import('../apps/web/src/api/tail-pool')>();
  return { ...real, uploadTailVideo: upload, abortTailUpload: vi.fn(async () => undefined) };
});

import { TailVideoPanel } from '../apps/web/src/pages/admin/TailVideoPanel';
import { TailUploadError } from '../apps/web/src/api/tail-pool';

/**
 * 086 follow-up (owner 2026-12-18: «зроби кнопку для загального пулу в адмінці, як і
 * зображення»): the shared tail videos are listed, added from the page and retired there.
 */
const video = (n: number, name: string) => ({
  id: `08600000-0000-4000-8000-00000000000${n}`,
  name,
  poster: null,
  durationSeconds: 3600,
  width: 1080,
  height: 1920,
  sizeBytes: 450 * 1024 * 1024,
  issuedCount: 12,
  addedAt: '2026-12-18T10:00:00Z'
});

let pool: ReturnType<typeof video>[];
beforeEach(() => {
  pool = [video(1, 'sea.mp4')];
  rpc.mockImplementation((name: string, args: { p_action: string; p_payload: { id?: string } }) => {
    if (name !== 'admin_tail_pool') return Promise.resolve({ data: null, error: { message: '?' } });
    if (args.p_action === 'list') return Promise.resolve({ data: { videos: pool }, error: null });
    if (args.p_action === 'retire') {
      pool = pool.filter(entry => entry.id !== args.p_payload.id);
      return Promise.resolve({ data: { id: args.p_payload.id, state: 'retired' }, error: null });
    }
    return Promise.resolve({ data: null, error: { message: 'INVALID_INPUT' } });
  });
});
afterEach(() => {
  cleanup();
  rpc.mockReset();
  upload.mockReset();
});

const chooseFiles = (files: File[]) => {
  const input = document.querySelector('input[type="file"]') as HTMLInputElement;
  Object.defineProperty(input, 'files', { value: files, configurable: true });
  fireEvent.change(input);
};

it('lists the pool with duration, size and how often each video was issued', async () => {
  render(<TailVideoPanel />);
  expect(await screen.findByText('sea.mp4')).toBeTruthy();
  expect(screen.getByText('01:00:00')).toBeTruthy();
  expect(screen.getByText(/1080×1920/u)).toBeTruthy();
  expect(screen.getByText(/issued: 12/u)).toBeTruthy();
});

it('retires a video only after the confirmation', async () => {
  render(<TailVideoPanel />);
  fireEvent.click(await screen.findByRole('button', { name: 'Remove' }));
  expect(rpc).not.toHaveBeenCalledWith(
    'admin_tail_pool',
    expect.objectContaining({ p_action: 'retire' })
  );
  const dialog = await screen.findByRole('dialog');
  fireEvent.click(within(dialog).getByRole('button', { name: 'Remove' }));
  await waitFor(() =>
    expect(rpc).toHaveBeenCalledWith('admin_tail_pool', {
      p_action: 'retire',
      p_payload: { id: video(1, '').id }
    })
  );
  expect(await screen.findByText('The pool has no videos yet')).toBeTruthy();
});

it('adds chosen files one after another and puts each into the list', async () => {
  upload.mockImplementation(
    async (job: { file: File }, input: { onProgress: (s: string, r: number) => void }) => {
      input.onProgress('upload', 0.5);
      return video(job.file.name === 'a.mp4' ? 2 : 3, job.file.name);
    }
  );
  render(<TailVideoPanel />);
  await screen.findByText('sea.mp4');
  chooseFiles([
    new File(['a'], 'a.mp4', { type: 'video/mp4' }),
    new File(['b'], 'b.mov', { type: 'video/quicktime' })
  ]);
  expect(await screen.findByText('a.mp4', { selector: '.admin-pool-meta strong' })).toBeTruthy();
  expect(await screen.findByText('b.mov', { selector: '.admin-pool-meta strong' })).toBeTruthy();
  expect(upload).toHaveBeenCalledTimes(2);
});

it('takes files dropped on the card and refuses what is not a video', async () => {
  render(<TailVideoPanel />);
  await screen.findByText('sea.mp4');
  const card = document.querySelector('.admin-tail-drop') as HTMLElement;
  fireEvent.drop(card, {
    dataTransfer: {
      files: [new File(['x'], 'notes.txt', { type: 'text/plain' })],
      types: ['Files']
    }
  });
  expect(await screen.findByText('Not a video')).toBeTruthy();
  expect(upload).not.toHaveBeenCalled();
});

it('offers a retry after a failure and carries on with the same job', async () => {
  upload.mockRejectedValueOnce(new TailUploadError('NETWORK'));
  upload.mockResolvedValueOnce(video(4, 'long.mp4'));
  render(<TailVideoPanel />);
  await screen.findByText('sea.mp4');
  chooseFiles([new File(['l'], 'long.mp4', { type: 'video/mp4' })]);
  expect(await screen.findByText('Connection lost')).toBeTruthy();
  fireEvent.click(screen.getByRole('button', { name: 'Retry' }));
  expect(await screen.findByText('long.mp4', { selector: '.admin-pool-meta strong' })).toBeTruthy();
  expect(upload.mock.calls[0]![0]).toBe(upload.mock.calls[1]![0]);
});

it('says so when the database refuses the list (not a platform administrator)', async () => {
  rpc.mockResolvedValue({ data: null, error: { message: 'PERMISSION_DENIED' } });
  render(<TailVideoPanel />);
  expect(await screen.findByText('Could not load the video pool.')).toBeTruthy();
});
