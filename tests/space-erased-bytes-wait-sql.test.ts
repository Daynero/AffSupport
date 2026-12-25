import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { createTeamTestDb, createUser, type TeamTestDb } from './support/team-db';

/**
 * What the trash gives up is erased from storage a week later (20270328100000), on the real
 * migration chain and through the functions the space itself calls.
 */

const OWNER = '27032810-0000-4000-8000-000000000001';
const SPACE = 100_000;

let db: TeamTestDb;
let team: string;
let root: string;
let made = 0;

const one = async <T>(sql: string, params: unknown[] = []) =>
  (await db.root<{ v: T }>(sql, params))[0]!.v;

const admit = (content: string, bytes: number) =>
  one<{ kind: string; uploadId?: string }>(
    'select public.service_admit_space_upload($1,$2::jsonb) as v',
    [
      OWNER,
      JSON.stringify({
        teamId: team,
        parentMaterialId: root,
        name: `File ${++made}.png`,
        contentType: 'image/png',
        bytes: String(bytes),
        contentId: content,
        ingress: 'explorer',
        idempotencyKey: `erased-key-${String(made).padStart(8, '0')}`,
        category: 'image',
        classificationSource: 'mime',
        fileExtension: 'png'
      })
    ]
  );
const upload = async (content: string, bytes: number) => {
  const { uploadId } = await admit(content, bytes);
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

  it('frees its room in the plan at once', async () => {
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

  it('is sent anew once its bytes are gone', async () => {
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

it('every other reason keeps its time', async () => {
  const hours = (reason: string) =>
    one<number>(
      'select round(extract(epoch from private.space_purge_due_at($1)-now())/3600)::integer as v',
      [reason]
    );
  expect(await hours('catalog_deleted')).toBe(0);
  expect(await hours('space_deleted')).toBe(0);
  expect(await hours('orphan')).toBe(24);
});

it('a deleted space does not wait for the week of its files', async () => {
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
