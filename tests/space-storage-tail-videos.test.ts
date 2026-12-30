import { describe, expect, it, vi } from 'vitest';
import {
  RANGE_REQUEST_MAX_BYTES,
  OPERATION_GRANT_TTL_SECONDS
} from '../packages/shared/src/team/contract';
import { RESTITCH_CONTRACT_VERSION } from '../packages/shared/src/team/restitch';
import { runCatalogVariant } from '../supabase/functions/space-storage/catalog-variants';
import {
  claimSpaceCatalogVariantJob,
  type SpaceVariantRecoveryDeps
} from '../supabase/functions/space-storage/catalog-variant-recovery';
import {
  agentTail,
  agentTailDemand,
  drawGlobalTailVideo,
  readTailRange,
  tailRangeResponse,
  TAIL_TICKET_USES
} from '../supabase/functions/space-storage/tail';
import {
  spaceStorageRoute,
  SPACE_STORAGE_TICKET_ROUTES
} from '../supabase/functions/space-storage/handler';

/**
 * 086: a variation whose settings end with a video, claimed by an agent that said it can cut one,
 * carries up to six of the space's own videos (tickets traded at `/agent/source`) and three of
 * Soty's shared pool (tickets read at `/agent/tail`). Anything that goes wrong leaves candidates
 * out; an agent that never asked, or a picture end, is handed exactly what it always was.
 */

const id = (n: number) => '08600000-0000-4000-8000-' + String(n).padStart(12, '0');
const ACTOR = id(2);
const TEAM = id(11);
const ROOT = id(101);
const FOLDER = id(102);
const SOURCE = id(0xa1);
const SET = id(0xb1);
const REQUEST = id(0xb2);
const JOB = id(0xb3);
const OPERATION = id(0xc1);
const OWN = [id(0xd1), id(0xd2)];
const SHARED = [id(0xe1)];
const DIGEST = 'd'.repeat(64);
const LEASE = 'L'.repeat(43);
const SOURCE_URL = 'https://api.test/functions/v1/space-storage/agent/source';
const TAIL_URL = 'https://api.test/functions/v1/space-storage/agent/tail';
const content = (n: number) => n.toString(16).padStart(64, '0');

const settings = (extra: Record<string, unknown> = {}) => ({
  operation: 'restitch',
  startImageIds: [],
  endImageIds: [],
  sourceMode: 'drive',
  automaticEndFrame: true,
  builtin: { version: 1, start: true, end: true },
  fitMode: 'cover',
  finalDurationMode: 'random-40-50',
  customFinalDurationSeconds: 2700,
  startEnabled: false,
  endEnabled: true,
  startDurationMode: 'one-frame',
  customStartDurationMs: 100,
  configured: true,
  updatedAt: 'rev-1',
  updatedBy: null,
  ...extra
});
const lease = (extra: Record<string, unknown> = {}) => ({
  jobId: JOB,
  setId: SET,
  index: 2,
  requestId: REQUEST,
  attempt: 1,
  sourceMaterialId: SOURCE,
  sourceName: 'Clip.mp4',
  variantCount: 3,
  settings: settings(extra),
  settingsDigest: DIGEST
});

