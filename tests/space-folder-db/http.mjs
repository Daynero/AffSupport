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
  newHost,
  newToken,
  purge,
  readList,
  rename,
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
        error: 'RIGHT_LOST'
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
        const over = { error: 'MOUNT_CLOSED', reason: 'UNMOUNTED' };
        expect('/changes after it', await read(cursor, list.epoch, current), 403, over);
        const last = expect(
          '/check after it',
          await ask('POST', '/check', checking(next.token)),
          200
        );
        if (JSON.stringify(last) !== JSON.stringify({ spaces: [{ place: 0, ...over }] }))
          return `/check after it: ${JSON.stringify(last)}`;
      } catch (error) {
        throw new Error(`After "${step}": ${error.message}`, { cause: error });
      } finally {
        await client.removeAllChannels();
      }
      return problems.length ? problems.join('\n') : null;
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
      for (const line of ['"route":"/changes","status":410', '"route":"/mount","status":403'])
        if (!log.includes(line)) return `the log has no ${line}`;
      if (secrets.size < 7) return `only ${secrets.size} secrets to look for`;
      const found = [...secrets].filter(secret => log.includes(secret));
      return found.length ? `${found.length} secrets are in the log` : null;
    }
  );
}
