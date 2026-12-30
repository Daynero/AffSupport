import { describe, expect, it, vi } from 'vitest';
import { RESTITCH_CONTRACT_VERSION } from '../packages/shared/src/team/restitch';
import { TEAM_RECOVERY_CLAIM_STORE_VERSION } from '../packages/shared/src/team/recovery';
import {
  SPACE_VARIANT_LEASE_SECONDS,
  type SpaceVariantRecoveryDeps
} from '../supabase/functions/space-storage/catalog-variant-recovery';
import { SPACE_RESTITCHED_FOLDER_NAME } from '../supabase/functions/space-storage/catalog-variants';
import {
  claimSpaceRecoveryJob,
  claimSpaceUpdaterSpareJob,
  completeSpaceRecoveryJob,
  heartbeatSpaceRecoveryJob
} from '../supabase/functions/space-storage/updater-spare-recovery';
import {
  claimPageUpdaterSpare,
  completePageUpdaterSpare,
  heartbeatPageUpdaterSpare
} from '../supabase/functions/space-storage/updater-spare-page';

/**
 * 20261227200000: the catalog updater's spare video in an R2 space. Owner's report 2026-12-05 —
 * auto-update and «Перезашити» on, Soty connected, the button says «Відео ще не підготовлене» for
 * ever: team-recovery sent an R2 space's claim to space-storage, which leased only the variations
 * of a catalog being created, so nobody ever took the updater's job. The claim now falls through
 * to that job: leased by the database rule Drive uses, run as a tool run of the space, handed to
 * the agent as an R2 job. Heartbeat and complete go to whichever of the two the job is.
 */

const ACTOR = '05272070-0000-4000-8000-000000000002';
const TEAM = '05272070-0000-4000-8000-000000000011';
/** The space of the team's head, where its files lie. */
const HOME = '05272070-0000-4000-8000-0000000000aa';
const ROOT = '05272070-0000-4000-8000-000000000101';
const FOLDER = '05272070-0000-4000-8000-000000000102';
const SOURCE = '05272070-0000-4000-8000-0000000000a1';
const PICTURE = '05272070-0000-4000-8000-0000000000a2';
const CATALOG = '05272070-0000-4000-8000-0000000000b1';
const VARIANT_JOB = '05272070-0000-4000-8000-0000000000b3';
const OPERATION = '05272070-0000-4000-8000-0000000000c1';
const LEASE = 'L'.repeat(43);
const SOURCE_URL = 'https://api.test/functions/v1/space-storage/agent/source';

const defaults = (extra: Record<string, unknown> = {}) => ({
  operation: 'restitch',
  startImageIds: [],
  endImageIds: [],
  sourceMode: 'drive',
  builtin: { version: 1, start: true, end: true },
  fitMode: 'cover',
  finalDurationMode: 'random-40-50',
  customFinalDurationSeconds: 2700,
  startEnabled: false,
  endEnabled: true,
  startDurationMode: 'one-frame',
  customStartDurationMs: 100,
  configured: true,
  automaticEndFrame: true,
  updatedAt: 'rev-1',
  updatedBy: null,
  ...extra
});
const claimed = () => ({
  jobId: CATALOG,
  teamId: TEAM,
  actorId: ACTOR,
  attempt: 1,
  openOperationIds: [],
  videoMaterialId: SOURCE,
  videoName: 'Clip.final.mp4',
  videoDriveVersion: null,
  destinationFolderId: null,
  updateCount: 3,
  defaults: null,
  prepared: null
});