function world(
  options: {
    draw?: unknown;
    drawFails?: boolean;
    ticketFails?: boolean;
    withTailUrl?: boolean;
  } = {}
) {
  const calls: Array<[string, Record<string, unknown>]> = [];
  const draw = options.draw ?? {
    own: OWN.map((materialId, index) => ({
      materialId,
      contentId: content(index + 1),
      sizeBytes: 5_000_000,
      name: `own-${index}.mp4`
    })),
    global: SHARED.map(videoId => ({
      videoId,
      contentId: content(99),
      sizeBytes: 12_000_000,
      durationSeconds: 600
    }))
  };
  const rpc = vi.fn(async (name: string, args: Record<string, unknown>): Promise<unknown> => {
    calls.push([name, args]);
    switch (name) {
      case 'service_claim_space_catalog_variant':
        return world.claimed;
      case 'service_draw_space_variant_tails':
        if (options.drawFails) throw new Error('database unavailable');
        return draw;
      case 'service_issue_restitch_tail_ticket':
        if (options.ticketFails) throw new Error('ticket refused');
        return { videoId: args.p_video };
      case 'service_space_storage_context':
        return {
          member: true,
          storageBackend: 'r2',
          storagePilot: true,
          actorPilot: true,
          workspaceAllowed: true,
          archived: false,
          allowed: true,
          accessEpoch: '7',
          contentRevision: '0',
          rootMaterialId: ROOT
        };
      case 'service_read_space_materials':
        return OWN.map((materialId, index) => ({
          id: materialId,
          teamId: TEAM,
          parentMaterialId: ROOT,
          name: `own-${index}.mp4`,
          kind: 'file',
          lifecycle: 'active',
          materialRevision: '0',
          contentId: content(index + 1),
          sizeBytes: '5000000',
          mimeType: 'video/mp4'
        }));
      case 'service_mutate_space_materials':
        return {
          kind: 'ok',
          materials: [{ id: FOLDER, name: 'Restitched', kind: 'folder' }],
          created: false
        };
      case 'service_space_process_source':
        return {
          materialId: SOURCE,
          name: 'Clip.mp4',
          category: 'video',
          mimeType: 'video/mp4',
          sizeBytes: '400',
          contentId: 'a'.repeat(64),
          destinationFolderId: FOLDER,
          childNames: []
        };
      case 'service_start_team_operation':
        return [{ operation_id: OPERATION, state: 'pending', reused: false }];
      case 'service_space_catalog_variant_run':
        return {
          state: 'open',
          index: 2,
          requestId: REQUEST,
          attempt: 1,
          sourceMaterialId: SOURCE,
          sourceName: 'Clip.mp4',
          settings: world.claimed && (world.claimed as { settings: unknown }).settings,
          settingsDigest: DIGEST
        };
      case 'service_bind_space_catalog_variant_run':
      case 'service_bind_space_catalog_variant_job':
        return { bound: true, operationId: OPERATION };
      case 'service_space_restitch_prep':
        return { contentId: 'a'.repeat(64), prepared: null };
      case 'service_set_team_operation_intent':
      case 'service_transition_team_operation':
      case 'issue_team_transfer_grant':
        return null;
      default:
        throw new Error(`unexpected rpc ${name}`);
    }
  });
  let ticket = 0;
  const deps: SpaceVariantRecoveryDeps = {
    actorId: ACTOR,
    rpc,
    bucket: null,
    readGrant: null,
    journal: vi.fn(async () => true),
    operationId: 'journal',
    client: { kind: 'server', version: 'test' },
    ticket: () => `ticket-${++ticket}-${'x'.repeat(40)}`,
    sourceUrl: SOURCE_URL,
    ...(options.withTailUrl === false ? {} : { tailUrl: TAIL_URL }),
    randomToken: () => LEASE
  };
  return { deps, calls, names: () => calls.map(([name]) => name) };
}
world.claimed = undefined as unknown;

const body = (extra: Record<string, unknown> = {}) => ({
  teamId: TEAM,
  restitchContractVersion: RESTITCH_CONTRACT_VERSION,
  ...extra
});

async function claim(
  f: ReturnType<typeof world>,
  leased: unknown,
  extra: Record<string, unknown> = {}
) {
  world.claimed = leased;
  const answer = (await claimSpaceCatalogVariantJob(f.deps, body(extra))) as {
    job: { options: Record<string, unknown> };
  };
  return answer.job.options;
}

