import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { describe, expect, it, vi } from 'vitest';
import {
  importSpaceReadGrantKey,
  verifySpaceReadGrant
} from '../packages/shared/src/team/space-read-grant';
import { spaceContentId } from '../packages/shared/src/team/space-storage';
import { TeamFunctionError } from '../supabase/functions/_shared/errors';
import { replyTo } from '../supabase/functions/space-folder/answers';
import {
  BUSY_REPEATS,
  handleSpaceFolder,
  MAX_CHECKED_SPACES
} from '../supabase/functions/space-folder/handler';
import {
  HOST_HASH_HEADER,
  SpaceFolderDatabaseError,
  type SpaceFolderBucket,
  type SpaceFolderDeps
} from '../supabase/functions/space-folder/request';
import { MAX_TRASHED_ITEMS } from '../supabase/functions/space-folder/trash';
import { FakeR2 } from './space-folder-db/fake-r2.mjs';

/**
 * The edge function `space-folder` against a fake database. The rules themselves are proven in
 * tests/space-folder-db; here: the form of a request, the translation of every answer into HTTP, and
 * that a secret never leaves.
 */

const sha256 = (text: string) => createHash('sha256').update(text).digest('hex');
const TOKEN = 'folder-token-'.padEnd(64, 'a');
const HOST = sha256('this hardware');
const NEXT = sha256('the next token');
const CHANNEL = `space-folder:${'c'.repeat(64)}`;
const PERSON = '00000000-0000-4000-8000-000000000001';
const TEAM = '00000000-0000-4000-8000-000000000011';
const EPOCH = '00000000-0000-4000-8000-0000000000e1';
const FILE = '00000000-0000-4000-8000-0000000000f1';
const PAGE = 'https://soty.example';
const UPLOAD = '00000000-0000-4000-8000-0000000000b1';
const MIB = 1024 * 1024;
const md5 = (text: string) => createHash('md5').update(text).digest('hex');
/** A file of 40 MiB: two whole parts and a rest. */
const PARTS = [16, 16, 8].map((size, index) => ({
  n: index + 1,
  md5: md5(`part ${index + 1}`),
  bytes: size * MIB
}));
const made = await spaceContentId(
  40 * MIB,
  PARTS.map(part => part.md5)
);
if (!made.ok) throw new Error(made.reason);
const CONTENT = made.contentId;
const KEY = `t/${TEAM}/o/${CONTENT}`;
const GRANT_KEY = await importSpaceReadGrantKey(new Uint8Array(32).fill(7));

const failure = (code: 'NOT_FOUND' | 'RATE_LIMITED' | 'STORAGE_UNAVAILABLE', retryable = false) =>
  new TeamFunctionError(code, { retryable });
const newR2 = () => new FakeR2(failure);

type Answer = unknown | ((name: string, args: Record<string, unknown>) => unknown);

function setup(answer: Answer, overrides: Partial<SpaceFolderDeps> = {}) {
  const rpc = vi.fn(async (name: string, args: Record<string, unknown>) =>
    typeof answer === 'function' ? answer(name, args) : answer
  );
  const log = vi.fn<(entry: Record<string, unknown>) => void>();
  const pause = vi.fn(async () => undefined);
  const deps: SpaceFolderDeps = {
    rpc,
    person: async () => PERSON,
    cors: request =>
      request.headers.get('origin') === PAGE ? { 'access-control-allow-origin': PAGE } : null,
    pause,
    log,
    bucket: () => newR2() as unknown as SpaceFolderBucket,
    grants: async () => ({
      environment: 'dev',
      keyVersion: 1,
      key: GRANT_KEY,
      filesOrigin: 'https://files.example'
    }),
    ...overrides
  };
  return { rpc, log, pause, ask: (request: Request) => handleSpaceFolder(request, deps) };
}

const url = (path: string) => `https://edge.example/space-folder${path}`;
const program = { authorization: `Bearer ${TOKEN}`, [HOST_HASH_HEADER]: HOST };
const get = (path: string, headers: Record<string, string> = program) =>
  new Request(url(path), { headers });
const post = (path: string, body?: unknown, headers: Record<string, string> = program) =>
  new Request(url(path), {
    method: 'POST',
    headers,
    body: body === undefined ? undefined : typeof body === 'string' ? body : JSON.stringify(body)
  });
const opening = { team: TEAM, installation: 'installation-1', hostHash: HOST, tokenHash: NEXT };
const leaving = { installation: opening.installation, hostHash: HOST };
const OP = '00000000-0000-4000-8000-0000000000a1';
const making = { op: OP, parent: TEAM, name: 'New folder' };
const asked = { token: TOKEN, epoch: EPOCH, seq: 7, channelHash: sha256(CHANNEL) };

const uploading = {
  op: OP,
  parent: TEAM,
  name: 'Plan.TXT',
  size: 40 * MIB,
  contentId: CONTENT,
  contentType: 'Text/Plain; charset=utf-8',
  savedAt: '2026-12-23T15:04:05'
};
const throwing = {
  op: OP,
  epoch: EPOCH,
  group: 'gesture-1',
  items: [{ id: FILE, seen: 7, baseContentV: CONTENT }]
};
/** As many rows as asked for, each with a number of its own. */
const rows = (length: number) =>
  Array.from({ length }, (_, index) => `${FILE.slice(0, -4)}${String(index).padStart(4, '0')}`);
const signing = { id: UPLOAD, parts: PARTS.map(part => ({ n: part.n, md5: part.md5 })) };

/** Every request of the program that can be asked with a pass. */
const REQUESTS: [string, () => Request][] = [
  ['/snapshot', () => get('/snapshot')],
  ['/changes', () => get(`/changes?epoch=${EPOCH}&since=7`)],
  ['/folders', () => post('/folders', making)],
  ['/items/update', () => post('/items/update', { op: OP, id: FILE, name: 'b.txt' })],
  ['/items/trash', () => post('/items/trash', throwing)],
  ['/items/restore', () => post('/items/restore', { op: OP, group: 'gesture-1' })],
  ['/uploads', () => post('/uploads', uploading)],
  ['/uploads/parts', () => post('/uploads/parts', signing)],
  ['/uploads/complete', () => post('/uploads/complete', { id: UPLOAD })],
  ['/uploads/abort', () => post('/uploads/abort', { id: UPLOAD })],
  ['/download', () => post('/download', { id: FILE, contentV: CONTENT })],
  ['/token/renew', () => post('/token/renew', { tokenHash: NEXT })],
  ['/unmount', () => post('/unmount')]
];

