// @vitest-environment jsdom
import { beforeEach, describe, expect, it, vi } from 'vitest';

/**
 * A stitch of the Studio from its first question to the end of the run, with the real client of
 * the space: only the network, the agent and the draw of the pictures are not real.
 *
 * The parts were tested against a client that was made up, and it answered for a folder no R2
 * space could give: every stitch in such a space was refused, and no test saw it.
 */

const net = vi.hoisted(() => ({
  calls: [] as { name: string; body: Record<string, unknown> }[],
  refuse: null as { step: string; code: string } | null,
  agent: vi.fn()
}));

vi.mock('../apps/web/src/lib/config', async importOriginal => ({
  ...(await importOriginal<typeof import('../apps/web/src/lib/config')>()),
  publicConfig: {
    ok: true,
    value: {
      supabaseUrl: 'https://project.supabase.co',
      supabasePublishableKey: 'publishable',
      environment: 'beta'
    }
  }
}));
vi.mock('../apps/web/src/lib/supabase', async importOriginal => {
  const client = {
    functions: {
      invoke: async (name: string, options: { body?: Record<string, unknown> }) => {
        const body = options.body ?? {};
        net.calls.push({ name, body });
        if (net.refuse && name.endsWith(net.refuse.step))
          return {
            data: { ok: false, error: { code: net.refuse.code, retryable: false } },
            error: null
          };
        return { data: { ok: true, value: answer(name, body) }, error: null };
      }
    },
    rpc: async (name: string) => {
      if (name === 'list_my_teams_v2') return { data: spaces, error: null };
      if (name === 'get_effective_restitch_defaults') return { data: settings, error: null };
      net.calls.push({ name, body: {} });
      return { data: [], error: null };
    },
    auth: { getSession: async () => ({ data: { session: { access_token: 'token' } } }) }
  };
  return {
    ...(await importOriginal<typeof import('../apps/web/src/lib/supabase')>()),
    withFreshSession: <T>(run: () => PromiseLike<T>) => run(),
    requireSupabaseClient: () => client,
    getSupabaseClient: () => client
  };
});
vi.mock('../apps/web/src/api/client', async importOriginal => ({
  ...(await importOriginal<typeof import('../apps/web/src/api/client')>()),
  agentCanRestitch: async () => 'yes',
  startTeamAgentProcess: net.agent
}));
vi.mock('../apps/web/src/team/restitch/screens', () => ({
  prepareRestitchScreens: vi.fn(async (_team: string, _known: unknown, deps: { draw: never }) => {
    const { screens } = await (deps.draw as (team: string) => Promise<{ screens: object[] }>)('');
    return { kind: 'ready', screens };
  }),
  restitchScreensDeps: {
    draw: async (_team: string, options?: { exclude?: string[] }) => ({
      screens: [
        { slot: 'end', materialId: ends.find(one => !options?.exclude?.includes(one)) ?? ends[0] }
      ]
    })
  },
  restitchScreensFor: vi.fn()
}));

import { isSpaceRun } from '../apps/web/src/api/space-operations';
import { teamApi } from '../apps/web/src/api/team';
import { stitchVideo } from '../apps/web/src/studio/stitch/stitch';
import { noPictures } from '../apps/web/src/studio/stitch/terms';

