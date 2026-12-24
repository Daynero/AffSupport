// What every proof uses: connections to the local Supabase of the job, a small space, the tree the web
// shows against the tree the folder shows, and the runner that judges the old rule and the new one with
// the same check.
import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import pg from 'pg';

const envFile = process.argv
  .find(argument => argument.startsWith('--env='))
  ?.slice('--env='.length);
const env = Object.fromEntries(
  (envFile ? readFileSync(envFile, 'utf8') : '')
    .split('\n')
    .map(line => line.match(/^([A-Z0-9_]+)="?(.*?)"?$/))
    .filter(Boolean)
    .map(match => [match[1], match[2]])
);
export const databaseUrl = env.DB_URL;
export const apiUrl = env.API_URL;
export const anonKey = env.ANON_KEY;
export const serviceKey = env.SERVICE_ROLE_KEY;
if (!databaseUrl || !/@(127\.0\.0\.1|localhost):/.test(databaseUrl)) {
  throw new Error('These proofs run only against the local Supabase of their own job.');
}

export const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));
export const uuid = randomUUID;
export const sha256 = text => createHash('sha256').update(text).digest('hex');
export const newToken = () => {
  const token = randomBytes(32).toString('hex');
  return { token, hash: sha256(token) };
};
/** The number of some hardware, as the program sends it: only its hash. */
export const newHost = () => sha256(uuid());

const opened = new Set();
/** A statement that waits for ever is a red proof, not a job that hangs. */
export async function connect(user = 'postgres', { statementMs = 60_000 } = {}) {
  const url = new URL(databaseUrl);
  url.username = user;
  const client = new pg.Client({
    connectionString: url.toString(),
    statement_timeout: statementMs
  });
  client.on('error', () => {});
  await client.connect();
  opened.add(client);
  client.rows = async (text, values) => (await client.query(text, values)).rows;
  client.one = async (text, values) => {
    const row = (await client.query(text, values)).rows[0];
    return row === undefined ? undefined : Object.values(row)[0];
  };
  client.close = async () => {
    opened.delete(client);
    await client.end().catch(() => {});
  };
  return client;
}
export const closeAll = () => Promise.all([...opened].map(client => client.close()));

export const db = await connect();

// -- The runner --------------------------------------------------------------------------------

export const results = [];
export const facts = [];
export const fact = (name, value) => {
  facts.push({ name, value });
  console.log(`   · ${name}: ${typeof value === 'string' ? value : JSON.stringify(value)}`);
};
const sabotage = (process.env.SPACE_FOLDER_SABOTAGE ?? '').split(',').filter(Boolean);

const definition = signature => db.one('select pg_get_functiondef($1::regprocedure)', [signature]);

/** A new body for a function, made from the live one: `edit(source)` must really change it. */
export async function rewritten(signature, edit) {
  const source = await definition(signature);
  const next = edit(source);
  if (next === source) throw new Error(`The old rule did not change ${signature}`);
  return next;
}
export const swap = (from, to) => source => {
  if (source.split(from).length !== 2) throw new Error(`Expected exactly one: ${from}`);
  return source.replace(from, () => to);
};

/** Four minutes for one check: longer means that it waits for something that will not come. */
async function within(running, limitMs = 240_000) {
  let timer;
  const late = new Promise((_, reject) => {
    timer = setTimeout(() => reject(new Error(`No answer in ${limitMs / 1000} s`)), limitMs);
  });
  try {
    return await Promise.race([running, late]);
  } finally {
    clearTimeout(timer);
  }
}

/**
 * One claim, judged twice by the same check. `check` returns null when the claim holds and a sentence
 * saying what broke when it does not; anything it throws is an error of the proof itself and is red.
 * With the old rule the check must report a break, with the new one it must not.
 *
 * `old` is either {functions: {signature: edit}, up, down}, applied to the database around the check, or
 * {client: value}, handed to the check for rules that live in the client.
 */
