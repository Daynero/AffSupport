// One computer through everything that is real: the edge function over HTTP, the session of a person from
// the auth server, the database, and the socket of Realtime. The rules are proven elsewhere; here only
// that the parts fit together, and that nothing secret is left in the log of the function.
import { execFileSync } from 'node:child_process';
import { sharedSpace, wake } from './channel.mjs';
import { Computer, join, stranger } from './client-model.mjs';
import {
  anonKey,
  apiUrl,
  channelOf,
  db,
  difference,
  expectation,
  fact,
  mount,
  newHost,
  newToken,
  proof,
  purge,
  readList,
  rename,
  seqOf,
  serviceKey,
  sha256,
  shownInFolder,
  shownInSoty,
  sleep,
  space,
  trash,
  uuid
} from './lib.mjs';
import { createClient } from '@supabase/supabase-js';
import { bigFolder } from './price.mjs';

const quiet = { auth: { persistSession: false, autoRefreshToken: false } };
const PAGE = 'http://127.0.0.1:5173';
/** Whatever must not be found in the log afterwards. */
const secrets = new Set();

/** A person who really signs in, and the token of that session. */
async function signedIn() {
  const [id, password] = [uuid(), newToken().token.slice(0, 40)];
  const account = { id, email: `${id}@test.invalid`, password };
  const service = createClient(apiUrl, serviceKey, quiet);
  const made = await service.auth.admin.createUser({ ...account, email_confirm: true });
  if (made.error) throw made.error;
  const session = await createClient(apiUrl, anonKey, quiet).auth.signInWithPassword(account);
  if (session.error) throw session.error;
  const jwt = session.data.session.access_token;
  secrets.add(jwt);
  return { id: made.data.user.id, jwt };
}

/** One request: {status, body, headers}. The first ones wait for the function to start. */
async function ask(method, path, { headers = {}, body } = {}) {
  const response = await fetch(`${apiUrl}/functions/v1/space-folder${path}`, {
    method,
    headers: { ...(body ? { 'content-type': 'application/json' } : {}), ...headers },
    body: body && JSON.stringify(body)
  });
  const text = await response.text();
  return {
    status: response.status,
    headers: response.headers,
    body: text ? JSON.parse(text) : null
  };
}
async function untilItRuns() {
  for (let attempt = 0; attempt < 60; attempt += 1) {
    const answer = await ask('GET', '/nothing-here').catch(() => null);
    if (answer?.status === 404 && answer.body?.error === 'NOT_FOUND') return;
    await sleep(1000);
  }
  throw new Error('The edge function did not start in a minute');
}
/**
 * This job has a database of its own, and the first signals of a new database can be lost (see `wake`). So
 * they are spent on a space of their own, before the one signal that is waited for here.
 */
async function untilSignalsCome() {
  const s = await sharedSpace();
  const computer = await new Computer(s, s.owner, { checkMs: null }).start();
  try {
    if (!(await wake(s, computer))) throw new Error('Realtime brought no signal in a minute');
  } finally {
    await computer.stop();
  }
}

const SLOW = [
  'public.service_space_folder_trash(text,text,text,uuid,text,jsonb,integer)',
  'public.service_space_folder_restore(text,text,text,jsonb,text)'
];
/** The limit that stands on the two functions with a large folder in them; none: the one of the API. */
const limited = to =>
  SLOW.map(
    name =>
      `alter function ${name} ${to ? `set statement_timeout = '${to}'` : 'reset statement_timeout'};`
  ).join(' ');

let probes = 0;
/**
 * PostgREST reads the functions and their settings only now and then. A function made after a change is there
 * no earlier than the change, and it says what limits a request of the edge function has.
 */