const id = (n: number) => `05728000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const DRIVE = id(1);
const R2 = id(2);
const ROOT = id(3);
const FOLDER = id(4);
const ends = [id(11), id(12), id(13)];
const permissions = Object.fromEntries(
  [
    'view',
    'download',
    'upload',
    'edit',
    'delete',
    'process',
    'manage_members',
    'manage_metadata'
  ].map(name => [name, true])
);
const spaces = [
  { id: DRIVE, name: 'Drive', storage_backend: 'drive', connection_state: 'connected' },
  { id: R2, name: 'Soty', storage_backend: 'r2', connection_state: 'none', root_material_id: ROOT }
].map(space => ({ ...space, role: 'owner', permissions }));
const settings = {
  operation: 'restitch',
  configured: true,
  startImageIds: [],
  endImageIds: [],
  fitMode: 'cover',
  finalDurationMode: 'random-40-50',
  customFinalDurationSeconds: 2700,
  startEnabled: true,
  endEnabled: true,
  startDurationMode: 'one-frame',
  customStartDurationMs: 100,
  sourceMode: 'drive'
};
const grant = (purpose: string) => ({
  ticket: `ticket-${purpose}`.padEnd(40, 'x'),
  purpose,
  expiresAt: '2099-01-01T00:00:00.000Z',
  maxRangeBytes: 32 * 1024 * 1024,
  maxUses: 64
});

function answer(name: string, body: Record<string, unknown>): unknown {
  if (name === 'space-storage/materials/mutate')
    return {
      materials: [
        {
          id: FOLDER,
          teamId: R2,
          kind: 'folder',
          name: body.name,
          parentMaterialId: body.parentMaterialId ?? ROOT,
          lifecycle: 'active',
          materialRevision: '2',
          contentId: null,
          sizeBytes: null,
          mimeType: null
        }
      ],
      contentRevision: '9',
      created: false
    };
  if (name === 'drive-ops/ensure-restitched-folder')
    return { folderId: 'drive-folder', materialId: FOLDER };
  if (name.endsWith('process/start'))
    return {
      operationId: `op-${String(body.idempotencyKey)}`,
      state: 'running',
      sourceGrant: grant('process_input'),
      finalizeGrant: grant('finalize'),
      agentContractVersion: 1
    };
  throw new Error(`unexpected function ${name}`);
}

const stitch = async (teamId: string, key: string, had = noPictures()) => {
  const failed = vi.fn();
  const started = vi.fn();
  await stitchVideo(
    {
      teamId,
      source: { id: id(20), name: 'City — variation 1.mp4' },
      ask: { duration: null },
      key,
      had,
      started,
      signal: new AbortController().signal
    },
    failed
  );
  return { failed, started };
};
const starts = () => net.calls.filter(call => call.name.endsWith('process/start'));

beforeEach(async () => {
  net.calls.length = 0;
  net.refuse = null;
  net.agent.mockReset();
  net.agent.mockImplementation(async (input: { operationId: string }) => ({
    operationId: input.operationId,
    state: 'succeeded',
    materialId: id(30),
    reused: false
  }));
  await teamApi.listTeams();
  net.calls.length = 0;
});

describe('a stitch in a space on the storage of Soty', () => {
  it('goes into «Restitched» of that space, and never asks Google Drive', async () => {
    const { failed, started } = await stitch(R2, 'one');
    expect(failed).not.toHaveBeenCalled();
    expect(started).toHaveBeenCalledWith('op-one', FOLDER);
    expect(net.calls.map(call => call.name)).toEqual([
      'space-storage/materials/mutate',
      'space-storage/process/start'
    ]);
    expect(net.calls[0]!.body).toMatchObject({
      action: 'create_folder',
      name: 'Restitched',
      ensure: true
    });
    expect(starts()[0]!.body).toMatchObject({
      toolId: 'restitch',
      materialId: id(20),
      destinationFolderId: FOLDER,
      outputName: 'City — variation 1 restitched.mp4',
      conflictMode: 'keep_both',
      idempotencyKey: 'one'
    });
    // The agent reads and writes through the storage of the space.
    expect(isSpaceRun('op-one')).toBe(true);
    expect(net.agent).toHaveBeenCalledTimes(1);
  });

  it('gives every variation a run and a picture of its own', async () => {
    const had = noPictures();
    for (const key of ['v1', 'v2', 'v3']) await stitch(R2, key, had);
    expect(starts().map(call => call.body.idempotencyKey)).toEqual(['v1', 'v2', 'v3']);
    expect(
      net.agent.mock.calls.map(([input]) => input.options.screens[0].materialId as string)
    ).toEqual(ends);
  });

  it('says there is no room, and gives the video to nobody', async () => {
    net.refuse = { step: 'process/start', code: 'STORAGE_QUOTA_EXCEEDED' };
    const { failed, started } = await stitch(R2, 'full');
    expect(failed).toHaveBeenCalledTimes(1);
    expect(failed.mock.calls[0]![0]).toMatchObject({ code: 'STORAGE_QUOTA_EXCEEDED' });
    expect(started).not.toHaveBeenCalled();
    expect(net.agent).not.toHaveBeenCalled();
  });
});

it('a stitch in a Google Drive space goes the way it went', async () => {
  const { failed } = await stitch(DRIVE, 'drive');
  expect(failed).not.toHaveBeenCalled();
  expect(net.calls.map(call => call.name)).toEqual([
    'drive-ops/ensure-restitched-folder',
    'drive-ops/process/start'
  ]);
  expect(isSpaceRun('op-drive')).toBe(false);
});
