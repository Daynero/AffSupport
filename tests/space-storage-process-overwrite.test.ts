import { describe, expect, it, vi } from 'vitest';
import { spaceContentId } from '../packages/shared/src/team/space-storage';
import { spaceMd5Hex } from '../packages/shared/src/team/space-storage-md5';
import type { SpaceListedPart } from '../supabase/functions/_shared/r2-space';
import {
  finalizeProcessOutput,
  parseProcessStartCommand,
  startProcessOutput,
  startSpaceProcess,
  type ProcessDeps
} from '../supabase/functions/space-storage/process';
import type { SpaceUploadBucket } from '../supabase/functions/space-storage/uploads';

/**
 * «Перезаписати оригінал» in an R2 space (owner, 2026-12-07): the compressed output takes its
 * source's place. The edge half — the run binds what it reads and stays in the source's own
 * folder, the output is an ordinary agent upload, a source that moved on fails the run and
 * replaces nothing. The swap itself, the references and the quota are the database's
 * (supabase/tests/database/space-storage-overwrite.test.sql).
 */

const ACTOR = '05734000-0000-4000-8000-000000000002';
const TEAM = '05734000-0000-4000-8000-000000000011';
const ROOT = '05734000-0000-4000-8000-000000000101';
const FOLDER = '05734000-0000-4000-8000-000000000102';
const SOURCE = '05734000-0000-4000-8000-0000000000a1';
const OPERATION = '05734000-0000-4000-8000-0000000000c1';
const UPLOAD = '05734000-0000-4000-8000-0000000000d1';
const SOURCE_CONTENT = 'a'.repeat(64);
const BYTES = new TextEncoder().encode('compressed');
const PART_MD5 = spaceMd5Hex(BYTES);
const TICKET = 't'.repeat(43);

async function outputContentId() {
  const result = await spaceContentId(BYTES.length, [PART_MD5]);
  if (!result.ok) throw new Error('fixture');
  return result.contentId;
}

type Commit = 'swap' | 'source_changed';

