import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { TeamFunctionError } from '../supabase/functions/_shared/errors';
import {
  emptyTrash,
  mutateMaterials,
  parseMutateCommand,
  parseReadMaterialsCommand,
  parseTrashEmptyCommand,
  readMaterials,
  SPACE_MUTATION_PERMISSION,
  type MutateDeps
} from '../supabase/functions/space-storage/mutate';
import { spaceRpcError } from '../supabase/functions/space-storage/handler';

/**
 * 057 T024 — `/materials/mutate` and `/trash/empty` (T025) against a fake database. The
 * database rules (revisions, cycles, subtree trash, purge queue) are proven in
 * supabase/tests/database/space-storage-mutate.test.sql; here: the command shapes, the role
 * each action asks for, and how a stale revision reaches the client.
 */

const ACTOR = '05724000-0000-4000-8000-000000000001';
const TEAM = '05724000-0000-4000-8000-000000000011';
const ROOT = '05724000-0000-4000-8000-000000000101';
const FILE = '05724000-0000-4000-8000-000000000111';
const FOLDER = '05724000-0000-4000-8000-000000000121';

const material = {
  id: FILE,
  teamId: TEAM,
  parentMaterialId: ROOT,
  name: 'Renamed.png',
  kind: 'file',
  lifecycle: 'active',
  materialRevision: '2',
  contentId: '1'.repeat(64),
  sizeBytes: '100',
  mimeType: 'image/png'
};

function fakeDatabase(answer: (name: string, args: Record<string, unknown>) => unknown) {
  const permissions: string[] = [];
  const rpc = vi.fn(async (name: string, args: Record<string, unknown>) => {
    if (name === 'service_space_storage_context') {
      permissions.push(String(args.p_permission));
      return {
        member: true,
        storageBackend: 'r2',
        storagePilot: true,
        actorPilot: true,
        workspaceAllowed: true,
        archived: false,
        allowed: args.p_permission !== 'delete',
        accessEpoch: '0',
        contentRevision: '4',
        rootMaterialId: ROOT
      };
    }
    return answer(name, args);
  });
  return { rpc, permissions };
}

const deps = (rpc: MutateDeps['rpc']): MutateDeps => ({
  actorId: ACTOR,
  rpc,
  journal: async () => true,
  operationId: '05724000-0000-4000-8000-0000000000ff',
  client: { kind: 'web', version: '1.8.0+110' }
});

describe('commands', () => {
  it('reads every action and refuses what does not fit it', () => {
    expect(
      parseMutateCommand({
        teamId: TEAM,
        action: 'rename',
        materialIds: [FILE],
        name: ' Renamed.png ',
        expectedRevision: '1'
      })
    ).toEqual({
      teamId: TEAM,
      action: 'rename',
      materialIds: [FILE],
      expectedRevisions: { [FILE]: '1' },
      name: 'Renamed.png'
    });
    expect(
      parseMutateCommand({ teamId: TEAM, action: 'create_folder', name: 'A', ensure: true })
    ).toMatchObject({ parentMaterialId: null, ensure: true, materialIds: [] });
    const bad = [
      { teamId: TEAM, action: 'delete', materialIds: [FILE] },
      { teamId: TEAM, action: 'rename', materialIds: [FILE, FOLDER], name: 'x' },
      { teamId: TEAM, action: 'rename', materialIds: [FILE], name: 'a/b' },
      { teamId: TEAM, action: 'move', materialIds: [FILE] },
      { teamId: TEAM, action: 'move', materialIds: [FILE], targetFolderId: 'drive-id' },
      { teamId: TEAM, action: 'trash', materialIds: [] },
      { teamId: TEAM, action: 'trash', materialIds: [FILE, FILE] },
      { teamId: TEAM, action: 'trash', materialIds: Array.from({ length: 101 }, () => FILE) },
      { teamId: TEAM, action: 'rename', materialIds: [FILE], name: 'x', expectedRevision: 1 },
      { teamId: TEAM, action: 'create_folder', name: 'x', materialIds: [FILE] }
    ];
    for (const body of bad) expect(() => parseMutateCommand(body)).toThrow('INVALID_INPUT');
    expect(parseTrashEmptyCommand({ teamId: TEAM })).toEqual({
      teamId: TEAM,
      materialIds: null,
      withCatalogs: []
    });
    expect(
      parseTrashEmptyCommand({ teamId: TEAM, materialIds: [FILE], withCatalogs: [ROOT, ROOT] })
    ).toEqual({ teamId: TEAM, materialIds: [FILE], withCatalogs: [ROOT] });
    for (const withCatalogs of ['x', ['x'], Array.from({ length: 1001 }, () => ROOT)])
      expect(() =>
        parseTrashEmptyCommand({ teamId: TEAM, materialIds: [FILE], withCatalogs })
      ).toThrow('INVALID_INPUT');
    expect(() => parseTrashEmptyCommand({ teamId: TEAM, materialIds: [] })).toThrow(
      'INVALID_INPUT'
    );
  });

  it('asks for the role each action needs, as the Drive routes do', () => {
    expect(SPACE_MUTATION_PERMISSION).toEqual({
      rename: 'edit',
      move: 'edit',
      copy: 'upload',
      create_folder: 'upload',
      trash: 'delete',
      restore: 'delete'
    });
  });
});