describe('space-folder: the answers of the database in HTTP', () => {
  it.each([
    [{ kind: 'ok', seq: 7 }, 200, { seq: 7 }],
    [{ kind: 'unknown' }, 401, { error: 'UNAUTHORIZED' }],
    [{ kind: 'unknown', expired: true }, 401, { error: 'UNAUTHORIZED' }],
    [
      { kind: 'closed', reason: 'RIGHT_LOST' },
      403,
      { error: 'MOUNT_CLOSED', reason: 'RIGHT_LOST' }
    ],
    // Of which history it was told: after a database was restored from a copy it is another one.
    [
      { kind: 'closed', reason: 'RIGHT_LOST', epoch: EPOCH },
      403,
      { error: 'MOUNT_CLOSED', reason: 'RIGHT_LOST', epoch: EPOCH }
    ],
    [
      { kind: 'refused', reason: 'RIGHT_LOST', epoch: EPOCH },
      403,
      { error: 'RIGHT_LOST', epoch: EPOCH }
    ],
    [
      { kind: 'refused', reason: 'FOLDER_OFF', epoch: EPOCH },
      403,
      { error: 'FOLDER_OFF', epoch: EPOCH }
    ],
    [{ kind: 'unknown', epoch: EPOCH }, 401, { error: 'UNAUTHORIZED' }],
    [{ kind: 'refused', reason: 'RIGHT_LOST' }, 403, { error: 'RIGHT_LOST' }],
    [{ kind: 'refused', reason: 'FOLDER_OFF' }, 403, { error: 'FOLDER_OFF' }],
    [{ kind: 'refused', reason: 'SPACE_BLOCKED' }, 409, { error: 'SPACE_BLOCKED' }],
    [{ kind: 'refused', reason: 'TOKEN_USED' }, 409, { error: 'TOKEN_USED' }],
    [{ kind: 'refused', reason: 'BAD_NAME' }, 400, { error: 'BAD_NAME' }],
    [{ kind: 'refused', reason: 'TOO_DEEP' }, 400, { error: 'TOO_DEEP' }],
    [{ kind: 'refused', reason: 'GONE' }, 404, { error: 'GONE' }],
    [{ kind: 'refused', reason: 'PARENT_GONE' }, 404, { error: 'PARENT_GONE' }],
    [{ kind: 'refused', reason: 'CYCLE' }, 409, { error: 'CYCLE' }],
    [{ kind: 'refused', reason: 'OP_REUSED' }, 409, { error: 'OP_REUSED' }],
    [
      { kind: 'refused', reason: 'VERSION_CHANGED', item: { id: FILE, metaV: 3 } },
      409,
      { error: 'VERSION_CHANGED', item: { id: FILE, metaV: 3 } }
    ],
    [
      {
        kind: 'refused',
        reason: 'NO_DELETE',
        item: FILE,
        refused: [{ id: TEAM, error: 'NO_DELETE' }]
      },
      403,
      { error: 'NO_DELETE', item: FILE, refused: [{ id: TEAM, error: 'NO_DELETE' }] }
    ],
    [
      { kind: 'refused', reason: 'IN_USE', catalogs: [{ id: TEAM, name: 'Spring' }] },
      409,
      { error: 'IN_USE', catalogs: [{ id: TEAM, name: 'Spring' }] }
    ],
    [
      { kind: 'refused', reason: 'CHANGED_SINCE', item: { id: FILE, seq: 9 } },
      409,
      { error: 'CHANGED_SINCE', item: { id: FILE, seq: 9 } }
    ],
    [
      { kind: 'refused', reason: 'CONFIRM_MANY', files: 10 },
      409,
      { error: 'CONFIRM_MANY', files: 10 }
    ],
    [{ kind: 'refused', reason: 'BAD_UPLOAD' }, 400, { error: 'BAD_UPLOAD' }],
    [
      { kind: 'refused', reason: 'QUOTA', need: 9, free: 0, team: TEAM },
      409,
      { error: 'QUOTA', need: 9, free: 0 }
    ],
    [{ kind: 'refused', reason: 'TOO_LARGE', max: 5 }, 409, { error: 'TOO_LARGE', max: 5 }],
    [
      { kind: 'refused', reason: 'PARTS_MISSING', have: [] },
      409,
      { error: 'PARTS_MISSING', have: [] }
    ],
    [{ kind: 'refused', reason: 'UPLOAD_DONE' }, 409, { error: 'UPLOAD_DONE' }],
    [{ kind: 'refused', reason: 'UPLOAD_EXPIRED' }, 409, { error: 'UPLOAD_EXPIRED' }],
    [{ kind: 'refused', reason: 'UPLOAD_GONE' }, 404, { error: 'UPLOAD_GONE' }],
    [{ kind: 'refused', reason: 'CHECKSUM' }, 422, { error: 'CHECKSUM' }],
    [{ kind: 'expired', epoch: EPOCH, seq: 9 }, 410, { error: 'CURSOR_EXPIRED', epoch: EPOCH }],
    [{ kind: 'busy' }, 429, { error: 'BUSY' }]
  ])('%j is %i', (answer, status, body) => {
    expect(replyTo(answer)).toMatchObject({ status });
    expect(replyTo(answer).body).toEqual(body);
  });

  // A 401 or a 403 by mistake costs the person a sign-in or the files of the folder.
  it.each([
    null,
    undefined,
    [],
    'ok',
    {},
    { kind: 'forbidden' },
    { kind: 'closed' },
    { kind: 'refused' },
    { kind: 'refused', reason: 'SOMETHING_NEW' },
    { kind: 'refused', reason: 'constructor' },
    { kind: 'expired' }
  ])('%j is not understood, so it is a 500', answer => {
    expect(replyTo(answer)).toMatchObject({ status: 500, body: { error: 'INTERNAL' } });
  });

  it.each(REQUESTS)('%s says every refusal with its code and `error`', async (route, request) => {
    for (const [answer, status] of [
      [{ kind: 'unknown' }, 401],
      [{ kind: 'refused', reason: 'RIGHT_LOST' }, 403],
      [{ kind: 'refused', reason: 'SPACE_BLOCKED' }, 409],
      [{ kind: 'surprise' }, 500]
    ] as const) {
      const response = await setup(answer).ask(request());
      expect(response.status, route).toBe(status);
      expect(await response.json()).toHaveProperty('error');
      expect(response.headers.get('cache-control')).toBe('no-store');
    }
  });

  it('says that the computer has left with a 200, and all the others with a 403', async () => {
    const closed = { kind: 'closed', reason: 'UNMOUNTED', epoch: EPOCH };
    for (const [route, request] of REQUESTS) {
      const response = await setup(closed).ask(request());
      const left = route === '/unmount';
      expect(response.status, route).toBe(left ? 200 : 403);
      expect(await response.json()).toEqual(
        left
          ? { reason: 'UNMOUNTED' }
          : { error: 'MOUNT_CLOSED', reason: 'UNMOUNTED', epoch: EPOCH }
      );
    }
  });
});

