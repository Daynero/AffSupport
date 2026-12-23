// Temporary: the old and the new way to give names and numbers, side by side, with the plans.
import { readFileSync } from 'node:fs';
import { connect, db, open } from './lib.mjs';
import { bigFolder } from './price.mjs';

const SIGNATURE = 'private.space_folder_number(uuid,bigint)';
export async function diagnose() {
  await db.query(
    `insert into private.space_folder_entries (team_id, material_id, parent_id, kind, name, alias, alias_key, state, born_at, seq)
     select md5('t' || t)::uuid, gen_random_uuid(), md5('p' || t)::uuid, 'file', 'f' || n, 'f' || n, 'f' || n, 'active', now(), n
       from generate_series(1, 500) t, generate_series(1, 8) n`
  );
  const current = await db.one(`select pg_get_functiondef($1::regprocedure)`, [SIGNATURE]);
  const previous = readFileSync(new URL('./diagnose-old.sql', import.meta.url), 'utf8');
  for (const [name, source] of [
    ['sets', previous],
    ['rows', current]
  ]) {
    await db.query(source);
    for (const mode of ['auto', 'force_generic_plan']) {
      for (const statistics of ['fresh', 'from before the space']) {
        if (statistics !== 'fresh') await db.query('vacuum analyze');
        const { s, f } = await bigFolder();
        await open(s);
        if (statistics === 'fresh') await db.query('vacuum analyze');
        const client = await connect('supabase_admin', { statementMs: 0 });
        const seen = [];
        client.on('notice', notice => seen.push(notice.message));
        await client.query(`set plan_cache_mode = ${mode}`);
        await client.query(`load 'auto_explain'`);
        const commits = [];
        for (let round = 0; round < 7; round += 1) {
          await client.query('begin');
          await client.query(
            `update public.team_materials set name = 'x' || name where team_id = $1 and parent_folder_id = $2`,
            [s.team, f]
          );
          if (round === 6) {
            await client.query(
              `set auto_explain.log_min_duration = 400; set auto_explain.log_nested_statements = on;
               set auto_explain.log_analyze = on; set client_min_messages = log`
            );
          }
          const started = performance.now();
          await client.query('commit');
          commits.push(Math.round(performance.now() - started));
        }
        await client.close();
        console.log(`   · ${name}, ${mode}, statistics ${statistics}: ${commits.join(' ')}`);
        for (const text of seen.filter(message => message.includes('plan:')).slice(0, 4)) {
          console.log(text.split('\n').slice(0, 60).join('\n'));
        }
      }
    }
  }
}