export async function proof(id, claim, { old, check }) {
  const started = Date.now();
  const run = async withOld => {
    if (!withOld) return within(check({ old: false, rule: undefined }));
    const saved = [];
    for (const [signature, edit] of Object.entries(old.functions ?? {})) {
      saved.push(await definition(signature));
      await db.query(await rewritten(signature, edit));
    }
    if (old.up) await db.query(old.up);
    try {
      return await within(check({ old: true, rule: old.client }));
    } finally {
      if (old.down) await db.query(old.down);
      for (const source of saved) await db.query(source);
    }
  };
  const result = { id, claim };
  try {
    result.old = await run(true);
    // Sabotage: the old rule stays in place where the new one is judged. Every claim must go red.
    result.new = await run(sabotage.includes('all') || sabotage.includes(id));
    result.ok = result.old !== null && result.new === null;
  } catch (error) {
    result.ok = false;
    result.error = error.stack ?? String(error);
  }
  results.push(result);
  const seconds = ((Date.now() - started) / 1000).toFixed(1);
  console.log(`${result.ok ? 'PASS' : 'FAIL'} ${id} — ${claim} (${seconds} s)`);
  if (result.error) console.log(`   error: ${result.error}`);
  else {
    console.log(`   old rule: ${result.old ?? 'HELD, so this proof proves nothing'}`);
    console.log(`   new rule: ${result.new === null ? 'holds' : `BROKE: ${result.new}`}`);
  }
}

/** A claim with no old rule to compare with. */
export async function expectation(id, claim, check) {
  const result = { id, claim, old: undefined };
  try {
    result.new = await within(check());
    result.ok = result.new === null;
  } catch (error) {
    result.ok = false;
    result.error = error.stack ?? String(error);
  }
  results.push(result);
  console.log(`${result.ok ? 'PASS' : 'FAIL'} ${id} — ${claim}`);
  if (!result.ok) console.log(`   ${result.error ?? result.new}`);
}

// -- A space -----------------------------------------------------------------------------------

export async function person(client = db) {
  const id = uuid();
  await client.query(
    `insert into auth.users (id, aud, role, email, raw_app_meta_data, raw_user_meta_data)
     values ($1, 'authenticated', 'authenticated', $2, '{}', '{}')`,
    [id, `${id}@test.invalid`]
  );
  return id;
}

/** An R2 space on a paid tariff, its owner, its members by role, and nobody else's privileges. */
export async function space({ members = {}, enabled = true, name = 'Proof', owner } = {}) {
  owner ??= await person();
  const team = uuid();
  const root = uuid();
  // One statement: a space without its owner among the members is refused at commit.
  await db.query(
    `with made as (
       insert into public.teams (id, name, owner_id, storage_backend, storage_pilot)
       values ($1, $2, $3, 'r2', false) returning id, owner_id)
     insert into public.team_members (team_id, user_id, base_role) select id, owner_id, 'admin' from made`,
    [team, name, owner]
  );
  await db.query(
    `insert into public.space_tariffs (owner_email, owner_id, team_id, plan_code, extra_seats, ends_on)
     values ($1, $2, $3, 'lead', 20, current_date + 30)`,
    [`${owner}@test.invalid`, owner, team]
  );
  await db.query(
    `insert into public.team_materials (id, team_id, name, kind) values ($1, $2, $3, 'folder')`,
    [root, team, name]
  );
  await db.query('update public.teams set storage_root_material_id = $1 where id = $2', [
    root,
    team
  ]);
  const people = { owner };
  for (const [key, { role, overrides = {} }] of Object.entries(members)) {
    people[key] = await person();
    await db.query(
      `insert into public.team_members (team_id, user_id, base_role, permission_overrides) values ($1, $2, $3, $4)`,
      [team, people[key], role, overrides]
    );
  }
  if (enabled) await db.query('select public.service_space_folder_enable($1, true)', [team]);
  return { team, root, owner, people };
}

export async function object(s, content = randomBytes(32).toString('hex'), client = db) {
  const id = uuid();
  await client.query(
    `insert into public.space_objects (id, team_id, content_id, byte_size, content_type, r2_key)
     values ($1, $2, $3, 1000, 'text/plain', $4)`,
    [id, s.team, content, `t/${s.team}/o/${content}`]
  );
  return id;
}

export async function folder(s, name, parent = s.root, client = db) {
  return client.one(
    `insert into public.team_materials (team_id, parent_folder_id, name, kind) values ($1, $2, $3, 'folder') returning id`,
    [s.team, parent, name]
  );
}