describe('mutations', () => {
  it('returns the materials and the new content revision', async () => {
    const db = fakeDatabase(() => ({
      kind: 'ok',
      materials: [material],
      contentRevision: '5'
    }));
    const result = await mutateMaterials(
      parseMutateCommand({
        teamId: TEAM,
        action: 'move',
        materialIds: [FILE],
        targetFolderId: FOLDER
      }),
      deps(db.rpc)
    );
    expect(result).toEqual({ materials: [material], contentRevision: '5' });
    expect(db.permissions).toEqual(['edit']);
    expect(db.rpc).toHaveBeenCalledWith('service_mutate_space_materials', {
      p_actor: ACTOR,
      p_team: TEAM,
      p_input: {
        action: 'move',
        materialIds: [FILE],
        expectedRevisions: {},
        targetFolderId: FOLDER
      }
    });
  });

  it('a stale revision is REVISION_CONFLICT with the current one, and nothing else', async () => {
    const db = fakeDatabase(() => ({
      kind: 'conflict',
      materialId: FILE,
      currentRevision: '2'
    }));
    const error = await mutateMaterials(
      parseMutateCommand({
        teamId: TEAM,
        action: 'rename',
        materialIds: [FILE],
        name: 'Stale',
        expectedRevision: '1'
      }),
      deps(db.rpc)
    ).catch(cause => cause as TeamFunctionError);
    expect((error as TeamFunctionError).code).toBe('REVISION_CONFLICT');
    expect((error as TeamFunctionError).status).toBe(409);
    expect((error as TeamFunctionError).details).toEqual({ currentRevision: '2' });
  });

  it('a role without delete cannot trash, and the database is not asked', async () => {
    const db = fakeDatabase(() => {
      throw new Error('must not be called');
    });
    await expect(
      mutateMaterials(
        parseMutateCommand({ teamId: TEAM, action: 'trash', materialIds: [FILE] }),
        deps(db.rpc)
      )
    ).rejects.toThrow('PERMISSION_DENIED');
    await expect(
      emptyTrash({ teamId: TEAM, materialIds: null, withCatalogs: [] }, deps(db.rpc))
    ).rejects.toThrow('PERMISSION_DENIED');
    expect(db.rpc.mock.calls.map(([name]) => name)).toEqual([
      'service_space_storage_context',
      'service_space_storage_context'
    ]);
  });

  it('a cycle the database refuses is INVALID_INPUT', async () => {
    const db = fakeDatabase(() => {
      throw { message: 'INVALID_INPUT', code: '22023' };
    });
    await expect(
      mutateMaterials(
        parseMutateCommand({
          teamId: TEAM,
          action: 'move',
          materialIds: [FOLDER],
          targetFolderId: FOLDER
        }),
        deps(db.rpc)
      )
    ).rejects.toThrow('INVALID_INPUT');
  });

  it('an answer the contract does not know is not passed on', async () => {
    const db = fakeDatabase(() => ({
      kind: 'ok',
      materials: [{ ...material, kind: 'shortcut' }],
      contentRevision: '5'
    }));
    await expect(
      mutateMaterials(
        parseMutateCommand({
          teamId: TEAM,
          action: 'copy',
          materialIds: [FILE],
          targetFolderId: FOLDER
        }),
        deps(db.rpc)
      )
    ).rejects.toThrow('INVALID_RESPONSE');
  });
});

