import { describe, expect, it, vi } from 'vitest';
import { RESTITCH_CONTRACT_VERSION } from '../packages/shared/src/team/restitch';
import { sampleCatalogVideoDuration } from '../supabase/functions/drive-ops/catalog-video-duration';
import {
  claimSpaceCatalogVariantJob,
  completeSpaceCatalogVariantJob,
  heartbeatSpaceCatalogVariantJob,
  SPACE_VARIANT_LEASE_SECONDS,
  SPACE_VARIANT_SCREEN_DEFER_SECONDS,
  type SpaceVariantRecoveryDeps
} from '../supabase/functions/space-storage/catalog-variant-recovery';
import { SPACE_RESTITCHED_FOLDER_NAME } from '../supabase/functions/space-storage/catalog-variants';

/**
 * 057 T106: the variations of an R2 catalog are finished by the member's delegated agent when
 * no page is open (team-recovery → space-storage). A claim leases the next variation, draws its
 * pictures with a ticket each, opens its run exactly as `/catalog-variants/run` does and binds it
 * under the lease, then hands the agent an R2 job; heartbeats keep the lease; complete releases
 * it. Pictures that cannot be drawn hold the lease for an hour without a run; a lost bind cancels
 * the run before any agent sees it; an executor older than the pictures is told before any run.
 */

const ACTOR = '05791070-0000-4000-8000-000000000002';
const TEAM = '05791070-0000-4000-8000-000000000011';
/** The space of the team's head, where its files lie. */
const HOME = '05791070-0000-4000-8000-0000000000aa';
const ROOT = '05791070-0000-4000-8000-000000000101';
const FOLDER = '05791070-0000-4000-8000-000000000102';
const SOURCE = '05791070-0000-4000-8000-0000000000a1';
const PICTURE = '05791070-0000-4000-8000-0000000000a2';
const OTHER_PICTURE = '05791070-0000-4000-8000-0000000000a3';
const SET = '05791070-0000-4000-8000-0000000000b1';
const REQUEST = '05791070-0000-4000-8000-0000000000b2';
const JOB = '05791070-0000-4000-8000-0000000000b3';
const OPERATION = '05791070-0000-4000-8000-0000000000c1';
const DIGEST = 'd'.repeat(64);
const LEASE = 'L'.repeat(43);
const SOURCE_URL = 'https://api.test/functions/v1/space-storage/agent/source';
const settings = (sourceMode: 'drive' | 'legacy') => ({
  operation: 'restitch',
  startImageIds: sourceMode === 'legacy' ? ['start-1'] : [],
  endImageIds: sourceMode === 'legacy' ? ['end-1'] : [],
  sourceMode,
  builtin: { version: 1, start: true, end: true },
  fitMode: 'cover',
  finalDurationMode: 'random-40-50',
  customFinalDurationSeconds: 2700,
  startEnabled: true,
  endEnabled: true,
  startDurationMode: 'one-frame',
  customStartDurationMs: 100,
  configured: true,
  updatedAt: 'rev-1',
  updatedBy: null
});
const lease = (sourceMode: 'drive' | 'legacy' = 'drive') => ({
  jobId: JOB,
  setId: SET,
  index: 2,
  requestId: REQUEST,
  attempt: 1,
  sourceMaterialId: SOURCE,
  sourceName: 'Clip.mp4',
  variantCount: 3,
  settings: settings(sourceMode),
  settingsDigest: DIGEST
});