describe('space-folder: requests of the program', () => {
  it('sends the hash of the token and of the hardware, never the token', async () => {
    const pass = { p_token_hash: sha256(TOKEN), p_host_hash: HOST };
    const expected: Record<string, [string, Record<string, unknown>]> = {
      '/snapshot': ['service_space_folder_snapshot', { ...pass, p_after: null, p_cursor: null }],
      '/changes': [
        'service_space_folder_changes',
        { ...pass, p_epoch: EPOCH, p_since: 7, p_missed: false }
      ],
      '/folders': [
        'service_space_folder_create',
        { ...pass, p_op: OP, p_parent: TEAM, p_name: 'New folder' }
      ],
      '/items/update': [
        'service_space_folder_update',
        {
          ...pass,
          p_op: OP,
          p_id: FILE,
          p_name: 'b.txt',
          p_parent: null,
          p_base_meta_v: null
        }
      ],
      '/items/trash': [
        'service_space_folder_trash',
        {
          ...pass,
          p_op: OP,
          p_epoch: EPOCH,
          p_group: 'gesture-1',
          p_items: [{ id: FILE, seen: 7, baseContentV: CONTENT }],
          p_confirmed: null
        }
      ],
      '/items/restore': [
        'service_space_folder_restore',
        { ...pass, p_op: OP, p_ids: null, p_group: 'gesture-1' }
      ],
      '/uploads': [
        'service_space_folder_upload',
        {
          ...pass,
          p_op: OP,
          p_parent: TEAM,
          p_name: 'Plan.TXT',
          p_bytes: 40 * MIB,
          p_content_v: CONTENT,
          p_content_type: 'text/plain',
          p_saved_at: '2026-12-23T15:04:05',
          p_file: { category: 'transcript', classificationSource: 'mime', fileExtension: 'txt' },
          p_item: null,
          p_base_v: null,
          p_may_exist: false
        }
      ],
      '/uploads/abort': ['service_space_folder_upload_drop', { ...pass, p_id: UPLOAD }],
      '/token/renew': ['service_space_folder_renew', { ...pass, p_new_token_hash: NEXT }],
      '/unmount': ['service_space_folder_unmount', pass]
    };
    for (const [route, request] of REQUESTS) {
      if (!expected[route]) continue;
      const { rpc, ask } = setup({ kind: 'ok' });
      expect((await ask(request())).status, route).toBe(200);
      expect(rpc.mock.calls, route).toEqual([expected[route]]);
    }
    // The others need an answer with more in it; whatever they ask, they ask it with the same pass.
    for (const [route, request] of REQUESTS) {
      const { rpc, ask } = setup({ kind: 'unknown' });
      expect((await ask(request())).status, route).toBe(401);
      expect(rpc.mock.calls, route).toHaveLength(1);
      expect(rpc.mock.calls[0]![1], route).toMatchObject(pass);
    }
  });

  it('asks for the next page and tells of a missed signal', async () => {
    const { rpc, ask } = setup({ kind: 'ok' });
    await ask(get(`/snapshot?after=${FILE}&cursor=12`));
    await ask(get(`/changes?epoch=${EPOCH}&since=0&missed=true`));
    expect(rpc.mock.calls[0]![1]).toMatchObject({ p_after: FILE, p_cursor: 12 });
    expect(rpc.mock.calls[1]![1]).toMatchObject({ p_since: 0, p_missed: true });
  });

  it('takes null in a change for a field that is not there', async () => {
    const { rpc, ask } = setup({ kind: 'ok' });
    const change = { op: OP, id: FILE, name: null, parent: TEAM, baseMetaV: 4, trash: null };
    expect((await ask(post('/items/update', change))).status).toBe(200);
    expect(rpc.mock.calls[0]![1]).toMatchObject({
      p_name: null,
      p_parent: TEAM,
      p_base_meta_v: 4
    });
  });

  it('takes a whole portion of rows, the number the person agreed to, and rows to bring back', async () => {
    const { rpc, ask } = setup({ kind: 'ok' });
    const items = rows(MAX_TRASHED_ITEMS).map(id => ({ id, seen: 7, baseContentV: CONTENT }));
    const trashed = await ask(post('/items/trash', { ...throwing, items, confirmed: 500 }));
    expect(trashed.status).toBe(200);
    expect(rpc.mock.calls[0]![1]).toMatchObject({ p_items: items, p_confirmed: 500 });
    const ids = rows(MAX_TRASHED_ITEMS);
    expect((await ask(post('/items/restore', { op: OP, ids, group: null }))).status).toBe(200);
    expect(rpc.mock.calls[1]![1]).toMatchObject({ p_ids: ids, p_group: null });
  });

  it.each([
    ['/items/trash', { ...throwing, op: undefined }, 'OP_REQUIRED'],
    ['/items/restore', { ids: [FILE] }, 'OP_REQUIRED'],
    ['/folders', { ...making, op: undefined }, 'OP_REQUIRED'],
    ['/folders', { ...making, op: 'short' }, 'OP_REQUIRED'],
    ['/items/update', { id: FILE, name: 'b.txt' }, 'OP_REQUIRED'],
    ['/items/update', { op: 7, id: FILE, name: 'b.txt' }, 'OP_REQUIRED'],
    ['/folders', { ...making, name: undefined }, 'BAD_NAME'],
    ['/folders', { ...making, name: 'a/b' }, 'BAD_NAME'],
    ['/folders', { ...making, name: 'a\u0000b' }, 'BAD_NAME'],
    ['/folders', { ...making, name: 'a'.repeat(4097) }, 'BAD_NAME'],
    ['/items/update', { op: OP, id: FILE, name: '' }, 'BAD_NAME'],
    ['/items/update', { op: OP, id: FILE, name: 'half \ud83d of a pair' }, 'BAD_NAME'],
    ['/items/update', { op: OP, id: FILE, name: 5 }, 'BAD_NAME'],
    ['/uploads', { ...uploading, op: null }, 'OP_REQUIRED'],
    ['/uploads', { ...uploading, name: 'a/b' }, 'BAD_NAME']
  ])('%s with %j is a 400 %s, and the database is not asked', async (path, body, error) => {
    const { rpc, ask } = setup({ kind: 'ok' });
    const response = await ask(post(path, body));
    expect(response.status).toBe(400);
    expect(await response.json()).toEqual({ error });
    expect(rpc).not.toHaveBeenCalled();
  });

  it('keeps a name of more than one language and an emoji as it is', async () => {
    const { rpc, ask } = setup({ kind: 'ok' });
    await ask(post('/folders', { ...making, name: 'Відео 日本 👩‍👩‍👧' }));
    expect(rpc.mock.calls[0]![1]).toMatchObject({ p_name: 'Відео 日本 👩‍👩‍👧' });
  });

  it.each([
    ['no token', { [HOST_HASH_HEADER]: HOST }],
    ['a token of another form', { ...program, authorization: 'Bearer short' }],
    ['another scheme', { ...program, authorization: `Basic ${TOKEN}` }]
  ])('%s is a 401, and the database is not asked', async (_what, headers) => {
    for (const path of ['/snapshot', `/changes?epoch=${EPOCH}&since=7`]) {
      const { rpc, ask } = setup({ kind: 'ok' });
      const response = await ask(get(path, headers));
      expect(response.status).toBe(401);
      expect(await response.json()).toEqual({ error: 'UNAUTHORIZED' });
      expect(rpc).not.toHaveBeenCalled();
    }
  });

  // Hardware that does not say who it is sends a broken request; "sign in again" would not mend it.
  it.each([
    [() => get('/snapshot', { authorization: program.authorization! }), HOST_HASH_HEADER],
    [() => get('/snapshot', { ...program, [HOST_HASH_HEADER]: 'x' }), HOST_HASH_HEADER],
    [() => get(`/snapshot?after=${FILE}`), 'cursor'],
    [() => get('/snapshot?cursor=1'), 'after'],
    [() => get('/snapshot?after=1&cursor=1'), 'after'],
    [() => get('/changes?since=1'), 'epoch'],
    [() => get(`/changes?epoch=${EPOCH}`), 'since'],
    [() => get(`/changes?epoch=${EPOCH}&since=`), 'since'],
    [() => get(`/changes?epoch=${EPOCH}&since=-1`), 'since'],
    [() => get(`/changes?epoch=${EPOCH}&since=1e3`), 'since'],
    [() => get(`/changes?epoch=${EPOCH}&since=9999999999999999`), 'since'],
    [() => post('/folders', { ...making, parent: undefined }), 'parent'],
    [() => post('/folders', { ...making, parent: 'root' }), 'parent'],
    [() => post('/items/update', { op: OP, name: 'b.txt' }), 'id'],
    [() => post('/items/update', { op: OP, id: FILE, parent: 'root' }), 'parent'],
    [() => post('/items/update', { op: OP, id: FILE, baseMetaV: '4' }), 'baseMetaV'],
    // The trash has a request of its own, and to say "done" here would be a lie.
    [() => post('/items/update', { op: OP, id: FILE, trash: true }), 'trash'],
    [() => post('/items/update', { op: OP, id: FILE, trash: false }), 'trash'],
    // Without what the person saw, a file of a colleague would go with the folder.
    [() => post('/items/trash', { ...throwing, epoch: undefined }), 'epoch'],
    [() => post('/items/trash', { ...throwing, items: [{ id: FILE }] }), 'seen'],
    [() => post('/items/trash', { ...throwing, items: [{ id: FILE, seen: '7' }] }), 'seen'],
    [() => post('/items/trash', { ...throwing, items: [{ seen: 7 }] }), 'id'],
    [
      () =>
        post('/items/trash', { ...throwing, items: [{ id: FILE, seen: 7, baseContentV: 'x' }] }),
      'baseContentV'
    ],
    [() => post('/items/trash', { ...throwing, group: undefined }), 'group'],
    [() => post('/items/trash', { ...throwing, group: 'a b' }), 'group'],
    [() => post('/items/trash', { ...throwing, confirmed: true }), 'confirmed'],
    [() => post('/items/trash', { ...throwing, confirmed: -1 }), 'confirmed'],
    [() => post('/items/trash', { ...throwing, confirmed: 2 ** 31 }), 'confirmed'],
    [() => post('/items/trash', { ...throwing, items: undefined }), 'items'],
    [() => post('/items/trash', { ...throwing, items: [] }), 'items'],
    [() => post('/items/trash', { ...throwing, items: [null] }), 'items'],
    [
      () =>
        post('/items/trash', {
          ...throwing,
          items: [
            { id: FILE, seen: 7 },
            { id: FILE.toUpperCase(), seen: 8 }
          ]
        }),
      'items'
    ],
    [
      () =>
        post('/items/trash', {
          ...throwing,
          items: rows(MAX_TRASHED_ITEMS + 1).map(id => ({ id, seen: 7 }))
        }),
      'items'
    ],
    [() => post('/items/restore', { op: OP }), 'ids'],
    [() => post('/items/restore', { op: OP, ids: [] }), 'ids'],
    [() => post('/items/restore', { op: OP, ids: ['x'] }), 'ids'],
    [() => post('/items/restore', { op: OP, ids: [FILE, FILE] }), 'ids'],
    [() => post('/items/restore', { op: OP, ids: [FILE], group: 'gesture-1' }), 'group'],
    [() => post('/items/restore', { op: OP, group: 7 }), 'group'],
    [() => post('/uploads', { ...uploading, parent: null }), 'parent'],
    [() => post('/uploads', { ...uploading, size: -1 }), 'size'],
    [() => post('/uploads', { ...uploading, size: '40' }), 'size'],
    [() => post('/uploads', { ...uploading, contentId: CONTENT.slice(1) }), 'contentId'],
    [() => post('/uploads', { ...uploading, savedAt: undefined }), 'savedAt'],
    [() => post('/uploads', { ...uploading, savedAt: '2026-12-23T15:04:05Z' }), 'savedAt'],
    [() => post('/uploads', { ...uploading, savedAt: '2026-02-30T15:04:05' }), 'savedAt'],
    [() => post('/uploads', { ...uploading, savedAt: '2026-12-23T25:04:05' }), 'savedAt'],
    [() => post('/uploads', { ...uploading, itemId: 'x' }), 'itemId'],
    [() => post('/uploads', { ...uploading, baseContentV: 'x' }), 'baseContentV'],
    [() => post('/uploads', { ...uploading, mayAlreadyExist: 'true' }), 'mayAlreadyExist'],
    [() => post('/uploads/parts', { ...signing, id: undefined }), 'id'],
    [() => post('/uploads/parts', { id: UPLOAD }), 'parts'],
    [() => post('/uploads/parts', { id: UPLOAD, parts: [] }), 'parts'],
    [
      () => post('/uploads/parts', { id: UPLOAD, parts: Array(101).fill(signing.parts[0]) }),
      'parts'
    ],
    [() => post('/uploads/parts', { id: UPLOAD, parts: [null] }), 'parts'],
    [() => post('/uploads/parts', { id: UPLOAD, parts: [{ n: 1 }] }), 'md5'],
    [() => post('/uploads/complete', {}), 'id'],
    [() => post('/uploads/complete', { id: UPLOAD, parent: 'root' }), 'parent'],
    [() => post('/uploads/abort', { id: 7 }), 'id'],
    [() => post('/download', {}), 'id'],
    [() => post('/download', { id: FILE, contentV: 'x' }), 'contentV'],
    [() => post('/token/renew', {}), 'tokenHash'],
    [() => post('/token/renew', { tokenHash: 'not a hash' }), 'tokenHash'],
    [() => post('/check', {}), 'spaces'],
    [() => post('/check', { spaces: [] }), 'spaces'],
    [() => post('/check', { spaces: [null] }), 'spaces'],
    [() => post('/check', { spaces: Array(MAX_CHECKED_SPACES + 1).fill(asked) }), 'spaces'],
    [() => post('/check', { spaces: [{ ...asked, seq: '7' }] }), 'seq'],
    [() => post('/check', { spaces: [{ ...asked, token: 'short' }] }), 'token'],
    [() => post('/available', {}), 'team'],
    [() => post('/available', { team: 'x' }), 'team'],
    [() => post('/mount', { ...opening, installation: 'a b' }), 'installation'],
    [() => post('/mount', { ...opening, team: 'x' }), 'team'],
    [() => post('/mount', { ...opening, hostHash: 1 }), 'hostHash'],
    [() => post('/mount', { ...opening, tokenHash: null }), 'tokenHash'],
    [() => post('/sign-out', { ...leaving, installation: 'a b' }), 'installation'],
    [() => post('/sign-out', { ...leaving, hostHash: null }), 'hostHash']
  ])('a broken field is a 400 that names it (%#)', async (request, field) => {
    const { rpc, ask } = setup({ kind: 'ok' });
    const response = await ask(request());
    expect(response.status).toBe(400);
    expect(await response.json()).toEqual({ error: 'BAD_FIELD', field });
    expect(rpc).not.toHaveBeenCalled();
  });

  it.each([
    '/available',
    '/mount',
    '/check',
    '/folders',
    '/items/update',
    '/items/trash',
    '/items/restore',
    '/uploads',
    '/uploads/parts',
    '/uploads/complete',
    '/uploads/abort',
    '/download',
    '/token/renew',
    '/sign-out'
  ])('%s without JSON is a 400', async path => {
    const response = await setup({ kind: 'ok' }).ask(post(path, '{broken'));
    expect(response.status).toBe(400);
    expect(await response.json()).toEqual({ error: 'BAD_JSON' });
  });

  it('knows its own paths and methods only', async () => {
    const { rpc, ask } = setup({ kind: 'ok' });
    for (const path of ['', '/', '/ops', '/snapshot/', '/constructor']) {
      const response = await ask(get(path));
      expect(response.status, path).toBe(404);
      expect(await response.json()).toEqual({ error: 'NOT_FOUND' });
    }
    for (const [request, allowed] of [
      [get('/available'), 'POST'],
      [get('/mount'), 'POST'],
      [post('/snapshot'), 'GET'],
      [post('/changes'), 'GET'],
      [get('/uploads'), 'POST'],
      [get('/download'), 'POST'],
      [get('/unmount'), 'POST'],
      [get('/sign-out'), 'POST']
    ] as const) {
      const response = await ask(request);
      expect(response.status).toBe(405);
      expect(response.headers.get('allow')).toBe(allowed);
      expect(await response.json()).toEqual({ error: 'METHOD_NOT_ALLOWED' });
    }
    expect(rpc).not.toHaveBeenCalled();
  });
});

