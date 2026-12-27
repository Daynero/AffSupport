import { describe, expect, it, vi } from 'vitest';
import { TeamFunctionError } from '../supabase/functions/_shared/errors.js';
import {
  claimRestitchJob,
  completeRestitchJob,
  heartbeatRestitchJob,
  recordRestitchOutput,
  restitchedCopyName,
  type UpdaterRestitchDeps
} from '../supabase/functions/drive-ops/updater-restitch.js';

/**
 * Feature 023: the routes a member's open tab calls in drive-ops to prepare the updater's spare
 * copies, with the database, process start and Drive replaced by recording fakes.
 */

const TEAM = '23500000-0000-4000-8000-000000000001';
const JOB = '23500000-0000-4000-8000-000000000002';
const ACTOR = 'actor';
const LEASE = 'L'.repeat(43);

const claimed = {
  jobId: JOB,
  teamId: TEAM,
  actorId: ACTOR,
  attempt: 2,
  openOperationIds: [],
  videoMaterialId: 'video',
  videoName: 'clip.final.mp4',
  videoDriveVersion: '19',
  destinationFolderId: 'folder',
  updateCount: 3,
  defaults: { operation: 'restitch', configured: true },
  prepared: null
};

function setup(
  overrides: {
    claim?: unknown;
    effective?: unknown;
    start?: () => Promise<never>;
    bound?: boolean;
    /** What `service_draw_restitch_screens` answers, round by round (030). */
    draws?: Array<unknown | Error>;
    screenGrant?: UpdaterRestitchDeps['screenGrant'];
  } = {}
) {
  const draws = [...(overrides.draws ?? [])];
  const rpc = vi.fn(async (name: string, _parameters: Record<string, unknown>) => {
    switch (name) {
      case 'service_claim_restitch_job':
        return 'claim' in overrides ? overrides.claim : claimed;
      case 'service_get_space_restitch_defaults':
        if ('effective' in overrides) return overrides.effective;
        return 'claim' in overrides &&
          typeof overrides.claim === 'object' &&
          overrides.claim !== null
          ? ((overrides.claim as { defaults?: unknown }).defaults ?? null)
          : claimed.defaults;
      case 'service_draw_catalog_restitch_screens':
      case 'service_draw_restitch_screens': {
        const next = draws.shift();
        if (next instanceof Error) throw next;
        return next ?? { sourceMode: 'drive', pool: {}, screens: [] };
      }
      case 'service_defer_restitch_job':
        return true;
      case 'service_bind_restitch_job_operation':
        return overrides.bound ?? true;
      case 'service_heartbeat_restitch_job':
      case 'service_report_restitch_job_progress':
        return false;
      case 'service_complete_restitch_job':
        return true;
      case 'service_record_restitch_output':
        return 'spare';
      default:
        throw new Error(name);
    }
  });
  const deps: UpdaterRestitchDeps = {
    rpc,
    startProcess: vi.fn(
      overrides.start ??
        (async () => ({ operationId: 'op-1', sourceGrant: { s: 1 }, finalizeGrant: { f: 1 } }))
    ),
    abandonOperation: vi.fn(async () => undefined),
    hashHex: vi.fn(async (value: string) => `hash(${value})`),
    randomToken: () => LEASE,
    ...(overrides.screenGrant ? { screenGrant: overrides.screenGrant } : {}),
    log: vi.fn()
  };
  const call = (name: string) => rpc.mock.calls.find(entry => entry[0] === name)?.[1];
  return { deps, rpc, call };
}