function world(
  claimed: unknown,
  options: {
    bind?: Error;
    draw?: Error;
    /** One answer per draw, in order (an Error is thrown); past the last, `draw`/`screens`. */
    draws?: Array<Error | unknown[]>;
    screens?: unknown[];
    /** The settings a draw answers with, when the files counted on are gone. */
    standard?: unknown;
    /** What service_fail_space_catalog_variant_job answers (an Error is thrown). */
    fail?: unknown;
    heartbeat?: unknown;
    prep?: unknown;
  } = {}
) {
  const calls: Array<[string, Record<string, unknown>]> = [];
  const rpc = vi.fn(async (name: string, args: Record<string, unknown>): Promise<unknown> => {
    calls.push([name, args]);
    switch (name) {
      case 'service_claim_space_catalog_variant':
        return claimed;
      case 'service_draw_space_variant_restitch': {
        const next = options.draws?.shift();
        if (next instanceof Error) throw next;
        if (options.draw && !next) throw options.draw;
        const screens = next ??
          options.screens ?? [
            { slot: 'start', materialId: PICTURE, checksum: 'c'.repeat(32), mimeType: 'image/png' }
          ];
        const defaults = options.standard ?? settings('drive');
        return { defaults, draw: { sourceMode: 'drive', screens } };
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
        return [PICTURE, OTHER_PICTURE].map(id => ({
          id,
          teamId: TEAM,
          parentMaterialId: ROOT,
          name: 'Start.png',
          kind: 'file',
          lifecycle: 'active',
          materialRevision: '0',
          contentId: 'e'.repeat(64),
          sizeBytes: '10',
          mimeType: 'image/png'
        }));
      case 'service_mutate_space_materials':
        return {
          kind: 'ok',
          materials: [{ id: FOLDER, name: SPACE_RESTITCHED_FOLDER_NAME, kind: 'folder' }],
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
      case 'service_bind_space_catalog_variant_job':
        if (options.bind) throw options.bind;
        return { bound: true, operationId: OPERATION };
      case 'service_heartbeat_space_catalog_variant_job':
        return options.heartbeat ?? { cancel: false };
      case 'service_complete_space_catalog_variant_job':
        return { recorded: true };
      case 'service_defer_space_catalog_variant_job':
        return { deferred: true };
      case 'service_fail_space_catalog_variant_job':
        if (options.fail instanceof Error) throw options.fail;
        return options.fail ?? { failed: true };
      case 'service_space_restitch_prep':
        return options.prep ?? { contentId: 'a'.repeat(64), prepared: null };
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
  return { deps, rpc, calls, names: () => calls.map(([name]) => name) };
}

const body = { teamId: TEAM, restitchContractVersion: RESTITCH_CONTRACT_VERSION };
const leaseHashOf = async (token: string) =>
  '\\x' +
  Buffer.from(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(token))).toString(
    'hex'
  );

describe('the background agent finishes an R2 catalog’s variations', () => {
  it('answers no job when nothing is owed', async () => {
    const f = world(null);
    await expect(claimSpaceCatalogVariantJob(f.deps, body)).resolves.toEqual({ job: null });
    expect(f.calls).toEqual([
      [
        'service_claim_space_catalog_variant',
        {
          p_team: TEAM,
          p_actor: ACTOR,
          p_lease_hash: await leaseHashOf(LEASE),
          p_lease_seconds: SPACE_VARIANT_LEASE_SECONDS
        }
      ]
    ]);
  });

  it('leases a variation, draws its pictures, opens and binds its run, and hands over an R2 job', async () => {
    const f = world(lease());
    const answer = await claimSpaceCatalogVariantJob(f.deps, body);
    expect(f.names()).toEqual([
      'service_claim_space_catalog_variant',
      'service_draw_space_variant_restitch',
      'service_space_storage_context',
      'service_space_storage_context',
      'service_read_space_materials',
      'issue_team_transfer_grant',
      'service_mutate_space_materials',
      'service_space_storage_context',
      'service_space_process_source',
      'service_start_team_operation',
      'service_set_team_operation_intent',
      'service_transition_team_operation',
      'service_bind_space_catalog_variant_job',
      'issue_team_transfer_grant',
      'issue_team_transfer_grant',
      'service_space_restitch_prep'
    ]);
    const started = f.calls.find(([name]) => name === 'service_start_team_operation')![1];
    expect(started.p_idempotency_key).toBe(`space-variant:${REQUEST}:1`);
    expect(started.p_destination_folder).toBe(FOLDER);
    expect(f.calls.find(([name]) => name === 'service_bind_space_catalog_variant_job')![1]).toEqual(
      {
        p_team: TEAM,
        p_actor: ACTOR,
        p_job: JOB,
        p_lease_hash: await leaseHashOf(LEASE),
        p_attempt: 1,
        p_operation: OPERATION
      }
    );
    const job = (answer as { job: Record<string, unknown> }).job;
    expect(job).toMatchObject({
      jobId: JOB,
      leaseToken: LEASE,
      operationId: OPERATION,
      toolId: 'restitch',
      workspaceStorage: 'r2',
      sourceGrant: { purpose: 'process_input' },
      finalizeGrant: { purpose: 'finalize' }
    });
    const options = job.options as Record<string, unknown>;
    expect(options.prepared).toBeNull();
    expect(job.videoDriveVersion).toBeUndefined();
    expect(options.teamId).toBe(TEAM);
    expect(options.screens).toEqual([
      expect.objectContaining({
        materialId: PICTURE,
        transfer: {
          transferUrl: SOURCE_URL,
          grant: expect.objectContaining({ purpose: 'download_range' })
        }
      })
    ]);
    // The duration is the variation's own, drawn from its identity: a second hand-out matches.
    expect(options.defaults).toEqual(
      await sampleCatalogVideoDuration(settings('drive') as never, {
        setId: SET,
        requestId: REQUEST,
        settingsDigest: DIGEST
      })
    );
  });

  it('hands over the source’s preparation, keyed to its content id (20261226950000)', async () => {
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
    const f = world(lease(), { prep: { contentId: 'a'.repeat(64), prepared } });
    const job = (
      (await claimSpaceCatalogVariantJob(f.deps, body)) as { job: Record<string, unknown> }
    ).job;
    expect(f.calls.find(([name]) => name === 'service_space_restitch_prep')![1]).toEqual({
      p_team: TEAM,
      p_material: SOURCE
    });
    expect(job.videoDriveVersion).toBe('a'.repeat(64));
    expect((job.options as Record<string, unknown>).prepared).toEqual(prepared);
  });

  it('a record about other bytes, or no answer at all, hands over none', async () => {
    for (const prep of [
      {
        contentId: 'a'.repeat(64),
        prepared: {
          materialId: SOURCE,
          driveVersion: 'b'.repeat(64),
          detectedStartSeconds: 0,
          detectedEndSeconds: 0,
          unsupportedReason: 'hevc'
        }
      },
      { contentId: 'not-a-content-id', prepared: null },
      'nonsense'
    ]) {
      const f = world(lease(), { prep });
      const job = (
        (await claimSpaceCatalogVariantJob(f.deps, body)) as { job: Record<string, unknown> }
      ).job;
      expect(job.videoDriveVersion).toBeUndefined();
      expect((job.options as Record<string, unknown>).prepared).toBeNull();
    }
  });

  it('a space whose pictures come from the agent’s library draws none', async () => {
    const f = world(lease('legacy'));
    const answer = (await claimSpaceCatalogVariantJob(f.deps, body)) as {
      job: Record<string, unknown>;
    };
    expect(f.names()).not.toContain('service_draw_space_variant_restitch');
    expect((answer.job.options as Record<string, unknown>).screens).toBeUndefined();
  });

  it('a space on Soty’s standard pictures draws none and hands over no pictures', async () => {
    // Beta acceptance 2026-11-28: with no pictures of its own an R2 space's effective settings say
    // `automaticEndFrame` (the agent renders the video's own last frame); the lane asked
    // service_draw_restitch_screens anyway, which answers RESTITCH_POOL_EMPTY, and deferred every
    // variation of a fresh space by an hour, for good.
    const automatic = {
      ...lease(),
      settings: { ...settings('drive'), startEnabled: false, automaticEndFrame: true }
    };
    const f = world(automatic, { draw: new Error('RESTITCH_POOL_EMPTY') });
    const answer = (await claimSpaceCatalogVariantJob(f.deps, body)) as {
      job: Record<string, unknown>;
    };
    expect(f.names()).not.toContain('service_draw_space_variant_restitch');
    expect(f.names()).not.toContain('service_defer_space_catalog_variant_job');
    expect((answer.job.options as Record<string, unknown>).screens).toEqual([]);
  });

  it('files that are gone meanwhile leave Soty’s standard ending, and the variation is made', async () => {
    const standard = { ...settings('drive'), startEnabled: false, automaticEndFrame: true };
    const f = world(lease(), { standard, screens: [] });
    const answer = (await claimSpaceCatalogVariantJob(f.deps, body)) as {
      job: { options: Record<string, unknown> };
    };
    expect(answer.job.options.screens).toEqual([]);
    expect(answer.job.options.defaults).toMatchObject({
      startEnabled: false,
      automaticEndFrame: true
    });
    expect(f.names()).not.toContain('service_defer_space_catalog_variant_job');
  });

  it('a picture of the team is opened in the space of its head', async () => {
    const f = world(lease(), {
      screens: [{ slot: 'start', materialId: PICTURE, checksum: 'c'.repeat(32), teamId: HOME }]
    });
    await claimSpaceCatalogVariantJob(f.deps, body);
    const tickets = f.calls.filter(([name]) => name === 'issue_team_transfer_grant');
    expect(tickets[0]![1]).toMatchObject({ p_team: HOME, p_material: PICTURE });
    // The video itself is the space's own.
    for (const [, args] of tickets.slice(1)) expect(args.p_team).toBe(TEAM);
  });

  it('pictures that cannot be drawn hold the lease for an hour and open no run', async () => {
    const f = world(lease(), { draw: new Error('RESTITCH_POOL_EMPTY') });
    await expect(claimSpaceCatalogVariantJob(f.deps, body)).resolves.toEqual({ job: null });
    expect(f.names()).toEqual([
      'service_claim_space_catalog_variant',
      'service_draw_space_variant_restitch',
      'service_defer_space_catalog_variant_job'
    ]);
    expect(f.calls[2]![1].p_seconds).toBe(SPACE_VARIANT_SCREEN_DEFER_SECONDS);
  });

  it('a picture this computer refused before is drawn around, not handed over again', async () => {
    const f = world(lease(), {
      screens: [{ slot: 'start', materialId: PICTURE, checksum: 'c'.repeat(32) }]
    });
    await claimSpaceCatalogVariantJob(f.deps, {
      ...body,
      screenRefusals: [
        { settingsRevision: 'rev-1', slot: 'start', materialId: PICTURE, checksum: 'C'.repeat(32) }
      ]
    });
    const draws = f.calls.filter(([name]) => name === 'service_draw_space_variant_restitch');
    expect(draws.map(([, args]) => args.p_exclude)).toEqual([[], [PICTURE]]);
    // By the set: the database draws by what it froze, not by the settings of today.
    expect(draws[0]![1]).toMatchObject({ p_team: TEAM, p_set: lease().setId });
    expect(f.names()).toContain('service_defer_space_catalog_variant_job');
  });

  it('a hidden file (AppleDouble of an unpacked zip) is drawn around, never handed over', async () => {
    const f = world(lease(), {
      screens: [
        { slot: 'start', materialId: PICTURE, checksum: 'c'.repeat(32), name: '._Start.png' }
      ]
    });
    await claimSpaceCatalogVariantJob(f.deps, body);
    const draws = f.calls.filter(([name]) => name === 'service_draw_space_variant_restitch');
    expect(draws.map(([, args]) => args.p_exclude)).toEqual([[], [PICTURE]]);
    // By the set: the database draws by what it froze, not by the settings of today.
    expect(draws[0]![1]).toMatchObject({ p_team: TEAM, p_set: lease().setId });
    expect(f.names()).toContain('service_defer_space_catalog_variant_job');
  });

  it('an executor older than the space’s pictures is told before any run, and the lease is released', async () => {
    const f = world(lease());
    await expect(
      claimSpaceCatalogVariantJob(f.deps, { ...body, restitchContractVersion: 1 })
    ).rejects.toMatchObject({ code: 'RESTITCH_CLIENT_OUTDATED' });
    expect(f.names()).toEqual([
      'service_claim_space_catalog_variant',
      'service_complete_space_catalog_variant_job'
    ]);
  });

  it('a run that loses the bind is canceled before any agent sees it, and the lease is released', async () => {
    const f = world(lease('legacy'), { bind: new Error('WRONG_STATE') });
    await expect(claimSpaceCatalogVariantJob(f.deps, body)).resolves.toEqual({ job: null });
    const names = f.names();
    expect(names.slice(-2)).toEqual([
      'service_transition_team_operation',
      'service_complete_space_catalog_variant_job'
    ]);
    expect(f.calls.at(-2)![1]).toMatchObject({ p_operation: OPERATION, p_state: 'canceled' });
    expect(names.filter(name => name === 'issue_team_transfer_grant')).toHaveLength(0);
  });

  describe('a pool whose every picture this computer refused (20261231943000)', () => {
    const START = {
      slot: 'start',
      materialId: PICTURE,
      checksum: 'c'.repeat(32),
      mimeType: 'image/png'
    };
    const OTHER = OTHER_PICTURE;
    const refusing = (...pictures: Array<{ slot: string; materialId: string }>) => ({
      ...body,
      screenRefusals: pictures.map(picture => ({
        settingsRevision: 'rev-1',
        ...picture,
        checksum: 'c'.repeat(32)
      }))
    });

    it('fails the variation at once with RESTITCH_SCREEN_UNSUPPORTED: no hour, no run', async () => {
      const f = world(lease(), { draws: [[START], new Error('RESTITCH_POOL_EMPTY')] });
      await expect(
        claimSpaceCatalogVariantJob(f.deps, refusing({ slot: 'start', materialId: PICTURE }))
      ).resolves.toEqual({ job: null });
      expect(f.names()).toEqual([
        'service_claim_space_catalog_variant',
        'service_draw_space_variant_restitch',
        'service_draw_space_variant_restitch',
        'service_fail_space_catalog_variant_job'
      ]);
      expect(f.calls[1]![1].p_exclude).toEqual([]);
      expect(f.calls[2]![1].p_exclude).toEqual([PICTURE]);
      expect(f.calls[3]![1]).toEqual({
        p_actor: ACTOR,
        p_job: JOB,
        p_lease_hash: await leaseHashOf(LEASE),
        p_code: 'RESTITCH_SCREEN_UNSUPPORTED'
      });
    });

    it('one end spent while the other still draws: the video would lose that end, so it fails', async () => {
      const END = { ...START, slot: 'end', materialId: OTHER };
      const f = world(lease(), { draws: [[START, END], [START]] });
      await claimSpaceCatalogVariantJob(f.deps, refusing({ slot: 'end', materialId: OTHER }));
      expect(f.names()).toContain('service_fail_space_catalog_variant_job');
      expect(f.names()).not.toContain('issue_team_transfer_grant');
      expect(f.names()).not.toContain('service_start_team_operation');
    });

    it('a pool that still has a picture after the refused ones hands it over', async () => {
      const OTHER_START = { ...START, materialId: OTHER, checksum: 'f'.repeat(32) };
      const f = world(lease(), { draws: [[START], [OTHER_START]] });
      const answer = await claimSpaceCatalogVariantJob(
        f.deps,
        refusing({ slot: 'start', materialId: PICTURE })
      );
      expect(f.names()).not.toContain('service_fail_space_catalog_variant_job');
      expect(f.names()).not.toContain('service_defer_space_catalog_variant_job');
      expect(
        ((answer as { job: Record<string, unknown> }).job.options as Record<string, unknown>)
          .screens
      ).toEqual([expect.objectContaining({ materialId: OTHER })]);
    });

    it('an empty pool, the network or R2 is still held for the hour, not failed', async () => {
      for (const draw of [new Error('RESTITCH_POOL_EMPTY'), new Error('connection reset')]) {
        const f = world(lease(), { draws: [draw] });
        await claimSpaceCatalogVariantJob(f.deps, refusing({ slot: 'start', materialId: PICTURE }));
        expect(f.names()).not.toContain('service_fail_space_catalog_variant_job');
        expect(f.names().at(-1)).toBe('service_defer_space_catalog_variant_job');
      }
      // Refused pictures drawn around, then the database out of reach: nothing is proven.
      const f = world(lease(), { draws: [[START], new Error('connection reset')] });
      await claimSpaceCatalogVariantJob(f.deps, refusing({ slot: 'start', materialId: PICTURE }));
      expect(f.names()).not.toContain('service_fail_space_catalog_variant_job');
      expect(f.names().at(-1)).toBe('service_defer_space_catalog_variant_job');
    });

    it('a picture left out for a ticket that failed proves nothing: held, not failed', async () => {
      const OTHER_START = { ...START, materialId: OTHER, checksum: 'f'.repeat(32) };
      const f = world(lease(), {
        draws: [[START], [OTHER_START], new Error('RESTITCH_POOL_EMPTY')]
      });
      const answer = f.rpc.getMockImplementation()!;
      f.rpc.mockImplementation(async (name: string, args: Record<string, unknown>) => {
        if (
          name === 'service_read_space_materials' &&
          f.names().includes('service_draw_space_variant_restitch')
        ) {
          const drawn = f.calls.filter(
            ([called]) => called === 'service_draw_space_variant_restitch'
          );
          if (drawn.length === 2) {
            f.calls.push([name, args]);
            throw new Error('connection reset');
          }
        }
        return answer(name, args);
      });
      await claimSpaceCatalogVariantJob(f.deps, refusing({ slot: 'start', materialId: PICTURE }));
      expect(
        f.calls
          .filter(([name]) => name === 'service_draw_space_variant_restitch')
          .map(([, a]) => a.p_exclude)
      ).toEqual([[], [PICTURE], [PICTURE, OTHER]]);
      expect(f.names()).not.toContain('service_fail_space_catalog_variant_job');
      expect(f.names().at(-1)).toBe('service_defer_space_catalog_variant_job');
    });

    it('a database that does not take the failure holds the variation for the hour, as before', async () => {
      for (const fail of [{ failed: false }, new Error('function does not exist')]) {
        const f = world(lease(), { draws: [[START], new Error('RESTITCH_POOL_EMPTY')], fail });
        await expect(
          claimSpaceCatalogVariantJob(f.deps, refusing({ slot: 'start', materialId: PICTURE }))
        ).resolves.toEqual({ job: null });
        expect(f.names().slice(-2)).toEqual([
          'service_fail_space_catalog_variant_job',
          'service_defer_space_catalog_variant_job'
        ]);
        expect(f.calls.at(-1)![1].p_seconds).toBe(SPACE_VARIANT_SCREEN_DEFER_SECONDS);
      }
    });

    it('a run handed out again is failed the same way and never released', async () => {
      const f = world(
        { ...lease(), operationId: OPERATION, destinationFolderId: FOLDER },
        { draws: [[START], new Error('RESTITCH_POOL_EMPTY')] }
      );
      await claimSpaceCatalogVariantJob(f.deps, refusing({ slot: 'start', materialId: PICTURE }));
      expect(f.names().at(-1)).toBe('service_fail_space_catalog_variant_job');
      expect(f.names()).not.toContain('service_complete_space_catalog_variant_job');
    });
  });

  describe('a run that never reached a computer is handed out again (20261226830000)', () => {
    const again = (sourceMode: 'drive' | 'legacy' = 'drive') => ({
      ...lease(sourceMode),
      operationId: OPERATION,
      destinationFolderId: FOLDER
    });

    it('takes the run the lease names: nothing is opened or bound, fresh tickets, the same job', async () => {
      const f = world(again());
      const answer = await claimSpaceCatalogVariantJob(f.deps, body);
      expect(f.names()).toEqual([
        'service_claim_space_catalog_variant',
        'service_draw_space_variant_restitch',
        'service_space_storage_context',
        'service_space_storage_context',
        'service_read_space_materials',
        'issue_team_transfer_grant',
        'issue_team_transfer_grant',
        'issue_team_transfer_grant',
        'service_space_restitch_prep'
      ]);
      const tickets = f.calls
        .filter(([name]) => name === 'issue_team_transfer_grant')
        .map(([, args]) => args);
      // The run's two tickets are issued against the run and the folder the claim named.
      expect(tickets.slice(1)).toEqual([
        expect.objectContaining({
          p_operation: OPERATION,
          p_purpose: 'process_input',
          p_destination: FOLDER
        }),
        expect.objectContaining({
          p_operation: OPERATION,
          p_purpose: 'finalize',
          p_destination: FOLDER
        })
      ]);
      const job = (answer as { job: Record<string, unknown> }).job;
      expect(job).toMatchObject({
        jobId: JOB,
        leaseToken: LEASE,
        operationId: OPERATION,
        toolId: 'restitch',
        workspaceStorage: 'r2',
        videoMaterialId: SOURCE,
        sourceGrant: { purpose: 'process_input' },
        finalizeGrant: { purpose: 'finalize' }
      });
      // The same variation, so the same duration as the hand-out that was lost.
      expect((job.options as Record<string, unknown>).defaults).toEqual(
        await sampleCatalogVideoDuration(settings('drive') as never, {
          setId: SET,
          requestId: REQUEST,
          settingsDigest: DIGEST
        })
      );
    });

    it('with the agent’s own pictures it issues the two tickets and nothing else', async () => {
      const f = world(again('legacy'));
      const answer = await claimSpaceCatalogVariantJob(f.deps, body);
      expect(f.names()).toEqual([
        'service_claim_space_catalog_variant',
        'issue_team_transfer_grant',
        'issue_team_transfer_grant',
        'service_space_restitch_prep'
      ]);
      expect((answer as { job: Record<string, unknown> }).job.operationId).toBe(OPERATION);
    });

    it('pictures that cannot be drawn hold the lease for an hour, as for a variation with no run; it is never released', async () => {
      const f = world(again(), { draw: new Error('RESTITCH_SCREEN_POOL_EMPTY') });
      await expect(claimSpaceCatalogVariantJob(f.deps, body)).resolves.toEqual({ job: null });
      expect(f.names()).toEqual([
        'service_claim_space_catalog_variant',
        'service_draw_space_variant_restitch',
        'service_defer_space_catalog_variant_job'
      ]);
      expect(f.calls[2]![1]).toEqual({
        p_actor: ACTOR,
        p_job: JOB,
        p_lease_hash: await leaseHashOf(LEASE),
        p_seconds: SPACE_VARIANT_SCREEN_DEFER_SECONDS
      });
    });

    it('an older executor is told; the lease is held for its own length, not released', async () => {
      const f = world(again());
      await expect(
        claimSpaceCatalogVariantJob(f.deps, { ...body, restitchContractVersion: 1 })
      ).rejects.toMatchObject({ code: 'RESTITCH_CLIENT_OUTDATED' });
      expect(f.names()).toEqual([
        'service_claim_space_catalog_variant',
        'service_defer_space_catalog_variant_job'
      ]);
      expect(f.calls[1]![1].p_seconds).toBe(SPACE_VARIANT_LEASE_SECONDS);
    });

    it('a hold the database refuses changes nothing else: still no release', async () => {
      const f = world(again(), { draw: new Error('RESTITCH_SCREEN_POOL_EMPTY') });
      const answer = f.rpc.getMockImplementation()!;
      f.rpc.mockImplementation(async (name: string, args: Record<string, unknown>) => {
        if (name === 'service_defer_space_catalog_variant_job') {
          f.calls.push([name, args]);
          throw new Error('connection reset');
        }
        return answer(name, args);
      });
      await expect(claimSpaceCatalogVariantJob(f.deps, body)).resolves.toEqual({ job: null });
      expect(f.names()).not.toContain('service_complete_space_catalog_variant_job');
    });

    it('a run named without its folder is refused and the lease is not released', async () => {
      for (const broken of [
        { ...again(), destinationFolderId: undefined },
        { ...again(), destinationFolderId: null },
        { ...again(), operationId: 'not-a-run' },
        { ...again(), destinationFolderId: 'not-a-folder' }
      ]) {
        const f = world(broken);
        await expect(claimSpaceCatalogVariantJob(f.deps, body)).rejects.toMatchObject({
          code: 'INVALID_RESPONSE'
        });
        expect(f.names()).toEqual(['service_claim_space_catalog_variant']);
      }
    });

    it('a lease that names no run (null) is an ordinary first hand-out', async () => {
      const f = world({ ...lease('legacy'), operationId: null, destinationFolderId: null });
      await claimSpaceCatalogVariantJob(f.deps, body);
      expect(f.names()).toContain('service_start_team_operation');
      expect(f.names()).toContain('service_bind_space_catalog_variant_job');
    });

    it('tickets that cannot be issued leave the lease and the run for the next claim', async () => {
      const f = world(again('legacy'));
      f.rpc.mockImplementation(async (name: string) => {
        if (name === 'service_claim_space_catalog_variant') return again('legacy');
        if (name === 'issue_team_transfer_grant') throw new Error('connection reset');
        throw new Error(`unexpected rpc ${name}`);
      });
      await expect(claimSpaceCatalogVariantJob(f.deps, body)).rejects.toBeDefined();
      expect(f.rpc.mock.calls.map(([name]) => name)).toEqual([
        'service_claim_space_catalog_variant',
        'issue_team_transfer_grant'
      ]);
    });
  });

  it('a heartbeat keeps the lease and passes on when to stop; complete releases it', async () => {
    const f = world(null);
    await expect(
      heartbeatSpaceCatalogVariantJob(f.deps, { jobId: JOB, leaseToken: LEASE })
    ).resolves.toEqual({ cancel: false });
    expect(f.calls[0]).toEqual([
      'service_heartbeat_space_catalog_variant_job',
      {
        p_actor: ACTOR,
        p_job: JOB,
        p_lease_hash: await leaseHashOf(LEASE),
        p_lease_seconds: SPACE_VARIANT_LEASE_SECONDS
      }
    ]);
    const stop = world(null, { heartbeat: { cancel: true } });
    await expect(
      heartbeatSpaceCatalogVariantJob(stop.deps, { jobId: JOB, leaseToken: LEASE })
    ).resolves.toEqual({ cancel: true });
    await expect(
      completeSpaceCatalogVariantJob(f.deps, {
        jobId: JOB,
        leaseToken: LEASE,
        outcome: 'finalized'
      })
    ).resolves.toEqual({ recorded: true });
    await expect(
      completeSpaceCatalogVariantJob(f.deps, { jobId: JOB, leaseToken: 'short', outcome: 'failed' })
    ).rejects.toMatchObject({ code: 'INVALID_INPUT' });
  });
});