describe('space-folder: the bytes of a file', () => {
  /** The database as far as one upload sees it. Its own rules are proven in tests/space-folder-db. */
  function upload({ answers = {} }: { answers?: Record<string, unknown> } = {}) {
    const r2 = newR2();
    const row = { r2: null as string | null, have: 0 };
    const session = (kind = 'session', more = {}) => ({
      kind,
      uploadId: UPLOAD,
      partBytes: 16 * MIB,
      partCount: PARTS.length,
      expiresAt: '2026-12-25T00:00:00+00:00',
      r2UploadId: row.r2,
      objectKey: KEY,
      declaredContentId: CONTENT,
      declaredBytes: String(40 * MIB),
      name: 'Plan.TXT',
      contentType: 'text/plain',
      ...more
    });
    const file = { id: FILE, contentV: CONTENT };
    const world = setup(
      (name: string, args: Record<string, unknown>) => {
        if (Object.hasOwn(answers, name)) {
          const answer = answers[name];
          return typeof answer === 'function' ? answer(session, args) : answer;
        }
        switch (name) {
          case 'service_space_folder_upload':
            return session();
          case 'service_space_folder_upload_session':
            if (args.p_r2_upload && (args.p_r2_before ?? null) === row.r2)
              row.r2 = String(args.p_r2_upload);
            row.have = Math.max(row.have, Number(args.p_have ?? 0));
            return session();
          case 'service_space_folder_upload_finish':
            return { kind: 'ok', done: true, item: file };
          case 'service_space_folder_upload_drop':
            return session('close');
          default:
            return null;
        }
      },
      { bucket: () => r2 as unknown as SpaceFolderBucket }
    );
    const ask = async (path: string, body: unknown) => {
      const response = await world.ask(post(path, body));
      return { status: response.status, body: await response.json() };
    };
    /** Sends these parts as the program does, straight to R2. */
    const send = async (parts = PARTS) => {
      const wanted = parts.map(part => ({ n: part.n, md5: part.md5 }));
      const { body } = await ask('/uploads/parts', { id: UPLOAD, parts: wanted });
      for (const { n, url: address } of body.parts)
        expect(
          r2.put(
            address,
            parts.find(part => part.n === n)!
          )
        ).toBe(200);
    };
    const asked = () => world.rpc.mock.calls.map(([name]) => name);
    return { ...world, r2, row, session, file, ask, send, asked };
  }

  it('goes from the plan to the file', async () => {
    const { r2, row, file, ask, send, rpc } = upload();
    const plan = {
      id: UPLOAD,
      partSize: 16 * MIB,
      partCount: 3,
      have: [],
      expiresAt: '2026-12-25T00:00:00+00:00'
    };
    expect(await ask('/uploads', uploading)).toEqual({ status: 200, body: plan });
    await send(PARTS.slice(0, 1));
    expect((await ask('/uploads', uploading)).body).toEqual({ ...plan, have: [1] });
    expect(row.have).toBe(1);
    expect(await ask('/uploads/complete', { id: UPLOAD })).toEqual({
      status: 409,
      body: { error: 'PARTS_MISSING', have: [1] }
    });
    await send(PARTS.slice(1));
    expect(await ask('/uploads/complete', { id: UPLOAD, parent: TEAM })).toEqual({
      status: 200,
      body: { done: true, item: file }
    });
    expect(rpc.mock.lastCall).toEqual([
      'service_space_folder_upload_finish',
      {
        p_token_hash: sha256(TOKEN),
        p_host_hash: HOST,
        p_id: UPLOAD,
        p_file: { category: 'transcript', classificationSource: 'mime', fileExtension: 'txt' },
        p_parent: TEAM,
        p_md5: null
      }
    ]);
    expect(r2.made).toBe(1);
    expect([...r2.objects.keys()]).toEqual([KEY]);
  });

  it('asks for no byte when the space has the content already', async () => {
    const done = { kind: 'ok', done: true, item: { id: FILE } };
    const { r2, ask } = upload({ answers: { service_space_folder_upload: done } });
    expect(await ask('/uploads', uploading)).toEqual({
      status: 200,
      body: { done: true, item: { id: FILE } }
    });
    expect(r2.made).toBe(0);
  });

  it('signs a part with its own MD5, and no part that the plan has not', async () => {
    const { r2, ask } = upload();
    await ask('/uploads', uploading);
    const { body } = await ask('/uploads/parts', signing);
    expect(body.parts.map((part: { n: number }) => part.n)).toEqual([1, 2, 3]);
    expect(r2.put(body.parts[0].url, { md5: PARTS[1]!.md5, bytes: 1 })).toBe(400);
    for (const n of [0, 4])
      expect(
        await ask('/uploads/parts', { id: UPLOAD, parts: [{ n, md5: PARTS[0]!.md5 }] })
      ).toEqual({ status: 400, body: { error: 'BAD_FIELD', field: 'parts' } });
  });

  it('a file that was changed while it was sent is a 422, and its parts are thrown away', async () => {
    const { r2, row, ask, send, asked } = upload();
    await ask('/uploads', uploading);
    const [first] = r2.uploads.keys();
    await send([PARTS[0]!, { ...PARTS[1]!, md5: md5('changed') }, PARTS[2]!]);
    expect(await ask('/uploads/complete', { id: UPLOAD })).toEqual({
      status: 422,
      body: { error: 'CHECKSUM' }
    });
    expect(r2.uploads.has(first!)).toBe(false);
    expect([...r2.uploads.keys()]).toEqual([row.r2]);
    expect(r2.objects.size).toBe(0);
    expect(asked()).not.toContain('service_space_folder_upload_finish');
  });

  it('writes the row when R2 has put the file together and the answer was lost', async () => {
    const { r2, ask, send } = upload();
    await ask('/uploads', uploading);
    await send();
    const complete = r2.completeMultipart.bind(r2);
    r2.completeMultipart = async (key: string, id: string, parts: never) => {
      await complete(key, id, parts);
      throw failure('STORAGE_UNAVAILABLE', true);
    };
    expect((await ask('/uploads/complete', { id: UPLOAD })).status).toBe(503);
    expect((await ask('/uploads/complete', { id: UPLOAD })).status).toBe(200);
    // And the plan of the same request has nothing left to send.
    expect((await ask('/uploads', uploading)).body.have).toEqual([1, 2, 3]);
    expect((await ask('/uploads/parts', signing)).body.parts).toEqual([]);
    expect(r2.made).toBe(1);
  });

  it('an upload that R2 has forgotten is over, and the database hears which one it was', async () => {
    for (const [path, body] of [
      ['/uploads/parts', signing],
      ['/uploads/complete', { id: UPLOAD }]
    ] as const) {
      const { r2, row, ask, send, rpc } = upload({
        answers: {
          service_space_folder_upload_session: (
            session: (kind?: string) => unknown,
            args: Record<string, unknown>
          ) => {
            if (args.p_r2_upload) row.r2 = String(args.p_r2_upload);
            return args.p_lost === row.r2
              ? { kind: 'refused', reason: 'UPLOAD_EXPIRED' }
              : session();
          }
        }
      });
      await ask('/uploads', uploading);
      await send(PARTS.slice(0, 2));
      const lost = row.r2;
      r2.uploads.clear();
      expect(await ask(path, body), path).toEqual({
        status: 409,
        body: { error: 'UPLOAD_EXPIRED' }
      });
      expect(rpc.mock.lastCall, path).toEqual([
        'service_space_folder_upload_session',
        { p_token_hash: sha256(TOKEN), p_host_hash: HOST, p_id: UPLOAD, p_lost: lost }
      ]);
      expect(r2.made, path).toBe(1);
    }
  });

  it('the plan of an upload that R2 has forgotten starts from the first part', async () => {
    const { r2, row, ask, send, rpc } = upload();
    await ask('/uploads', uploading);
    await send(PARTS.slice(0, 2));
    const lost = row.r2;
    r2.uploads.clear();
    expect(await ask('/uploads', uploading)).toMatchObject({ status: 200, body: { have: [] } });
    expect(row.r2).not.toBe(lost);
    expect([...r2.uploads.keys()]).toEqual([row.r2]);
    expect(rpc.mock.calls.some(([, args]) => args.p_lost)).toBe(false);
    await send();
    expect((await ask('/uploads/complete', { id: UPLOAD })).status).toBe(200);
  });

  it('says again how it ended when it had ended before', async () => {
    const { ask, asked } = upload({
      answers: {
        service_space_folder_upload_session: { kind: 'refused', reason: 'UPLOAD_DONE' }
      }
    });
    expect((await ask('/uploads/complete', { id: UPLOAD })).body).toMatchObject({ done: true });
    expect(asked().at(-1)).toBe('service_space_folder_upload_finish');
    expect(await ask('/uploads/parts', signing)).toEqual({
      status: 409,
      body: { error: 'UPLOAD_DONE' }
    });
  });

  it('lets go of the parts and of the room before it says that an upload is over', async () => {
    const { r2, row, ask, send, rpc } = upload({
      answers: {
        service_space_folder_upload_finish: (session: (kind: string, more: object) => unknown) =>
          session('close', { reason: 'UPLOAD_EXPIRED' })
      }
    });
    await ask('/uploads', uploading);
    await send(PARTS.slice(0, 2));
    // The clock ran out between two requests, and R2 has a whole object by then.
    r2.objects.set(KEY, { bytes: 40 * MIB, etag: 'x', contentType: null });
    r2.uploads.clear();
    r2.uploads.set(row.r2!, { key: 'elsewhere', parts: new Map() });
    expect(await ask('/uploads/complete', { id: UPLOAD })).toEqual({
      status: 409,
      body: { error: 'UPLOAD_EXPIRED' }
    });
    expect(rpc.mock.lastCall).toEqual([
      'service_settle_space_uncertain_upload',
      { p_upload: UPLOAD, p_closed: true }
    ]);
  });

  it('keeps the room while R2 has not let go of the parts, and the answer is the same', async () => {
    const { r2, row, ask, asked, log } = upload();
    await ask('/uploads', uploading);
    r2.abortMultipart = async () => {
      throw failure('STORAGE_UNAVAILABLE', true);
    };
    expect(await ask('/uploads/abort', { id: UPLOAD })).toEqual({ status: 200, body: {} });
    expect(asked()).not.toContain('service_settle_space_uncertain_upload');
    expect(log).toHaveBeenCalledWith({ tidy: 'upload', code: 'STORAGE_UNAVAILABLE' });
    expect(JSON.stringify(log.mock.calls)).not.toContain(row.r2);
  });

  it.each([
    [failure('RATE_LIMITED', true), 429, 'BUSY'],
    [failure('STORAGE_UNAVAILABLE', true), 503, 'STORAGE_UNAVAILABLE'],
    [failure('STORAGE_UNAVAILABLE'), 500, 'INTERNAL'],
    [failure('NOT_FOUND'), 500, 'INTERNAL']
  ])('R2 fails with %s: %i %s', async (error, status, code) => {
    const { r2, ask } = upload();
    r2.createMultipart = async () => {
      throw error;
    };
    expect(await ask('/uploads', uploading)).toEqual({ status, body: { error: code } });
  });

  it('keeps no room in a space when there is nowhere to put the bytes', async () => {
    const { rpc, ask } = setup({ kind: 'ok' }, { bucket: () => null });
    for (const [route, request] of REQUESTS.filter(([route]) => route.startsWith('/uploads'))) {
      const response = await ask(request());
      expect(response.status, route).toBe(503);
      expect(Number(response.headers.get('retry-after'))).toBeGreaterThan(0);
      expect(await response.json()).toEqual({ error: 'STORAGE_UNAVAILABLE' });
    }
    expect(rpc).not.toHaveBeenCalled();
  });

  it('does not pass an answer it cannot read on as a plan', async () => {
    for (const broken of [{ declaredBytes: 'many' }, { objectKey: null }, { partCount: '3' }]) {
      const { ask } = upload({
        answers: {
          service_space_folder_upload: (session: (kind: string, more: object) => unknown) =>
            session('session', broken)
        }
      });
      expect(await ask('/uploads', uploading)).toEqual({
        status: 500,
        body: { error: 'INTERNAL' }
      });
    }
  });

  const given = {
    kind: 'ok',
    item: { id: FILE, contentV: CONTENT },
    grant: { team: TEAM, person: PERSON, accessEpoch: '4' }
  };

  it('gives an address of one file to one person for ten minutes', async () => {
    const { rpc, ask } = setup(given);
    const response = await ask(post('/download', { id: FILE }));
    expect(response.status).toBe(200);
    const body = await response.json();
    expect(Object.keys(body).sort()).toEqual(['expiresAt', 'item', 'url']);
    const address = new URL(body.url);
    expect(address.origin + address.pathname).toBe(`https://files.example/${KEY}`);
    const nowSeconds = Math.floor(Date.now() / 1000);
    const verdict = await verifySpaceReadGrant(address.searchParams.get('g')!, {
      environment: 'dev',
      keys: new Map([[1, GRANT_KEY]]),
      teamId: TEAM,
      nowSeconds,
      currentEpoch: 4n
    });
    expect(verdict).toMatchObject({ ok: true, claims: { userId: PERSON } });
    expect(Math.abs(Date.parse(body.expiresAt) / 1000 - nowSeconds - 600)).toBeLessThanOrEqual(2);
    expect(rpc.mock.calls[0]![1]).toMatchObject({ p_id: FILE, p_content_v: null });
  });

  it('gives no address where nothing can sign it', async () => {
    const { ask } = setup(given, { grants: async () => null });
    const response = await ask(post('/download', { id: FILE }));
    expect(response.status).toBe(503);
    expect(await response.json()).toEqual({ error: 'STORAGE_UNAVAILABLE' });
  });

  it.each([{ grant: null }, { grant: { team: TEAM } }, { item: { id: FILE, contentV: null } }])(
    'an answer without the file or the person is a 500 (%j)',
    async broken => {
      const response = await setup({ ...given, ...broken }).ask(post('/download', { id: FILE }));
      expect(response.status).toBe(500);
      expect(await response.json()).toEqual({ error: 'INTERNAL' });
    }
  );
});

