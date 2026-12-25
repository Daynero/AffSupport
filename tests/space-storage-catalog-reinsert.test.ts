import { describe, expect, it, vi } from 'vitest';
import { TeamFunctionError } from '../supabase/functions/_shared/errors';
import {
  acceptCatalogReinsert,
  cancelCatalogVideoSwap,
  catalogReinsertRoute,
  CATALOG_REINSERT_ROUTES,
  parseCatalogReinsertAccept,
  parseCatalogReinsertAccepted,
  parseCatalogReinsertDecline,
  parseCatalogReinsertRead,
  parseCatalogReinsertRegister,
  parseCatalogReinsertVideos,
  parseCatalogVideoSwap,
  parseCatalogVideoSwapCancel,
  parseCatalogVideoSwapped,
  readCatalogReinserts,
  registerCatalogReinsert,
  swapCatalogVideo,
  undoCatalogReinsert,
  type CatalogReinsertDeps
} from '../supabase/functions/space-storage/catalog-reinsert';
import { spaceStorageRouteMatch } from '../supabase/functions/space-storage/handler';

/**
 * 088 wave 3 — `/catalog-reinsert/*` against a fake database. The rules themselves (the exchange,
 * the lanes, the blockers, all or nothing) are proven in
 * supabase/tests/database/catalog-reinsert-*.test.sql; here: the command shapes, the right each
 * route asks first, the answers read strictly, and how a database refusal reaches the page.
 */

const ACTOR = '08820000-0000-4000-8000-000000000001';
const TEAM = '08820000-0000-4000-8000-000000000011';
const VIDEO = '08820000-0000-4000-8000-000000000101';
const CATALOG = '08820000-0000-4000-8000-000000000201';
const OPERATION = '08820000-0000-4000-8000-000000000301';
const CANDIDATE = '08820000-0000-4000-8000-000000000401';
const MADE = '08820000-0000-4000-8000-000000000501';
const OLD_VIDEO = '08820000-0000-4000-8000-000000000601';

interface Context {
  member?: boolean;
  storageBackend?: 'r2' | 'drive';
  allowed?: boolean;
}

function fakeDatabase(
  answer: (name: string, args: Record<string, unknown>) => unknown,
  context: Context = {}
) {
  const permissions: string[] = [];
  const calls: { name: string; args: Record<string, unknown> }[] = [];
  const rpc = vi.fn(async (name: string, args: Record<string, unknown>) => {
    if (name === 'service_space_storage_context') {
      permissions.push(String(args.p_permission));
      return {
        member: context.member ?? true,
        storageBackend: context.storageBackend ?? 'r2',
        storagePilot: false,
        actorPilot: false,
        workspaceAllowed: true,
        archived: false,
        allowed: context.allowed ?? true,
        accessEpoch: '0',
        contentRevision: '4',
        rootMaterialId: null
      };
    }
    calls.push({ name, args });
    return answer(name, args);
  });
  const deps: CatalogReinsertDeps = { actorId: ACTOR, rpc };
  return { deps, permissions, calls };
}

const candidate = {
  id: CANDIDATE,
  state: 'ready',
  resultMaterialId: MADE,
  operationId: OPERATION,
  originCatalogId: CATALOG,
  createdAt: '2026-12-20T01:56:03.238788+00:00',
  copyReady: false
};

