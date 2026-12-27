// The migrations of the folder on a database that people are writing to, laid the way a release lays them:
// `supabase db push --include-all`. This group needs a database WITHOUT those migrations, so it has a job of
// its own; SPACE_FOLDER_MIGRATIONS is the folder where the job has put them.
import { spawn } from 'node:child_process';
import {
  cpSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { connect, databaseUrl, db, fact, proof, sleep, swap } from './lib.mjs';

const JOURNAL = '20270320100000_space_folder_journal.sql';
const ACCESS = '20270320110000_space_folder_access.sql';
const BACK = '20270328120000_space_folder_back_out_of_a_trashed_folder.sql';
/** A branch that has gone first. In this repository nothing may have a greater number yet. */
const AHEAD = '20991231235959_ahead_of_all.sql';
const versionOf = file => file.split('_', 1)[0];
/** No limit of the migrations is over 2 s; the rest is the work of the CLI around it. */
const LIMIT_S = 2;
const SLACK_S = 4;
/** With the old rule there is no limit: this long is enough to see that. */
const PATIENCE_MS = 15_000;

const source = file => readFileSync(join(process.env.SPACE_FOLDER_MIGRATIONS, file), 'utf8');
/** Each file has a limit of its own. */
const unlimited = sql =>
  swap(
    sql.match(/^set local lock_timeout = '\d+m?s';\n/mu)?.[0] ?? 'set local lock_timeout',
    ''
  )(sql);
/** The order of the two tables before: the members first. */
const membersFirst = sql => {
  const [team] = sql.match(/create trigger space_folder_team_rights [^;]*;\n/u);
  const [member] = sql.match(/create trigger space_folder_member_rights [^;]*;\n/u);
  return swap(team + member, member + team)(sql);
};

/** One push of the release: what is in the repository, and these files of the folder. */
function push(files) {
  const workdir = mkdtempSync(join(tmpdir(), 'space-folder-landing-'));
  const migrations = join(workdir, 'supabase', 'migrations');
  mkdirSync(migrations, { recursive: true });
  cpSync('supabase/migrations', migrations, { recursive: true });
  for (const [name, sql] of Object.entries(files)) writeFileSync(join(migrations, name), sql);
  writeFileSync(join(workdir, 'supabase', 'config.toml'), 'project_id = "space-folder-landing"\n');
  const run = { over: false, code: null, output: '' };
  const command = ['db', 'push', '--db-url', databaseUrl, '--include-all', '--yes'];
  const child = spawn('npx', ['supabase', '--workdir', workdir, ...command], {
    stdio: ['ignore', 'pipe', 'pipe']
  });
  for (const stream of [child.stdout, child.stderr])
    stream.on('data', data => (run.output += String(data)));
  run.ended = new Promise((resolve, reject) => {
    child.on('error', reject);
    child.on('close', code => {
      Object.assign(run, { over: true, code });
      rmSync(workdir, { recursive: true, force: true });
      resolve(run);
    });
  });
  return run;
}
const tail = run => run.output.trim().split('\n').slice(-4).join(' / ');

/** The backend of the push that stands in the queue for this table. */
const queued = table =>
  db.one(
    `select l.pid from pg_locks l where l.relation = $1::regclass and not l.granted
        and l.mode = 'ShareRowExclusiveLock'`,
    [table]
  );
async function standsFor(table, run) {
  for (;;) {
    const pid = await queued(table);
    if (pid) return pid;
    if (run.over) throw new Error(`The push ended before it had to wait: ${tail(run)}`);
    await sleep(50);
  }
}

/** A table and three triggers of each file, and its line in the history: 5 when it has landed, 0 when not. */
const MARKS = {
  [JOURNAL]: ['space_folder_streams', 'space_folder_track_%'],
  [ACCESS]: ['space_folder_mounts', 'space_folder_%_rights']
};
const marksOf = file =>
  db.one(
    `select (select count(*) from pg_class c
              where c.relnamespace = 'private'::regnamespace and c.relname = $1)::int
          + (select count(*) from pg_trigger t where t.tgname like $2)::int
          + (select count(*) from supabase_migrations.schema_migrations m where m.version = $3)::int`,
    [...MARKS[file], versionOf(file)]
  );
async function landed(file, run) {
  await run.ended;
  if (run.code !== 0) return `the push that nobody is in the way of failed: ${tail(run)}`;
  const marks = await marksOf(file);
  return marks === 5 ? null : `the push went well and left ${marks} of 5 marks`;
}

/** A long transaction of somebody else writes the table; then a writer comes behind the migration. */
async function underWriters({ files, file, table }) {
  const long = await connect();
  const writer = await connect();
  let run;
  try {
    await long.query(`begin; lock table ${table} in row exclusive mode`);
    run = push(files);
    const pid = await standsFor(table, run);
    const from = Date.now();
    const behind = writer
      .query(`begin; lock table ${table} in row exclusive mode; rollback`)
      .then(() => (Date.now() - from) / 1000);
    behind.catch(() => {});
    await Promise.race([run.ended, sleep(PATIENCE_MS)]);
    if (!run.over) {
      await db.query('select pg_terminate_backend($1)', [pid]);
      await run.ended;
      return `after ${PATIENCE_MS / 1000} s it still waits, and so does every writer behind it`;
    }
    const took = (Date.now() - from) / 1000;
    const waited = await behind;
    fact(`${versionOf(file)}: gave up after, a writer behind it waited`, `${took} s, ${waited} s`);
    if (run.code === 0) return 'the push says that it went well';
    if (!/lock timeout/u.test(run.output)) return `it failed for another reason: ${tail(run)}`;
    if (took > LIMIT_S + SLACK_S) return `it gave up only after ${took} s`;
    if (waited > LIMIT_S + 1) return `a writer waited ${waited} s behind it`;
    const marks = await marksOf(file);
    return marks ? `it left ${marks} of its 5 marks` : null;
  } finally {
    await Promise.all([long.close(), writer.close()]);
    await run?.ended;
  }
}

/** The way back, word for word as the notes give it. */
function undo(version) {
  const notes = readFileSync('supabase/migrations/ROLLBACK.md', 'utf8');
  const [note] = notes.split(/^## /mu).filter(part => part.startsWith(version));
  return note.match(/```sql\n([\s\S]*?)```/u)[1];
}
const restoring = () =>
  db.one(
    `select pg_get_functiondef(p.oid) || coalesce(p.proacl::text, '') from pg_proc p
      where p.oid = 'public.service_space_folder_restore(text,text,text,jsonb,text)'::regprocedure`
  );

export async function landingProofs() {
  if (!process.env.SPACE_FOLDER_MIGRATIONS)
    throw new Error('The group landing needs the folder of migrations: SPACE_FOLDER_MIGRATIONS');

  await proof(
    'LANDING-JOURNAL',
    'the triggers on team_materials wait two seconds at most for a long transaction, leave nothing, and the push can be repeated',
    {
      old: { client: unlimited },
      check: async ({ rule = sql => sql }) => {
        const files = { [JOURNAL]: rule(source(JOURNAL)) };
        const broke = await underWriters({ files, file: JOURNAL, table: 'public.team_materials' });
        return broke ?? (await landed(JOURNAL, push(files)));
      }
    }
  );

  await proof(
    'LANDING-ACCESS',
    'the triggers on teams, team_members and profiles wait two seconds at most and leave nothing, whichever is taken',
    {
      old: { client: unlimited },
      check: async ({ rule = sql => sql }) => {
        const files = { [JOURNAL]: source(JOURNAL), [ACCESS]: rule(source(ACCESS)) };
        for (const table of ['public.teams', 'public.team_members', 'public.profiles']) {
          const broke = await underWriters({ files, file: ACCESS, table });
          if (broke) return `${table}: ${broke}`;
        }
        return null;
      }
    }
  );

  await proof(
    'LANDING-ORDER',
    'a writer that holds the space and goes on to its members is not caught by the migration, which then lands',
    {
      old: { client: membersFirst },
      check: async ({ rule = sql => sql }) => {
        const files = { [JOURNAL]: source(JOURNAL), [ACCESS]: rule(source(ACCESS)) };
        const writer = await connect();
        let run;
        try {
          await writer.query('begin; lock table public.teams in row exclusive mode');
          run = push(files);
          const pid = await standsFor('public.teams', run);
          // Shorter than the limit of the migration: else that one gives way first.
          await writer.query("set local lock_timeout = '200ms'");
          try {
            await writer.query('lock table public.team_members in row exclusive mode');
          } catch (error) {
            if (error.code !== '55P03') throw error;
            await db.query('select pg_terminate_backend($1)', [pid]);
            return 'the writer waits for the members, the migration that holds them waits for the space';
          }
          await writer.query('commit');
          return await landed(ACCESS, run);
        } finally {
          await writer.close();
          await run?.ended;
        }
      }
    }
  );

  // Last: it leaves all the migrations of the folder in the database. Those with greater numbers from other branches
  // are there already, as they are where a release has gone before this one.
  await proof(
    'LANDING-BACK',
    'the piece for a folder out of the trash lands after greater numbers, twice as once, and goes away without a trace',
    {
      // Without a look at what is there the second run finds nothing to replace.
      old: {
        client: swap(
          "if pg_catalog.strpos(v_body, '-- 20270328120000:') > 0 then return; end if;",
          ''
        )
      },
      check: async ({ rule = sql => sql }) => {
        const all = readdirSync(process.env.SPACE_FOLDER_MIGRATIONS).filter(file =>
          file.endsWith('.sql')
        );
        const others = Object.fromEntries(
          all.filter(file => file !== BACK).map(file => [file, source(file)])
        );
        others[AHEAD] = 'select 1;\n';
        const before = push(others);
        await before.ended;
        if (before.code !== 0) return `the others did not land: ${tail(before)}`;
        const was = await restoring();
        const greater = await db.one(
          'select count(*)::int from supabase_migrations.schema_migrations where version > $1',
          [versionOf(BACK)]
        );
        fact('greater numbers in the database before 20270328120000', greater);
        if (Number(greater) === 0) return 'nothing with a greater number was there before it';
        const sql = rule(source(BACK));
        const it = push({ ...others, [BACK]: sql });
        await it.ended;
        if (it.code !== 0) return `it did not land: ${tail(it)}`;
        try {
          const is = await restoring();
          if (is === was) return 'it landed and changed nothing';
          await db.query(sql);
          if ((await restoring()) !== is) return 'the second time it changes something';
          await db.query(undo(versionOf(BACK)));
          if ((await restoring()) !== was) return 'the way back leaves a trace';
          await db.query(sql);
          return (await restoring()) === is ? null : 'after the way back it lands otherwise';
        } catch (error) {
          return error.message;
        } finally {
          if ((await restoring()) !== was) await db.query(undo(versionOf(BACK)));
          await db.query(
            'delete from supabase_migrations.schema_migrations where version = any($1)',
            [[BACK, AHEAD].map(versionOf)]
          );
        }
      }
    }
  );
}
