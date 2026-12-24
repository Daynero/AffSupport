// What a writer pays: 5 000 files to the trash and back, and 5 000 renamed, in one transaction. The numbers
// are of a GitHub runner, so only the ratio between the modes says anything.
import {
  audited,
  connect,
  createFolder,
  db,
  epochOf,
  expectation,
  fact,
  folder,
  listPage,
  mount,
  open,
  proof,
  readList,
  seqOf,
  space,
  trash,
  updateItem
} from './lib.mjs';
import { perRowStamp } from './races.mjs';

const FILES = 5000;

export async function bigFolder({ s, files = FILES } = {}) {
  s ??= await space();
  const f = await folder(s, 'Big');
  // An object of its own for every file: 5 000 files on one object is not a space anybody has.
  await db.query(
    `with content as (
       select n, encode(sha256(convert_to($1::text || n, 'UTF8')), 'hex') as id from generate_series(1, $3::int) n
     ), objects as (
       insert into public.space_objects (team_id, content_id, byte_size, content_type, r2_key)
       select $1::uuid, content.id, 1000, 'text/plain', 't/' || $1::text || '/o/' || content.id from content
       returning id, content_id
     )
     insert into public.team_materials (team_id, parent_folder_id, name, kind, category, size_bytes, space_object_id, placement_state)
     select $1::uuid, $2::text, 'file ' || content.n || '.txt', 'file', 'other', 1000, objects.id, 'ready'
       from objects join content on content.id = objects.content_id`,
    [s.team, f, files]
  );
  return { s, f };
}

/** Milliseconds of the statement and of the commit; the middle one of three rounds. */
async function measure({ s, f }) {
  const client = await connect('postgres', { statementMs: 0 });
  const rounds = { trash: [], restore: [], rename: [] };
  const steps = {
    trash: [
      'select public.service_mutate_space_materials($1, $2, $3)',
      [s.owner, s.team, { action: 'trash', materialIds: [f] }]
    ],
    restore: [
      'select public.service_mutate_space_materials($1, $2, $3)',
      [s.owner, s.team, { action: 'restore', materialIds: [f] }]
    ],
    rename: [
      `update public.team_materials set name = 'x' || name where team_id = $1 and parent_folder_id = $2`,
      [s.team, f]
    ]
  };
  try {
    // Every table: without statistics the deferred triggers that were here before take 7 s of their own.
    await db.query('vacuum analyze');
    for (let round = 0; round < 3; round += 1) {
      for (const [step, [text, values]] of Object.entries(steps)) {
        const started = performance.now();
        await client.query('begin');
        await client.query(text, values);
        const before = performance.now();
        await client.query('commit');
        rounds[step].push({
          statement: Math.round(before - started),
          commit: Math.round(performance.now() - before)
        });
      }
    }
  } finally {
    await client.close();
  }
  const middle = (list, key) => list.map(row => row[key]).sort((a, b) => a - b)[1];
  return Object.fromEntries(
    Object.entries(rounds).map(([step, list]) => [
      step,
      { statement: middle(list, 'statement'), commit: middle(list, 'commit') }
    ])
  );
}

const renameAll = (client, { s, f }) =>
  client.query(
    `update public.team_materials set name = 'x' || name where team_id = $1 and parent_folder_id = $2`,
    [s.team, f]
  );

/**
 * The state of the table in which the planner is easiest to mislead, whatever the groups before have left:
 * one large space that was renamed as a whole a few times, a hundred small ones, and three rows shown
 * as `name 2` in all of them.
 */
async function crowdedTable() {
  await db.query('update private.space_folder_streams set opened_at = null, min_seq = seq');
  await db.query('truncate private.space_folder_entries');
  const big = await bigFolder();
  await open(big.s);
  await db.query(
    `insert into private.space_folder_entries
       (team_id, material_id, parent_id, kind, name, alias, alias_key, state, born_at, seq)
     select team, gen_random_uuid(), team, 'file', case when twin then '1.txt' else n || '.txt' end,
            alias, alias, 'active', now(), n
       from (select gen_random_uuid() as team, place from generate_series(1, 100) place) teams
      cross join generate_series(1, 8) n
      cross join lateral (select place <= 3 and n = 2 as twin) which
      cross join lateral (select case when twin then '1 2.txt' else n || '.txt' end as alias) names`
  );
  for (let round = 0; round < 3; round += 1) await renameAll(db, big);
  return big;
}

/**
 * The commit of 5 000 renames in a connection that has lived long, as those of the web do: Postgres has
 * stopped to plan for this very space and takes it for an average one. With the index that finds the
 * neighbour for a name let go.
 */
async function longConnection(big) {
  const client = await connect('supabase_admin', { statementMs: 0 });
  const plans = [];
  client.on('notice', ({ message }) => plans.push(message));
  const commits = [];
  try {
    await client.query('vacuum analyze private.space_folder_entries');
    await client.query('set plan_cache_mode = force_generic_plan');
    await client.query(`load 'auto_explain'`);
    for (let round = 0; round < 3; round += 1) {
      await client.query('begin');
      await renameAll(client, big);
      await client.query(
        `set auto_explain.log_nested_statements = on; set auto_explain.log_min_duration = 0;
         set client_min_messages = log`
      );
      const before = performance.now();
      await client.query('commit');
      commits.push(Math.round(performance.now() - before));
      await client.query('set auto_explain.log_min_duration = -1');
    }
  } finally {
    await client.close();
  }
  const search = plans.findLast(text => text.includes('for update skip locked')) ?? '';
  const index = /Index Scan using (\w+) on space_folder_entries n\b/.exec(search)?.[1];
  return { commits, index: index ?? 'not seen' };
}