export async function file(s, name, parent = s.root, client = db) {
  return client.one('select private.space_insert_file($1, $2, $3, $4, $5)', [
    s.team,
    parent,
    await object(s, undefined, client),
    name,
    { category: 'other' }
  ]);
}

/** The functions the web itself calls. */
export const web = (s, input, client = db) =>
  client.one('select public.service_mutate_space_materials($1, $2, $3)', [s.owner, s.team, input]);
export const trash = (s, id, client) => web(s, { action: 'trash', materialIds: [id] }, client);
export const restore = (s, id, client) => web(s, { action: 'restore', materialIds: [id] }, client);
export const rename = (s, id, name, client) =>
  web(s, { action: 'rename', materialIds: [id], name }, client);
export const move = (s, id, target, client) =>
  web(s, { action: 'move', materialIds: [id], targetFolderId: target }, client);
export const purge = async (s, id) => {
  const answer = await db.one('select public.service_empty_space_trash($1, $2, $3)', [
    s.owner,
    s.team,
    [id]
  ]);
  if (answer.deleted < 1) throw new Error(`Nothing was deleted: ${JSON.stringify(answer)}`);
};
export const replace = async (s, id, client = db) =>
  client.query('select private.space_replace_material_object($1, $2, $3, $4, $5)', [
    s.team,
    id,
    await object(s, undefined, client),
    '',
    { category: 'other' }
  ]);

export async function open(s, client = db) {
  for (let attempt = 1; ; attempt += 1) {
    const answer = await client.one('select private.space_folder_open($1)', [s.team]);
    if (answer === 'open') return attempt;
    if (attempt > 200) throw new Error('The space stayed busy');
    await sleep(100);
  }
}

// -- Two trees ---------------------------------------------------------------------------------

/** What Soty shows: every live material but the root, by id. */
export async function shownInSoty(s) {
  const rows = await db.rows(
    `select m.id, m.name, m.parent_folder_id as parent, o.content_id as content
       from public.team_materials m left join public.space_objects o on o.id = m.space_object_id
      where m.team_id = $1 and m.connection_id is null and m.lifecycle = 'active' and m.id <> $2
        and (m.kind = 'folder' or m.space_object_id is not null or m.companion_kind = 'product_catalog')
        and not private.is_housekeeping_name(m.name)`,
    [s.team, s.root]
  );
  return new Map(
    rows.map(row => [row.id, { name: row.name, parent: row.parent, content: row.content }])
  );
}

/** What a computer shows: live rows whose every folder is live up to the root. */
export function shownInFolder(root, items) {
  const shown = new Map();
  const live = id => {
    for (let depth = 0; id !== root; depth += 1) {
      const item = items.get(id);
      if (!item || item.state !== 'active' || depth > 1000) return false;
      id = item.parentId;
    }
    return true;
  };
  for (const [id, item] of items) {
    if (live(id))
      shown.set(id, { name: item.title, parent: item.parentId, content: item.contentV ?? null });
  }
  return shown;
}

export function difference(expected, actual) {
  const problems = [];
  for (const [id, row] of expected) {
    const other = actual.get(id);
    if (!other) problems.push(`"${row.name}" is in Soty and not in the folder`);
    else if (JSON.stringify(row) !== JSON.stringify(other)) {
      const keys = Object.keys(row).filter(key => row[key] !== other[key]);
      problems.push(`"${row.name}" differs in the folder: ${keys.join(', ')}`);
    }
  }
  for (const [id, row] of actual) {
    if (!expected.has(id)) problems.push(`"${row.name}" is a ghost: in the folder and not in Soty`);
  }
  return problems.length ? problems.join('; ') : null;
}

/** The rows of the journal as a computer that read everything would hold them. */
export async function wholeJournal(s) {
  const rows = await db.rows(
    'select private.space_folder_item(e) as item from private.space_folder_entries e where e.team_id = $1',
    [s.team]
  );
  return new Map(
    rows.map(({ item }) => [item.id, item]).filter(([, item]) => item.state !== 'gone')
  );
}

