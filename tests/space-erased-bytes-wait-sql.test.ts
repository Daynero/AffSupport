import { readFileSync } from 'node:fs';

import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { createTeamTestDb, createUser, type TeamTestDb } from './support/team-db';

/**
 * What the trash gives up is erased from storage a week later (20270328100000), on the real
 * migration chain and through the functions the space itself calls.
 *
 * Marked [guard]: true before the migration too, and has to stay so. Every other test fails without it.
 */

const OWNER = '27032810-0000-4000-8000-000000000001';
const SPACE = 100_000;

let db: TeamTestDb;
let team: string;
let root: string;
let made = 0;

const one = async <T>(sql: string, params: unknown[] = []) =>
  (await db.root<{ v: T }>(sql, params))[0]!.v;

const admit = (content: string, bytes: number, video = false) =>
  one<{ kind: string; uploadId?: string }>(
    'select public.service_admit_space_upload($1,$2::jsonb) as v',
    [
      OWNER,
      JSON.stringify({
        teamId: team,
        parentMaterialId: root,
        name: `File ${++made}.${video ? 'mp4' : 'png'}`,
        contentType: video ? 'video/mp4' : 'image/png',
        bytes: String(bytes),
        contentId: content,
        ingress: 'explorer',
        idempotencyKey: `erased-key-${String(made).padStart(8, '0')}`,
        category: video ? 'video' : 'image',
        classificationSource: 'mime',
        fileExtension: video ? 'mp4' : 'png'
      })
    ]
  );
const upload = async (content: string, bytes: number, video = false) => {
  const { uploadId } = await admit(content, bytes, video);
  await db.root('select public.service_attach_space_upload($1,$2,$3)', [
    uploadId,
    OWNER,
    `r2-${made}`
  ]);
  await db.root('select public.service_mark_space_upload_completing($1,$2,$3,$4,$5)', [
    uploadId,
    team,
    OWNER,
    content,
    `${'e'.repeat(32)}-1`
  ]);
  return one<string>(
    "select public.service_complete_space_upload($1,$2,$3,'{}'::jsonb)->>'id' as v",
    [uploadId, team, OWNER]
  );
};
const trash = (id: string) =>
  db.root('select public.service_mutate_space_materials($1,$2,$3::jsonb)', [
    OWNER,
    team,
    JSON.stringify({ action: 'trash', materialIds: [id] })
  ]);
const empty = () => db.root('select public.service_empty_space_trash($1,$2,null)', [OWNER, team]);
const erase = async (id: string) => {
  await trash(id);
  await empty();
};
const used = () => one<string>('select private.space_used_bytes($1)::text as v', [team]);
const state = (content: string) =>
  one<string>(
    "select string_agg(state,',' order by created_at) as v from public.space_objects where team_id=$1 and content_id=$2 and kind='original'",
    [team, content]
  );
/** What waits to be erased: its reason, and in how many hours. */
const waits = async () =>
  (
    await db.root<{ w: string }>(
      `select reason||' '||round(extract(epoch from due_at-now())/3600) as w
         from public.space_object_purges where team_id=$1 and state='due' order by 1`,
      [team]
    )
  ).map(row => row.w);
/** The pictures of a file and what waits for them, and what the page says about its own picture. */
const pictures = (content: string) =>
  db.root<{ variant: string; state: string; days: number | null }>(
    `select o.variant,o.state,round(extract(epoch from q.due_at-now())/86400)::integer as days
       from public.space_objects o left join public.space_object_purges q on q.object_id=o.id
      where o.team_id=$1 and o.content_id=$2 and o.kind='derivative' and o.state<>'purged' order by 1`,
    [team, content]
  );
const picture = (id: string) =>
  one<string>(
    "select provider_thumbnail_state||coalesce(':'||provider_thumbnail_reason,'') as v from public.team_materials where id=$1",
    [id]
  );