describe('the candidates of a video end', () => {
  it('hands an agent that said tailVideo the space’s own videos, then the shared ones', async () => {
    const f = world();
    const options = await claim(f, lease({ endKind: 'video' }), { tailVideo: 1 });
    const videos = options.tailVideos as Array<Record<string, any>>;
    expect(videos.map(video => [video.source, video.id])).toEqual([
      ['space', OWN[0]],
      ['space', OWN[1]],
      ['global', SHARED[0]]
    ]);
    expect(videos[0]).toMatchObject({
      contentId: content(1),
      sizeBytes: 5_000_000,
      durationSeconds: null,
      transfer: { transferUrl: SOURCE_URL, grant: { purpose: 'download_range' } }
    });
    expect(videos[2]).toMatchObject({
      contentId: content(99),
      sizeBytes: 12_000_000,
      durationSeconds: 600,
      transfer: {
        transferUrl: TAIL_URL,
        grant: {
          purpose: 'tail_range',
          maxUses: TAIL_TICKET_USES,
          maxRangeBytes: RANGE_REQUEST_MAX_BYTES
        }
      }
    });
    expect(options.tailDraw).toEqual({ candidates: 3, failures: 0 });
    // The draw is after the pictures and for the person the set is made for.
    const drew = f.calls.find(([name]) => name === 'service_draw_space_variant_tails')![1];
    expect(drew).toEqual({ p_team: TEAM, p_set: lease().setId, p_exclude: [] });
    const issued = f.calls.find(([name]) => name === 'service_issue_restitch_tail_ticket')![1];
    expect(issued).toMatchObject({
      p_actor: ACTOR,
      p_team: TEAM,
      p_video: SHARED[0],
      p_max_uses: TAIL_TICKET_USES,
      p_max_range_bytes: RANGE_REQUEST_MAX_BYTES
    });
    expect(issued.p_token_hash).toMatch(/^\\x[0-9a-f]{64}$/u);
    const lives = Date.parse(issued.p_expires_at as string) - Date.now();
    expect(lives).toBeGreaterThan((OPERATION_GRANT_TTL_SECONDS - 60) * 1000);
    expect(lives).toBeLessThanOrEqual(OPERATION_GRANT_TTL_SECONDS * 1000);
    // The ticket is a hash in the database and the plain value only in the answer.
    expect(JSON.stringify(f.calls)).not.toContain(videos[2]!.transfer.grant.ticket);
  });

  it('hands an agent that never said tailVideo exactly what it was handed before', async () => {
    const f = world();
    const options = await claim(f, lease({ endKind: 'video' }));
    expect(f.names()).not.toContain('service_draw_space_variant_tails');
    expect(options).not.toHaveProperty('tailVideos');
    expect(options).not.toHaveProperty('tailDraw');
  });

  it('a picture end is never drawn videos, whatever the agent says', async () => {
    const f = world();
    const options = await claim(f, lease(), { tailVideo: 1 });
    expect(f.names()).not.toContain('service_draw_space_variant_tails');
    expect(options).not.toHaveProperty('tailVideos');
  });

  it('a draw that fails leaves no candidates and still hands the job over', async () => {
    const f = world({ drawFails: true });
    const options = await claim(f, lease({ endKind: 'video' }), { tailVideo: 1 });
    expect(options.tailVideos).toEqual([]);
    expect(options.tailDraw).toEqual({ candidates: 0, failures: 1 });
  });

  it('a ticket that cannot be issued leaves that video out and counts it', async () => {
    const f = world({ ticketFails: true });
    const options = await claim(f, lease({ endKind: 'video' }), { tailVideo: 1 });
    expect((options.tailVideos as unknown[]).length).toBe(2);
    expect(options.tailDraw).toEqual({ candidates: 2, failures: 1 });
  });

  it('with no tail address the shared pool is left out', async () => {
    const f = world({ withTailUrl: false });
    const options = await claim(f, lease({ endKind: 'video' }), { tailVideo: 1 });
    expect((options.tailVideos as Array<{ source: string }>).map(video => video.source)).toEqual([
      'space',
      'space'
    ]);
    expect(f.names()).not.toContain('service_issue_restitch_tail_ticket');
  });

  it('leaves out an entry the database answered badly', async () => {
    const f = world({
      draw: {
        own: [{ materialId: 'nope', contentId: content(1), sizeBytes: 1 }, null, 5],
        global: [{ videoId: SHARED[0], contentId: 'short', sizeBytes: 1 }]
      }
    });
    const options = await claim(f, lease({ endKind: 'video' }), { tailVideo: 1 });
    expect(options.tailVideos).toEqual([]);
    expect(options.tailDraw).toEqual({ candidates: 0, failures: 4 });
  });
});