/** A computer that only ever reads `/changes`: an epoch, a cursor and the rows it has seen. */
export class Reader {
  constructor(s) {
    this.s = s;
    this.items = new Map();
    this.cursor = null;
  }
  async start() {
    const [stream] = await db.rows(
      'select epoch, seq from private.space_folder_streams where team_id = $1',
      [this.s.team]
    );
    this.epoch = stream.epoch;
    this.cursor = Number(stream.seq);
    this.items = await wholeJournal(this.s);
    return this;
  }
  /**
   * One reading, page after page. 410 rebuilds the mirror and says so; 410 of another epoch leaves
   * everything as it is.
   */
  async read(client = db, limit = 1000) {
    for (;;) {
      const answer = await client.one('select private.space_folder_changes($1, $2, $3, $4)', [
        this.s.team,
        this.epoch,
        this.cursor,
        limit
      ]);
      if (answer.kind === 'expired') {
        if (answer.epoch !== this.epoch) return 'another epoch';
        await this.start();
        return 'expired';
      }
      if (answer.kind !== 'ok') return answer.kind;
      this.apply(answer);
      if (!answer.more) return 'ok';
    }
  }
  apply(answer) {
    for (const item of answer.items) {
      if (item.state === 'gone') this.items.delete(item.id);
      else this.items.set(item.id, item);
    }
    this.cursor = Number(answer.seq);
  }
}

/** What the nightly audit finds in a whole space, portion by portion: how many rows are wrong. */
export async function audited(s, portion = 5000, client = db) {
  let differences = 0;
  let after = null;
  do {
    const [answer] = await client.rows('select * from private.space_folder_compare($1, $2, $3)', [
      s.team,
      after,
      portion
    ]);
    differences += answer.differences;
    after = answer.next_id;
  } while (after);
  return differences;
}

/**
 * Both the journal itself and a computer that followed it must show what Soty shows. The audit must say the
 * same of the journal: every proof that ends here also proves that the audit does not cry wolf.
 */
export async function mirrors(s, reader) {
  const soty = await shownInSoty(s);
  const journal = difference(soty, shownInFolder(s.root, await wholeJournal(s)));
  if (journal) return `journal: ${journal}`;
  if (await audited(s)) {
    const rows = await db.rows(
      `select d.problem, m.name, m.lifecycle, e.name as kept, e.state from private.space_folder_drift d
         left join public.team_materials m on m.id = d.material_id
         left join private.space_folder_entries e on e.team_id = d.team_id and e.material_id = d.material_id
        where d.team_id = $1 limit 5`,
      [s.team]
    );
    return `the audit finds what nobody sees: ${JSON.stringify(rows)}`;
  }
  if (reader) {
    await reader.read();
    const followed = difference(soty, shownInFolder(s.root, reader.items));
    if (followed) return `a computer that followed the changes: ${followed}`;
  }
  return null;
}

export const seqOf = async s =>
  Number(await db.one('select seq from private.space_folder_streams where team_id = $1', [s.team]));
export const epochOf = s =>
  db.one('select epoch from private.space_folder_streams where team_id = $1', [s.team]);
export const channelOf = s =>
  db.one('select channel from private.space_folder_streams where team_id = $1', [s.team]);

/** One request of the folder from this computer, or without one a change of the web. */
export async function by(device, action, { client = db, forTransaction = true } = {}) {
  await client.query('begin');
  try {
    if (device)
      await client.query(`select set_config('soty.space_folder_by', $1, $2)`, [
        device,
        forTransaction
      ]);
    await action(client);
    await client.query('commit');
  } catch (error) {
    await client.query('rollback');
    throw error;
  }
}
/** The last change of a row that this computer did not make. */
export const seqOfOthers = async (s, id, device) =>
  Number(
    await db.one(
      `select private.space_folder_seq_of_others(e, $3) from private.space_folder_entries e
        where e.team_id = $1 and e.material_id = $2`,
      [s.team, id, device]
    )
  );

/** Runs a query and answers {ms} or {ms, code}: a refusal of the database is a result here. */
export async function timed(client, text, values) {
  const started = performance.now();
  try {
    await client.query(text, values);
    return { ms: Math.round(performance.now() - started) };
  } catch (error) {
    return {
      ms: Math.round(performance.now() - started),
      code: error.code,
      message: error.message
    };
  }
}