describe('a trashed catalog does not wait in the trash (20261227220000)', () => {
  // Owner, 2026-12-05: a catalog's videos stop the moment it is trashed, so the row left in the
  // trash was a catalog nobody could bring back. It is deleted for good right after the trash.
  const trashed = { ...material, lifecycle: 'trashed' };
  const world = (counts: Record<string, number> = {}) => {
    const calls: Array<[string, Record<string, unknown>]> = [];
    const rpc = vi.fn(async (name: string, args: Record<string, unknown>) => {
      calls.push([name, args]);
      if (name === 'service_space_storage_context')
        return {
          member: true,
          storageBackend: 'r2',
          storagePilot: true,
          actorPilot: true,
          workspaceAllowed: true,
          archived: false,
          allowed: true,
          accessEpoch: '0',
          contentRevision: '4',
          rootMaterialId: ROOT
        };
      if (
        name === 'service_mutate_space_materials' ||
        name === 'service_delete_space_materials_for_good'
      )
        return { kind: 'ok', materials: [trashed], contentRevision: '5', ...counts };
      throw new Error(`unexpected rpc ${name}`);
    });
    return { rpc, calls };
  };
  const trash = (rpc: MutateDeps['rpc']) =>
    mutateMaterials(
      parseMutateCommand({ teamId: TEAM, action: 'trash', materialIds: [FILE, FOLDER] }),
      deps(rpc)
    );

  it('a trash is one database call: a catalog waits in the trash like everything else', async () => {
    const db = world();
    await expect(trash(db.rpc)).resolves.toEqual({ materials: [trashed], contentRevision: '5' });
    expect(db.calls.map(([name]) => name)).toEqual([
      'service_space_storage_context',
      'service_mutate_space_materials'
    ]);
  });

  it('for good, the catalogs the person was told about travel along, and the counts come back', async () => {
    const db = world({ deleted: 0, untoldCatalogs: 2 });
    await expect(
      mutateMaterials(
        parseMutateCommand({
          teamId: TEAM,
          action: 'trash',
          materialIds: [FILE],
          permanent: true,
          withCatalogs: [FOLDER, FOLDER]
        }),
        deps(db.rpc)
      )
    ).resolves.toMatchObject({ deleted: 0, untoldCatalogs: 2 });
    expect(db.calls.at(-1)![1]).toMatchObject({ p_input: { withCatalogs: [FOLDER] } });
  });

  it('catalogs are named only for a deletion for good, and only as ids', () => {
    const base = { teamId: TEAM, action: 'trash', materialIds: [FILE] };
    expect(() => parseMutateCommand({ ...base, withCatalogs: [FOLDER] })).toThrow();
    expect(() =>
      parseMutateCommand({ ...base, permanent: true, withCatalogs: ['a catalog'] })
    ).toThrow();
    expect(() => parseMutateCommand({ ...base, permanent: true, withCatalogs: FOLDER })).toThrow();
  });

  it('permanent goes to the one database call that skips the trash, and nothing else', async () => {
    const db = world();
    await mutateMaterials(
      parseMutateCommand({ teamId: TEAM, action: 'trash', materialIds: [FILE], permanent: true }),
      deps(db.rpc)
    );
    expect(db.calls.map(([name]) => name)).toEqual([
      'service_space_storage_context',
      'service_delete_space_materials_for_good'
    ]);
  });

  it('permanent is refused for any other action and for a non-boolean', () => {
    expect(() =>
      parseMutateCommand({ teamId: TEAM, action: 'restore', materialIds: [FILE], permanent: true })
    ).toThrow();
    expect(() =>
      parseMutateCommand({ teamId: TEAM, action: 'trash', materialIds: [FILE], permanent: 'yes' })
    ).toThrow();
    expect(
      parseMutateCommand({ teamId: TEAM, action: 'trash', materialIds: [FILE], permanent: false })
    ).not.toHaveProperty('permanent');
  });
});

