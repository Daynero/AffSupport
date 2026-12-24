import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { describe, expect, it, vi } from 'vitest';
import { replyTo } from '../supabase/functions/space-folder/answers';
import {
  BUSY_REPEATS,
  handleSpaceFolder,
  HOST_HASH_HEADER,
  MAX_CHECKED_SPACES,
  SpaceFolderDatabaseError,
  type SpaceFolderDeps
} from '../supabase/functions/space-folder/handler';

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
const OP = '00000000-0000-4000-8000-0000000000a1';
const making = { op: OP, parent: TEAM, name: 'New folder' };
const asked = { token: TOKEN, epoch: EPOCH, seq: 7, channelHash: sha256(CHANNEL) };

/** Every request of the program that can be asked with a pass. */
const REQUESTS: [string, () => Request][] = [
  ['/snapshot', () => get('/snapshot')],
  ['/changes', () => get(`/changes?epoch=${EPOCH}&since=7`)],
  ['/folders', () => post('/folders', making)],
  ['/items/update', () => post('/items/update', { op: OP, id: FILE, name: 'b.txt' })],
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
    const closed = { kind: 'closed', reason: 'UNMOUNTED' };
    for (const [route, request] of REQUESTS) {
      const response = await setup(closed).ask(request());
      const left = route === '/unmount';
      expect(response.status, route).toBe(left ? 200 : 403);
      expect(await response.json()).toEqual(
        left ? { reason: 'UNMOUNTED' } : { error: 'MOUNT_CLOSED', reason: 'UNMOUNTED' }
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
      '/token/renew': ['service_space_folder_renew', { ...pass, p_new_token_hash: NEXT }],
      '/unmount': ['service_space_folder_unmount', pass]
    };
    for (const [route, request] of REQUESTS) {
      const { rpc, ask } = setup({ kind: 'ok' });
      expect((await ask(request())).status, route).toBe(200);
      expect(rpc.mock.calls, route).toEqual([expected[route]]);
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

  it.each([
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
    ['/items/update', { op: OP, id: FILE, name: 5 }, 'BAD_NAME']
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
    // The trash is not here yet, and to say "done" would be a lie.
    [() => post('/items/update', { op: OP, id: FILE, trash: true }), 'trash'],
    [() => post('/items/update', { op: OP, id: FILE, trash: false }), 'trash'],
    [() => post('/token/renew', {}), 'tokenHash'],
    [() => post('/token/renew', { tokenHash: 'not a hash' }), 'tokenHash'],
    [() => post('/check', {}), 'spaces'],
    [() => post('/check', { spaces: [] }), 'spaces'],
    [() => post('/check', { spaces: [null] }), 'spaces'],
    [() => post('/check', { spaces: Array(MAX_CHECKED_SPACES + 1).fill(asked) }), 'spaces'],
    [() => post('/check', { spaces: [{ ...asked, seq: '7' }] }), 'seq'],
    [() => post('/check', { spaces: [{ ...asked, token: 'short' }] }), 'token'],
    [() => post('/mount', { ...opening, installation: 'a b' }), 'installation'],
    [() => post('/mount', { ...opening, team: 'x' }), 'team'],
    [() => post('/mount', { ...opening, hostHash: 1 }), 'hostHash'],
    [() => post('/mount', { ...opening, tokenHash: null }), 'tokenHash']
  ])('a broken field is a 400 that names it (%#)', async (request, field) => {
    const { rpc, ask } = setup({ kind: 'ok' });
    const response = await ask(request());
    expect(response.status).toBe(400);
    expect(await response.json()).toEqual({ error: 'BAD_FIELD', field });
    expect(rpc).not.toHaveBeenCalled();
  });

  it.each(['/mount', '/check', '/folders', '/items/update', '/token/renew'])(
    '%s without JSON is a 400',
    async path => {
      const response = await setup({ kind: 'ok' }).ask(post(path, '{broken'));
      expect(response.status).toBe(400);
      expect(await response.json()).toEqual({ error: 'BAD_JSON' });
    }
  );

  it('knows its own paths and methods only', async () => {
    const { rpc, ask } = setup({ kind: 'ok' });
    for (const path of ['', '/', '/ops', '/snapshot/', '/constructor']) {
      const response = await ask(get(path));
      expect(response.status, path).toBe(404);
      expect(await response.json()).toEqual({ error: 'NOT_FOUND' });
    }
    for (const [request, allowed] of [
      [get('/mount'), 'POST'],
      [post('/snapshot'), 'GET'],
      [post('/changes'), 'GET'],
      [get('/unmount'), 'POST']
    ] as const) {
      const response = await ask(request);
      expect(response.status).toBe(405);
      expect(response.headers.get('allow')).toBe(allowed);
      expect(await response.json()).toEqual({ error: 'METHOD_NOT_ALLOWED' });
    }
    expect(rpc).not.toHaveBeenCalled();
  });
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
      { place: 2, kind: 'closed', reason: 'FOLDER_OFF' },
      { place: 3, kind: 'unknown' }
    ]);
    const response = await ask(post('/check', { spaces: [asked, asked, asked, asked] }));
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({
      spaces: [
        { place: 0, epoch: EPOCH },
        { place: 2, error: 'MOUNT_CLOSED', reason: 'FOLDER_OFF' },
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
    () => post('/mount', opening),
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
