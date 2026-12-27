import { readFileSync, readdirSync } from 'node:fs';
import { afterAll, beforeAll, beforeEach, expect, it } from 'vitest';
import { createTeamTestDb, createUser, type TeamTestDb } from './support/team-db';
import { searchTaskFiles } from './support/task-cleanup';

/**
 * 20270408100000: a file taken off a task goes to the trash only after a whole pass found nothing
 * that names it. Two people at once are in tests/task-cleanup-race: this database has one connection.
 */
const OWNER = 'c9700000-0000-4000-8000-000000000001';
const MONTAGE = 'c9700000-0000-4000-8000-0000000000b1';
let db: TeamTestDb, team: string, folder: string;

beforeAll(async () => {
  db = await createTeamTestDb();
  await createUser(db, { id: OWNER, email: 'portions@example.invalid' });
  await db.root('insert into public.admin_users(user_id)values($1)', [OWNER]);
  team = (
    await db.asUser<{ id: string }>(OWNER, "select id from public.create_team('Portions')")
  )[0]!.id;
  await db.root('set session_replication_role = replica');
  await db.root("update public.teams set storage_backend='r2',storage_pilot=false where id=$1", [
    team
  ]);
  const inside = async (name: string, parent: string | null) =>
    (
      await db.root<{ id: string }>(
        "insert into public.team_materials(team_id,parent_folder_id,name,kind,placement_state)values($1,$2,$3,'folder','ready')returning id",
        [team, parent, name]
      )
    )[0]!.id;
  const root = await inside('Root', null);
  await db.root('update public.teams set storage_root_material_id=$2 where id=$1', [team, root]);
  folder = await inside('Task attachments', root);
  await db.root('set session_replication_role = origin');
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

/** A file of an R2 space that its task brought in and let go of a minute ago. */
async function letGo(): Promise<string> {
  const task = (
    await db.asUser<{ id: string }>(OWNER, "select id from public.create_team_task($1,'Task')", [
      team
    ])
  )[0]!.id;
  const content = (crypto.randomUUID() + crypto.randomUUID()).replaceAll('-', '');
  const object = (
    await db.root<{ id: string }>(
      "insert into public.space_objects(team_id,content_id,byte_size,content_type,r2_key)values($1::uuid,$2::text,7,'video/mp4','t/'||$1::uuid||'/o/'||$2::text)returning id",
      [team, content]
    )
  )[0]!.id;
  const material = (
    await db.root<{ id: string }>(
      "insert into public.team_materials(team_id,name,kind,mime_type,size_bytes,space_object_id,placement_state,parent_folder_id)values($1,'clip.mp4','file','video/mp4',7,$3,'ready',$2)returning id",
      [team, folder, object]
    )
  )[0]!.id;
  await db.root('set session_replication_role = replica');
  await db.root(
    'insert into private.task_owned_uploads(material_id,team_id,task_id,actor_id,upload_operation_id,parent_folder_id)values($1,$2,$5,$3,gen_random_uuid(),$4)',
    [material, team, OWNER, folder, task]
  );
  await db.root(
    "insert into private.task_attachment_cleanup(team_id,task_id,material_id,actor_id,state,not_before)select team_id,task_id,material_id,actor_id,'waiting',now()-interval '1 minute' from private.task_owned_uploads where material_id=$1",
    [material]
  );
  await db.root('set session_replication_role = origin');
  return material;
}
const step = async (until = 'infinity') =>
  (
    await db.root<{ answer: string | null }>(
      'select private.task_cleanup_search_step($1::timestamptz) answer',
      [until]
    )
  )[0]!.answer;
const claim = () => db.root('select public.service_claim_task_cleanup()');
const file = async (material: string) =>
  (
    await db.root<{ lifecycle: string; state: string; reason: string | null; cleared: boolean }>(
      `select m.lifecycle, c.state, c.reason, c.cleared_pass is not null cleared
         from public.team_materials m join private.task_attachment_cleanup c on c.material_id=m.id where m.id=$1`,
      [material]
    )
  )[0]!;
const montage = (material: string, id = MONTAGE) =>
  db.root(
    `insert into private.studio_projects(owner_id,team_id,id,tool,summary,data,revision,seq,device)
     values($1,$2,$3,'montage','{}',$4,1,(random()*1e9)::bigint,repeat('d',32))
     on conflict(owner_id,team_id,id) do update set data=excluded.data`,
    [OWNER, team, id, JSON.stringify({ clips: [{ id: material, name: 'clip.mp4' }] })]
  );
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

it('no migration writes past the fences', () => {
  for (const name of readdirSync('supabase/migrations').filter(entry => entry.endsWith('.sql'))) {
    const sql = readFileSync(`supabase/migrations/${name}`, 'utf8').replace(/--.*$/gm, '');
    expect(sql, name).not.toMatch(
      /set\s+(local\s+)?session_replication_role|disable\s+trigger\s+(all|user|task_cleanup)|isolation\s+level/i
    );
  }
});