describe('emptying the trash', () => {
  it('reports what went and what is queued for deletion', async () => {
    let allowDelete = true;
    const rpc = vi.fn(async (name: string, args: Record<string, unknown>) => {
      if (name === 'service_space_storage_context')
        return {
          member: true,
          storageBackend: 'r2',
          storagePilot: false,
          actorPilot: false,
          workspaceAllowed: true,
          archived: false,
          allowed: allowDelete && args.p_permission === 'delete',
          accessEpoch: '0',
          contentRevision: '4',
          rootMaterialId: ROOT
        };
      expect(args).toEqual({
        p_actor: ACTOR,
        p_team: TEAM,
        p_ids: [FILE],
        p_with_catalogs: [ROOT]
      });
      return { deleted: 0, purgesQueued: 0, contentRevision: '6', untoldCatalogs: 1 };
    });
    expect(
      await emptyTrash(
        parseTrashEmptyCommand({
          teamId: TEAM,
          materialIds: [FILE, FILE],
          withCatalogs: [ROOT]
        }),
        deps(rpc)
      )
    ).toEqual({ deleted: 0, purgesQueued: 0, contentRevision: '6', untoldCatalogs: 1 });
    allowDelete = false;
  });
});

describe('emptying the trash when the database is slow', () => {
  const TIMEOUT = { message: 'canceling statement due to statement timeout', code: '57014' };
  const empty = (failures: unknown[]) => {
    const asked = vi.fn();
    const rpc = async (name: string, args: Record<string, unknown>) => {
      if (name === 'service_space_storage_context')
        return {
          member: true,
          storageBackend: 'r2',
          storagePilot: true,
          actorPilot: true,
          workspaceAllowed: true,
          archived: false,
          allowed: true,
          accessEpoch: '0',
          contentRevision: '4',
          rootMaterialId: ROOT
        };
      asked(args);
      const failure = failures.shift();
      // As the function's own client does: the raw error is a coded one before it gets here.
      if (failure) throw spaceRpcError(failure as { message?: unknown; code?: unknown }, name);
      return { deleted: 1, purgesQueued: 0, contentRevision: '6' };
    };
    const done = emptyTrash({ teamId: TEAM, materialIds: null, withCatalogs: [] }, deps(rpc));
    return { done, asked };
  };
  let logged: ReturnType<typeof vi.spyOn>;
  beforeEach(() => {
    logged = vi.spyOn(console, 'error').mockImplementation(() => undefined);
  });
  afterEach(() => logged.mockRestore());

  it('asks once more for a portion the database undid, and says why in the log', async () => {
    const once = empty([TIMEOUT]);
    await expect(once.done).resolves.toMatchObject({ deleted: 1 });
    expect(once.asked).toHaveBeenCalledTimes(2);
    expect(logged).toHaveBeenCalledWith(
      '[space-storage] database call failed',
      'service_empty_space_trash',
      '57014',
      TIMEOUT.message
    );
    const twice = empty([TIMEOUT, TIMEOUT]);
    await expect(twice.done).rejects.toMatchObject({ code: 'STORAGE_UNAVAILABLE' });
    expect(twice.asked).toHaveBeenCalledTimes(2);
  });

  it('does not repeat what may have been done, nor log what an error quotes', async () => {
    const lost = empty([{ message: 'invalid "holiday.mp4" (private.mp4)', code: '08006' }]);
    await expect(lost.done).rejects.toMatchObject({ code: 'STORAGE_UNAVAILABLE' });
    expect(lost.asked).toHaveBeenCalledTimes(1);
    expect(JSON.stringify(logged.mock.calls)).not.toMatch(/holiday|private/u);
  });
});