const passes = (time: string) =>
  db.root(
    "update public.space_object_purges set due_at=due_at-$2::interval,next_attempt_at=next_attempt_at-$2::interval where team_id=$1 and state='due'",
    [team, time]
  );
const claimed = () =>
  one<{ objectId: string; key: string; fence: number }[]>(
    "select public.service_claim_space_object_purges('erased-worker',50) as v"
  );

/** As the space erasure does it: the files first, then the space. */
const removeSpace = async () => {
  await db.root(
    'delete from public.team_materials where team_id=$1 and space_object_id is not null',
    [team]
  );
  await db.root('delete from public.teams where id=$1', [team]);
};

beforeAll(async () => {
  db = await createTeamTestDb();
  await createUser(db, { id: OWNER, email: 'erased@space.test' });
  await db.root('insert into public.storage_r2_pilots(user_id,max_space_bytes) values($1,$2)', [
    OWNER,
    SPACE
  ]);
}, 120_000);
afterAll(() => db?.close());
beforeEach(async () => {
  if (team) await removeSpace();
  const space = await one<{ teamId: string; rootMaterialId: string }>(
    "select public.service_create_r2_space($1,'Erased',$2) as v",
    [OWNER, `erased-space-key-${String(++made).padStart(6, '0')}`]
  );
  [team, root] = [space.teamId, space.rootMaterialId];
});

