// @vitest-environment jsdom
import { afterEach, expect, it, vi } from 'vitest';

/*
 * Owner, 2026-12-05: an R2 catalog's next video was never made, because the background agent is
 * handed no spare until it keeps a held job outside its Keychain line. The open page makes it on
 * the member's Soty meanwhile: claimed through space-storage, run as an R2 run.
 */

const state = vi.hoisted(() => ({
  capability: 'yes' as 'yes' | 'too-old' | 'unreachable',
  version: 2,
  tailVideo: false,
  invoke: vi.fn(),
  start: vi.fn()
}));
vi.mock('../apps/web/src/api/client', async original => ({
  ...(await original<typeof import('../apps/web/src/api/client')>()),
  spaceVariantAgent: async () => ({
    restitch: state.capability,
    together: true,
    tailVideo: state.tailVideo
  }),
  agentRestitchContractVersion: async () => state.version,
  getRestitchScreenRefusals: async () => [],
  startTeamAgentProcess: state.start
}));
vi.mock('../apps/web/src/api/team', async original => {
  const real = await original<typeof import('../apps/web/src/api/team')>();
  return {
    ...real,
    teamApi: {
      ...real.teamApi,
      claimSpaceRestitchJob: state.invoke,
      claimRestitchJob: vi.fn(async () => {
        throw new Error('the Drive claim is not asked');
      })
    }
  };
});

const { runRestitchClaim, spaceRestitchPreparerClient } =
  await import('../apps/web/src/team/catalog-updater/useRestitchPreparer');
const { isSpaceRun } = await import('../apps/web/src/api/space-operations');

afterEach(() => {
  state.capability = 'yes';
  state.version = 2;
  state.tailVideo = false;
  state.invoke.mockReset();
  state.start.mockReset();
});

it('claims through space-storage with the installed contract', async () => {
  state.invoke.mockResolvedValue(null);
  await expect(spaceRestitchPreparerClient.claimRestitchJob('team')).resolves.toBeNull();
  expect(state.invoke).toHaveBeenCalledWith('team', [], 2, undefined);
});

it('says that Soty can cut a video end, and hands it the clips (20270409100000)', async () => {
  state.tailVideo = true;
  const tailVideos = [{ source: 'space', id: 'clip' }];
  state.invoke.mockResolvedValue({
    jobId: 'job',
    leaseToken: 'lease',
    operationId: 'op-r2-tail',
    toolId: 'restitch',
    videoMaterialId: 'video',
    videoDriveVersion: null,
    options: { defaults: { endKind: 'video' }, prepared: null, screens: [], tailVideos },
    sourceGrant: {},
    finalizeGrant: {}
  });
  const claim = await spaceRestitchPreparerClient.claimRestitchJob('team');
  expect(state.invoke).toHaveBeenCalledWith('team', [], 2, 1);
  state.start.mockResolvedValue({ state: 'succeeded' });
  await runRestitchClaim(
    claim!,
    { ...spaceRestitchPreparerClient, completeRestitchJob: async () => true },
    () => false
  );
  expect(state.start.mock.calls[0]![0].options).toMatchObject({ tailVideos, screens: [] });
});

it('takes nothing while Soty is not reachable, and says when it is too old', async () => {
  state.capability = 'unreachable';
  await expect(spaceRestitchPreparerClient.claimRestitchJob('team')).resolves.toBeNull();
  state.capability = 'too-old';
  await expect(spaceRestitchPreparerClient.claimRestitchJob('team')).rejects.toThrow(
    'AGENT_UPDATE_REQUIRED'
  );
  expect(state.invoke).not.toHaveBeenCalled();
});

it('hands the run to Soty as an R2 run, so it reads and writes through space-storage', async () => {
  state.start.mockResolvedValue({ state: 'succeeded' });
  const operationId = 'op-r2-spare';
  expect(isSpaceRun(operationId)).toBe(false);
  await spaceRestitchPreparerClient.startProcess({
    operationId,
    toolId: 'restitch',
    options: {},
    sourceGrant: {} as never,
    finalizeGrant: {} as never
  });
  expect(isSpaceRun(operationId)).toBe(true);
  expect(state.start).toHaveBeenCalledOnce();
});
