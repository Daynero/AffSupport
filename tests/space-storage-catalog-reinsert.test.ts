import { describe, expect, it, vi } from 'vitest';
import { TeamFunctionError } from '../supabase/functions/_shared/errors';
import {
  acceptCatalogReinsert,
  catalogReinsertRoute,
  CATALOG_REINSERT_ROUTES,
  parseCatalogReinsertAccept,
  parseCatalogReinsertAccepted,
  parseCatalogReinsertDecline,
  parseCatalogReinsertRead,
  parseCatalogReinsertRegister,
  parseCatalogReinsertVideos,
  readCatalogReinserts,
  registerCatalogReinsert,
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

  it('is four routes of the function', () => {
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
          catalogs: [{ catalogId: CATALOG, lane: 'publication', blocker: 'updating' }],
          candidate: { ...candidate, createdAt: '2026-12-20T01:56:03.238Z' }
        }
      ]
    });
    expect(db.calls[0]!.args).toEqual({ p_team: TEAM, p_actor: ACTOR, p_videos: [VIDEO] });
  });

  it('reads an answer it does not know as INVALID_RESPONSE, never passes it on', () => {
    const video = { videoMaterialId: VIDEO, blocker: null, catalogs: [], candidate: null };
    expect(parseCatalogReinsertVideos({ videos: [video] })).toEqual({ videos: [video] });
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