describe('claiming', () => {
  it('refuses a malformed space before touching the database', async () => {
    const { deps, rpc } = setup();
    await expect(claimRestitchJob(deps, ACTOR, { teamId: 'x' })).rejects.toThrow(/INVALID_INPUT/);
    expect(rpc).not.toHaveBeenCalled();
  });

  it('starts the process as the member and hands back what the app needs', async () => {
    const { deps, call } = setup();
    const result = await claimRestitchJob(deps, ACTOR, { teamId: TEAM });
    expect(call('service_claim_restitch_job')).toEqual({
      p_team: TEAM,
      p_actor: ACTOR,
      p_lease_token_hash: `hash(${LEASE})`,
      p_lease_seconds: 120
    });
    expect(deps.startProcess).toHaveBeenCalledWith(ACTOR, {
      teamId: TEAM,
      materialId: 'video',
      destinationFolderId: 'folder',
      idempotencyKey: `updater-${JOB}-${LEASE.slice(0, 16)}`,
      toolId: 'restitch',
      outputName: 'clip.final restitched 4.mp4',
      conflictMode: 'keep_both',
      agentContractVersion: 1,
      toolContractVersion: 2
    });
    expect(result).toEqual({
      job: {
        jobId: JOB,
        leaseToken: LEASE,
        operationId: 'op-1',
        toolId: 'restitch',
        videoMaterialId: 'video',
        videoDriveVersion: '19',
        options: { defaults: claimed.defaults, prepared: null },
        sourceGrant: { s: 1 },
        finalizeGrant: { f: 1 }
      }
    });
  });

  it('reads the space’s own settings before the claim, whoever claims (030)', async () => {
    const space = { operation: 'stitch', configured: true, sourceMode: 'legacy' };
    const { deps, call, rpc } = setup({ effective: space });
    const result = await claimRestitchJob(deps, ACTOR, { teamId: TEAM });
    expect(call('service_get_space_restitch_defaults')).toEqual({ p_team: TEAM });
    expect(rpc.mock.calls.map(entry => entry[0])).not.toContain(
      'service_get_effective_restitch_defaults'
    );
    expect(
      rpc.mock.calls.findIndex(entry => entry[0] === 'service_get_space_restitch_defaults')
    ).toBeLessThan(rpc.mock.calls.findIndex(entry => entry[0] === 'service_claim_restitch_job'));
    expect(result.job?.options.defaults).toEqual(space);
  });

  describe('a space that draws from Drive pools (030)', () => {
    const drive = { operation: 'restitch', configured: true, sourceMode: 'drive' };
    const picture = (materialId: string, slot = 'start') => ({
      slot,
      materialId,
      checksum: 'a'.repeat(32),
      mimeType: 'image/png',
      fileName: `${materialId}.png`,
      sizeBytes: 10,
      driveVersion: '1'
    });
    const grant = vi.fn(async (_team: string, _actor: string, materialId: string) => ({
      transferUrl: 'https://edge.test/drive-transfer/range',
      grant: { ticket: `t-${materialId}`, purpose: 'download_range' }
    }));

    it('refuses a tab that speaks no version, before any job is taken', async () => {
      const { deps, rpc } = setup({ effective: drive });
      await expect(claimRestitchJob(deps, ACTOR, { teamId: TEAM })).rejects.toThrow(
        /RESTITCH_CLIENT_OUTDATED/
      );
      await expect(
        claimRestitchJob(deps, ACTOR, { teamId: TEAM, restitchContractVersion: 1 })
      ).rejects.toThrow(/RESTITCH_CLIENT_OUTDATED/);
      expect(rpc.mock.calls.map(entry => entry[0])).not.toContain('service_claim_restitch_job');
      expect(deps.startProcess).not.toHaveBeenCalled();
    });

    it('draws the pictures, grants each to the claimer’s app and sends them with the job', async () => {
      const { deps, call } = setup({
        effective: drive,
        draws: [
          {
            sourceMode: 'drive',
            pool: { start: 'ready', end: 'ready' },
            screens: [picture('p1'), picture('p2', 'end')]
          }
        ],
        screenGrant: grant
      });
      const result = await claimRestitchJob(deps, ACTOR, {
        teamId: TEAM,
        restitchContractVersion: 2
      });
      expect(call('service_draw_restitch_screens')).toEqual({
        p_team: TEAM,
        p_actor: ACTOR,
        p_exclude: []
      });
      expect(grant).toHaveBeenCalledWith(TEAM, ACTOR, 'p1');
      expect(grant).toHaveBeenCalledWith(TEAM, ACTOR, 'p2');
      expect(result.job?.options).toEqual({
        defaults: drive,
        prepared: null,
        teamId: TEAM,
        screens: [
          {
            ...picture('p1'),
            transfer: {
              transferUrl: 'https://edge.test/drive-transfer/range',
              grant: { ticket: 't-p1', purpose: 'download_range' }
            }
          },
          {
            ...picture('p2', 'end'),
            transfer: {
              transferUrl: 'https://edge.test/drive-transfer/range',
              grant: { ticket: 't-p2', purpose: 'download_range' }
            }
          }
        ]
      });
    });

    it('matches the claimed settings scope before bounding refusal history', async () => {
      const allow = vi.fn(async () => ({ transferUrl: 'u', grant: { ticket: 'same-authority' } }));
      const { deps } = setup({
        effective: { ...drive, updatedAt: 'current' },
        draws: [
          { sourceMode: 'drive', pool: {}, screens: [picture('p1')] },
          { sourceMode: 'drive', pool: {}, screens: [picture('p3')] }
        ],
        screenGrant: allow
      });
      const history = [
        ...Array.from({ length: 512 }, (_, i) => ({
          slot: 'start',
          materialId: 'older-' + i,
          checksum: 'a'.repeat(32),
          settingsRevision: 'older'
        })),
        { slot: 'start', materialId: 'p1', checksum: 'a'.repeat(32), settingsRevision: 'current' }
      ];
      const result = await claimRestitchJob(deps, ACTOR, {
        teamId: TEAM,
        restitchContractVersion: 2,
        screenRefusals: history
      });
      expect(allow).not.toHaveBeenCalledWith(TEAM, ACTOR, 'p1');
      expect(result.job?.options.screens).toMatchObject([{ materialId: 'p3' }]);
    });

    it('defers the job for an hour when the pool is empty, without spending an attempt', async () => {
      const { deps, call, rpc } = setup({
        effective: drive,
        draws: [new TeamFunctionError('RESTITCH_POOL_EMPTY', { retryable: false })],
        screenGrant: grant
      });
      expect(
        await claimRestitchJob(deps, ACTOR, { teamId: TEAM, restitchContractVersion: 2 })
      ).toEqual({ job: null });
      expect(call('service_defer_restitch_job')).toEqual({
        p_job: JOB,
        p_lease_token_hash: `hash(${LEASE})`,
        p_code: 'RESTITCH_POOL_EMPTY',
        p_interval: '1 hour'
      });
      expect(rpc.mock.calls.map(entry => entry[0])).not.toContain('service_complete_restitch_job');
      expect(deps.startProcess).not.toHaveBeenCalled();
    });

    it('draws once more without a refused picture, then fails the job by the refusal’s name', async () => {
      const refusing = vi.fn(async (_team: string, _actor: string, materialId: string) => {
        if (materialId === 'p1') throw new TeamFunctionError('NOT_FOUND', { retryable: false });
        return { transferUrl: 'u', grant: { ticket: `t-${materialId}` } };
      });
      const { deps, rpc } = setup({
        effective: drive,
        draws: [
          { sourceMode: 'drive', pool: {}, screens: [picture('p1')] },
          { sourceMode: 'drive', pool: {}, screens: [picture('p3')] }
        ],
        screenGrant: refusing
      });
      const result = await claimRestitchJob(deps, ACTOR, {
        teamId: TEAM,
        restitchContractVersion: 2
      });
      expect(
        rpc.mock.calls
          .filter(entry => entry[0] === 'service_draw_restitch_screens')
          .map(entry => entry[1])
      ).toEqual([
        { p_team: TEAM, p_actor: ACTOR, p_exclude: [] },
        { p_team: TEAM, p_actor: ACTOR, p_exclude: ['p1'] }
      ]);
      expect(
        (result.job?.options as { screens: Array<{ materialId: string }> }).screens.map(
          screen => screen.materialId
        )
      ).toEqual(['p3']);

      const forbidden = vi.fn(async () => {
        throw new TeamFunctionError('RESTITCH_SOURCE_FORBIDDEN', { retryable: false });
      });
      const refused = setup({
        effective: drive,
        draws: [{ sourceMode: 'drive', pool: {}, screens: [picture('p1')] }],
        screenGrant: forbidden
      });
      expect(
        await claimRestitchJob(refused.deps, ACTOR, { teamId: TEAM, restitchContractVersion: 2 })
      ).toEqual({ job: null });
      expect(refused.call('service_complete_restitch_job')).toMatchObject({
        p_outcome: 'failed',
        p_error: 'RESTITCH_SOURCE_FORBIDDEN'
      });
      expect(refused.deps.startProcess).not.toHaveBeenCalled();
    });
  });

  it('puts the copy in the space’s one re-stitched folder, and beside the video without it', async () => {
    // 024 US26: machinery does not belong in the folder that holds the buyer's own work.
    const here = setup();
    here.deps.restitchedFolder = vi.fn(async () => 'restitched-folder');
    await claimRestitchJob(here.deps, ACTOR, { teamId: TEAM });
    expect(here.deps.restitchedFolder).toHaveBeenCalledWith(TEAM, ACTOR);
    expect(vi.mocked(here.deps.startProcess).mock.calls[0]![1]).toMatchObject({
      destinationFolderId: 'restitched-folder'
    });

    const broken = setup();
    broken.deps.restitchedFolder = vi.fn(async () => {
      throw new Error('drive down');
    });
    await claimRestitchJob(broken.deps, ACTOR, { teamId: TEAM });
    expect(vi.mocked(broken.deps.startProcess).mock.calls[0]![1]).toMatchObject({
      destinationFolderId: 'folder'
    });
  });

  describe('the choice the catalog was created with (20270409100000)', () => {
    const space = {
      operation: 'restitch',
      configured: true,
      sourceMode: 'drive',
      finalDurationMode: 'random-40-50',
      updatedAt: 'rev-1'
    };
    const chosen = {
      ...space,
      finalDurationMode: 'random-centered',
      finalDurationRangeSeconds: [1800, 2400]
    };
    const body = { teamId: TEAM, restitchContractVersion: 2 };
    const screenGrant = async () => ({ transferUrl: 'https://edge.test/range', grant: {} });

    it('makes the spare with it, and draws the pictures for that catalog', async () => {
      const { deps, rpc, call } = setup({
        effective: space,
        claim: { ...claimed, defaults: space, catalogSettings: chosen },
        screenGrant
      });
      const result = await claimRestitchJob(deps, ACTOR, body);
      expect(result.job?.options.defaults).toEqual(chosen);
      expect(call('service_draw_catalog_restitch_screens')).toEqual({
        p_team: TEAM,
        p_catalog: result.job?.jobId,
        p_exclude: []
      });
      expect(rpc.mock.calls.map(([name]) => name)).not.toContain('service_draw_restitch_screens');
    });

    it('a database without it leaves the space’s settings and draw', async () => {
      const { deps, rpc, call } = setup({
        effective: space,
        claim: { ...claimed, defaults: space },
        screenGrant
      });
      const result = await claimRestitchJob(deps, ACTOR, body);
      expect(result.job?.options.defaults).toEqual(space);
      expect(call('service_draw_restitch_screens')).toMatchObject({ p_actor: ACTOR });
      expect(rpc.mock.calls.map(([name]) => name)).not.toContain(
        'service_draw_catalog_restitch_screens'
      );
    });
  });

  it('answers nothing to do', async () => {
    const { deps } = setup({ claim: null });
    expect(await claimRestitchJob(deps, ACTOR, { teamId: TEAM })).toEqual({ job: null });
    expect(deps.startProcess).not.toHaveBeenCalled();
  });

  it('fails the job instead of starting a run the space is not set up for', async () => {
    const { deps, call } = setup({ claim: { ...claimed, defaults: { configured: false } } });
    expect(await claimRestitchJob(deps, ACTOR, { teamId: TEAM })).toEqual({ job: null });
    expect(deps.startProcess).not.toHaveBeenCalled();
    expect(call('service_complete_restitch_job')).toMatchObject({
      p_actor: ACTOR,
      p_outcome: 'failed',
      p_error: 'RESTITCH_INVALID'
    });
  });

  it('closes the operations lapsed leases left open before starting again', async () => {
    const { deps } = setup({ claim: { ...claimed, openOperationIds: ['op-old', 'op-older'] } });
    await claimRestitchJob(deps, ACTOR, { teamId: TEAM });
    expect(deps.abandonOperation).toHaveBeenCalledWith('op-old');
    expect(deps.abandonOperation).toHaveBeenCalledWith('op-older');
    expect(vi.mocked(deps.abandonOperation).mock.invocationCallOrder[0]).toBeLessThan(
      vi.mocked(deps.startProcess).mock.invocationCallOrder[0]!
    );
  });

  it('records why the process could not start', async () => {
    const { deps, call } = setup({
      start: async () => {
        throw new TeamFunctionError('TOO_LARGE');
      }
    });
    expect(await claimRestitchJob(deps, ACTOR, { teamId: TEAM })).toEqual({ job: null });
    expect(call('service_complete_restitch_job')).toMatchObject({ p_error: 'TOO_LARGE' });
  });

  it('gives nothing out when the lease was lost before the operation was bound', async () => {
    const { deps } = setup({ bound: false });
    expect(await claimRestitchJob(deps, ACTOR, { teamId: TEAM })).toEqual({ job: null });
    expect(deps.abandonOperation).toHaveBeenCalledOnce();
  });
});

