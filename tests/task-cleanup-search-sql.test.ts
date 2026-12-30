import { readFileSync, readdirSync } from 'node:fs';
import { afterAll, beforeAll, beforeEach, expect, it } from 'vitest';
import { createTeamTestDb, type TeamTestDb } from './support/team-db';
import { cleanupSpace, searchTaskFiles } from './support/task-cleanup';

/**
 * 20270408100000: a file taken off a task goes to the trash only after a whole pass found nothing
 * that names it. Two people at once are in tests/task-cleanup-races-postgres: this database has one connection.
 */
type Space = Awaited<ReturnType<typeof cleanupSpace>>;
let db: TeamTestDb,
  letGo: Space['letGo'],
  montage: Space['montage'],
  moved: Space['moved'],
  file: Space['file'];

beforeAll(async () => {
  db = await createTeamTestDb();
  ({ letGo, montage, moved, file } = await cleanupSpace(db));
}, 240_000);
afterAll(async () => {
  await db?.close();
});
beforeEach(async () => {
  await db.root(
    "update private.task_attachment_cleanup set state='cancelled' where state in ('waiting','claimed')"
  );
  await db.root('delete from private.task_cleanup_passes');
  await db.root('delete from private.studio_projects');
});

const step = async (until = 'infinity') =>
  (
    await db.root<{ answer: string | null }>(
      'select private.task_cleanup_search_step($1::timestamptz) answer',
      [until]
    )
  )[0]!.answer;
const claim = () => db.root('select public.service_claim_task_cleanup()');
const kept = { lifecycle: 'active', state: 'retained', reason: 'cleanup_referenced' };
/** Starts a pass and reads the first few tables. */
const halfway = async () => {
  expect([await step(), await step()]).toEqual(['noticed', 'started']);
  for (let n = 0; n < 5; n++) expect(await step('-infinity')).toBe('read');
};

it('nothing goes before a whole pass, and what nothing names goes after it', async () => {
  const material = await letGo();
  await claim();
  expect(await file(material)).toMatchObject({ lifecycle: 'active', state: 'waiting' });
  await halfway();
  await claim();
  expect(await file(material)).toMatchObject({ lifecycle: 'active', state: 'waiting' });
  expect(await step()).toBe('finished');
  await claim();
  expect(await file(material)).toMatchObject({ lifecycle: 'trashed', state: 'trashed' });
});

it('a file in a montage stays', async () => {
  const material = await letGo();
  await montage(material);
  const free = await letGo();
  await searchTaskFiles(db);
  await claim();
  expect(await file(material)).toMatchObject(kept);
  expect(await file(free)).toMatchObject({ lifecycle: 'trashed' });
});

it('interrupted after every portion, it goes on from there and reads each table once', async () => {
  const material = await letGo();
  const named = await letGo();
  await montage(named);
  expect([await step(), await step()]).toEqual(['noticed', 'started']);
  const seen: string[] = [];
  let answer: string | null;
  do {
    // What the server does to a portion it cancels: nothing of it stays. Every eighth, for time.
    if (seen.length % 8 === 0) {
      await db.root('begin');
      await step('-infinity');
      await db.root('rollback');
    }
    answer = await step('-infinity');
    seen.push(
      (
        await db.root<{ at: string }>(
          "select concat_ws('.',schema_name,table_name,next_block) at from private.task_cleanup_passes"
        )
      )[0]!.at
    );
  } while (answer === 'read');
  expect(answer).toBe('finished');
  expect(new Set(seen).size).toBe(seen.length);
  const tables = (
    await db.root<{ n: number }>(
      'select count(*)::int n from private.task_cleanup_reference_tables()'
    )
  )[0]!.n;
  expect(seen.length).toBeGreaterThanOrEqual(tables);
  await claim();
  expect(await file(material)).toMatchObject({ lifecycle: 'trashed' });
  expect(await file(named)).toMatchObject(kept);
}, 240_000);

it('named in the middle of a pass, a file is not cleared by it and the next one finds the name', async () => {
  const material = await letGo();
  await halfway();
  // Written and taken back: the pass itself finds nothing, only the fence has seen it.
  await montage(material);
  await db.root('delete from private.studio_projects');
  expect(await step()).toBe('finished');
  await claim();
  expect(await file(material)).toMatchObject({
    lifecycle: 'active',
    state: 'waiting',
    cleared: false
  });
  await montage(material);
  await searchTaskFiles(db);
  expect(await file(material)).toMatchObject(kept);
});

it('three files whose Google Drive is not there do not stop the rest', async () => {
  const away = [await letGo(), await letGo(), await letGo()];
  await db.root('set session_replication_role = replica');
  await db.root(
    "update public.team_materials set connection_id=gen_random_uuid(), space_object_id=null, drive_file_id='away-'||id where id = any($1)",
    [away]
  );
  await db.root('set session_replication_role = origin');
  const material = await letGo();
  await searchTaskFiles(db);
  for (let minute = 0; minute < 2; minute++) await claim();
  expect(await file(material)).toMatchObject({ lifecycle: 'trashed' });
  for (const one of away)
    expect(await file(one)).toMatchObject({ lifecycle: 'active', state: 'waiting', cleared: true });
});