describe('a file erased from the trash of a space', () => {
  const content = 'a'.repeat(64);

  it('keeps its bytes for a week, and gives them up after it', async () => {
    await erase(await upload(content, 500));
    expect(await waits()).toEqual(['trash_emptied 168']);
    expect(await one('select private.space_storage_sweeper_has_work() as v')).toBe(false);
    await passes('6 days 23 hours');
    expect(await claimed()).toEqual([]);
    await passes('2 hours');
    expect((await claimed()).map(item => item.key)).toEqual([`t/${team}/o/${content}`]);
  });

  it('frees its room in the plan at once [guard]', async () => {
    const id = await upload(content, SPACE - 100);
    expect(await used()).toBe(String(SPACE - 100));
    expect((await admit('b'.repeat(64), 500)).kind).toBe('quota');
    await erase(id);
    expect(await used()).toBe('0');
    expect((await admit('b'.repeat(64), SPACE - 100)).kind).not.toBe('quota');
  });

  it('is the same file again when it is sent within the week', async () => {
    await erase(await upload(content, 500));
    await passes('3 days');
    expect(await claimed()).toEqual([]);
    expect((await admit(content, 500)).kind).toBe('exists');
    expect(await state(content)).toBe('committed');
    expect(await waits()).toEqual([]);
    expect(await used()).toBe('500');
    await passes('30 days');
    expect(await claimed()).toEqual([]);
  });

  it('comes back with its pictures, and goes with them', async () => {
    const id = await upload(content, 500, true);
    const object = await one<string>(
      'select space_object_id as v from public.team_materials where id=$1',
      [id]
    );
    // An agent has made them and has told the codec: its job is done and is never opened again.
    await db.root('select private.space_put_derivatives($1,$2::jsonb)', [
      object,
      JSON.stringify(
        ['sprite', 'tile'].map(variant => ({
          variant,
          contentType: 'image/webp',
          bytes: 900,
          width: 200,
          height: 100
        }))
      )
    ]);
    await db.root("update public.space_objects set codec='h264',fps=30 where id=$1", [object]);
    await db.root(
      "update public.space_derivative_jobs set state='ready',claim_id=null,lease_hash=null,lease_until=null where object_id=$1",
      [object]
    );
    await db.root('select private.space_object_preview_sync($1)', [object]);
    expect(await picture(id)).toBe('ready');

    await erase(id);
    await passes('3 days');
    expect((await pictures(content)).map(item => item.days)).toEqual([4, 4]);
    const back = await one<{ materialId: string }>(
      'select public.service_admit_space_upload($1,$2::jsonb) as v',
      [
        OWNER,
        JSON.stringify({
          teamId: team,
          parentMaterialId: root,
          name: 'Back.mp4',
          contentType: 'video/mp4',
          bytes: '500',
          contentId: content,
          ingress: 'explorer',
          idempotencyKey: `erased-back-${String(++made).padStart(8, '0')}`,
          category: 'video',
          classificationSource: 'mime',
          fileExtension: 'mp4'
        })
      ]
    );
    expect(await picture(back.materialId)).toBe('ready');
    expect(await pictures(content)).toEqual([
      { variant: 'sprite', state: 'committed', days: null },
      { variant: 'tile', state: 'committed', days: null }
    ]);

    await erase(back.materialId);
    expect((await pictures(content)).map(item => item.days)).toEqual([7, 7]);
    await passes('8 days');
    expect((await claimed()).map(item => item.key).sort()).toEqual([
      `t/${team}/d/${content}/1/sprite`,
      `t/${team}/d/${content}/1/tile`,
      `t/${team}/o/${content}`
    ]);
  });

  it('needs room in the plan when it comes back', async () => {
    const other = 'b'.repeat(64);
    await erase(await upload(content, SPACE - 100));
    const id = await upload(other, 500);
    expect(await admit(content, SPACE - 100)).toMatchObject({
      kind: 'quota',
      needBytes: String(SPACE - 100),
      freeBytes: String(SPACE - 500)
    });
    expect(await state(content)).toBe('purge_pending');
    expect(await waits()).toEqual(['trash_emptied 168']);
    expect(await used()).toBe('500');
    await erase(id);
    expect((await admit(content, SPACE - 100)).kind).toBe('exists');
    expect(await used()).toBe(String(SPACE - 100));
  });

  it('is not an orphan to the daily look at storage while it waits [guard]', async () => {
    await erase(await upload(content, 500));
    await passes('3 days');
    await db.root('delete from public.space_storage_reconciliations');
    await db.root('select public.service_start_space_reconciliations()');
    const run = await one<{ reconciliationId: string; fence: number }>(
      "select public.service_claim_space_reconciliation('erased-worker') as v"
    );
    const old = new Date(Date.now() - 5 * 24 * 3600_000).toISOString();
    const page = await one<{ orphans: unknown[]; missing: number }>(
      'select public.service_space_reconcile_page($1,$2,$3::jsonb,0,true) as v',
      [
        run.reconciliationId,
        run.fence,
        JSON.stringify([{ key: `t/${team}/o/${content}`, etag: 'e', lastModified: old }])
      ]
    );
    expect(page).toMatchObject({ orphans: [], missing: 0 });
  });

  it('is not given by its public link any more', async () => {
    const id = await upload(content, 500);
    const [link] = await db.asUser<{ token: string }>(
      OWNER,
      'select public.space_share_link_get_or_create($1,$2) as token',
      [team, id]
    );
    const opened = () =>
      db.root('select state from public.service_space_share_open($1)', [link!.token]);
    expect(await opened()).toHaveLength(1);
    await erase(id);
    expect(await waits()).toContain('trash_emptied 168');
    expect(await opened()).toEqual([]);
  });

  it('is sent anew once its bytes are gone [guard]', async () => {
    await erase(await upload(content, 500));
    await passes('8 days');
    const [item] = await claimed();
    await expect(admit(content, 500)).rejects.toThrow('STORAGE_UNAVAILABLE');
    await db.root('select public.service_finish_space_object_purge($1,$2,true,null)', [
      item!.objectId,
      item!.fence
    ]);
    await upload(content, 500);
    expect(await state(content)).toBe('purged,committed');
  });

  it('waits a week as well when the trash let it go by its own time', async () => {
    const id = await upload(content, 500);
    await trash(id);
    await db.root(
      "update public.team_materials set trashed_at=now()-interval '400 days' where id=$1",
      [id]
    );
    await db.root(
      "create or replace function private.space_trash_repaired_at() returns timestamptz language sql stable set search_path = '' as $$ select now() - interval '400 days' $$"
    );
    expect(await one('select public.service_expire_space_trash(200) as v')).toBe(1);
    expect(await waits()).toEqual(['trash_expired 168']);
  });
});