const TRIGGERS = ['insert', 'update', 'delete'];
const switchTriggers = state =>
  db.query(
    TRIGGERS.map(
      name => `alter table public.team_materials ${state} trigger space_folder_track_${name};`
    ).join(' ')
  );

export async function priceProofs() {
  await switchTriggers('disable');
  const bare = await measure(await bigFolder());
  await switchTriggers('enable');
  fact(`${FILES} files, ms, before this migration`, bare);
  const closed = await measure(await bigFolder());
  fact(`${FILES} files, ms, a space without the folder`, closed);

  await proof('PRICE', `the commit of ${FILES} changed files costs one stamp, not ${FILES} looks`, {
    old: perRowStamp,
    check: async ({ old }) => {
      const big = await bigFolder();
      await open(big.s);
      const opened = await measure(big);
      fact(
        `${FILES} files, ms, a space with the folder${old ? ', a deferred trigger per row' : ''}`,
        opened
      );
      const extra = Math.max(
        ...Object.keys(opened).map(step => opened[step].commit - closed[step].commit)
      );
      return extra > 2000 ? `the commit takes ${extra} ms longer than without the folder` : null;
    }
  });

  await proof('PRICE-PLAN', 'the same commit in a connection that has lived long costs no more', {
    old: {
      up: `drop index private.space_folder_entries_name_idx;
        create index space_folder_entries_numbered_idx on private.space_folder_entries (team_id, parent_id, name_key)
          where state = 'active' and alias_key is distinct from name_key`,
      down: `drop index private.space_folder_entries_numbered_idx;
        create index space_folder_entries_name_idx on private.space_folder_entries (name_key, parent_id, team_id)
          where state = 'active'`
    },
    check: async ({ old }) => {
      const { commits, index } = await longConnection(await crowdedTable());
      fact(`${FILES} renames, a long-lived connection${old ? ', the old index' : ''}, ms`, {
        commits,
        index
      });
      const middle = [...commits].sort((a, b) => a - b)[1];
      return middle > 2000 ? `the commit takes ${middle} ms, through ${index}` : null;
    }
  });

  // A computer that comes back after 5 000 changes.
  const { s, f } = await bigFolder();
  await open(s);
  let since = await seqOf(s);
  const epoch = await epochOf(s);
  await renameAll(db, { s, f });
  const pages = [];
  for (let more = true; more;) {
    const before = performance.now();
    const answer = await db.one('select private.space_folder_changes($1, $2, $3)', [
      s.team,
      epoch,
      since
    ]);
    pages.push(Math.round(performance.now() - before));
    if (answer.kind !== 'ok') throw new Error(`The reading answered ${answer.kind}`);
    ({ seq: since, more } = answer);
  }
  fact(`reading ${FILES} changes, ms for every 1 000`, pages);

  // The first list of the same space, through the request of a computer.
  const computer = await mount(s, s.owner);
  const times = [];
  const list = await readList(async page => {
    const before = performance.now();
    const answer = await listPage(computer, page);
    times.push(Math.round(performance.now() - before));
    return answer;
  });
  fact(`the first list of ${FILES} files, ms for every page`, { times, rows: list.pages });

  await expectation(
    'PRICE-REQUEST',
    `a request of a computer beside ${FILES} files does not look at them one by one`,
    async () => {
      const one = [...list.items.values()].find(item => item.kind === 'file');
      const place = (await createFolder(computer, 'Place')).item.id;
      const times = {};
      for (const [what, run] of Object.entries({
        'a new folder': () => createFolder(computer, 'New', { parent: f }),
        'the same folder again': () => createFolder(computer, 'New', { parent: f }),
        'a file renamed': () => updateItem(computer, one.id, { name: 'renamed.txt' }),
        'the folder moved': () => updateItem(computer, f, { parent: place })
      })) {
        const started = performance.now();
        const answer = await run();
        times[what] = Math.round(performance.now() - started);
        if (answer.kind !== 'ok') return `${what}: ${JSON.stringify(answer)}`;
      }
      fact(`one request beside ${FILES} files, ms`, times);
      const slow = Object.entries(times).filter(([, ms]) => ms > 1500);
      return slow.length ? `too slow: ${JSON.stringify(slow)}` : null;
    }
  );

  await expectation(
    'PRICE-AUDIT',
    `the audit of ${FILES} files fits into its second, also when their folder is in the trash`,
    async () => {
      const times = {};
      for (const state of ['shown', 'trashed']) {
        if (state === 'trashed') await trash(s, f);
        const started = performance.now();
        const differences = await audited(s);
        times[state] = Math.round(performance.now() - started);
        if (differences) return `${state}: ${differences} differences`;
      }
      fact(`the audit of ${FILES} files, ms`, times);
      return Math.max(...Object.values(times)) > 1000 ? `too slow: ${JSON.stringify(times)}` : null;
    }
  );
}