describe('space-folder: the rare check', () => {
  it('answers 204 without a body when nothing is new', async () => {
    const { rpc, ask } = setup([]);
    const response = await ask(post('/check', { spaces: [asked] }));
    expect(response.status).toBe(204);
    expect(await response.text()).toBe('');
    expect(rpc.mock.calls).toEqual([
      [
        'service_space_folder_check',
        {
          p_host_hash: HOST,
          p_spaces: [{ ...asked, token: sha256(TOKEN) }]
        }
      ]
    ]);
  });

  it('names the spaces by their place, with the errors of a request about one space', async () => {
    const { ask } = setup([
      { place: 0, kind: 'behind', epoch: EPOCH },
      { place: 2, kind: 'closed', reason: 'FOLDER_OFF', epoch: EPOCH },
      { place: 3, kind: 'unknown' }
    ]);
    const response = await ask(post('/check', { spaces: [asked, asked, asked, asked] }));
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({
      spaces: [
        { place: 0, epoch: EPOCH },
        { place: 2, error: 'MOUNT_CLOSED', reason: 'FOLDER_OFF', epoch: EPOCH },
        { place: 3, error: 'UNAUTHORIZED' }
      ]
    });
  });

  it.each([
    [{ kind: 'ok' }],
    [[{ place: 0, kind: 'surprise' }]],
    [[{ place: 0, kind: 'closed' }]],
    [[{ kind: 'unknown' }]],
    [[null]]
  ])('%j is not understood, so the whole answer is a 500', async answer => {
    const response = await setup(answer).ask(post('/check', { spaces: [asked] }));
    expect(response.status).toBe(500);
    expect(await response.json()).toEqual({ error: 'INTERNAL' });
  });
});