it('named between the pass and the trash, a file waits for another pass', async () => {
  const material = await letGo();
  await searchTaskFiles(db);
  expect(await file(material)).toMatchObject({ state: 'waiting', cleared: true });
  await montage(material);
  await claim();
  expect(await file(material)).toMatchObject({
    lifecycle: 'active',
    state: 'waiting',
    cleared: false
  });
});

it('a montage that arrives after the file went brings it back; a person who trashed it is obeyed', async () => {
  const material = await letGo();
  await searchTaskFiles(db);
  await claim();
  expect(await file(material)).toMatchObject({ lifecycle: 'trashed' });
  await montage(material);
  expect(await file(material)).toMatchObject(kept);

  const second = await letGo();
  await searchTaskFiles(db);
  await claim();
  await db.root('update public.team_materials set trashed_at=clock_timestamp() where id=$1', [
    second
  ]);
  await montage(second, 'c9700000-0000-4000-8000-0000000000b2');
  expect(await file(second)).toMatchObject({ lifecycle: 'trashed', state: 'trashed' });
});

it('what a person put in the trash before the search came to it is theirs, and no montage takes it out', async () => {
  const material = await letGo();
  await moved('trash', material, db);
  await searchTaskFiles(db);
  await claim();
  expect(await file(material)).toMatchObject({ lifecycle: 'trashed', state: 'cancelled' });
  await montage(material);
  expect(await file(material)).toMatchObject({ lifecycle: 'trashed', state: 'cancelled' });
});

/** Gone, named by a montage, and not brought back in time. */
const late = async () => {
  const material = await letGo();
  await searchTaskFiles(db);
  await claim();
  await db.root('set session_replication_role = replica');
  await montage(material);
  await db.root(
    "update private.task_attachment_cleanup set reason='cleanup_pending' where material_id=$1",
    [material]
  );
  await db.root('set session_replication_role = origin');
  expect(await file(material)).toMatchObject({ lifecycle: 'trashed', state: 'trashed' });
  return material;
};

it('a file that comes back late comes back over the limit too', async () => {
  const material = await late();
  await db.root('begin');
  try {
    await db.db.exec(
      "create or replace function private.space_capacity_bytes(p_team uuid) returns bigint language sql stable set search_path='' as 'select 0::bigint'"
    );
    await db.root('savepoint person');
    await expect(moved('restore', material, db)).rejects.toThrow('STORAGE_QUOTA_EXCEEDED');
    await db.root('rollback to savepoint person');
    await db.root(
      'select private.task_cleanup_return_file(id) from private.task_attachment_cleanup where material_id=$1',
      [material]
    );
    expect(await file(material)).toMatchObject(kept);
  } finally {
    await db.root('rollback');
  }
});

it('a file that cannot go does not stop the others', async () => {
  const [bad, good] = [await letGo(), await letGo()];
  await searchTaskFiles(db);
  await db.db.exec(
    `create function public.zz_refuse() returns trigger language plpgsql as $$ begin raise exception 'WRONG_STATE'; end $$;
     create trigger zz_refuse before update on public.team_materials for each row when (old.id = '${bad}') execute function public.zz_refuse()`
  );
  try {
    await claim();
    expect(await file(bad)).toMatchObject({ lifecycle: 'active', state: 'waiting' });
    expect(await file(good)).toMatchObject({ lifecycle: 'trashed' });
  } finally {
    await db.db.exec(
      'drop trigger zz_refuse on public.team_materials; drop function public.zz_refuse()'
    );
  }
});

it('a table nobody knows stops everything: before a pass, inside it and after it', async () => {
  const unknown = 'create table public.zz_notes(id bigint, body text)';
  const uncovered = async () =>
    (
      await db.root<{ t: string[] | null }>(
        'select uncovered_tables t from public.analytics_task_cleanup_search'
      )
    )[0]!.t;
  const material = await letGo();
  await db.root(unknown);
  try {
    expect(await uncovered()).toEqual(['public.zz_notes']);
    expect(await searchTaskFiles(db)).toEqual(['noticed']);
  } finally {
    await db.root('drop table public.zz_notes');
  }
  expect([await step(), await step('-infinity')]).toEqual(['started', 'read']);
  await db.root(unknown);
  expect(await step()).toBe('abandoned');
  await db.root('drop table public.zz_notes');
  await searchTaskFiles(db);
  expect(await file(material)).toMatchObject({ state: 'waiting', cleared: true });
  await db.root(unknown);
  try {
    await claim();
    expect(await file(material)).toMatchObject({
      lifecycle: 'active',
      state: 'waiting',
      cleared: false
    });
  } finally {
    await db.root('drop table public.zz_notes');
  }
});