describe('heartbeat and completion', () => {
  it('renews with the hashed lease, and refuses a malformed one', async () => {
    const { deps, call } = setup();
    expect(await heartbeatRestitchJob(deps, ACTOR, { jobId: JOB, leaseToken: LEASE })).toEqual({
      cancel: false
    });
    expect(call('service_heartbeat_restitch_job')).toMatchObject({
      p_actor: ACTOR,
      p_lease_token_hash: `hash(${LEASE})`
    });
    expect(
      await heartbeatRestitchJob(deps, ACTOR, {
        jobId: JOB,
        leaseToken: LEASE,
        progress: 47,
        stage: 'processing'
      })
    ).toEqual({ cancel: false });
    expect(call('service_report_restitch_job_progress')).toMatchObject({
      p_actor: ACTOR,
      p_progress: 47,
      p_stage: 'processing'
    });
    await expect(
      heartbeatRestitchJob(deps, ACTOR, { jobId: JOB, leaseToken: 'x' })
    ).rejects.toThrow(/INVALID_INPUT/);
  });

  it('passes the outcome with a clean error code', async () => {
    const { deps, call } = setup();
    await completeRestitchJob(deps, ACTOR, {
      jobId: JOB,
      leaseToken: LEASE,
      outcome: 'failed',
      errorCode: 'not a code'
    });
    expect(call('service_complete_restitch_job')).toMatchObject({
      p_outcome: 'failed',
      p_error: 'PROCESS_FAILED'
    });
    await expect(
      completeRestitchJob(deps, ACTOR, { jobId: JOB, leaseToken: LEASE, outcome: 'maybe' })
    ).rejects.toThrow(/INVALID_INPUT/);
  });
});