describe('space-folder: /available', () => {
  const page = { authorization: 'Bearer session', origin: PAGE };
  const elsewhere = 'https://elsewhere.example';

  it.each(['available', 'off', 'no_right', 'blocked'])(
    'says "%s" about the person of the session, not about one named in the body',
    async folder => {
      const { rpc, ask } = setup({ kind: 'ok', folder });
      const body = { team: TEAM, actor: TEAM, p_actor: TEAM };
      const response = await ask(post('/available', body, page));
      expect(response.status).toBe(200);
      expect(response.headers.get('access-control-allow-origin')).toBe(PAGE);
      expect(await response.json()).toEqual({ folder });
      expect(rpc.mock.calls).toEqual([
        ['service_space_folder_available', { p_actor: PERSON, p_team: TEAM }]
      ]);
    }
  );

  it('is a 401 without a session, before the body is read', async () => {
    const { rpc, ask } = setup({ kind: 'ok' }, { person: async () => null });
    // The pass of a computer is no session of a person.
    for (const headers of [page, program]) {
      const response = await ask(post('/available', '{broken', headers));
      expect(response.status).toBe(401);
      expect(await response.json()).toEqual({ error: 'UNAUTHORIZED' });
    }
    expect(rpc).not.toHaveBeenCalled();
  });

  it('answers a page of Soty and no other page', async () => {
    const preflight = (origin: string) =>
      new Request(url('/available'), { method: 'OPTIONS', headers: { origin } });
    const { rpc, ask } = setup({ kind: 'ok', folder: 'available' });
    const allowed = await ask(preflight(PAGE));
    expect(allowed.status).toBe(204);
    expect(allowed.headers.get('access-control-allow-origin')).toBe(PAGE);
    for (const request of [
      preflight(elsewhere),
      post('/available', { team: TEAM }, { ...page, origin: elsewhere })
    ]) {
      const response = await ask(request);
      expect(response.status).toBe(403);
      expect(response.headers.get('access-control-allow-origin')).toBeNull();
      expect(await response.json()).toEqual({ error: 'ORIGIN_NOT_ALLOWED' });
    }
    expect(rpc).not.toHaveBeenCalled();
  });
});

