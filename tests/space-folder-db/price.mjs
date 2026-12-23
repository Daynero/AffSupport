// What a writer pays: 5 000 files to the trash and back, and 5 000 renamed, in one transaction. The numbers
// are of a GitHub runner, so only the ratio between the modes says anything.
import { connect, db, fact, folder, open, proof, space } from './lib.mjs';
import { perRowStamp } from './races.mjs';

const FILES = 5000;

export async function bigFolder() {
  const s = await space();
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
    [s.team, f, FILES]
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

/** The slow statements inside one commit of 5 000 renames, with their real plans. */
async function plans({ s, f }) {
  const client = await connect('supabase_admin', { statementMs: 0 });
  const seen = [];
  client.on('notice', notice => seen.push(notice.message));
  try {
    await client.query(`load 'auto_explain'`);
    await client.query(`set auto_explain.log_min_duration = 200`);
    await client.query(`set auto_explain.log_nested_statements = on`);
    await client.query(`set auto_explain.log_analyze = on`);
    await client.query('begin');
    await client.query(
      `update public.team_materials set name = 'y' || name where team_id = $1 and parent_folder_id = $2`,
      [s.team, f]
    );
    seen.length = 0;
    await client.query('set client_min_messages = log');
    await client.query('commit');
  } finally {
    await client.close();
  }
  return seen.filter(text => text.includes('plan:'));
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
      if (!old && opened.rename.commit > 1000) {
        for (const plan of await plans(big)) console.log(plan);
      }
      const extra = Math.max(
        ...Object.keys(opened).map(step => opened[step].commit - closed[step].commit)
      );
      return extra > 3000 ? `the commit takes ${extra} ms longer than without the folder` : null;
    }
  });
}
