import { setPrivateCacheScope } from '../apps/web/src/team/private-cache-scope';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';

const invoke = vi.fn();
vi.mock('../apps/web/src/lib/config', () => ({
  publicConfig: { ok: true, value: { supabaseUrl: 'http://127.0.0.1:54321' } }
}));
vi.mock('../apps/web/src/lib/supabase', () => ({
  withFreshSession: <T>(run: () => PromiseLike<T>) => run(),
  requireSupabaseClient: () => ({ functions: { invoke } }),
  getSupabaseClient: () => ({ functions: { invoke } })
}));
const { teamApi } = await import('../apps/web/src/api/team');
beforeEach(() => setPrivateCacheScope('47000000-0000-4000-8000-000000000081', 'restitch-claim'));
afterEach(() => {
  vi.resetAllMocks();
  setPrivateCacheScope(null, 'ended');
});

const job = {
  jobId: 'job',
  leaseToken: 'lease',
  operationId: 'operation',
  toolId: 'restitch',
  videoMaterialId: 'video',
  videoDriveVersion: null,
  sourceGrant: { ticket: 'source' },
  finalizeGrant: { ticket: 'finalize' },
  options: {
    defaults: { configured: true },
    prepared: null,
    teamId: 'team',
    screens: [
      {
        slot: 'start',
        materialId: 'image',
        checksum: 'md5',
        transfer: {
          transferUrl: 'http://kong:8000/functions/v1/drive-transfer/range',
          grant: { ticket: 'screen', purpose: 'download_range' }
        }
      }
    ]
  }
};

it('normalizes drawn screen download URLs to the configured public Supabase gateway before agent handoff', async () => {
  invoke.mockResolvedValue({ data: { ok: true, value: { job } }, error: null });
  const result = await teamApi.claimRestitchJob('team');
  expect(result).toEqual({
    ...job,
    options: {
      ...job.options,
      screens: [
        {
          ...job.options.screens[0],
          transfer: {
            ...job.options.screens[0]!.transfer,
            transferUrl: 'http://127.0.0.1:54321/functions/v1/drive-transfer/range'
          }
        }
      ]
    }
  });
  expect(job.options.screens[0]!.transfer.transferUrl).toContain('kong:8000');
});

it('an R2 spare’s clips are read at that gateway too, and asked for only by a Soty that cuts them', async () => {
  const clip = { source: 'space', id: 'clip', transfer: job.options.screens[0]!.transfer };
  invoke.mockResolvedValue({
    data: {
      ok: true,
      value: { job: { ...job, options: { ...job.options, tailVideos: [clip] } } }
    },
    error: null
  });
  const result = await teamApi.claimSpaceRestitchJob('team', [], 2, 1);
  expect(invoke.mock.calls[0]![1].body).toMatchObject({ tailVideo: 1 });
  expect(result?.options.tailVideos).toMatchObject([
    {
      id: 'clip',
      transfer: { transferUrl: 'http://127.0.0.1:54321/functions/v1/drive-transfer/range' }
    }
  ]);
  await teamApi.claimSpaceRestitchJob('team', [], 2);
  expect(invoke.mock.calls[1]![1].body).not.toHaveProperty('tailVideo');
});

it('preserves an empty claim without requiring any screen grants', async () => {
  invoke.mockResolvedValue({ data: { ok: true, value: { job: null } }, error: null });
  expect(await teamApi.claimRestitchJob('team')).toBeNull();
});

it('defaults an unprobed caller to legacy instead of asserting installed Drive-screen support', async () => {
  invoke.mockResolvedValue({ data: { ok: true, value: { job: null } }, error: null });
  await teamApi.claimRestitchJob('team');
  expect(invoke.mock.calls[0]?.[1]?.body.restitchContractVersion).toBe(1);
});
it.each([0, -1, 1.5, 3])(
  'rejects an invalid or unsupported executor claim %s before cloud work',
  async version => {
    invoke.mockResolvedValue({ data: { ok: true, value: { job: null } }, error: null });
    await expect(teamApi.claimRestitchJob('team', [], version)).rejects.toThrow('INVALID_INPUT');
    expect(invoke).not.toHaveBeenCalled();
  }
);