describe('reading materials not listed yet', () => {
  it('answers snapshots for view, and refuses what the contract does not know', async () => {
    const db = fakeDatabase((name, args) => {
      expect(name).toBe('service_read_space_materials');
      expect(args).toEqual({ p_actor: ACTOR, p_team: TEAM, p_ids: [FILE] });
      return [material];
    });
    expect(
      await readMaterials(
        parseReadMaterialsCommand({ teamId: TEAM, materialIds: [FILE, FILE] }),
        deps(db.rpc)
      )
    ).toEqual({ materials: [material] });
    expect(db.permissions).toEqual(['view']);
    expect(() => parseReadMaterialsCommand({ teamId: TEAM, materialIds: [] })).toThrow(
      'INVALID_INPUT'
    );
    const catalog = { ...material, name: 'Catalog.csv', contentId: null, mimeType: 'text/csv' };
    const catalogDb = fakeDatabase(() => [catalog]);
    await expect(
      readMaterials({ teamId: TEAM, materialIds: [FILE] }, deps(catalogDb.rpc))
    ).resolves.toEqual({ materials: [catalog] });

    const bad = fakeDatabase(() => [{ ...material, contentId: 'invalid' }]);
    await expect(
      readMaterials({ teamId: TEAM, materialIds: [FILE] }, deps(bad.rpc))
    ).rejects.toThrow('INVALID_RESPONSE');
  });
});

describe('a folder too big for the time one call has', () => {
  const context = {
    member: true,
    storageBackend: 'r2',
    storagePilot: true,
    actorPilot: true,
    workspaceAllowed: true,
    archived: false,
    allowed: true,
    accessEpoch: '0',
    contentRevision: '4',
    rootMaterialId: ROOT
  };
  const asked = async (action: 'trash' | 'restore' | 'rename', code: string) => {
    const calls = vi.fn();
    const rpc = async (name: string) => {
      if (name === 'service_space_storage_context') return context;
      calls(name);
      throw spaceRpcError({ message: 'canceling statement due to statement timeout', code }, name);
    };
    const error = await mutateMaterials(
      {
        teamId: TEAM,
        action,
        materialIds: [FOLDER],
        ...(action === 'rename' ? { name: 'b.mp4' } : {})
      } as never,
      deps(rpc as never)
    ).then(
      () => null,
      (cause: TeamFunctionError) => cause
    );
    expect(calls).toHaveBeenCalledTimes(1);
    return error!;
  };
  let logged: ReturnType<typeof vi.spyOn>;
  beforeEach(() => {
    logged = vi.spyOn(console, 'error').mockImplementation(() => undefined);
  });
  afterEach(() => logged.mockRestore());

  it.each(['trash', 'restore'] as const)(
    'says of %s that it was too much, under the code every page knows',
    async action => {
      const error = await asked(action, '57014');
      expect(error).toMatchObject({
        code: 'STORAGE_UNAVAILABLE',
        retryable: false,
        details: { outOfTime: true }
      });
    }
  );

  it('does not say so of a lock not given in time, nor of another action', async () => {
    for (const error of [await asked('trash', '55P03'), await asked('rename', '57014')]) {
      expect(error).toMatchObject({ code: 'STORAGE_UNAVAILABLE', retryable: true });
      expect(error.details).toBeUndefined();
    }
  });
});