describe('the committed copy', () => {
  it('is shared by link and recorded with that link', async () => {
    const { rpc } = setup();
    const drive = {
      listAnyonePermissions: vi
        .fn()
        .mockResolvedValueOnce([])
        .mockResolvedValueOnce([{ id: 'anyone', role: 'reader' }]),
      createAnyoneReaderPermission: vi.fn(async () => undefined)
    };
    const outcome = await recordRestitchOutput(
      { rpc, drive: drive as never, log: vi.fn() },
      { operationId: 'op', materialId: 'm', driveFileId: 'file-1' }
    );
    expect(outcome).toBe('spare');
    expect(drive.listAnyonePermissions).toHaveBeenCalledTimes(2);
    expect(drive.createAnyoneReaderPermission.mock.invocationCallOrder[0]).toBeLessThan(
      drive.listAnyonePermissions.mock.invocationCallOrder[1]!
    );
    expect(drive.listAnyonePermissions.mock.invocationCallOrder[1]).toBeLessThan(
      rpc.mock.invocationCallOrder.at(-1)!
    );
    expect(rpc).toHaveBeenCalledWith('service_record_restitch_output', {
      p_operation: 'op',
      p_material: 'm',
      p_drive_file_id: 'file-1',
      p_shared_link: 'https://drive.google.com/file/d/file-1/view?usp=sharing'
    });
  });

  it('is recorded without a link when sharing fails, so it is not used', async () => {
    const { rpc } = setup();
    const drive = {
      listAnyonePermissions: vi.fn(async () => {
        throw new TeamFunctionError('PERMISSION_DENIED');
      }),
      createAnyoneReaderPermission: vi.fn()
    };
    await recordRestitchOutput(
      { rpc, drive: drive as never, log: vi.fn() },
      { operationId: 'op', materialId: 'm', driveFileId: 'file-1' }
    );
    expect(rpc).toHaveBeenCalledWith(
      'service_record_restitch_output',
      expect.objectContaining({ p_shared_link: null })
    );
  });

  it('names copies after the video and the update they are for', () => {
    expect(restitchedCopyName('clip.mp4', 0)).toBe('clip restitched 1.mp4');
  });
});

