// What a writer pays: 5 000 files to the trash and back, and 5 000 renamed, in one transaction. The numbers
// are of a GitHub runner, so only the ratio between the modes says anything.
import { connect, db, fact, folder, object, open, proof, space } from './lib.mjs';
import { perRowStamp } from './races.mjs';

const FILES = 5000;

async function bigFolder() {
  const s = await space();
  const f = await folder(s, 'Big');
  await db.query(
    `insert into public.team_materials (team_id, parent_folder_id, name, kind, category, size_bytes, space_object_id, placement_state)
     select $1, $2, 'file ' || n || '.txt', 'file', 'other', 1000, $3, 'ready' from generate_series(1, $4::int) n`,
    [s.team, f, await object(s), FILES]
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
    await db.query('vacuum analyze public.team_materials');
    await db.query('vacuum analyze private.space_folder_entries');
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
      return extra > 3000 ? `the commit takes ${extra} ms longer than without the folder` : null;
    }
  });
}