it('every other reason keeps its time [guard]', async () => {
  const hours = (reason: string) =>
    one<number>(
      'select round(extract(epoch from private.space_purge_due_at($1)-now())/3600)::integer as v',
      [reason]
    );
  expect(await hours('catalog_deleted')).toBe(0);
  expect(await hours('space_deleted')).toBe(0);
  expect(await hours('orphan')).toBe(24);
});

it('a deleted space does not wait for the week of its files [guard]', async () => {
  await erase(await upload('c'.repeat(64), 500));
  await removeSpace();
  expect(
    await one(
      'select finished_at is null and next_attempt_at <= clock_timestamp() as v from private.space_storage_removed_spaces where team_ref=$1',
      [team]
    )
  ).toBe(true);
  expect(await one('select private.space_storage_sweeper_has_work() as v')).toBe(true);
});

/** The storage pool of a team edits the same function, and either migration may come first. */
it.each([
  [
    '20270328100000_erased_bytes_wait_a_week',
    'public.service_admit_space_upload(uuid,jsonb)',
    '  if found and not private.space_object_revive(v_object.id) then'
  ],
  [
    '20270328110000_space_folder_returning_content_needs_room',
    'public.service_space_folder_upload(text,text,text,uuid,text,bigint,text,text,timestamp,jsonb,uuid,text,boolean)',
    '    if not private.space_object_revive(o.id) then'
  ]
])('%s puts one piece in and keeps what others have changed', async (name, routine, before) => {
  const file = readFileSync(`supabase/migrations/${name}.sql`, 'utf8');
  const patch = file.slice(file.indexOf('do $patch$'), file.indexOf('$patch$;') + 8);
  const piece = patch.slice(patch.indexOf('$piece$') + 7, patch.lastIndexOf('$piece$'));
  const body = () =>
    one<string>('select pg_get_functiondef($1::text::regprocedure) as v', [routine]);
  const now = await body();
  expect(now.split(piece + before)).toHaveLength(2);
  try {
    const theirs = now.replace(piece, '').replace(before, `  -- theirs\n${before}`);
    await db.root(theirs);
    for (const run of ['first', 'again']) {
      await db.root(patch);
      expect(await body(), run).toBe(now.replace(piece, `  -- theirs\n${piece}`));
    }
    await db.root(theirs.replace(before, before.replace('revive', 'wake')));
    await expect(db.root(patch)).rejects.toThrow(/PATCH_MISSING/);
  } finally {
    await db.root(now);
  }
});

it('the piece of the pool goes into the upload of a folder when the pool came first', async () => {
  const file = readFileSync(
    'supabase/migrations/20270328110000_space_folder_returning_content_needs_room.sql',
    'utf8'
  );
  const call = file.slice(file.indexOf('do $pool$'));
  // The pool's own function (20270331100000) steps aside: here only who is asked, and when, counts.
  await db.root('alter function private.pool_patch_folder_upload() rename to pool_patch_aside');
  await db.root(call);
  await db.root('create sequence private.pool_calls');
  await db.root(
    "create function private.pool_patch_folder_upload() returns void language sql as $$ select nextval('private.pool_calls') $$"
  );
  try {
    await db.root(call);
    expect(await one('select last_value::int as v from private.pool_calls where is_called')).toBe(
      1
    );
  } finally {
    await db.root('drop function private.pool_patch_folder_upload()');
    await db.root('drop sequence private.pool_calls');
    await db.root('alter function private.pool_patch_aside() rename to pool_patch_folder_upload');
  }
});