it('a new column in a table that was set aside makes it unknown', async () => {
  await db.root('alter table public.release_testers add column note text');
  try {
    expect(await db.root('select * from private.task_cleanup_uncovered_tables() t')).toEqual([
      { t: 'public.release_testers' }
    ]);
  } finally {
    await db.root('alter table public.release_testers drop column note');
  }
  expect(await db.root('select * from private.task_cleanup_uncovered_tables() t')).toEqual([]);
});

it('a table that was rewritten is read from its start', async () => {
  const material = await letGo();
  expect([await step(), await step()]).toEqual(['noticed', 'started']);
  const at = () =>
    db.root<{ table_name: string; filenode: number | null; next_block: number }>(
      'select table_name, filenode, next_block::int from private.task_cleanup_passes'
    );
  // As if it had stopped inside the table with the montages, past its only block.
  await db.root(
    "update private.task_cleanup_passes set schema_name='private',table_name='studio_projects',next_block=1,filenode=pg_relation_filenode('private.studio_projects')"
  );
  await db.root('alter table private.studio_projects disable trigger task_cleanup_reference_fence');
  await montage(material);
  await db.root('alter table private.studio_projects enable trigger task_cleanup_reference_fence');
  await db.root('vacuum full private.studio_projects');
  await step('-infinity');
  expect((await at())[0]!.table_name).toBe('studio_projects');
  expect(await file(material)).toMatchObject(kept);
});

it('a pass begins once a day, takes fifty files, and a file from before waits its week', async () => {
  const first = await letGo();
  await db.root(
    "update private.task_attachment_cleanup set search_after=now()+interval '7 days' where material_id=$1",
    [first]
  );
  expect(await searchTaskFiles(db)).toEqual(['noticed']);
  const second = await letGo();
  expect(await searchTaskFiles(db)).toEqual(['noticed', 'started', 'finished']);
  expect(await file(first)).toMatchObject({ state: 'waiting', cleared: false });
  expect(await file(second)).toMatchObject({ cleared: true });
  await letGo();
  expect([await step(), await step()]).toEqual(['noticed', null]);
  for (let n = 0; n < 55; n++) await letGo();
  await searchTaskFiles(db);
  expect(
    await db.root('select files from private.task_cleanup_passes order by id desc limit 1')
  ).toEqual([{ files: 50 }]);
}, 120_000);

it('the worker is woken for a file that may go, not for one that waits', async () => {
  const due = async () => {
    const body = (
      await db.root<{ body: string }>(
        "select pg_get_functiondef('private.invoke_catalog_updater_worker()'::regprocedure) body"
      )
    )[0]!.body;
    const ask = /exists\(select 1 from private\.task_attachment_cleanup where [^;]*?\)\)\)/.exec(
      body
    )![0];
    return (await db.root<{ due: boolean }>(`select ${ask} due`))[0]!.due;
  };
  await letGo();
  expect(await due()).toBe(false);
  await searchTaskFiles(db);
  expect(await due()).toBe(true);
});

it('undone, the older bodies stand and nothing of the search is left', async () => {
  const awaited = await late();
  await db.root('delete from private.studio_projects');
  const material = await letGo();
  await searchTaskFiles(db);
  await db.root('begin');
  try {
    // The newest first: a later migration has lines of its own in the list this one takes back.
    for (const undo of [
      '20270426100000_agent_access.sql',
      '20270408_task_files_are_searched_for_in_portions.sql'
    ])
      await db.db.exec(
        readFileSync(`supabase/rollback/${undo}`, 'utf8').replace(/^(begin|commit);$/gm, '')
      );
    // A montage named it, and only the search would have brought it back.
    expect(
      await db.root('select lifecycle from public.team_materials where id=$1', [awaited])
    ).toEqual([{ lifecycle: 'active' }]);
    expect(await db.root('select private.task_cleanup_coverage_verified() ok')).toEqual([
      { ok: true }
    ]);
    await montage(material);
    expect(
      await db.root(
        "select proname from pg_proc where proname like 'task\\_cleanup\\_%' and pronamespace='private'::regnamespace order by 1"
      )
    ).toEqual(
      ['coverage_verified', 'has_reference', 'receipt', 'reference_tables'].map(name => ({
        proname: `task_cleanup_${name}`
      }))
    );
  } finally {
    await db.root('rollback');
  }
});

it('no migration writes past the fences', () => {
  for (const name of readdirSync('supabase/migrations').filter(entry => entry.endsWith('.sql'))) {
    const sql = readFileSync(`supabase/migrations/${name}`, 'utf8').replace(/--.*$/gm, '');
    expect(sql, name).not.toMatch(
      /set\s+(local\s+)?session_replication_role|disable\s+trigger\s+(all|user|task_cleanup)|isolation\s+level/i
    );
  }
});