describe('/agent/tail', () => {
  const TICKET = 'T'.repeat(43);
  const taken = {
    objectKey: `tail/v1/${SHARED[0]}`,
    sizeBytes: 100,
    maxRangeBytes: 40,
    videoId: SHARED[0],
    contentId: content(99),
    expiresAt: '2026-12-20T12:00:00.000Z'
  };
  const rpcOf = (answer: unknown) =>
    vi.fn(async (name: string, _args: Record<string, unknown>) => {
      if (name !== 'service_take_restitch_tail_ticket') throw new Error(`unexpected ${name}`);
      if (answer instanceof Error) throw answer;
      return answer;
    });

  it('is a route that no member session opens and the agent’s ticket route list leaves alone', () => {
    expect(spaceStorageRoute('/agent/tail')).toBe('/agent/tail');
    expect(spaceStorageRoute('/agent/tail-global')).toBe('/agent/tail-global');
    expect(SPACE_STORAGE_TICKET_ROUTES.has('/agent/tail' as never)).toBe(false);
  });

  it('trades a ticket for the address it is read at, as /agent/source does', async () => {
    const rpc = rpcOf(taken);
    const traded = await agentTail({ ticket: TICKET, purpose: 'tail_range' }, { rpc }, TAIL_URL);
    expect(traded).toEqual({
      url: `${TAIL_URL}?ticket=${TICKET}`,
      bytes: 100,
      contentId: content(99),
      expiresAt: taken.expiresAt
    });
    // Only the ticket's hash goes to the database.
    expect(JSON.stringify(rpc.mock.calls)).not.toContain(TICKET);
    await expect(
      agentTail({ ticket: TICKET, purpose: 'download_range' }, { rpc }, TAIL_URL)
    ).rejects.toMatchObject({
      code: 'INVALID_INPUT'
    });
    await expect(agentTail({ ticket: 'short' }, { rpc }, TAIL_URL)).rejects.toMatchObject({
      code: 'INVALID_INPUT'
    });
  });

  it('trades and reads a ready copy with the same ticket, counting the take once (19.12)', async () => {
    const COPY = '0c000000-0000-4000-8000-000000000001';
    const copyTaken = { ...taken, objectKey: `tail/c1/${SHARED[0]}/${COPY}`, copyId: COPY };
    const rpc = vi.fn(async (name: string, _args: Record<string, unknown>) => {
      if (name !== 'service_take_restitch_tail_copy_ticket') throw new Error(`unexpected ${name}`);
      return copyTaken;
    });
    const traded = await agentTail(
      { ticket: TICKET, purpose: 'tail_range', copy: COPY },
      { rpc },
      TAIL_URL
    );
    expect(traded.url).toBe(`${TAIL_URL}?ticket=${TICKET}&copy=${COPY}`);
    expect(rpc.mock.calls[0]![1]).toMatchObject({ p_copy: COPY, p_count: true });
    const rangeGetTail = vi.fn(
      async (_key: string, start: number, end: number) => new Uint8Array(end - start + 1)
    );
    await readTailRange(
      { ticket: TICKET, range: 'bytes=0-9', copy: COPY },
      { rpc, bucket: { rangeGetTail }, signal: new AbortController().signal }
    );
    expect(rangeGetTail).toHaveBeenCalledWith(copyTaken.objectKey, 0, 9, expect.anything());
    expect(rpc.mock.calls[1]![1]).toMatchObject({ p_copy: COPY, p_count: false });
    await expect(
      agentTail({ ticket: TICKET, copy: 'not-a-copy' }, { rpc }, TAIL_URL)
    ).rejects.toMatchObject({ code: 'INVALID_INPUT' });
  });

  it('records demand for a shape with the ticket, and refuses a malformed shape', async () => {
    const rpc = vi.fn(async () => ({ recorded: true }));
    expect(
      await agentTailDemand({ ticket: TICKET, shapeKey: '1080x1920@30/1:8:cover:r4' }, { rpc })
    ).toEqual({ recorded: true });
    expect(rpc).toHaveBeenCalledWith(
      'service_report_tail_copy_demand',
      expect.objectContaining({ p_shape: '1080x1920@30/1:8:cover:r4' })
    );
    expect(JSON.stringify(rpc.mock.calls)).not.toContain(TICKET);
    await expect(
      agentTailDemand({ ticket: TICKET, shapeKey: '1080x1920' }, { rpc })
    ).rejects.toMatchObject({ code: 'INVALID_INPUT' });
  });

  it('reads one range of the video for the ticket', async () => {
    const rangeGetTail = vi.fn(async (_key: string, start: number, end: number) =>
      new Uint8Array(end - start + 1).fill(7)
    );
    const read = await readTailRange(
      { ticket: TICKET, range: 'bytes=10-39' },
      { rpc: rpcOf(taken), bucket: { rangeGetTail }, signal: new AbortController().signal }
    );
    expect(rangeGetTail).toHaveBeenCalledWith(taken.objectKey, 10, 39, expect.anything());
    expect(read).toMatchObject({ start: 10, end: 39, total: 100 });
    const response = tailRangeResponse(read);
    expect(response.status).toBe(206);
    expect(response.headers.get('content-range')).toBe('bytes 10-39/100');
    expect(response.headers.get('content-length')).toBe('30');
    expect(response.headers.get('cache-control')).toBe('no-store');
  });

  it('cuts an open range at the ticket’s limit and at the end of the file', async () => {
    const rangeGetTail = vi.fn(
      async (_key: string, start: number, end: number) => new Uint8Array(end - start + 1)
    );
    const bucket = { rangeGetTail };
    const signal = new AbortController().signal;
    expect(
      (
        await readTailRange(
          { ticket: TICKET, range: 'bytes=0-' },
          { rpc: rpcOf(taken), bucket, signal }
        )
      ).end
    ).toBe(39);
    expect(
      (
        await readTailRange(
          { ticket: TICKET, range: 'bytes=90-' },
          { rpc: rpcOf(taken), bucket, signal }
        )
      ).end
    ).toBe(99);
    expect(
      (
        await readTailRange(
          { ticket: TICKET, range: 'bytes=90-500' },
          { rpc: rpcOf(taken), bucket, signal }
        )
      ).end
    ).toBe(99);
  });

  it('refuses what cannot be answered without spending the ticket', async () => {
    const rangeGetTail = vi.fn();
    const signal = new AbortController().signal;
    for (const range of [null, 'bytes=-5', 'bytes=9-3', 'items=0-1', 'bytes=0-1,5-6']) {
      const rpc = rpcOf(taken);
      await expect(
        readTailRange({ ticket: TICKET, range }, { rpc, bucket: { rangeGetTail }, signal })
      ).rejects.toMatchObject({ code: 'INVALID_INPUT' });
      expect(rpc).not.toHaveBeenCalled();
    }
    // Past the ticket's limit, or past the end of the file.
    for (const range of ['bytes=0-40', 'bytes=100-120'])
      await expect(
        readTailRange(
          { ticket: TICKET, range },
          { rpc: rpcOf(taken), bucket: { rangeGetTail }, signal }
        )
      ).rejects.toMatchObject({ code: 'INVALID_INPUT' });
    expect(rangeGetTail).not.toHaveBeenCalled();
  });

  it('passes on what the database says of a ticket that ran out or never was', async () => {
    const signal = new AbortController().signal;
    const bucket = { rangeGetTail: vi.fn() };
    for (const code of ['EXPIRED', 'NOT_FOUND']) {
      const { TeamFunctionError } = await import('../supabase/functions/_shared/errors');
      await expect(
        readTailRange(
          { ticket: TICKET, range: 'bytes=0-9' },
          {
            rpc: rpcOf(new TeamFunctionError(code as never, { retryable: false })),
            bucket,
            signal
          }
        )
      ).rejects.toMatchObject({ code });
    }
    expect(bucket.rangeGetTail).not.toHaveBeenCalled();
  });
});