describe('commands', () => {
  it('reads register, with and without the candidate it replaces', () => {
    const body = {
      teamId: TEAM,
      videoMaterialId: VIDEO,
      catalogId: CATALOG,
      operationId: OPERATION
    };
    expect(parseCatalogReinsertRegister(body)).toEqual(body);
    expect(parseCatalogReinsertRegister({ ...body, replaces: CANDIDATE })).toEqual({
      ...body,
      replaces: CANDIDATE
    });
    for (const bad of [
      null,
      { ...body, teamId: 'team' },
      { ...body, catalogId: undefined },
      { ...body, replaces: null },
      { ...body, replaces: OPERATION },
      { ...body, extra: true }
    ])
      expect(() => parseCatalogReinsertRegister(bad), JSON.stringify(bad)).toThrow('INVALID_INPUT');
  });

  it('reads one page of videos, each once', () => {
    expect(
      parseCatalogReinsertRead({ teamId: TEAM, videoMaterialIds: [VIDEO, VIDEO, CATALOG] })
    ).toEqual({ teamId: TEAM, videoMaterialIds: [VIDEO, CATALOG] });
    for (const ids of [[], [VIDEO, 'x'], Array.from({ length: 101 }, () => VIDEO), VIDEO])
      expect(() => parseCatalogReinsertRead({ teamId: TEAM, videoMaterialIds: ids })).toThrow(
        'INVALID_INPUT'
      );
  });

  it("takes the old version's name as a file name, never a path", () => {
    expect(
      parseCatalogReinsertAccept({
        teamId: TEAM,
        candidateId: CANDIDATE,
        previousName: ' Clip (before).mp4 '
      })
    ).toEqual({ teamId: TEAM, candidateId: CANDIDATE, previousName: 'Clip (before).mp4' });
    for (const previousName of [
      '',
      '   ',
      'a/b.mp4',
      `clip${String.fromCharCode(10)}.mp4`,
      'x'.repeat(1025),
      7
    ])
      expect(() =>
        parseCatalogReinsertAccept({ teamId: TEAM, candidateId: CANDIDATE, previousName })
      ).toThrow('INVALID_INPUT');
    expect(parseCatalogReinsertDecline({ teamId: TEAM, candidateId: CANDIDATE })).toEqual({
      teamId: TEAM,
      candidateId: CANDIDATE
    });
    expect(() => parseCatalogReinsertDecline({ teamId: TEAM })).toThrow('INVALID_INPUT');
  });

  it('is seven routes of the function', () => {
    for (const route of CATALOG_REINSERT_ROUTES)
      expect(spaceStorageRouteMatch(route)).toEqual({ route, uploadId: null });
    expect(() => spaceStorageRouteMatch('/catalog-reinsert/apply')).toThrow('NOT_FOUND');
  });
});