describe('space-folder: /mount', () => {
  const opened = {
    kind: 'ok',
    mountId: FILE,
    device: 'device-1',
    expiresAt: '2027-03-20T00:00:00Z',
    epoch: EPOCH,
    seq: 7,
    rootId: FILE
  };
  const page = { authorization: 'Bearer session', origin: PAGE };

  it('opens the space for the person of the session, not for one named in the body', async () => {
    const { rpc, ask } = setup(opened);
    const response = await ask(post('/mount', { ...opening, actor: TEAM, p_actor: TEAM }, page));
    expect(response.status).toBe(200);
    expect(response.headers.get('access-control-allow-origin')).toBe(PAGE);
    expect(await response.json()).toEqual({
      mountId: FILE,
      device: 'device-1',
      person: PERSON,
      expiresAt: '2027-03-20T00:00:00Z',
      epoch: EPOCH,
      seq: 7,
      rootId: FILE
    });
    expect(rpc.mock.calls).toEqual([
      [
        'service_space_folder_mount',
        {
          p_actor: PERSON,
          p_team: TEAM,
          p_installation: 'installation-1',
          p_host_hash: HOST,
          p_token_hash: NEXT
        }
      ]
    ]);
  });

  it('is a 401 without a session, before the body is read', async () => {
    const { rpc, ask } = setup(opened, { person: async () => null });
    const response = await ask(post('/mount', '{broken', page));
    expect(response.status).toBe(401);
    expect(await response.json()).toEqual({ error: 'UNAUTHORIZED' });
    expect(rpc).not.toHaveBeenCalled();
  });

  it('answers a page of Soty and no other page', async () => {
    const preflight = (path: string, origin: string) =>
      new Request(url(path), { method: 'OPTIONS', headers: { origin } });
    const { rpc, ask } = setup(opened);
    const allowed = await ask(preflight('/mount', PAGE));
    expect(allowed.status).toBe(204);
    expect(allowed.headers.get('access-control-allow-origin')).toBe(PAGE);
    for (const request of [
      preflight('/mount', 'https://elsewhere.example'),
      post('/mount', opening, { ...page, origin: 'https://elsewhere.example' })
    ]) {
      const response = await ask(request);
      expect(response.status).toBe(403);
      expect(await response.json()).toEqual({ error: 'ORIGIN_NOT_ALLOWED' });
    }
    expect(rpc).not.toHaveBeenCalled();
  });

  it('gives no page the answers of the program', async () => {
    const { ask } = setup({ kind: 'ok', channel: CHANNEL });
    for (const [route, request] of REQUESTS) {
      const withOrigin = new Request(request(), { headers: { ...program, origin: PAGE } });
      const answers = [
        await ask(withOrigin),
        await ask(new Request(url(route), { method: 'OPTIONS', headers: { origin: PAGE } }))
      ];
      for (const answer of answers)
        expect(answer.headers.get('access-control-allow-origin'), route).toBeNull();
      expect(answers[1]!.status, route).toBe(405);
    }
  });
});