/**
 * The rows of one space as a copy of the database keeps them. The answer puts them back the way a
 * restored database has them: no trigger runs, and nobody is told.
 */
export async function databaseCopy(s) {
  const admin = await connect('supabase_admin');
  const tables = [];
  for (const name of [
    'public.team_materials',
    'private.space_folder_streams',
    'private.space_folder_entries',
    'private.space_folder_mounts',
    'private.space_folder_ops',
    'private.space_folder_uploads',
    'private.space_folder_trashed'
  ]) {
    const kept = `space_folder_copy_${tables.length}`;
    const columns = await admin.one(
      `select string_agg(quote_ident(attname), ', ') from pg_attribute
        where attrelid = $1::regclass and attnum > 0 and not attisdropped and attgenerated = ''`,
      [name]
    );
    await admin.query(
      `create temp table ${kept} as select ${columns} from ${name} where team_id = '${s.team}'`
    );
    tables.push({ name, kept, columns });
  }
  return async () => {
    await admin.query('begin');
    await admin.query('set local session_replication_role = replica');
    for (const { name, kept, columns } of tables) {
      await admin.query(`delete from ${name} where team_id = '${s.team}'`);
      await admin.query(
        `insert into ${name} (${columns}) overriding system value select ${columns} from ${kept}`
      );
    }
    await admin.query('commit');
    await admin.close();
  };
}

/** Waits until this connection stands in a queue for a lock. */
export async function waitsForLock(client) {
  for (let attempt = 0; attempt < 200; attempt += 1) {
    if (
      await db.one(`select wait_event_type = 'Lock' from pg_stat_activity where pid = $1`, [
        client.processID
      ])
    )
      return;
    await sleep(25);
  }
  throw new Error('The connection never waited for a lock');
}

/** One word about an answer: `ok`, the reason of a refusal, or the error that a person would see as a 500. */
export async function said(running) {
  try {
    const answer = await running;
    return answer.kind === 'ok' ? 'ok' : (answer.reason ?? answer.kind);
  } catch (error) {
    if (!error.code) throw error;
    return `error ${error.code}`;
  }
}

/** Two connections: `first` stays open until `second` waits for it, then both end. */
export async function atOnce(first, second) {
  const [one, two] = [await connect(), await connect()];
  try {
    await one.query('begin');
    const before = await first(one);
    const waiting = said(second(two)).then(
      word => ({ word }),
      error => ({ error })
    );
    await waitsForLock(two);
    await one.query('commit');
    const { word, error } = await waiting;
    if (error) throw error;
    return { before, word };
  } finally {
    await one.close();
    await two.close();
  }
}

/** The opening of the folder alone, as a page asks for it: nobody has told this computer the channel. */
export async function mountOnly(
  s,
  user,
  client = db,
  { installation = `computer-${uuid()}`, host = newHost(), secret = newToken() } = {}
) {
  const { token, hash } = secret;
  const answer = await client.one('select public.service_space_folder_mount($1, $2, $3, $4, $5)', [
    user,
    s.team,
    installation,
    host,
    hash
  ]);
  return { ...answer, token, hash, user, installation, host };
}
/** A computer that opens the folder and asks for the changes once: from then on it knows the channel. */
export async function mount(s, user, client = db, options = {}) {
  const mounted = await mountOnly(s, user, client, options);
  if (mounted.kind !== 'ok') return mounted;
  const { channel, channelHash } = await changes(mounted, {}, client);
  return { ...mounted, channel, channelHash };
}
/** `/changes` of that computer, with what it was told when it opened the folder. */
export const changes = (mounted, { host = mounted.host, missed = false } = {}, client = db) =>
  client.one('select public.service_space_folder_changes($1, $2, $3, $4, 1000, $5)', [
    mounted.hash,
    host,
    mounted.epoch,
    mounted.seq,
    missed
  ]);
/** `/check` of that computer about its one space: the answer about it, or undefined. */
export const rareCheck = async (mounted, { host = mounted.host, ...asked } = {}) => {
  const answers = await db.one('select public.service_space_folder_check($1, $2)', [
    host,
    JSON.stringify([
      {
        token: mounted.hash,
        epoch: mounted.epoch,
        seq: mounted.seq,
        channelHash: mounted.channelHash,
        ...asked
      }
    ])
  ]);
  return answers[0];
};
/** `/token/renew` of that computer; `secret` is the new one it has made. */
export const renew = (mounted, secret, { host = mounted.host } = {}, client = db) =>
  client.one('select public.service_space_folder_renew($1, $2, $3)', [
    mounted.hash,
    host,
    secret.hash
  ]);