async function reloaded() {
  probes += 1;
  const name = `space_folder_probe_${probes}`;
  await db.query(
    `create function public.${name}() returns jsonb language sql volatile set search_path = '' as $$
       select jsonb_build_object('role', current_user, 'statement_timeout', current_setting('statement_timeout'),
         'lock_timeout', current_setting('lock_timeout')) $$;
     grant execute on function public.${name}() to service_role;
     notify pgrst, 'reload schema';`
  );
  try {
    for (let attempt = 0; attempt < 120; attempt += 1) {
      const response = await fetch(`${apiUrl}/rest/v1/rpc/${name}`, {
        method: 'POST',
        headers: {
          apikey: serviceKey,
          authorization: `Bearer ${serviceKey}`,
          'content-type': 'application/json'
        },
        body: '{}'
      });
      const answer = await response.json();
      if (response.ok) return answer;
      await sleep(250);
    }
    throw new Error('PostgREST did not read the functions again in half a minute');
  } finally {
    await db.query(`drop function public.${name}()`);
  }
}

/** Everything of a request is done but its end, and then the database takes so many seconds more. */
const slower = seconds =>
  db.query(
    `create function private.space_folder_slow() returns trigger language plpgsql set search_path = '' as $$
       begin perform pg_catalog.pg_sleep(${seconds}); return null; end $$;
     create trigger space_folder_slow after insert on private.space_folder_ops
       for each statement execute function private.space_folder_slow()`
  );
const asQuickAsBefore = () =>
  db.query('drop function if exists private.space_folder_slow() cascade');

/** A folder with three files, and the requests of a computer that throws it away. */
async function small() {
  const { s, f } = await bigFolder({ files: 3 });
  const computer = await mount(s, s.owner);
  secrets.add(computer.token);
  const headers = {
    authorization: `Bearer ${computer.token}`,
    'x-soty-host-hash': computer.host
  };
  const throwing = {
    op: uuid(),
    epoch: computer.epoch,
    group: uuid(),
    items: [{ id: f, seen: await seqOf(s) }]
  };
  const timed = async (path, body) => {
    const started = performance.now();
    const answer = await ask('POST', path, { headers, body });
    return { ...answer, ms: Math.round(performance.now() - started) };
  };
  return {
    s,
    throwing,
    away: () => timed('/items/trash', throwing),
    back: () => timed('/items/restore', { op: uuid(), group: throwing.group })
  };
}
const told = ({ status, body, ms }) => `${status} ${body?.error ?? 'ok'} after ${ms} ms`;