describe('routes', () => {
  it('asks the process right before anything, then the database with the acting person', async () => {
    const db = fakeDatabase(() => ({ candidateId: CANDIDATE }));
    await expect(
      registerCatalogReinsert(
        { teamId: TEAM, videoMaterialId: VIDEO, catalogId: CATALOG, operationId: OPERATION },
        db.deps
      )
    ).resolves.toEqual({ candidateId: CANDIDATE });
    expect(db.permissions).toEqual(['process']);
    expect(db.calls).toEqual([
      {
        name: 'service_register_catalog_reinsert',
        args: {
          p_team: TEAM,
          p_actor: ACTOR,
          p_video: VIDEO,
          p_catalog: CATALOG,
          p_operation: OPERATION,
          p_replaces: null
        }
      }
    ]);
  });

  it('never reaches the database for a member who may not, or a Drive space', async () => {
    for (const [context, code] of [
      [{ allowed: false }, 'PERMISSION_DENIED'],
      [{ member: false }, 'PERMISSION_DENIED'],
      [{ storageBackend: 'drive' }, 'STORAGE_BACKEND_MISMATCH']
    ] as const) {
      const db = fakeDatabase(() => ({ state: 'declined' }), context);
      await expect(
        catalogReinsertRoute(
          '/catalog-reinsert/decline',
          { teamId: TEAM, candidateId: CANDIDATE },
          db.deps
        )
      ).rejects.toMatchObject({ code });
      expect(db.calls).toEqual([]);
    }
  });

  it('answers read with the catalogs, their lanes and blockers, and the candidate', async () => {
    const db = fakeDatabase(() => ({
      videos: [
        {
          videoMaterialId: VIDEO,
          blocker: null,
          catalogs: [{ catalogId: CATALOG, lane: 'publication', blocker: 'updating' }],
          candidate
        }
      ]
    }));
    await expect(
      readCatalogReinserts({ teamId: TEAM, videoMaterialIds: [VIDEO] }, db.deps)
    ).resolves.toEqual({
      videos: [
        {
          videoMaterialId: VIDEO,
          blocker: null,
          catalogs: [{ catalogId: CATALOG, lane: 'publication', blocker: 'updating', swap: null }],
          candidate: { ...candidate, createdAt: '2026-12-20T01:56:03.238Z', undone: false },
          undo: null
        }
      ],
      swap: false
    });
    expect(db.calls[0]!.args).toEqual({ p_team: TEAM, p_actor: ACTOR, p_videos: [VIDEO] });
  });

  it('reads an answer it does not know as INVALID_RESPONSE, never passes it on', () => {
    const video = { videoMaterialId: VIDEO, blocker: null, catalogs: [], candidate: null };
    expect(parseCatalogReinsertVideos({ videos: [video] })).toEqual({
      videos: [{ ...video, undo: null }],
      swap: false
    });
    for (const bad of [
      null,
      { videos: [{ ...video, blocker: 'busy' }] },
      { videos: [{ ...video, catalogs: [{ catalogId: CATALOG, lane: 'later', blocker: null }] }] },
      { videos: [{ ...video, candidate: { ...candidate, state: 'declined' } }] },
      { videos: [{ ...video, candidate: { ...candidate, copyReady: 'yes' } }] },
      { videos: [{ ...video, candidate: { ...candidate, createdAt: 'yesterday' } }] }
    ])
      expect(() => parseCatalogReinsertVideos(bad), JSON.stringify(bad)).toThrow(
        'INVALID_RESPONSE'
      );
  });

  it("answers a blocked accept as a value with every blocker, a catalog's or the video's", async () => {
    const blocked = {
      state: 'blocked',
      blockers: [
        { catalogId: null, blocker: 'creating' },
        { catalogId: CATALOG, blocker: 'publication' }
      ]
    };
    const db = fakeDatabase(() => blocked);
    await expect(
      acceptCatalogReinsert(
        { teamId: TEAM, candidateId: CANDIDATE, previousName: 'Clip (before).mp4' },
        db.deps
      )
    ).resolves.toEqual(blocked);
    expect(db.calls[0]).toEqual({
      name: 'service_accept_catalog_reinsert',
      args: {
        p_team: TEAM,
        p_actor: ACTOR,
        p_candidate: CANDIDATE,
        p_previous_name: 'Clip (before).mp4'
      }
    });
    expect(
      parseCatalogReinsertAccepted({
        state: 'accepted',
        lanes: [{ catalogId: CATALOG, lane: 'round' }]
      })
    ).toEqual({ state: 'accepted', lanes: [{ catalogId: CATALOG, lane: 'round' }] });
    for (const bad of [
      { state: 'blocked', blockers: [] },
      { state: 'blocked', blockers: [{ catalogId: CATALOG, blocker: 'busy' }] },
      { state: 'accepted', lanes: [{ catalogId: CATALOG, lane: 'now' }] },
      { state: 'applied' }
    ])
      expect(() => parseCatalogReinsertAccepted(bad), JSON.stringify(bad)).toThrow(
        'INVALID_RESPONSE'
      );
  });

  it("turns the database's refusals into the codes the page knows", async () => {
    for (const [message, code, retryable] of [
      ['SOURCE_CHANGED', 'SOURCE_CHANGED', false],
      ['WRONG_STATE', 'WRONG_STATE', false],
      ['NOT_FOUND', 'NOT_FOUND', false],
      ['STORAGE_QUOTA_EXCEEDED', 'STORAGE_QUOTA_EXCEEDED', false],
      ['VIDEO_R2_UNSUPPORTED_FORMAT', 'VIDEO_R2_UNSUPPORTED_FORMAT', false],
      ['PROCESS_RESULT_UNCERTAIN', 'PROCESS_RESULT_UNCERTAIN', false],
      ['canceling statement due to statement timeout', 'STORAGE_UNAVAILABLE', true]
    ] as const) {
      const db = fakeDatabase(() => {
        throw { message, code: 'P0001' };
      });
      const failure = await acceptCatalogReinsert(
        { teamId: TEAM, candidateId: CANDIDATE, previousName: 'Clip (before).mp4' },
        db.deps
      ).catch((error: unknown) => error);
      expect(failure, message).toBeInstanceOf(TeamFunctionError);
      expect(failure).toMatchObject({ code, retryable });
    }
  });

  it('reads swap commands strictly', () => {
    const body = {
      teamId: TEAM,
      catalogId: CATALOG,
      videoMaterialId: VIDEO,
      expectedVideoMaterialId: OLD_VIDEO
    };
    expect(parseCatalogVideoSwap(body)).toEqual(body);
    for (const bad of [
      null,
      { ...body, teamId: 'team' },
      { ...body, catalogId: undefined },
      { ...body, videoMaterialId: 'x' },
      { ...body, expectedVideoMaterialId: null },
      { ...body, expectedVideoMaterialId: VIDEO },
      { ...body, catalogId: VIDEO },
      { ...body, catalogId: OLD_VIDEO },
      { ...body, extra: true }
    ])
      expect(() => parseCatalogVideoSwap(bad), JSON.stringify(bad)).toThrow('INVALID_INPUT');
  });

  it('swaps through the database with the acting person, after the process right', async () => {
    const db = fakeDatabase(() => ({ state: 'accepted', lane: 'publication' }));
    await expect(
      catalogReinsertRoute(
        '/catalog-reinsert/swap',
        {
          teamId: TEAM,
          catalogId: CATALOG,
          videoMaterialId: VIDEO,
          expectedVideoMaterialId: OLD_VIDEO
        },
        db.deps
      )
    ).resolves.toEqual({ state: 'accepted', lane: 'publication' });
    expect(db.permissions).toEqual(['process']);
    expect(db.calls).toEqual([
      {
        name: 'service_swap_catalog_video',
        args: {
          p_team: TEAM,
          p_actor: ACTOR,
          p_catalog: CATALOG,
          p_video: VIDEO,
          p_expected_video: OLD_VIDEO
        }
      }
    ]);
  });

  it('answers a blocked swap as a value, and reads nothing else', async () => {
    const command = {
      teamId: TEAM,
      catalogId: CATALOG,
      videoMaterialId: VIDEO,
      expectedVideoMaterialId: OLD_VIDEO
    };
    const blocked = fakeDatabase(() => ({ state: 'blocked', blocker: 'updating' }));
    await expect(swapCatalogVideo(command, blocked.deps)).resolves.toEqual({
      state: 'blocked',
      blocker: 'updating'
    });
    expect(parseCatalogVideoSwapped({ state: 'accepted', lane: 'round' })).toEqual({
      state: 'accepted',
      lane: 'round'
    });
    for (const bad of [
      null,
      {},
      { state: 'accepted' },
      { state: 'accepted', lane: 'now' },
      { state: 'blocked' },
      { state: 'blocked', blocker: 'busy' },
      { state: 'blocked', blockers: [{ catalogId: null, blocker: 'updating' }] },
      { state: 'applied', lane: 'round' }
    ]) {
      const db = fakeDatabase(() => bad);
      await expect(swapCatalogVideo(command, db.deps), JSON.stringify(bad)).rejects.toMatchObject({
        code: 'INVALID_RESPONSE'
      });
    }
  });

  it("turns the database's swap refusals into the same codes as accept", async () => {
    const command = {
      teamId: TEAM,
      catalogId: CATALOG,
      videoMaterialId: VIDEO,
      expectedVideoMaterialId: OLD_VIDEO
    };
    for (const [message, code, retryable] of [
      ['NOT_FOUND', 'NOT_FOUND', false],
      ['SOURCE_CHANGED', 'SOURCE_CHANGED', false],
      ['WRONG_STATE', 'WRONG_STATE', false],
      ['INVALID_INPUT', 'INVALID_INPUT', false],
      ['VIDEO_R2_DISABLED', 'VIDEO_R2_DISABLED', false],
      ['STORAGE_QUOTA_EXCEEDED', 'STORAGE_QUOTA_EXCEEDED', false],
      ['canceling statement due to statement timeout', 'STORAGE_UNAVAILABLE', true]
    ] as const) {
      const db = fakeDatabase(() => {
        throw { message, code: 'P0001' };
      });
      const failure = await swapCatalogVideo(command, db.deps).catch((error: unknown) => error);
      expect(failure, message).toBeInstanceOf(TeamFunctionError);
      expect(failure).toMatchObject({ code, retryable });
    }
  });

  it('a «Replace» the database did not answer is asked once more, and only once', async () => {
    // What the entry's `rpc` throws for a cancelled statement, and what PostgREST itself says.
    const mapped = new TeamFunctionError('STORAGE_UNAVAILABLE', { retryable: true });
    const raw = { message: 'canceling statement due to statement timeout', code: '57014' };
    const swap = {
      teamId: TEAM,
      catalogId: CATALOG,
      videoMaterialId: MADE,
      expectedVideoMaterialId: VIDEO
    };
    const accept = { teamId: TEAM, candidateId: CANDIDATE, previousName: 'TR 7.mp4' };
    const answers = {
      service_swap_catalog_video: { state: 'accepted', lane: 'round' },
      service_accept_catalog_reinsert: { state: 'accepted', lanes: [] }
    } as const;
    const press = (db: ReturnType<typeof fakeDatabase>, name: keyof typeof answers) =>
      name === 'service_swap_catalog_video'
        ? swapCatalogVideo(swap, db.deps)
        : acceptCatalogReinsert(accept, db.deps);

    for (const name of Object.keys(answers) as (keyof typeof answers)[]) {
      for (const cancelled of [mapped, raw]) {
        // Once unanswered: the second call answers, with the same arguments.
        let asked = 0;
        const second = fakeDatabase(() => {
          asked += 1;
          if (asked === 1) throw cancelled;
          return answers[name];
        });
        await expect(press(second, name), name).resolves.toMatchObject({ state: 'accepted' });
        expect(second.calls.map(call => call.name)).toEqual([name, name]);
        expect(second.calls[1]!.args).toEqual(second.calls[0]!.args);

        // Unanswered twice: the person is told, and may press again.
        const never = fakeDatabase(() => {
          throw cancelled;
        });
        await expect(press(never, name), name).rejects.toMatchObject({
          code: 'STORAGE_UNAVAILABLE',
          retryable: true
        });
        expect(never.calls).toHaveLength(2);
      }

      // A refusal is an answer: nothing is asked twice.
      const refused = fakeDatabase(() => {
        throw { message: 'WRONG_STATE', code: 'P0001' };
      });
      await expect(press(refused, name), name).rejects.toMatchObject({ code: 'WRONG_STATE' });
      expect(refused.calls).toHaveLength(1);
    }
  });

  it("reads the swap flag and each catalog's latest swap, strictly", async () => {
    const record = {
      id: '08820000-0000-4000-8000-000000000701',
      state: 'accepted',
      fromMaterialId: OLD_VIDEO,
      fromName: 'Old.mp4',
      toMaterialId: VIDEO,
      acceptedAt: '2026-12-20T01:56:03.238788+00:00'
    };
    const entry = (swap?: unknown) => ({
      videoMaterialId: VIDEO,
      blocker: null,
      catalogs: [
        {
          catalogId: CATALOG,
          lane: 'round',
          blocker: null,
          ...(swap === undefined ? {} : { swap })
        }
      ],
      candidate: null
    });
    const read = (value: unknown) => parseCatalogReinsertVideos(value);
    const withRecord = read({ videos: [entry(record)], swap: true });
    expect(withRecord.swap).toBe(true);
    expect(withRecord.videos[0]!.catalogs[0]!.swap).toEqual({
      ...record,
      acceptedAt: '2026-12-20T01:56:03.238Z',
      cancelable: false
    });
    // Only an explicit yes lets the page offer the cancel.
    const cancelable = (value: unknown) =>
      read({ videos: [entry({ ...record, cancelable: value })], swap: true }).videos[0]!
        .catalogs[0]!.swap!.cancelable;
    expect(cancelable(true)).toBe(true);
    expect(cancelable('yes')).toBe(false);
    expect(
      read({
        videos: [entry({ ...record, fromMaterialId: null, fromName: null, state: 'lapsed' })],
        swap: true
      }).videos[0]!.catalogs[0]!.swap
    ).toMatchObject({ fromMaterialId: null, fromName: null, state: 'lapsed' });
    // An older database sends neither the flag nor the field.
    const older = read({ videos: [entry()] });
    expect(older.swap).toBe(false);
    expect(older.videos[0]!.catalogs[0]!.swap).toBeNull();
    expect(read({ videos: [entry(null)], swap: true }).videos[0]!.catalogs[0]!.swap).toBeNull();
    expect(read({ videos: [entry()], swap: 'yes' }).swap).toBe(false);
    for (const bad of [
      'swap',
      { ...record, state: 'done' },
      { ...record, id: 'x' },
      { ...record, fromMaterialId: 'x' },
      { ...record, fromName: 7 },
      { ...record, toMaterialId: null },
      { ...record, acceptedAt: 'yesterday' }
    ])
      expect(() => read({ videos: [entry(bad)], swap: true }), JSON.stringify(bad)).toThrow(
        'INVALID_RESPONSE'
      );
  });

  it('reads the way back of a video, strictly when it is there', () => {
    const video = { videoMaterialId: VIDEO, blocker: null, catalogs: [], candidate: null };
    const read = (value: object) =>
      parseCatalogReinsertVideos({ videos: [{ ...video, ...value }] }).videos[0]!;
    const undo = { candidateId: CANDIDATE, acceptedAt: '2026-12-20T01:56:03.238788+00:00' };
    expect(read({ undo }).undo).toEqual({ ...undo, acceptedAt: '2026-12-20T01:56:03.238Z' });
    expect(read({ undo: null }).undo).toBeNull();
    expect(read({}).undo).toBeNull();
    expect(read({ candidate: { ...candidate, undone: true } }).candidate!.undone).toBe(true);
    for (const bad of [
      'undo',
      { ...undo, candidateId: 'x' },
      { candidateId: CANDIDATE },
      { ...undo, acceptedAt: 'yesterday' }
    ])
      expect(() => read({ undo: bad }), JSON.stringify(bad)).toThrow('INVALID_RESPONSE');
  });

  it('undoes through the database with the acting person, and answers as accept does', async () => {
    const accepted = { state: 'accepted', lanes: [{ catalogId: CATALOG, lane: 'round' }] };
    const db = fakeDatabase(() => accepted);
    const body = { teamId: TEAM, candidateId: CANDIDATE, previousName: 'Clip (inserts).mp4' };
    await expect(catalogReinsertRoute('/catalog-reinsert/undo', body, db.deps)).resolves.toEqual(
      accepted
    );
    expect(db.permissions).toEqual(['process']);
    expect(db.calls).toEqual([
      {
        name: 'service_undo_catalog_reinsert',
        args: {
          p_team: TEAM,
          p_actor: ACTOR,
          p_candidate: CANDIDATE,
          p_previous_name: 'Clip (inserts).mp4'
        }
      }
    ]);
    const blocked = {
      state: 'blocked',
      blockers: [{ catalogId: CATALOG, blocker: 'publication' }]
    };
    await expect(undoCatalogReinsert(body, fakeDatabase(() => blocked).deps)).resolves.toEqual(
      blocked
    );
  });

  it('cancels a swap through the database, and answers as the swap does', async () => {
    const body = { teamId: TEAM, catalogId: CATALOG, swapId: CANDIDATE };
    expect(parseCatalogVideoSwapCancel(body)).toEqual(body);
    for (const bad of [
      null,
      { ...body, swapId: 'x' },
      { ...body, catalogId: undefined },
      { ...body, extra: true }
    ])
      expect(() => parseCatalogVideoSwapCancel(bad), JSON.stringify(bad)).toThrow('INVALID_INPUT');
    const db = fakeDatabase(() => ({ state: 'accepted', lane: 'round' }));
    await expect(
      catalogReinsertRoute('/catalog-reinsert/swap-cancel', body, db.deps)
    ).resolves.toEqual({ state: 'accepted', lane: 'round' });
    expect(db.permissions).toEqual(['process']);
    expect(db.calls).toEqual([
      {
        name: 'service_cancel_catalog_video_swap',
        args: { p_team: TEAM, p_actor: ACTOR, p_catalog: CATALOG, p_swap: CANDIDATE }
      }
    ]);
    const held = fakeDatabase(() => ({ state: 'blocked', blocker: 'updating' }));
    await expect(cancelCatalogVideoSwap(body, held.deps)).resolves.toEqual({
      state: 'blocked',
      blocker: 'updating'
    });
  });

  it('answers decline only as declined', async () => {
    const declined = fakeDatabase(() => ({ state: 'declined' }));
    await expect(
      catalogReinsertRoute(
        '/catalog-reinsert/decline',
        { teamId: TEAM, candidateId: CANDIDATE },
        declined.deps
      )
    ).resolves.toEqual({ state: 'declined' });
    const odd = fakeDatabase(() => ({ state: 'accepted' }));
    await expect(
      catalogReinsertRoute(
        '/catalog-reinsert/decline',
        { teamId: TEAM, candidateId: CANDIDATE },
        odd.deps
      )
    ).rejects.toMatchObject({ code: 'INVALID_RESPONSE' });
  });

  it('parses before it asks: a bad body never reaches the database', async () => {
    const db = fakeDatabase(() => null);
    await expect(
      catalogReinsertRoute(
        '/catalog-reinsert/accept',
        { teamId: TEAM, candidateId: CANDIDATE },
        db.deps
      )
    ).rejects.toMatchObject({ code: 'INVALID_INPUT' });
    expect(db.permissions).toEqual([]);
  });
});
