// Temporary: which index the search of a neighbour takes, by the state of the table, and by how much.
import { closeAll, connect, db, open } from './lib.mjs';
import { bigFolder } from './price.mjs';

const search = condition => `
  with freed as materialized (
    select distinct e.freed_parent_id as parent_id, e.freed_key as key from private.space_folder_entries e
     where e.team_id = $1 and e.seq is null and e.freed_key is not null
  ), heir as (
    select neighbour.material_id from freed cross join lateral (
      select n.material_id from private.space_folder_entries n
       where n.team_id = $1 and n.parent_id = freed.parent_id and n.name_key = freed.key
         and n.state = 'active' and ${condition}
       order by n.born_at, n.material_id limit 1 for update skip locked) neighbour
    where not exists (
      select 1 from private.space_folder_entries taken
       where taken.team_id = $1 and taken.parent_id = freed.parent_id
         and taken.alias_key = freed.key and taken.state = 'active')
  )
  update private.space_folder_entries e set seq = null from heir
   where e.team_id = $1 and e.material_id = heir.material_id`;
const searches = {
  old: 'n.alias_key is distinct from n.name_key and n.alias_key is not null',
  new: 'n.alias_key is distinct from n.name_key',
  strict: 'n.alias_key <> n.name_key'
};
const admin = await connect('supabase_admin', { statementMs: 0 });

function scanOf(plan) {
  if (plan.Alias === 'n') return plan;
  for (const child of plan.Plans ?? []) {
    const found = scanOf(child);
    if (found) return found;
  }
  return null;
}
async function choice(name, without = []) {
  await admin.query('begin');
  for (const index of without) await admin.query(`drop index private.${index}`);
  const { rows } = await admin.query(
    `explain (generic_plan, format json) ${search(searches[name])}`
  );
  await admin.query('rollback');
  const scan = scanOf(rows[0]['QUERY PLAN'][0].Plan);
  return `${scan['Index Name'] ?? scan['Node Type']} cost ${scan['Total Cost']} rows ${scan['Plan Rows']}`;
}
async function look(state) {
  await admin.query('vacuum analyze private.space_folder_entries');
  console.log(`== ${state}`);
  const { rows } = await db.query(
    `select relname, relpages, reltuples::int from pg_class
      where oid in (select indexrelid from pg_index where indrelid = 'private.space_folder_entries'::regclass)
         or oid = 'private.space_folder_entries'::regclass order by 1`
  );
  console.log(rows.map(r => `${r.relname} ${r.relpages}p/${r.reltuples}t`).join(', '));
  const numbered = 'space_folder_entries_numbered_idx';
  const strict = 'space_folder_strict_idx';
  const alias = 'space_folder_entries_alias_idx';
  console.log(
    `old:    ${await choice('old', [strict])} | without alias: ${await choice('old', [strict, alias])}`
  );
  console.log(
    `new:    ${await choice('new', [strict])} | without numbered: ${await choice('new', [strict, numbered])}`
  );
  console.log(
    `strict: ${await choice('strict', [numbered])} | without strict: ${await choice('strict', [numbered, strict])}`
  );
}
const crowd = numbered =>
  db.query(
    `insert into private.space_folder_entries
       (team_id, material_id, parent_id, kind, name, alias, alias_key, state, born_at, seq)
     select team, gen_random_uuid(), team, 'file', case when $1 and n = 2 then '1.txt' else n || '.txt' end,
            case when $1 and n = 2 then '1 2.txt' else n || '.txt' end,
            case when $1 and n = 2 then '1 2.txt' else n || '.txt' end, 'active', now(), n
     from (select gen_random_uuid() as team from generate_series(1, 100)) teams, generate_series(1, 8) n`,
    [numbered]
  );
async function massRename(big, times = 1) {
  const took = [];
  for (let round = 0; round < times; round += 1) {
    await admin.query('begin');
    await admin.query(
      `update public.team_materials set name = 'x' || name where team_id = $1 and parent_folder_id = $2`,
      [big.s.team, big.f]
    );
    const from = performance.now();
    await admin.query('commit');
    took.push(Math.round(performance.now() - from));
  }
  console.log(`commits of 5000 renames, ms: ${took}`);
}

await db.query(`create index space_folder_strict_idx on private.space_folder_entries (team_id, parent_id, name_key)
  where state = 'active' and alias_key is not null and alias_key <> name_key`);
await admin.query('set plan_cache_mode = force_generic_plan');
const big = await bigFolder();
await open(big.s);
await look('one large space, just opened');
await massRename(big);
await look('after 5 000 renames');
await crowd(false);
await look('and 100 small spaces');
await crowd(true);
await look('and 100 small spaces with one `name 2` each');
await massRename(big, 3);
await look('after 3 more rounds of 5 000 renames');
await massRename(big, 6);
await look('after 6 more rounds of 5 000 renames');
await db.query(`delete from private.space_folder_entries where alias_key <> name_key and team_id not in
  (select team_id from private.space_folder_entries where alias_key <> name_key limit 3)`);
await look('and only a few `name 2` left in the whole table');
await massRename(big, 3);
await closeAll();