export async function httpProofs() {
  await expectation(
    'HTTP',
    'one computer from /mount to /unmount, over the real HTTP',
    async () => {
      await untilItRuns();
      await untilSignalsCome();
      const owner = await signedIn();
      const s = await space({ owner: owner.id });
      await bigFolder({ s, files: 1005 });
      const [host, secret, next] = [newHost(), newToken(), newToken()];
      for (const value of [secret.token, secret.hash, next.token, next.hash]) secrets.add(value);

      let step = 'nothing yet';
      const problems = [];
      /** The answer must have this status and these fields; the first one that has not is the problem. */
      const expect = (what, answer, status, fields = {}) => {
        step = what;
        const wrong = Object.entries(fields).filter(([key, value]) => answer.body?.[key] !== value);
        if (answer.status !== status || wrong.length || (status >= 400 && !answer.body?.error))
          problems.push(
            `${what}: ${answer.status} ${JSON.stringify(answer.body)?.slice(0, 200)}, not ${status}`
          );
        return answer.body;
      };

      // -- The page opens the folder ----------------------------------------------------------
      const opening = {
        team: s.team,
        installation: 'http-installation',
        hostHash: host,
        tokenHash: secret.hash
      };
      const asPage = jwt => ({
        headers: { authorization: `Bearer ${jwt}`, origin: PAGE },
        body: opening
      });
      expect('/mount without a session', await ask('POST', '/mount', { body: opening }), 401);
      expect(
        '/mount with the token of a folder for a session',
        await ask('POST', '/mount', asPage(secret.token)),
        401
      );
      const passerBy = await signedIn();
      expect('/mount of a stranger', await ask('POST', '/mount', asPage(passerBy.jwt)), 403, {
        error: 'RIGHT_LOST',
        // Who has no pass is told nothing of the space.
        epoch: undefined
      });
      const mounted = expect('/mount', await ask('POST', '/mount', asPage(owner.jwt)), 200, {
        person: owner.id,
        rootId: s.root
      });
      expect('/mount again', await ask('POST', '/mount', asPage(owner.jwt)), 200, mounted);
      if (problems.length) return problems.join('\n');

      // -- The program reads the list while somebody works --------------------------------------
      const program = ({ token = secret.token, hardware = host } = {}) => ({
        authorization: `Bearer ${token}`,
        'x-soty-host-hash': hardware
      });
      const refused = [];
      const page = async ({ after, cursor }) => {
        const query = after ? `?after=${after}&cursor=${cursor}` : '';
        const answer = await ask('GET', `/snapshot${query}`, { headers: program() });
        if (answer.status !== 200) refused.push(answer);
        return { kind: answer.status === 200 ? 'ok' : answer.body.error, ...answer.body };
      };
      const first = (await page({})).items.find(item => item.kind === 'file');
      const list = await readList(page, {
        between: async () => {
          await rename(s, first.id, 'renamed behind the reader.txt');
        }
      });
      if (refused.length) return `/snapshot: ${JSON.stringify(refused[0].body)}`;
      if (list.pages.length !== 2 || list.pages[0] !== 1000) return `pages of ${list.pages}`;

      const read = async (since, epoch = list.epoch, headers = program()) =>
        ask('GET', `/changes?epoch=${epoch}&since=${since}`, { headers });
      const mirror = new Map(list.items);
      let cursor = list.cursor;
      const apply = ({ items, seq }) => {
        for (const item of items)
          if (item.state === 'gone') mirror.delete(item.id);
          else mirror.set(item.id, item);
        cursor = Number(seq);
      };
      const changes = expect('/changes', await read(cursor), 200, {
        epoch: mounted.epoch,
        role: 'editor',
        mayDelete: true,
        more: false
      });
      if (changes.items?.length !== 1) return `/changes: ${changes.items?.length} changes, not 1`;
      apply(changes);
      secrets.add(changes.channel);
      if (changes.channel !== (await channelOf(s))) return '/changes names another channel';
      if (changes.channelHash !== sha256(changes.channel)) return 'the hash is of another channel';

      // -- A change arrives as a signal ----------------------------------------------------------
      const client = stranger();
      try {
        const listening = await join(client, changes.channel);
        if (listening.status !== 'SUBSCRIBED') return `the channel: ${listening.status}`;
        const checking = (token = secret.token) => ({
          headers: { 'x-soty-host-hash': host },
          body: {
            spaces: [{ token, epoch: list.epoch, seq: cursor, channelHash: changes.channelHash }]
          }
        });
        expect('/check with nothing new', await ask('POST', '/check', checking()), 204);
        await trash(s, first.id);
        await purge(s, first.id);
        const until = Date.now() + 15_000;
        const newest = () =>
          Math.max(0, ...listening.heard.map(({ payload }) => Number(payload.seq)));
        while (newest() < cursor + 2 && Date.now() < until) await sleep(100);
        if (newest() < cursor + 2) return `the signals reached ${newest()}, not ${cursor + 2}`;
        const behind = expect(
          '/check with something new',
          await ask('POST', '/check', checking()),
          200
        );
        if (
          JSON.stringify(behind) !== JSON.stringify({ spaces: [{ place: 0, epoch: list.epoch }] })
        )
          return `/check: ${JSON.stringify(behind)}`;
        apply(expect('/changes after the signal', await read(cursor), 200));
        const problem = difference(await shownInSoty(s), shownInFolder(s.root, mirror));
        if (problem) return `the folder is not the space: ${problem}`;

        // -- The program changes something itself ----------------------------------------------
        const change = (path, body) => ask('POST', path, { headers: program(), body });
        const making = { op: uuid(), parent: s.root, name: 'Made on this computer' };
        secrets.add(making.name);
        const made = expect('/folders', await change('/folders', making), 200, {
          prev: cursor,
          complete: true
        });
        expect('/folders again', await change('/folders', making), 200, {
          seq: made.seq,
          repeat: true
        });
        expect('/folders of another op', await change('/folders', { ...making, op: uuid() }), 200, {
          existing: true
        });
        apply(made);
        const some = [...mirror.values()].find(item => item.kind === 'file');
        const moving = {
          op: uuid(),
          id: some.id,
          name: 'Відео 1.txt',
          parent: made.item.id,
          baseMetaV: some.metaV
        };
        secrets.add(moving.name);
        const moved = expect('/items/update', await change('/items/update', moving), 200, {
          prev: cursor,
          complete: true
        });
        apply(moved);
        const own = difference(await shownInSoty(s), shownInFolder(s.root, mirror));
        if (own) return `after its own changes the folder is not the space: ${own}`;
        for (const [what, body, status, error] of [
          ['an old version', { ...moving, op: uuid(), name: 'x' }, 409, 'VERSION_CHANGED'],
          ['a used key', { ...moving, name: 'x' }, 409, 'OP_REUSED'],
          ['into itself', { op: uuid(), id: made.item.id, parent: made.item.id }, 409, 'CYCLE'],
          ['nowhere', { op: uuid(), id: some.id, parent: uuid() }, 404, 'PARENT_GONE'],
          ['nothing', { op: uuid(), id: uuid(), name: 'x' }, 404, 'GONE'],
          ['no name', { op: uuid(), id: some.id, name: '..' }, 400, 'BAD_NAME'],
          ['no key', { id: some.id, name: 'x' }, 400, 'OP_REQUIRED']
        ])
          expect(`/items/update, ${what}`, await change('/items/update', body), status, { error });

        // -- Into the trash and back ------------------------------------------------------------
        const throwing = {
          op: uuid(),
          epoch: list.epoch,
          group: uuid(),
          items: [{ id: made.item.id, seen: Number(moved.seq) }]
        };
        apply(
          expect('/items/trash', await change('/items/trash', throwing), 200, {
            complete: true,
            files: 1
          })
        );
        const without = difference(await shownInSoty(s), shownInFolder(s.root, mirror));
        if (without) return `after the trash the folder is not the space: ${without}`;
        expect('/items/trash again', await change('/items/trash', throwing), 200, { repeat: true });
        expect(
          '/items/trash of a list nobody has seen',
          await change('/items/trash', { ...throwing, op: uuid(), items: [{ id: some.id }] }),
          400,
          { error: 'BAD_FIELD' }
        );
        apply(
          expect(
            '/items/restore',
            await change('/items/restore', { op: uuid(), group: throwing.group }),
            200,
            { complete: true }
          )
        );
        const back = difference(await shownInSoty(s), shownInFolder(s.root, mirror));
        if (back) return `after the return the folder is not the space: ${back}`;

        // -- Bytes ------------------------------------------------------------------------------
        // There is no R2 in this job, so here is only what the function does without one: it says so, and
        // keeps no room for bytes that have nowhere to go.
        const bytes = {
          op: uuid(),
          parent: s.root,
          name: 'Never in the log.txt',
          size: 5,
          contentId: sha256('content'),
          savedAt: '2026-12-23T15:04:05'
        };
        secrets.add(bytes.name);
        const upload = { id: uuid() };
        const part = { n: 1, md5: '0'.repeat(32) };
        for (const [path, body, status, error] of [
          ['/uploads', { ...bytes, savedAt: undefined }, 400, 'BAD_FIELD'],
          ['/uploads', bytes, 503, 'STORAGE_UNAVAILABLE'],
          ['/uploads/parts', { ...upload, parts: [part] }, 503, 'STORAGE_UNAVAILABLE'],
          ['/uploads/complete', upload, 503, 'STORAGE_UNAVAILABLE'],
          ['/uploads/abort', upload, 503, 'STORAGE_UNAVAILABLE'],
          ['/download', { id: uuid() }, 404, 'GONE'],
          ['/download', { id: made.item.id }, 404, 'GONE'],
          ['/download', { id: some.id, contentV: '0'.repeat(64) }, 409, 'VERSION_CHANGED'],
          ['/download', { id: some.id, contentV: some.contentV }, 503, 'STORAGE_UNAVAILABLE']
        ])
          expect(path, await change(path, body), status, { error });
        const kept = await db.one('select private.space_reserved_bytes($1)::float8', [s.team]);
        if (kept) problems.push(`${kept} bytes are kept for nothing`);

        // -- Refusals that must not be mixed up ------------------------------------------------
        const [elsewhere, other] = [uuid(), newToken().token];
        expect('a cursor of another epoch', await read(cursor, elsewhere), 410, {
          error: 'CURSOR_EXPIRED',
          epoch: list.epoch
        });
        for (const [what, headers, status, error] of [
          ['a token nobody has', program({ token: other }), 401, 'UNAUTHORIZED'],
          ['other hardware', program({ hardware: newHost() }), 401, 'UNAUTHORIZED'],
          ['no token', { 'x-soty-host-hash': host }, 401, 'UNAUTHORIZED'],
          ['no hardware', { authorization: `Bearer ${secret.token}` }, 400, 'BAD_FIELD']
        ])
          expect(what, await read(cursor, list.epoch, headers), status, { error });
        const paid = days =>
          db.query(
            'update public.space_tariffs set ends_on = current_date + $2::int where team_id = $1',
            [s.team, days]
          );
        await paid(-10);
        expect('a space that is not paid for', await read(cursor), 409, { error: 'SPACE_BLOCKED' });
        await paid(30);

        // -- A new token, and the end --------------------------------------------------------------
        const renewal = { headers: program(), body: { tokenHash: next.hash } };
        const renewed = expect('/token/renew', await ask('POST', '/token/renew', renewal), 200);
        if (!(Date.parse(renewed.expiresAt) >= Date.parse(mounted.expiresAt)))
          return `the new term is ${renewed.expiresAt}`;
        expect('/token/renew again', await ask('POST', '/token/renew', renewal), 200, renewed);
        expect('the old token for now', await read(cursor), 200);
        const current = program({ token: next.token });
        expect('the new token', await read(cursor, list.epoch, current), 200);
        const leave = () => ask('POST', '/unmount', { headers: current });
        expect('/unmount', await leave(), 200, { reason: 'UNMOUNTED' });
        expect('/unmount again', await leave(), 200, { reason: 'UNMOUNTED' });
        const over = { error: 'MOUNT_CLOSED', reason: 'UNMOUNTED', epoch: list.epoch };
        expect('/changes after it', await read(cursor, list.epoch, current), 403, over);
        const last = expect(
          '/check after it',
          await ask('POST', '/check', checking(next.token)),
          200
        );
        if (JSON.stringify(last) !== JSON.stringify({ spaces: [{ place: 0, ...over }] }))
          return `/check after it: ${JSON.stringify(last)}`;

        // -- The person comes back, and signs out on the page while the program there is silent ------
        const anew = newToken();
        for (const value of [anew.token, anew.hash]) secrets.add(value);
        const reopening = { ...asPage(owner.jwt), body: { ...opening, tokenHash: anew.hash } };
        expect('/mount once more', await ask('POST', '/mount', reopening), 200);
        const { installation, hostHash } = opening;
        const leaving = headers =>
          ask('POST', '/sign-out', { headers, body: { installation, hostHash } });
        const here = program({ token: anew.token });
        expect('/sign-out with the token of a folder', await leaving(here), 401);
        expect('/sign-out of somebody else', await leaving(asPage(passerBy.jwt).headers), 200);
        expect('/changes after these two', await read(cursor, list.epoch, here), 200);
        for (const time of ['', ' again'])
          expect(`/sign-out${time}`, await leaving(asPage(owner.jwt).headers), 200);
        expect('/changes after it', await read(cursor, list.epoch, here), 403, {
          error: 'MOUNT_CLOSED',
          reason: 'SIGNED_OUT',
          epoch: list.epoch
        });
      } catch (error) {
        throw new Error(`After "${step}": ${error.message}`, { cause: error });
      } finally {
        await client.removeAllChannels();
      }
      return problems.length ? problems.join('\n') : null;
    }
  );

  await proof(
    'HTTP-SLOW',
    'a large folder on a slow database goes and comes back, though the API gives eight seconds',
    {
      old: { up: limited(null), down: limited('30s') },
      check: async ({ old }) => {
        const limits = await reloaded();
        if (!old) fact('the limits of a request of the edge function', limits);
        const { away, back } = await small();
        await slower(10);
        try {
          const went = await away();
          if (went.status !== 200) return `into the trash: ${told(went)}`;
          const came = await back();
          if (came.status !== 200) return `back: ${told(came)}`;
          const quick = [went, came].find(({ ms }) => ms < 10_000);
          return quick ? `nothing was slow: ${told(quick)}` : null;
        } finally {
          await asQuickAsBefore();
        }
      }
    }
  );

  await expectation(
    'HTTP-LIMIT',
    'a request that comes to its limit halfway changes nothing, and the same one goes later',
    async () => {
      await db.query(limited('1s'));
      try {
        await reloaded();
        const { s, throwing, away } = await small();
        const whole = () =>
          db.one(
            `select jsonb_build_array(
               (select jsonb_agg(to_jsonb(x) order by x.id) from public.team_materials x where x.team_id = $1),
               (select to_jsonb(t) from public.teams t where t.id = $1),
               (select to_jsonb(p) from private.space_folder_streams p where p.team_id = $1),
               (select count(*) from private.space_folder_trashed t where t.team_id = $1),
               (select count(*) from private.space_folder_ops o where o.team_id = $1),
               (select count(*) from public.team_audit_events e where e.team_id = $1))::text`,
            [s.team]
          );
        const before = await whole();
        await slower(5);
        let late;
        try {
          late = await away();
        } finally {
          await asQuickAsBefore();
        }
        if (late.status !== 500 || late.body.error !== 'INTERNAL' || late.ms > 4000)
          return `at the limit: ${told(late)}`;
        if ((await whole()) !== before) return 'the space is not what it was';
        // Nobody holds the space any more.
        await db.query('select 1 from public.teams where id = $1 for update nowait', [s.team]);
        const went = await away();
        if (went.status !== 200 || went.body.repeat || went.body.files !== 3)
          return `the same request later: ${told(went)}`;
        const again = await away();
        return again.status === 200 && again.body.repeat && again.body.group === throwing.group
          ? null
          : `and once more: ${told(again)}`;
      } finally {
        await db.query(limited('30s'));
        await reloaded();
      }
    }
  );

  await expectation(
    'HTTP-LOG',
    'the log of the function has the refusals and none of the secrets',
    async () => {
      const names = execFileSync('docker', ['ps', '--format', '{{.Names}}'], { encoding: 'utf8' });
      const container = names.split('\n').find(name => name.startsWith('supabase_edge_runtime_'));
      if (!container) return 'there is no container of the function';
      const log = execFileSync('sh', ['-c', `docker logs ${container} 2>&1`], {
        encoding: 'utf8',
        maxBuffer: 64 * 1024 * 1024
      });
      // Without this the search below would pass on an empty log.
      for (const line of [
        '"route":"/changes","status":410',
        '"route":"/mount","status":403',
        '"route":"/items/trash","failure":"SpaceFolderDatabaseError","code":"57014"'
      ])
        if (!log.includes(line)) return `the log has no ${line}`;
      if (secrets.size < 7) return `only ${secrets.size} secrets to look for`;
      const found = [...secrets].filter(secret => log.includes(secret));
      return found.length ? `${found.length} secrets are in the log` : null;
    }
  );
}