describe('/agent/tail-global', () => {
  it('draws one shared video with a ticket that names no team', async () => {
    const rpc = vi.fn(async (name: string, args: Record<string, unknown>) => {
      if (name === 'service_draw_global_restitch_tail_video')
        return { videoId: SHARED[0], contentId: content(99), sizeBytes: 9, durationSeconds: 30 };
      if (name === 'service_issue_restitch_tail_ticket') return { videoId: args.p_video };
      throw new Error(`unexpected ${name}`);
    });
    const answer = await drawGlobalTailVideo({ rpc, actorId: ACTOR, tailUrl: TAIL_URL });
    expect(answer.video).toMatchObject({
      source: 'global',
      id: SHARED[0],
      durationSeconds: 30,
      transfer: { transferUrl: TAIL_URL, grant: { purpose: 'tail_range' } }
    });
    expect(
      rpc.mock.calls.find(([name]) => name === 'service_issue_restitch_tail_ticket')![1]
    ).toMatchObject({
      p_team: null,
      p_actor: ACTOR,
      p_video: SHARED[0]
    });
  });

  it('answers null for an empty pool or a failure', async () => {
    for (const answer of [null, 'x', { videoId: 'bad' }, new Error('down')]) {
      const rpc = vi.fn(async () => {
        if (answer instanceof Error) throw answer;
        return answer;
      });
      await expect(
        drawGlobalTailVideo({ rpc, actorId: ACTOR, tailUrl: TAIL_URL })
      ).resolves.toEqual({
        video: null
      });
    }
  });
});