function fakeWorld(
  options: {
    admit?: 'session' | 'exists' | 'source_changed';
    commit?: Commit;
    versionOf?: string | null;
    folderNames?: string[];
    inCatalog?: boolean;
  } = {}
) {
  const state = {
    operation: { state: 'running' as 'running' | 'succeeded' | 'failed' },
    upload: null as null | { state: string; r2UploadId: string | null; contentId: string },
    intents: [] as Record<string, unknown>[],
    binds: 0,
    transitions: [] as Record<string, unknown>[],
    finalizes: 0,
    sources: [] as (string | null)[]
  };
  const session = (u: NonNullable<typeof state.upload>) => ({
    kind: 'session',
    uploadId: UPLOAD,
    partBytes: 16 * 1024 * 1024,
    partCount: 1,
    derivativeSlots: [],
    expiresAt: '2026-12-08T00:00:00.000Z',
    state: u.state,
    r2UploadId: u.r2UploadId,
    objectKey: `t/${TEAM}/o/${u.contentId}`,
    declaredContentId: u.contentId,
    declaredBytes: String(BYTES.length),
    objectEtag: null,
    resultMaterialId: null,
    name: 'Clip.mp4',
    contentType: 'video/mp4',
    teamId: TEAM
  });
  const rpc = vi.fn(async (name: string, args: Record<string, unknown>): Promise<unknown> => {
    switch (name) {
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
      case 'service_space_process_source': {
        const destination = (args.p_destination as string | null) ?? ROOT;
        state.sources.push(args.p_destination as string | null);
        return {
          materialId: SOURCE,
          name: 'Clip.mp4',
          category: 'video',
          mimeType: 'video/mp4',
          sizeBytes: '400',
          contentId: SOURCE_CONTENT,
          parentFolderId: FOLDER,
          destinationFolderId: destination,
          childNames:
            destination === FOLDER
              ? (options.folderNames ?? ['Clip.mp4', 'Clip_1.mp4'])
              : ['Elsewhere.mp4']
        };
      }
      case 'service_space_material_in_live_catalog':
        return options.inCatalog === true;
      case 'service_start_team_operation':
        return [{ operation_id: OPERATION, state: 'pending', reused: false }];
      case 'service_set_team_operation_intent':
        state.intents.push(args);
        return true;
      case 'service_bind_space_process_source':
        state.binds += 1;
        return SOURCE_CONTENT;
      case 'service_transition_team_operation':
        state.transitions.push(args);
        if (args.p_state === 'failed') state.operation.state = 'failed';
        return null;
      case 'issue_team_transfer_grant':
        return null;
      case 'consume_team_transfer_grant':
        return [
          {
            operation_id: OPERATION,
            team_id: TEAM,
            actor_id: ACTOR,
            material_id: null,
            destination_folder_id: FOLDER,
            tool_id: 'compressor'
          }
        ];
      case 'service_get_team_operation':
        return [
          {
            operation_id: OPERATION,
            team_id: TEAM,
            kind: 'process',
            state: state.operation.state,
            source_material_id: SOURCE,
            destination_folder_id: FOLDER,
            result_material_id: null,
            expected_name: 'Clip.mp4',
            mime_type: 'video/mp4',
            version_of_material_id: options.versionOf === undefined ? SOURCE : options.versionOf,
            tool_id: 'compressor',
            tool_contract_version: 3
          }
        ];
      case 'service_admit_space_upload': {
        const input = args.p_input as Record<string, unknown>;
        if (options.admit === 'source_changed') throw { message: 'SOURCE_CHANGED' };
        if (options.admit === 'exists') {
          state.upload = {
            state: 'committed',
            r2UploadId: null,
            contentId: String(input.contentId)
          };
          return { kind: 'exists', materialId: SOURCE };
        }
        state.upload ??= { state: 'open', r2UploadId: null, contentId: String(input.contentId) };
        return session(state.upload);
      }
      case 'service_attach_space_upload':
        state.upload!.r2UploadId ??= String(args.p_r2_upload_id);
        return session(state.upload!);
      case 'service_space_upload_session':
        if (state.upload!.state === 'rejected')
          return { kind: 'rejected', state: 'rejected', code: 'SOURCE_CHANGED' };
        return session(state.upload!);
      case 'service_space_process_upload':
        return {
          operationState: state.operation.state,
          teamId: TEAM,
          uploadId: state.upload ? UPLOAD : null,
          uploadState: state.upload?.state ?? null
        };
      case 'service_mark_space_upload_completing':
        state.upload!.state = 'completing';
        return session(state.upload!);
      case 'service_complete_space_upload':
        if (options.commit === 'source_changed') {
          state.upload!.state = 'rejected';
          return { kind: 'rejected', code: 'SOURCE_CHANGED' };
        }
        state.upload!.state = 'committed';
        // The source itself, now on the output's object.
        return {
          id: SOURCE,
          teamId: TEAM,
          parentMaterialId: FOLDER,
          name: 'Clip.mp4',
          kind: 'file',
          lifecycle: 'active',
          materialRevision: '2',
          contentId: state.upload!.contentId,
          sizeBytes: String(BYTES.length),
          mimeType: 'video/mp4'
        };
      case 'service_finalize_space_process_output':
        state.finalizes += 1;
        state.operation.state = 'succeeded';
        return { operationId: OPERATION, state: 'succeeded', materialId: SOURCE, reused: false };
      case 'space_storage_journal_write':
        return true;
      default:
        throw new Error(`unexpected rpc ${name}`);
    }
  });
  return { rpc, state };
}

function fakeBucket(listed: () => SpaceListedPart[]) {
  const calls: string[] = [];
  const bucket: SpaceUploadBucket = {
    createMultipart: vi.fn(async () => {
      calls.push('create');
      return 'r2-upload-1';
    }),
    signPart: vi.fn(async (_key, _uploadId, partNumber, md5) => ({
      partNumber,
      url: `https://acct.r2.cloudflarestorage.com/soty-spaces-beta/x?partNumber=${partNumber}`,
      contentMd5: md5,
      expiresAt: '2026-12-07T00:10:00.000Z'
    })),
    listParts: vi.fn(async () => listed()),
    completeMultipart: vi.fn(async () => {
      calls.push('complete');
      return { etag: '"x-1"' };
    }),
    abortMultipart: vi.fn(async () => {
      calls.push('abort');
    }),
    head: vi.fn(async () => null)
  };
  return { bucket, calls };
}

