// Temporary: why a stamp of 5 000 rows took 8 s after the other groups, and 0.3 s alone.
import { readFileSync } from 'node:fs';
import { connect, db, open } from './lib.mjs';
import { bigFolder } from './price.mjs';

const SIGNATURE = 'private.space_folder_number(uuid,bigint)';
const show = (name, value) => console.log(`   · ${name}: ${JSON.stringify(value)}`);

async function surroundings(name) {
  show(
    `${name}, table`,
    await db.rows(
      `select n_live_tup::int, n_dead_tup::int, last_vacuum, last_autovacuum, last_analyze, last_autoanalyze,
            pg_relation_size(relid)::int as bytes
       from pg_stat_all_tables where relname = 'space_folder_entries'`
    )
  );
  show(
    `${name}, indexes`,
    await db.rows(
      `select indexrelname, pg_relation_size(indexrelid)::int as bytes, idx_scan::int, idx_tup_read::bigint
       from pg_stat_all_indexes where relname = 'space_folder_entries'`
    )
  );
  show(
    `${name}, old snapshots`,
    await db.rows(
      `select usename, application_name, state, age(backend_xmin) as age, now() - xact_start as since, left(query, 60) as query
       from pg_stat_activity where backend_xmin is not null and pid <> pg_backend_pid()`
    )
  );
  show(
    `${name}, slots`,
    await db.rows(
      'select slot_name, active, age(xmin) as xmin, age(catalog_xmin) as catalog from pg_replication_slots'
    )
  );
  show(
    `${name}, statistics`,
    await db.rows(
      `select attname, null_frac, n_distinct, left(most_common_freqs::text, 60) as freqs, correlation
       from pg_stats where schemaname = 'private' and tablename = 'space_folder_entries'`
    )
  );
}

async function renames(name) {
  const { s, f } = await bigFolder();
  await open(s);
  await db.query('vacuum analyze public.team_materials');
  await db.query('vacuum analyze private.space_folder_entries');
  const client = await connect('supabase_admin', { statementMs: 0 });
  const seen = [];
  client.on('notice', notice => seen.push(notice.message));
  await client.query(`load 'auto_explain'`);
  const commits = [];
  for (let round = 0; round < 4; round += 1) {
    await client.query('begin');
    await client.query(
      `update public.team_materials set name = 'x' || name where team_id = $1 and parent_folder_id = $2`,
      [s.team, f]
    );
    if (round === 3) {
      await client.query(
        `set auto_explain.log_min_duration = 700; set auto_explain.log_nested_statements = on;
         set auto_explain.log_analyze = on; set client_min_messages = log`
      );
    }
    const started = performance.now();
    await client.query('commit');
    commits.push(Math.round(performance.now() - started));
  }
  await client.close();
  show(name, commits);
  for (const text of seen.filter(message => message.includes('plan:')).slice(0, 4)) {
    console.log(text.split('\n').slice(-70).join('\n'));
  }
}

export async function diagnose() {
  await surroundings('after the other groups');
  await renames('sets, narrow vacuum');
  await surroundings('after the renames');
  const current = await db.one(`select pg_get_functiondef($1::regprocedure)`, [SIGNATURE]);
  await db.query(readFileSync(new URL('./diagnose-rows.sql', import.meta.url), 'utf8'));
  await renames('rows, narrow vacuum');
  await db.query(current);
  await db.query('vacuum analyze');
  await renames('sets, after a vacuum of everything');
}