/** One page of `/snapshot` of that computer. */
export const listPage = (
  mounted,
  { after = null, cursor = null, limit = 1000, host = mounted.host } = {},
  client = db
) =>
  client.one('select public.service_space_folder_snapshot($1, $2, $3, $4, $5)', [
    mounted.hash,
    host,
    after,
    cursor,
    limit
  ]);

/** `/folders` of that computer. */
export const createFolder = (
  mounted,
  name,
  { parent = mounted.rootId, op = uuid() } = {},
  client = db
) =>
  client.one('select public.service_space_folder_create($1, $2, $3, $4, $5)', [
    mounted.hash,
    mounted.host,
    op,
    parent,
    name
  ]);
/** `/items/update` of that computer; `base` is the version of the row that the person saw. */
export const updateItem = (
  mounted,
  id,
  { name = null, parent = null, base = null, op = uuid() } = {},
  client = db
) =>
  client.one('select public.service_space_folder_update($1, $2, $3, $4, $5, $6, $7)', [
    mounted.hash,
    mounted.host,
    op,
    id,
    name,
    parent,
    base
  ]);

/**
 * The whole list, page after page, by the rules of the client: another epoch or 410 on the way starts it
 * again. `ask({after, cursor})` gets a page, `between(number)` runs before every page but the first.
 * Answers {items, cursor, epoch, pages}, or {refused} with the answer that ended it.
 */
export async function readList(ask, { between } = {}) {
  for (let attempt = 0; attempt < 5; attempt += 1) {
    const items = new Map();
    const pages = [];
    let [after, cursor, epoch] = [null, null, null];
    do {
      if (pages.length) await between?.(pages.length);
      const page = await ask({ after, cursor });
      if (page.kind === 'expired' || (page.kind === 'ok' && epoch && page.epoch !== epoch)) {
        epoch = null;
        break;
      }
      if (page.kind !== 'ok') return { refused: page };
      ({ after, cursor, epoch } = page);
      pages.push(page.items.length);
      for (const item of page.items) items.set(item.id, item);
    } while (after);
    if (epoch) return { items, cursor: Number(cursor), epoch, pages };
  }
  throw new Error('The list started again five times');
}

/** How many computers a signal is sent for. */
export const openMounts = s =>
  db.one('select mounts from private.space_folder_streams where team_id = $1', [s.team]);
export const unmount = (mounted, { host = mounted.host } = {}, client = db) =>
  client.one('select public.service_space_folder_unmount($1, $2)', [mounted.hash, host]);
/** `/sign-out`: the person of that computer signs out on the page there. */
export const signOut = ({ user, installation, host }, client = db) =>
  client.one('select public.service_space_folder_sign_out($1, $2, $3)', [user, installation, host]);
export const mountState = async mounted =>
  (
    await db.rows('select state, reason from private.space_folder_mounts where id = $1', [
      mounted.mountId
    ])
  ).map(row => (row.state === 'active' ? 'active' : `closed ${row.reason}`))[0];

/** Inside one transaction, as this person sees the database through PostgREST. */
export async function begin(client, user) {
  await client.query('begin');
  if (user) {
    await client.query(`select set_config('request.jwt.claims', $1, true)`, [
      JSON.stringify({ sub: user, role: 'authenticated' })
    ]);
  }
}
export async function as(user, text, values, client = db) {
  await begin(client, user);
  try {
    const answer = await client.query(text, values);
    await client.query('commit');
    return answer.rows;
  } catch (error) {
    await client.query('rollback');
    throw error;
  }
}
export const removeMember = (s, member, client = db) =>
  as(s.owner, 'select * from public.remove_member($1, $2)', [s.team, member], client);

/** Messages the database put into a channel, oldest first. */
export const messagesIn = channel =>
  db.rows(
    'select event, payload from realtime.messages where topic = $1 order by inserted_at, id',
    [channel]
  );