function deps(rpc: ProcessDeps['rpc'], bucket: SpaceUploadBucket | null, actorId: string | null) {
  return {
    actorId,
    rpc,
    bucket,
    readGrant: null,
    journal: async () => true,
    operationId: '05734000-0000-4000-8000-0000000000ff',
    client: { kind: 'agent', version: '1.8.1+110' },
    ticket: (() => {
      let n = 0;
      return () => `ticket-${++n}-`.padEnd(43, 'x');
    })()
  } satisfies ProcessDeps;
}

const overwriteBody = {
  teamId: TEAM,
  materialId: SOURCE,
  versionOfMaterialId: SOURCE,
  // The page named the space root; an overwrite stays where its source is.
  destinationFolderId: null,
  idempotencyKey: 'process-run-key-0001',
  toolId: 'compressor',
  outputName: 'Clip.mp4',
  conflictMode: 'keep_both',
  agentContractVersion: 1,
  toolContractVersion: 3
};

const outputBody = async () => ({
  operationId: OPERATION,
  ticket: TICKET,
  bytes: BYTES.length,
  contentId: await outputContentId(),
  contentType: 'video/mp4',
  outputUploadProtocolVersion: 3
});

describe('R2 overwrite: /process/start', () => {
  it('opens the run in the source folder, keeps its name, and binds what it reads', async () => {
    const world = fakeWorld();
    await startSpaceProcess(parseProcessStartCommand(overwriteBody), deps(world.rpc, null, ACTOR));
    // Asked about the root first, then about the source's own folder.
    expect(world.state.sources).toEqual([null, FOLDER]);
    const start = world.rpc.mock.calls.find(call => call[0] === 'service_start_team_operation')!;
    expect(start[1]).toMatchObject({
      p_source_material: SOURCE,
      p_destination_folder: FOLDER,
      // The source's own name is its to keep: no "(2)".
      p_reserved_name_key: 'clip.mp4'
    });
    expect(world.state.intents[0]).toMatchObject({
      p_expected_name: 'Clip.mp4',
      p_version_of_material: SOURCE,
      p_tool: 'compressor'
    });
    const order = world.rpc.mock.calls.map(call => call[0]);
    expect(order.indexOf('service_bind_space_process_source')).toBeGreaterThan(
      order.indexOf('service_set_team_operation_intent')
    );
    expect(order.indexOf('service_bind_space_process_source')).toBeLessThan(
      order.indexOf('service_transition_team_operation')
    );
    expect(world.state.binds).toBe(1);
  });

  it('a video a live catalog needs is kept: the run opens as a copy beside it', async () => {
    const world = fakeWorld({ inCatalog: true });
    await startSpaceProcess(parseProcessStartCommand(overwriteBody), deps(world.rpc, null, ACTOR));
    expect(
      world.rpc.mock.calls.find(call => call[0] === 'service_space_material_in_live_catalog')?.[1]
    ).toEqual({ p_team: TEAM, p_material: SOURCE, p_actor: ACTOR });
    // Beside the source, named as the dialog names a copy, with no overwrite intent at all.
    const start = world.rpc.mock.calls.find(call => call[0] === 'service_start_team_operation')!;
    expect(start[1]).toMatchObject({ p_destination_folder: FOLDER });
    expect(world.state.intents[0]).toMatchObject({
      p_expected_name: 'Clip_1 (2).mp4',
      p_version_of_material: null
    });
    expect(world.state.binds).toBe(0);
  });

  it('a name ending that another file holds takes a free name beside it', async () => {
    const world = fakeWorld();
    await startSpaceProcess(
      parseProcessStartCommand({
        ...overwriteBody,
        destinationFolderId: FOLDER,
        outputName: 'Clip_1.mp4'
      }),
      deps(world.rpc, null, ACTOR)
    );
    expect(world.state.sources).toEqual([FOLDER]);
    expect(world.state.intents[0]).toMatchObject({ p_expected_name: 'Clip_1 (2).mp4' });
  });

  it('a copy binds nothing and names no version', async () => {
    const world = fakeWorld();
    await startSpaceProcess(
      parseProcessStartCommand({
        ...overwriteBody,
        versionOfMaterialId: null,
        outputName: 'Clip_1.mp4'
      }),
      deps(world.rpc, null, ACTOR)
    );
    expect(world.state.binds).toBe(0);
    expect(world.state.intents[0]).toMatchObject({ p_version_of_material: null });
  });
});