function world(
  options: {
    job?: unknown;
    variant?: unknown;
    defaults?: unknown;
    bind?: unknown;
    start?: Error;
    draw?: Error;
    /** One answer per draw, in order (an Error is thrown); past the last, the default. */
    draws?: Array<Error | unknown[]>;
    /** The settings a draw of pictures answers with. */
    settled?: unknown;
    prep?: unknown;
    updaterJob?: boolean;
    heartbeat?: unknown;
    complete?: unknown;
    /** 086: what the tail draw answers. */
    tails?: unknown;
  } = {}
) {
  const calls: Array<[string, Record<string, unknown>]> = [];
  const rpc = vi.fn(async (name: string, args: Record<string, unknown>): Promise<unknown> => {
    calls.push([name, args]);
    switch (name) {
      case 'service_get_space_restitch_defaults':
        return 'defaults' in options ? options.defaults : defaults();
      case 'service_claim_space_catalog_variant':
        return options.variant ?? null;
      case 'service_claim_space_restitch_job':
        return 'job' in options ? options.job : claimed();
      case 'service_draw_catalog_restitch': {
        const next = options.draws?.shift();
        if (next instanceof Error) throw next;
        if (options.draw && !next) throw options.draw;
        const screens = next ?? [
          { slot: 'end', materialId: PICTURE, checksum: 'c'.repeat(32), mimeType: 'image/png' }
        ];
        const settings = options.settled ?? defaults({ automaticEndFrame: false });
        return { defaults: settings, draw: { sourceMode: 'drive', screens } };
      }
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
        return [
          {
            id: PICTURE,
            teamId: TEAM,
            parentMaterialId: ROOT,
            name: 'End.png',
            kind: 'file',
            lifecycle: 'active',
            materialRevision: '0',
            contentId: 'e'.repeat(64),
            sizeBytes: '10',
            mimeType: 'image/png'
          }
        ];
      case 'service_mutate_space_materials':
        return {
          kind: 'ok',
          materials: [{ id: FOLDER, name: SPACE_RESTITCHED_FOLDER_NAME, kind: 'folder' }],
          created: false
        };
      case 'service_space_process_source':
        return {
          materialId: SOURCE,
          name: 'Clip.final.mp4',
          category: 'video',
          mimeType: 'video/mp4',
          sizeBytes: '400',
          contentId: 'a'.repeat(64),
          destinationFolderId: FOLDER,
          childNames: []
        };
      case 'service_start_team_operation':
        if (options.start) throw options.start;
        return [{ operation_id: OPERATION, state: 'pending', reused: false }];
      case 'service_bind_restitch_job_operation':
        return 'bind' in options ? options.bind : true;
      case 'service_space_restitch_prep':
        return options.prep ?? { contentId: 'a'.repeat(64), prepared: null };
      case 'service_space_job_is_updater_spare':
        return options.updaterJob ?? true;
      case 'service_heartbeat_restitch_job':
        return 'heartbeat' in options ? options.heartbeat : false;
      case 'service_report_restitch_job_progress':
        return 'heartbeat' in options ? options.heartbeat : false;
      case 'service_complete_restitch_job':
        return 'complete' in options ? options.complete : true;
      case 'service_heartbeat_space_catalog_variant_job':
        return { cancel: false };
      case 'service_complete_space_catalog_variant_job':
        return { recorded: true };
      case 'service_draw_catalog_tails':
        if (options.tails instanceof Error) throw options.tails;
        return options.tails ?? { own: [], global: [] };
      case 'service_defer_restitch_job':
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
    randomToken: () => LEASE
  };
  const of = (name: string) => calls.filter(([called]) => called === name).map(([, args]) => args);
  return { deps, rpc, calls, of, names: () => calls.map(([name]) => name) };
}

const body = { teamId: TEAM, restitchContractVersion: RESTITCH_CONTRACT_VERSION };
const hashOf = async (token: string) =>
  '\\x' +
  Buffer.from(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(token))).toString(
    'hex'
  );

describe('the background agent makes an R2 catalog’s next video ahead of its round', () => {
  it('answers no job when no catalog asks for one', async () => {
    const f = world({ job: null });
    await expect(claimSpaceUpdaterSpareJob(f.deps, body)).resolves.toEqual({ job: null });
    expect(f.names()).toEqual([
      'service_get_space_restitch_defaults',
      'service_claim_space_restitch_job'
    ]);
    expect(f.of('service_claim_space_restitch_job')[0]).toEqual({
      p_team: TEAM,
      p_actor: ACTOR,
      p_lease_token_hash: await hashOf(LEASE),
      p_lease_seconds: SPACE_VARIANT_LEASE_SECONDS
    });
  });

  it('leases the job, opens its run in «Restitched», binds it and hands over an R2 job', async () => {
    const f = world();
    const answer = await claimSpaceUpdaterSpareJob(f.deps, body);
    const started = f.of('service_start_team_operation')[0]!;
    expect(started.p_idempotency_key).toBe(`updater-${CATALOG}-${LEASE.slice(0, 16)}`);
    expect(started.p_destination_folder).toBe(FOLDER);
    expect(started.p_source_material).toBe(SOURCE);
    expect(f.of('service_bind_restitch_job_operation')[0]).toEqual({
      p_job: CATALOG,
      p_lease_token_hash: await hashOf(LEASE),
      p_operation: OPERATION
    });
    const job = (answer as { job: Record<string, unknown> }).job;
    expect(job).toMatchObject({
      jobId: CATALOG,
      leaseToken: LEASE,
      operationId: OPERATION,
      toolId: 'restitch',
      workspaceStorage: 'r2',
      videoMaterialId: SOURCE,
      sourceGrant: { purpose: 'process_input' },
      finalizeGrant: { purpose: 'finalize' }
    });
    const options = job.options as Record<string, unknown>;
    // The space's own settings, whoever's computer makes the copy.
    expect(options.defaults).toEqual(defaults());
    expect(options.prepared).toBeNull();
    // Soty's standard ending: no picture is drawn, the agent renders the video's own last frame.
    expect(f.names()).not.toContain('service_draw_catalog_restitch');
    expect(options.screens).toEqual([]);
    expect(options.teamId).toBe(TEAM);
    // Nothing fails or defers a job that was handed over.
    expect(f.names()).not.toContain('service_complete_restitch_job');
    expect(f.names()).not.toContain('service_defer_restitch_job');
  });

  it('names the copy as Drive does: the update after the catalog’s count', async () => {
    const f = world();
    await claimSpaceUpdaterSpareJob(f.deps, body);
    const intent = f.of('service_set_team_operation_intent')[0]!;
    expect(Object.values(intent)).toContain('Clip.final restitched 4.mp4');
  });

  it('draws the space’s own pictures, each with a ticket for this member’s agent', async () => {
    const f = world({ defaults: defaults({ automaticEndFrame: false }) });
    const job = (
      (await claimSpaceUpdaterSpareJob(f.deps, body)) as { job: Record<string, unknown> }
    ).job;
    expect((job.options as Record<string, unknown>).screens).toEqual([
      expect.objectContaining({
        materialId: PICTURE,
        transfer: {
          transferUrl: SOURCE_URL,
          grant: expect.objectContaining({ purpose: 'download_range' })
        }
      })
    ]);
  });

  it('hands over the source’s preparation, keyed to its content id', async () => {
    const prepared = {
      materialId: SOURCE,
      driveVersion: 'a'.repeat(64),
      detectorVersion: 3,
      detectedStartSeconds: 0.5,
      detectedEndSeconds: 8,
      profile: null,
      unsupportedReason: 'hevc',
      preparedAt: '2026-12-04T00:00:00.000Z'
    };
    const f = world({ prep: { contentId: 'a'.repeat(64), prepared } });
    const job = (
      (await claimSpaceUpdaterSpareJob(f.deps, body)) as { job: Record<string, unknown> }
    ).job;
    expect(job.videoDriveVersion).toBe('a'.repeat(64));
    expect((job.options as Record<string, unknown>).prepared).toEqual(prepared);
  });

  it('an executor older than the space’s pictures is told before any job is taken', async () => {
    const f = world();
    await expect(
      claimSpaceUpdaterSpareJob(f.deps, { ...body, restitchContractVersion: 1 })
    ).rejects.toMatchObject({ code: 'RESTITCH_CLIENT_OUTDATED' });
    expect(f.names()).toEqual(['service_get_space_restitch_defaults']);
  });

  it('a space without re-stitch settings hands the job back with the reason', async () => {
    const f = world({ defaults: defaults({ configured: false }) });
    await expect(claimSpaceUpdaterSpareJob(f.deps, body)).resolves.toEqual({ job: null });
    expect(f.of('service_complete_restitch_job')[0]).toEqual({
      p_actor: ACTOR,
      p_job: CATALOG,
      p_lease_token_hash: await hashOf(LEASE),
      p_outcome: 'failed',
      p_error: 'RESTITCH_INVALID'
    });
    expect(f.names()).not.toContain('service_start_team_operation');
  });

  it('pictures that cannot be drawn hold the job for an hour without spending an attempt', async () => {
    const f = world({
      defaults: defaults({ automaticEndFrame: false }),
      draw: new Error('RESTITCH_POOL_EMPTY')
    });
    await expect(claimSpaceUpdaterSpareJob(f.deps, body)).resolves.toEqual({ job: null });
    expect(f.of('service_defer_restitch_job')[0]).toEqual({
      p_job: CATALOG,
      p_lease_token_hash: await hashOf(LEASE),
      p_code: 'RESTITCH_POOL_EMPTY',
      p_interval: '1 hour'
    });
    expect(f.names()).not.toContain('service_complete_restitch_job');
    expect(f.names()).not.toContain('service_start_team_operation');
  });

  it('a pool whose every picture this computer refused fails the job with the reason (20261231943000)', async () => {
    const f = world({
      defaults: defaults({ automaticEndFrame: false }),
      draws: [
        [{ slot: 'end', materialId: PICTURE, checksum: 'c'.repeat(32), mimeType: 'image/png' }],
        new Error('RESTITCH_POOL_EMPTY')
      ]
    });
    await expect(
      claimSpaceUpdaterSpareJob(f.deps, {
        ...body,
        screenRefusals: [
          { settingsRevision: 'rev-1', slot: 'end', materialId: PICTURE, checksum: 'c'.repeat(32) }
        ]
      })
    ).resolves.toEqual({ job: null });
    expect(f.of('service_draw_catalog_restitch').map(args => args.p_exclude)).toEqual([
      [],
      [PICTURE]
    ]);
    expect(f.of('service_complete_restitch_job')[0]).toMatchObject({
      p_job: CATALOG,
      p_outcome: 'failed',
      p_error: 'RESTITCH_SCREEN_UNSUPPORTED'
    });
    expect(f.names()).not.toContain('service_defer_restitch_job');
    expect(f.names()).not.toContain('service_start_team_operation');
  });

  it('a run that cannot open hands the job back, and no agent is told of it', async () => {
    const f = world({ start: new Error('boom') });
    await expect(claimSpaceUpdaterSpareJob(f.deps, body)).resolves.toEqual({ job: null });
    expect(f.of('service_complete_restitch_job')[0]).toMatchObject({
      p_job: CATALOG,
      p_outcome: 'failed'
    });
    expect(f.names()).not.toContain('service_bind_restitch_job_operation');
  });

  it('a lost bind closes the run before any agent sees it', async () => {
    const f = world({ bind: false });
    await expect(claimSpaceUpdaterSpareJob(f.deps, body)).resolves.toEqual({ job: null });
    expect(f.of('service_transition_team_operation').at(-1)).toMatchObject({
      p_operation: OPERATION,
      p_state: 'canceled'
    });
    expect(f.of('service_complete_restitch_job')[0]).toMatchObject({
      p_job: CATALOG,
      p_outcome: 'failed',
      p_error: 'SOURCE_CHANGED'
    });
    // No ticket of the run was issued.
    expect(f.names().filter(name => name === 'issue_team_transfer_grant')).toEqual([]);
  });
});

describe('a spare keeps the choice its catalog was created with (20270409100000)', () => {
  const RANGE = { finalDurationMode: 'random-centered', finalDurationRangeSeconds: [1800, 2400] };
  const settingsOf = (extra: Record<string, unknown>) => defaults({ ...RANGE, ...extra });
  const optionsOf = (answer: unknown) =>
    (answer as { job: { options: Record<string, unknown> } }).job.options;
  const own = { materialId: PICTURE, contentId: 'e'.repeat(64), sizeBytes: 10 };

  it('the length of the catalog, not of the space', async () => {
    const f = world({ job: { ...claimed(), catalogSettings: settingsOf({}) } });
    expect(optionsOf(await claimSpaceUpdaterSpareJob(f.deps, body)).defaults).toEqual(
      settingsOf({})
    );
  });

  it('its pictures are drawn for that catalog, even where the space needs none', async () => {
    const f = world({
      job: { ...claimed(), catalogSettings: settingsOf({ automaticEndFrame: false }) }
    });
    const options = optionsOf(await claimSpaceUpdaterSpareJob(f.deps, body));
    expect(options.screens).toHaveLength(1);
    expect(f.of('service_draw_catalog_restitch')).toEqual([
      { p_team: TEAM, p_catalog: CATALOG, p_exclude: [] }
    ]);
  });

  it('its person has pictures where the space has none at all', async () => {
    const f = world({
      defaults: null,
      job: { ...claimed(), catalogSettings: settingsOf({ automaticEndFrame: false }) }
    });
    const options = optionsOf(await claimSpaceUpdaterSpareJob(f.deps, body));
    expect(options.screens).toHaveLength(1);

    // A computer that knows no pictures gives the job back whole, and is told why.
    const old = world({
      defaults: null,
      job: { ...claimed(), catalogSettings: settingsOf({ automaticEndFrame: false }) }
    });
    await expect(
      claimSpaceUpdaterSpareJob(old.deps, { ...body, restitchContractVersion: 1 })
    ).rejects.toThrow('RESTITCH_CLIENT_OUTDATED');
    expect(old.of('service_defer_restitch_job')).toHaveLength(1);
  });

  it('files that are gone meanwhile leave Soty’s standard ending', async () => {
    const f = world({
      job: { ...claimed(), catalogSettings: settingsOf({ automaticEndFrame: false }) },
      settled: settingsOf({ automaticEndFrame: true })
    });
    const options = optionsOf(await claimSpaceUpdaterSpareJob(f.deps, body));
    expect(options).toMatchObject({ screens: [], defaults: { automaticEndFrame: true } });
    expect(f.names()).not.toContain('service_defer_restitch_job');
  });

  it('a file of the team is opened in the space of its head', async () => {
    const settled = settingsOf({ automaticEndFrame: false, endKind: 'video' });
    const f = world({
      job: { ...claimed(), catalogSettings: settled },
      settled,
      draws: [[{ slot: 'end', materialId: PICTURE, checksum: 'c'.repeat(32), teamId: HOME }]],
      tails: { own: [{ ...own, teamId: HOME }], global: [] }
    });
    await claimSpaceUpdaterSpareJob(f.deps, { ...body, tailVideo: 1 });
    expect(f.of('service_draw_catalog_tails')).toEqual([
      { p_team: TEAM, p_catalog: CATALOG, p_exclude: [] }
    ]);
    const tickets = f.of('issue_team_transfer_grant').filter(one => one.p_material === PICTURE);
    expect(tickets.map(one => one.p_team)).toEqual([HOME, HOME]);
  });

  it('a video end takes its clips, when the agent can cut one', async () => {
    const job = { ...claimed(), catalogSettings: settingsOf({ endKind: 'video' }) };
    const f = world({ job, tails: { own: [own], global: [] } });
    const options = optionsOf(await claimSpaceUpdaterSpareJob(f.deps, { ...body, tailVideo: 1 }));
    expect(options.tailVideos).toEqual([expect.objectContaining({ source: 'space', id: PICTURE })]);
    expect(options.tailDraw).toEqual({ candidates: 1, failures: 0 });

    const older = world({ job, tails: { own: [own], global: [] } });
    expect(optionsOf(await claimSpaceUpdaterSpareJob(older.deps, body))).not.toHaveProperty(
      'tailVideos'
    );
    expect(older.names()).not.toContain('service_draw_catalog_tails');
  });

  it('clips that cannot be drawn never fail the spare', async () => {
    const f = world({
      job: { ...claimed(), catalogSettings: settingsOf({ endKind: 'video' }) },
      tails: new Error('boom')
    });
    const options = optionsOf(await claimSpaceUpdaterSpareJob(f.deps, { ...body, tailVideo: 1 }));
    expect(options).toMatchObject({ tailVideos: [], tailDraw: { candidates: 0, failures: 1 } });
  });

  it('a picture end draws no clips', async () => {
    const f = world({
      defaults: defaults({ endKind: 'video' }),
      job: { ...claimed(), catalogSettings: settingsOf({}) }
    });
    await claimSpaceUpdaterSpareJob(f.deps, { ...body, tailVideo: 1 });
    expect(f.names()).not.toContain('service_draw_catalog_tails');
  });

  it('the open page passes on what its Soty can cut', async () => {
    const job = { ...claimed(), catalogSettings: settingsOf({ endKind: 'video' }) };
    const f = world({ job, tails: { own: [own], global: [] } });
    expect(
      optionsOf(await claimPageUpdaterSpare(f.deps, { ...body, tailVideo: 1 })).tailVideos
    ).toHaveLength(1);
    const odd = world({ job });
    await claimPageUpdaterSpare(odd.deps, { ...body, tailVideo: 'yes' });
    expect(odd.names()).not.toContain('service_draw_catalog_tails');
  });
});

describe('team-recovery’s three steps in an R2 space', () => {
  it('hands no spare to an agent that keeps its claim in its credential (production 2026-12-05)', async () => {
    // The spare's claim did not fit the macOS agent's credential and lost it every time.
    for (const claimStoreVersion of [undefined, 1]) {
      const f = world({ variant: null });
      await expect(claimSpaceRecoveryJob(f.deps, { ...body, claimStoreVersion })).resolves.toEqual({
        job: null
      });
      expect(f.names().indexOf('service_claim_space_catalog_variant')).toBe(0);
      expect(f.names()).not.toContain('service_claim_space_restitch_job');
    }
  });

  it('hands a spare to an agent that keeps its claim outside its credential', async () => {
    const f = world({ variant: null });
    const claimed = await claimSpaceRecoveryJob(f.deps, {
      ...body,
      claimStoreVersion: TEAM_RECOVERY_CLAIM_STORE_VERSION
    });
    expect(f.names()).toContain('service_claim_space_restitch_job');
    expect(claimed.job).not.toBeNull();
  });

  it('with nothing of either kind the agent is told to rest', async () => {
    const f = world({ variant: null, job: null });
    await expect(claimSpaceRecoveryJob(f.deps, body)).resolves.toEqual({ job: null });
  });

  it('a heartbeat of the updater’s job renews its lease by the updater’s rule', async () => {
    const f = world();
    await expect(
      heartbeatSpaceRecoveryJob(f.deps, { jobId: CATALOG, leaseToken: LEASE })
    ).resolves.toEqual({ cancel: false });
    expect(f.of('service_heartbeat_restitch_job')[0]).toEqual({
      p_actor: ACTOR,
      p_job: CATALOG,
      p_lease_token_hash: await hashOf(LEASE),
      p_lease_seconds: SPACE_VARIANT_LEASE_SECONDS
    });
    expect(f.names()).not.toContain('service_heartbeat_space_catalog_variant_job');
  });

  it('a lease that was not renewed stops the agent', async () => {
    const f = world({ heartbeat: true });
    await expect(
      heartbeatSpaceRecoveryJob(f.deps, { jobId: CATALOG, leaseToken: LEASE })
    ).resolves.toEqual({ cancel: true });
  });

  it('a variation’s heartbeat and complete still go to the variation', async () => {
    const f = world({ updaterJob: false });
    await expect(
      heartbeatSpaceRecoveryJob(f.deps, { jobId: VARIANT_JOB, leaseToken: LEASE })
    ).resolves.toEqual({ cancel: false });
    await expect(
      completeSpaceRecoveryJob(f.deps, {
        jobId: VARIANT_JOB,
        leaseToken: LEASE,
        outcome: 'finalized'
      })
    ).resolves.toEqual({ recorded: true });
    expect(f.names()).not.toContain('service_heartbeat_restitch_job');
    expect(f.names()).not.toContain('service_complete_restitch_job');
  });

  it('complete settles the updater’s job with the agent’s outcome', async () => {
    const f = world();
    await expect(
      completeSpaceRecoveryJob(f.deps, {
        jobId: CATALOG,
        leaseToken: LEASE,
        outcome: 'failed',
        errorCode: 'PROCESS_FAILED_HARD'
      })
    ).resolves.toEqual({ recorded: true });
    expect(f.of('service_complete_restitch_job')[0]).toEqual({
      p_actor: ACTOR,
      p_job: CATALOG,
      p_lease_token_hash: await hashOf(LEASE),
      p_outcome: 'failed',
      p_error: 'PROCESS_FAILED_HARD'
    });
  });

  it('a spare already recorded by finalize leaves nothing to settle', async () => {
    const f = world({ complete: false });
    await expect(
      completeSpaceRecoveryJob(f.deps, { jobId: CATALOG, leaseToken: LEASE, outcome: 'finalized' })
    ).resolves.toEqual({ recorded: false });
    expect(f.of('service_complete_restitch_job')[0]).toMatchObject({ p_error: null });
  });

  it('refuses a step without a job id, a lease or a known outcome', async () => {
    const f = world();
    await expect(
      heartbeatSpaceRecoveryJob(f.deps, { jobId: 'nope', leaseToken: LEASE })
    ).rejects.toMatchObject({ code: 'INVALID_INPUT' });
    await expect(
      heartbeatSpaceRecoveryJob(f.deps, { jobId: CATALOG, leaseToken: 'short' })
    ).rejects.toMatchObject({ code: 'INVALID_INPUT' });
    await expect(
      completeSpaceRecoveryJob(f.deps, { jobId: CATALOG, leaseToken: LEASE, outcome: 'maybe' })
    ).rejects.toMatchObject({ code: 'INVALID_INPUT' });
  });
});

describe('the member’s open page makes the spare until the agent can keep it (owner 2026-12-05)', () => {
  it('leases the spare to the member and hands it over as an R2 run', async () => {
    const f = world();
    const answer = await claimPageUpdaterSpare(f.deps, body);
    expect(f.of('service_claim_space_restitch_job')[0]).toMatchObject({
      p_team: TEAM,
      p_actor: ACTOR
    });
    expect((answer as { job: Record<string, unknown> }).job).toMatchObject({
      jobId: CATALOG,
      leaseToken: LEASE,
      operationId: OPERATION,
      workspaceStorage: 'r2',
      // A source without a preparation reads as null, as a Drive claim says it: never absent,
      // or the page would refuse the job.
      videoDriveVersion: null
    });
  });

  it('answers no job when no catalog asks for one', async () => {
    const f = world({ job: null });
    await expect(claimPageUpdaterSpare(f.deps, body)).resolves.toEqual({ job: null });
  });

  it('refuses a claim without a space or with a contract newer than the server', async () => {
    const f = world();
    await expect(
      claimPageUpdaterSpare(f.deps, { restitchContractVersion: 1 })
    ).rejects.toMatchObject({ code: 'INVALID_INPUT' });
    await expect(
      claimPageUpdaterSpare(f.deps, {
        ...body,
        restitchContractVersion: RESTITCH_CONTRACT_VERSION + 1
      })
    ).rejects.toMatchObject({ code: 'INVALID_INPUT' });
    expect(f.names()).not.toContain('service_claim_space_restitch_job');
  });

  it('reports how far the run is, so the video button fills', async () => {
    const f = world();
    await expect(
      heartbeatPageUpdaterSpare(f.deps, {
        jobId: CATALOG,
        leaseToken: LEASE,
        progress: 40,
        stage: 'processing'
      })
    ).resolves.toEqual({ cancel: false });
    expect(f.of('service_report_restitch_job_progress')[0]).toEqual({
      p_actor: ACTOR,
      p_job: CATALOG,
      p_lease_token_hash: await hashOf(LEASE),
      p_progress: 40,
      p_stage: 'processing'
    });
    await heartbeatPageUpdaterSpare(f.deps, { jobId: CATALOG, leaseToken: LEASE });
    expect(f.of('service_heartbeat_restitch_job')).toHaveLength(1);
    await expect(
      heartbeatPageUpdaterSpare(f.deps, { jobId: CATALOG, leaseToken: LEASE, progress: 140 })
    ).rejects.toMatchObject({ code: 'INVALID_INPUT' });
  });

  it('settles the spare with the run’s outcome', async () => {
    const f = world();
    await expect(
      completePageUpdaterSpare(f.deps, { jobId: CATALOG, leaseToken: LEASE, outcome: 'finalized' })
    ).resolves.toEqual({ recorded: true });
  });

  it('never steps a variation’s job: those belong to their own run', async () => {
    const f = world({ updaterJob: false });
    await expect(
      heartbeatPageUpdaterSpare(f.deps, { jobId: VARIANT_JOB, leaseToken: LEASE })
    ).rejects.toMatchObject({ code: 'INVALID_INPUT' });
    await expect(
      completePageUpdaterSpare(f.deps, { jobId: VARIANT_JOB, leaseToken: LEASE, outcome: 'failed' })
    ).rejects.toMatchObject({ code: 'INVALID_INPUT' });
    expect(f.names()).not.toContain('service_heartbeat_space_catalog_variant_job');
    expect(f.names()).not.toContain('service_complete_space_catalog_variant_job');
  });
});