it('skips remembered broken image versions before issuing grants for a background claim', async () => {
  const picture = (id: string, checksum = 'a'.repeat(32)) => ({
    slot: 'start',
    materialId: id,
    checksum,
    mimeType: 'image/png',
    fileName: 'image.png',
    sizeBytes: 10
  });
  const screenGrant = vi.fn(async () => ({
    transferUrl: 'https://edge.test/range',
    grant: { ticket: 'opaque' }
  }));
  const { deps, rpc } = setup({
    effective: { ...claimed.defaults, sourceMode: 'drive', updatedAt: 'revision-1' },
    draws: [
      { sourceMode: 'drive', pool: {}, screens: [picture('bad')] },
      { sourceMode: 'drive', pool: {}, screens: [picture('good')] }
    ],
    screenGrant
  });
  const result = await claimRestitchJob(deps, ACTOR, {
    teamId: TEAM,
    restitchContractVersion: 2,
    screenRefusals: [
      { settingsRevision: 'revision-1', slot: 'start', materialId: 'bad', checksum: 'a'.repeat(32) }
    ]
  });
  expect(screenGrant).not.toHaveBeenCalledWith(TEAM, ACTOR, 'bad');
  expect(screenGrant).toHaveBeenCalledWith(TEAM, ACTOR, 'good');
  expect(
    rpc.mock.calls.filter(([name]) => name === 'service_draw_restitch_screens')[1][1]
  ).toMatchObject({ p_exclude: ['bad'] });
  expect(result.job).not.toBeNull();
});