describe('R2 overwrite: the output', () => {
  it('uploads as an agent output into the source folder and finalizes on the source', async () => {
    const world = fakeWorld();
    const { bucket, calls } = fakeBucket(() => [
      { partNumber: 1, etag: PART_MD5, bytes: BYTES.length }
    ]);
    const d = deps(world.rpc, bucket, null);
    const session = await startProcessOutput(await outputBody(), d);
    expect(session).toMatchObject({ kind: 'session', uploadId: UPLOAD });
    // The intent is re-stated with its version, or the database refuses it.
    expect(world.state.intents.at(-1)).toMatchObject({
      p_version_of_material: SOURCE,
      p_expected_size: BYTES.length
    });
    const admit = world.rpc.mock.calls.find(call => call[0] === 'service_admit_space_upload')!;
    expect(admit[1].p_input).toMatchObject({
      parentMaterialId: FOLDER,
      name: 'Clip.mp4',
      ingress: 'agent_output',
      idempotencyKey: `process_output_${OPERATION}`
    });
    const finalized = await finalizeProcessOutput(
      { operationId: OPERATION, ticket: TICKET, uploadId: UPLOAD },
      d
    );
    expect(finalized).toEqual({
      operationId: OPERATION,
      state: 'succeeded',
      materialId: SOURCE,
      reused: false
    });
    expect(calls).toContain('complete');
    expect(world.state.transitions.some(t => t.p_state === 'failed')).toBe(false);
  });

  it('content the space already holds replaces the source without an upload', async () => {
    const world = fakeWorld({ admit: 'exists' });
    const { bucket, calls } = fakeBucket(() => []);
    const answer = await startProcessOutput(await outputBody(), deps(world.rpc, bucket, null));
    expect(answer).toEqual({ kind: 'exists', uploadId: UPLOAD, materialId: SOURCE });
    expect(calls).toEqual([]);
  });

  it('a source trashed or replaced before the upload fails the run before any byte moves', async () => {
    const world = fakeWorld({ admit: 'source_changed' });
    const { bucket, calls } = fakeBucket(() => []);
    await expect(
      startProcessOutput(await outputBody(), deps(world.rpc, bucket, null))
    ).rejects.toMatchObject({ code: 'SOURCE_CHANGED' });
    expect(calls).toEqual([]);
    expect(world.state.transitions.at(-1)).toMatchObject({
      p_state: 'failed',
      p_error_code: 'SOURCE_CHANGED'
    });
  });

  it('a source that moved on during the upload keeps its bytes: the run fails, nothing is finalized', async () => {
    const world = fakeWorld({ commit: 'source_changed' });
    const { bucket } = fakeBucket(() => [{ partNumber: 1, etag: PART_MD5, bytes: BYTES.length }]);
    const d = deps(world.rpc, bucket, null);
    await startProcessOutput(await outputBody(), d);
    await expect(
      finalizeProcessOutput({ operationId: OPERATION, ticket: TICKET, uploadId: UPLOAD }, d)
    ).rejects.toMatchObject({ code: 'SOURCE_CHANGED' });
    expect(world.state.finalizes).toBe(0);
    expect(world.state.transitions.at(-1)).toMatchObject({
      p_state: 'failed',
      p_error_code: 'SOURCE_CHANGED'
    });
  });

  it('refuses a run whose version is not its own source', async () => {
    const world = fakeWorld({ versionOf: ROOT });
    await expect(
      startProcessOutput(await outputBody(), deps(world.rpc, fakeBucket(() => []).bucket, null))
    ).rejects.toMatchObject({ code: 'WRONG_STATE' });
  });
});