describe('space-folder: /sign-out', () => {
  const page = { authorization: 'Bearer session', origin: PAGE };

  it('closes for the person of the session, not for one named in the body', async () => {
    const { rpc, ask } = setup({ kind: 'ok' });
    const response = await ask(post('/sign-out', { ...leaving, actor: TEAM, p_actor: TEAM }, page));
    expect(response.status).toBe(200);
    expect(response.headers.get('access-control-allow-origin')).toBe(PAGE);
    expect(await response.json()).toEqual({});
    expect(rpc.mock.calls).toEqual([
      [
        'service_space_folder_sign_out',
        { p_actor: PERSON, p_installation: 'installation-1', p_host_hash: HOST }
      ]
    ]);
  });

  it('is a 401 without a session, before the body is read: the pass of a computer is none', async () => {
    const { rpc, ask } = setup({ kind: 'ok' }, { person: async () => null });
    for (const headers of [page, program]) {
      const response = await ask(post('/sign-out', '{broken', headers));
      expect(response.status).toBe(401);
      expect(await response.json()).toEqual({ error: 'UNAUTHORIZED' });
    }
    expect(rpc).not.toHaveBeenCalled();
  });

  it('answers a page of Soty and no other page', async () => {
    const preflight = (origin: string) =>
      new Request(url('/sign-out'), { method: 'OPTIONS', headers: { origin } });
    const { rpc, ask } = setup({ kind: 'ok' });
    expect((await ask(preflight(PAGE))).status).toBe(204);
    for (const request of [
      preflight('https://elsewhere.example'),
      post('/sign-out', leaving, { ...page, origin: 'https://elsewhere.example' })
    ])
      expect((await ask(request)).status).toBe(403);
    expect(rpc).not.toHaveBeenCalled();
  });
});

describe('space-folder: a space that is being opened by somebody else', () => {
  it('asks again after 100-300 ms and gives the answer', async () => {
    const answers = [{ kind: 'busy' }, { kind: 'busy' }, { kind: 'refused', reason: 'FOLDER_OFF' }];
    const { rpc, pause, ask } = setup(() => answers.shift());
    expect((await ask(post('/mount', opening))).status).toBe(403);
    expect(rpc).toHaveBeenCalledTimes(3);
    expect(pause).toHaveBeenCalledTimes(2);
    for (const [ms] of pause.mock.calls as unknown as [number][]) {
      expect(ms).toBeGreaterThanOrEqual(100);
      expect(ms).toBeLessThanOrEqual(300);
    }
  });

  it('gives up after five repeats, with a time to come back', async () => {
    const { rpc, ask } = setup({ kind: 'busy' });
    const response = await ask(post('/mount', opening));
    expect(response.status).toBe(429);
    expect(Number(response.headers.get('retry-after'))).toBeGreaterThan(0);
    expect(await response.json()).toEqual({ error: 'BUSY' });
    expect(rpc).toHaveBeenCalledTimes(1 + BUSY_REPEATS);
  });
});

describe('space-folder: secrets', () => {
  const SECRETS = [TOKEN, sha256(TOKEN), NEXT, CHANNEL, sha256(CHANNEL), HOST];
  const requests = [
    ...REQUESTS.map(([, request]) => request),
    () => post('/check', { spaces: [asked] }),
    () => post('/available', { team: TEAM }),
    () => post('/mount', opening),
    () => post('/sign-out', leaving),
    // In a place where nobody expects them.
    () => get(`/${TOKEN}`),
    () => get(`/changes?epoch=${TOKEN}&since=${TOKEN}`),
    () => post('/check', { spaces: [{ ...asked, channelHash: CHANNEL }] })
  ];
  const everything = SECRETS.join(' ');

  it.each<[string, Answer]>([
    ['the database fails and quotes them', () => Promise.reject(new Error(everything))],
    [
      'the database fails with a code',
      () => Promise.reject(Object.assign(new SpaceFolderDatabaseError('23505'), { everything }))
    ],
    ['an answer nobody understands has them', { kind: everything, reason: everything }],
    ['a refusal nobody understands has them', { kind: 'refused', reason: everything }],
    ['the pass is not known', { kind: 'unknown', token: everything }]
  ])('are in no log and in no error when %s', async (_when, answer) => {
    const console_ = (['log', 'info', 'warn', 'error', 'debug'] as const).map(name =>
      vi.spyOn(console, name).mockImplementation(() => undefined)
    );
    try {
      for (const request of requests) {
        const { log, ask } = setup(answer);
        const response = await ask(request());
        expect(response.status).toBeGreaterThanOrEqual(400);
        const written = JSON.stringify([
          log.mock.calls,
          console_.map(spy => spy.mock.calls),
          await response.text(),
          [...response.headers]
        ]);
        expect(log).toHaveBeenCalled();
        for (const secret of SECRETS) expect(written).not.toContain(secret);
      }
    } finally {
      for (const spy of console_) spy.mockRestore();
    }
  });

  it('the name of a file is in the answer and in no log', async () => {
    const item = { id: FILE, name: 'salary of somebody.xlsx' };
    const { log, ask } = setup({ kind: 'refused', reason: 'VERSION_CHANGED', item });
    const response = await ask(post('/items/update', { op: OP, id: FILE, name: item.name }));
    expect(await response.json()).toEqual({ error: 'VERSION_CHANGED', item });
    expect(log).toHaveBeenCalled();
    expect(JSON.stringify(log.mock.calls)).not.toContain('salary');
  });

  it('a failure of the database is a 500 and leaves its code in the log', async () => {
    const { log, ask } = setup(() => Promise.reject(new SpaceFolderDatabaseError('57014')));
    const response = await ask(get('/snapshot'));
    expect(response.status).toBe(500);
    expect(await response.json()).toEqual({ error: 'INTERNAL' });
    expect(log).toHaveBeenCalledWith(
      expect.objectContaining({ route: '/snapshot', code: '57014' })
    );
  });

  it('the entry hands over the code of a database error and nothing else', () => {
    const entry = readFileSync('supabase/functions/space-folder/index.ts', 'utf8');
    expect(entry).toContain('new SpaceFolderDatabaseError(error.code)');
    expect(entry).not.toMatch(/error\.(?:message|details|hint)/u);
    expect(entry.match(/console\./gu)).toHaveLength(1);
  });
});