describe('the candidates of a video end on the page own run', () => {
  const run = async (
    f: ReturnType<typeof world>,
    leased: unknown,
    extra: Record<string, unknown> = {}
  ) => {
    world.claimed = leased;
    return (await runCatalogVariant(
      {
        teamId: TEAM,
        setId: SET,
        index: 2,
        toolContractVersion: RESTITCH_CONTRACT_VERSION,
        ...extra
      },
      { ...f.deps, sourceUrl: SOURCE_URL, tailUrl: TAIL_URL }
    )) as Record<string, any>;
  };

  it('carries candidates for a page whose agent said tailVideo and a video end', async () => {
    const f = world();
    const answer = await run(f, lease({ endKind: 'video' }), { tailVideo: 1 });
    expect(answer.state).toBe('run');
    expect(answer.tailVideos.map((video: any) => [video.source, video.id])).toEqual([
      ['space', OWN[0]],
      ['space', OWN[1]],
      ['global', SHARED[0]]
    ]);
    expect(answer.tailDraw).toEqual({ candidates: 3, failures: 0 });
  });

  it('carries none without the word, for a picture end, or when the draw fails', async () => {
    const without = await run(world(), lease({ endKind: 'video' }));
    expect(without.tailVideos).toBeUndefined();
    const f = world();
    const picture = await run(f, lease({ endKind: 'image' }), { tailVideo: 1 });
    expect(picture.tailVideos).toBeUndefined();
    expect(f.names()).not.toContain('service_draw_space_variant_tails');
    const failing = await run(world({ drawFails: true }), lease({ endKind: 'video' }), {
      tailVideo: 1
    });
    expect(failing.state).toBe('run');
    expect(failing.tailVideos).toEqual([]);
  });

  // Beta, 2026-12-16: four sets of one settings digest came back as the same file. That was
  // the space folding identical bytes into one object, not a cache: a variation that fell back
  // to the picture leaves nothing behind that a later run of the same digest would reuse.
  it('draws afresh for a run of the same digest after one that fell back to the picture', async () => {
    const fellBack = await run(world({ drawFails: true }), lease({ endKind: 'video' }), {
      tailVideo: 1
    });
    expect(fellBack.tailVideos).toEqual([]);
    const f = world();
    const again = await run(f, lease({ endKind: 'video' }), { tailVideo: 1 });
    expect(f.names()).toContain('service_draw_space_variant_tails');
    expect(again.tailVideos.map((video: any) => video.source)).toEqual([
      'space',
      'space',
      'global'
    ]);
    expect(again.outputMaterialId).toBeUndefined();
  });
});
