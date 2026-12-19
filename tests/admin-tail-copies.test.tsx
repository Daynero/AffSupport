// @vitest-environment jsdom
import React from 'react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';

const rpc = vi.hoisted(() => vi.fn());
const agent = vi.hoisted(() => ({ status: vi.fn(), prepare: vi.fn(), stop: vi.fn() }));
const session = vi.hoisted(() =>
  vi.fn(async () => {
    throw new Error('Unexpected end of JSON input');
  })
);
vi.mock('../apps/web/src/lib/supabase', () => ({
  withFreshSession: <T,>(run: () => PromiseLike<T>) => run(),
  requireSupabaseClient: () => ({ rpc }),
  getSupabaseClient: () => ({
    auth: { getSession: async () => ({ data: { session: { access_token: 'token' } } }) }
  })
}));
const pushesTokens = vi.hoisted(() => vi.fn());
vi.mock('../apps/web/src/lib/end-video-pool-session', () => ({
  sendEndVideoPoolSession: session,
  useEndVideoPoolSession: pushesTokens
}));
vi.mock('../apps/web/src/api/tail-pool', async importOriginal => {
  const real = await importOriginal<typeof import('../apps/web/src/api/tail-pool')>();
  return { ...real, tailCopiesAgent: agent };
});

import { TailCopiesPanel } from '../apps/web/src/pages/admin/TailCopiesPanel';

/**
 * 19.12: the admin page shows the ready copies of the shared tail videos by shape, the shapes
 * people asked for, and starts the administrator's agent making the missing ones.
 */
const VIDEO = '08600000-0000-4000-8000-000000000001';
const idle = { running: false, recipe: 4, jobs: [], error: null };

beforeEach(() => {
  rpc.mockImplementation((name: string, args: { p_action: string }) =>
    Promise.resolve(
      name === 'admin_tail_pool' && args.p_action === 'copies'
        ? {
            data: {
              copies: [
                {
                  id: 'c1',
                  videoId: VIDEO,
                  shapeKey: '1080x1080@60/1:8:cover:r4',
                  kind: 'base',
                  state: 'ready',
                  sizeBytes: 130_000_000,
                  takenCount: 3
                }
              ],
              demand: [
                { shapeKey: '1080x1920@30/1:8:cover:r4', people: 2, reports: 5 },
                { shapeKey: '810x1080@60/1:8:cover:r4', people: 1, reports: 1 }
              ],
              ceilingBytes: 20_000_000_000,
              demandBytes: 0
            },
            error: null
          }
        : { data: null, error: { message: 'INVALID_INPUT' } }
    )
  );
  agent.status.mockResolvedValue(idle);
  agent.prepare.mockResolvedValue({
    running: true,
    recipe: 4,
    jobs: [
      {
        videoId: VIDEO,
        shapeKey: '1080x1080@30/1:8:cover:r4',
        kind: 'base',
        state: 'encoding',
        error: null
      },
      {
        videoId: VIDEO,
        shapeKey: '1080x1920@30/1:8:cover:r4',
        kind: 'demand',
        state: 'queued',
        error: null
      }
    ],
    error: null
  });
});
afterEach(() => {
  cleanup();
  rpc.mockReset();
  vi.clearAllMocks();
});

it('counts ready copies of the seven base shapes and lists demand', async () => {
  render(<TailCopiesPanel videoCount={1} />);
  expect(await screen.findByText('1/7')).toBeTruthy();
  expect(screen.getByText('1080×1080 · 60 fps · 8-bit')).toBeTruthy();
  expect(screen.getByText('1080×1920 · 30 fps · 8-bit')).toBeTruthy();
  expect(screen.getByText('people: 2 · times: 5')).toBeTruthy();
  // Two people asked for one shape: it is queued; one person once is not yet.
  expect(screen.getAllByText('Queued')).toHaveLength(1);
});

it('starts the agent and shows which copy it makes', async () => {
  render(<TailCopiesPanel videoCount={1} />);
  fireEvent.click(await screen.findByRole('button', { name: 'Prepare' }));
  await waitFor(() => expect(agent.prepare).toHaveBeenCalledTimes(1));
  // The agent gets this page's session first: it may have started after the compressor page.
  expect(session).toHaveBeenCalledWith('token');
  // And every token issued later, for a run that outlasts one (beta 19.12).
  expect(pushesTokens).toHaveBeenCalledWith(true);
  expect(await screen.findByText('Copy 1 of 2')).toBeTruthy();
  expect(screen.getByRole('button', { name: 'Stop' })).toBeTruthy();
});

it('offers no button when this computer has no agent to make copies', async () => {
  agent.status.mockRejectedValue(new Error('CONNECTION_FAILED'));
  render(<TailCopiesPanel videoCount={1} />);
  expect(await screen.findByText(/not reachable/u)).toBeTruthy();
  expect(screen.queryByRole('button', { name: 'Prepare' })).toBeNull();
});
