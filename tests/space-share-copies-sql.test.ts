import { randomBytes, randomUUID } from 'node:crypto';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { createTeamTestDb, createUser, type TeamTestDb } from './support/team-db';

/**
 * The queue of clean copies and what a public link gives (20270314100000), on the real migration
 * chain. The bytes are `space-share-copies.test.ts`.
 */

const OWNER = '27031410-0000-4000-8000-000000000001';
const hex = (bytes: number) => randomBytes(bytes).toString('hex');

let db: TeamTestDb;
let team: string;
let root: string;

interface Claim {
  objectId: string;
  claimId: string;
  key: string;
  bytes: string;
  uploadId: string | null;
}
interface Open {
  state: string;
  verdict: string | null;
  r2_key: string | null;
  byte_size: number | null;
}

const object = async () => {
  const [id, content] = [randomUUID(), hex(32)];
  await db.root(
    `insert into public.space_objects(id,team_id,content_id,byte_size,content_type,r2_key,state)
     values($1,$2,$3,1000,'video/mp4',$4,'committed')`,
    [id, team, content, `t/${team}/o/${content}`]
  );
  return { id, key: `t/${team}/o/${content}`, copy: `t/${team}/d/${content}/9001/clean` };
};
const material = async (on: { id: string }) => {
  const id = randomUUID();
  await db.root(
    `insert into public.team_materials(id,team_id,parent_folder_id,name,kind,category,mime_type,space_object_id)
     values($1,$2,$3,$4,'file','video','video/mp4',$5)`,
    [id, team, root, `Clip ${id}.mp4`, on.id]
  );
  return id;
};
const issue = async (id: string) => {
  const token = randomBytes(32).toString('base64url');
  await db.root(
    'insert into public.space_share_links(team_id,material_id,token,created_by) values($1,$2,$3,$4)',
    [team, id, token, OWNER]
  );
  return token;
};
const shared = async () => {
  const on = await object();
  const id = await material(on);
  return { ...on, material: id, token: await issue(id) };
};
const open = async (token: string) =>
  (await db.root<Open>('select * from public.service_space_share_open($1)', [token]))[0];
const claim = async () =>
  (await db.root<{ c: Claim | null }>('select public.service_claim_space_share_file() as c'))[0]!.c;
const finish = async (
  on: Claim,
  verdict: string | null,
  bytes: number | null = null,
  error: string | null = null
) =>
  (
    await db.root<{ ok: boolean }>(
      'select public.service_finish_space_share_file($1,$2,$3,$4,$5) as ok',
      [on.objectId, on.claimId, verdict, bytes, error]
    )
  )[0]!.ok;
const progress = async (on: Claim, upload: string, more: boolean) =>
  (
    await db.root<{ ok: boolean }>(
      'select public.service_space_share_file_progress($1,$2,$3,$4) as ok',
      [on.objectId, on.claimId, upload, more]
    )
  )[0]!.ok;
const copied = async () => {
  const file = await shared();
  await finish((await claim())!, 'copy', 990);
  return file;
};
const close = (id: string) =>
  db.root(
    'update public.space_share_links set revoked_at=now() where material_id=$1 and revoked_at is null',
    [id]
  );
const replaceWith = (id: string, on: { id: string }) =>
  db.root('update public.team_materials set space_object_id=$2 where id=$1', [id, on.id]);
const row = async (key: string) =>
  (
    await db.root<{ id: string; state: string }>(
      "select id,state from public.space_objects where r2_key=$1 order by (state='purged') limit 1",
      [key]
    )
  )[0];
const purges = async () =>
  (
    await db.root<{ list: { objectId: string; key: string; fence: number }[] }>(
      "select public.service_claim_space_object_purges('test-worker',50) as list"
    )
  )[0]!.list;
const purged = (item: { objectId: string; fence: number }) =>
  db.root('select public.service_finish_space_object_purge($1,$2,true,null)', [
    item.objectId,
    item.fence
  ]);
const passed = (id: string, time = '1 hour') =>
  db.root(
    `update private.space_share_files set next_attempt_at=next_attempt_at-$2::interval,
       lease_until=lease_until-$2::interval,claimed_at=claimed_at-$2::interval where object_id=$1`,
    [id, time]
  );

beforeAll(async () => {
  db = await createTeamTestDb();
  await createUser(db, { id: OWNER, email: 'copies@share.test' });
  await db.root('insert into public.admin_users(user_id) values($1)', [OWNER]);
  team = (
    await db.asUser<{ id: string }>(OWNER, 'select id from public.create_team($1)', ['Copies'])
  )[0]!.id;
  root = randomUUID();
  await db.root('set session_replication_role = replica');
  await db.root(
    "update public.teams set storage_backend='r2',storage_pilot=false,storage_root_material_id=$2 where id=$1",
    [team, root]
  );
  await db.root(
    "insert into public.team_materials(id,team_id,name,kind) values($1,$2,'Root','folder')",
    [root, team]
  );
  await db.root('set session_replication_role = origin');
}, 300_000);
afterAll(async () => {
  await db?.close();
});
beforeEach(async () => {
  await db.root('delete from public.space_share_links');
  await db.root('delete from private.space_share_files');
  await db.root('delete from private.space_share_unranked');
  await db.root('delete from public.space_object_purges');
});

describe('what a link gives', () => {
  it('is nothing until the file is checked, then the clean copy', async () => {
    const file = await shared();
    expect(await open(file.token)).toMatchObject({ state: 'preparing', r2_key: null });
    const work = (await claim())!;
    expect(work).toMatchObject({ objectId: file.id, key: file.key, bytes: '1000' });
    expect(await open(file.token)).toMatchObject({ state: 'preparing', r2_key: null });
    expect(await finish(work, 'copy', 990)).toBe(true);
    expect(await open(file.token)).toMatchObject({
      state: 'ready',
      verdict: 'copy',
      r2_key: file.copy,
      byte_size: 990
    });
  });

  it('is the file itself where there is nothing to remove, and no copy is stored', async () => {
    const file = await shared();
    await finish((await claim())!, 'as_is');
    expect(await open(file.token)).toMatchObject({ verdict: 'as_is', r2_key: file.key });
    expect(await row(file.copy)).toBeUndefined();
  });

  it('is asked for once for every link of the same content', async () => {
    const file = await copied();
    const second = await issue(await material(file));
    expect(await open(second)).toMatchObject({ state: 'ready', r2_key: file.copy });
    expect(await claim()).toBeNull();
  });

  // An address in an ad must not stop working because its file was replaced.
  it('stays the former clean content until the new one is ready', async () => {
    const file = await copied();
    const next = await object();
    await replaceWith(file.material, next);
    expect(await open(file.token)).toMatchObject({ state: 'ready', r2_key: file.copy });
    expect((await purges()).map(item => item.key)).not.toContain(file.copy);
    // Replaced again before that: still the content that was ready.
    const last = await object();
    await replaceWith(file.material, last);
    expect(await open(file.token)).toMatchObject({ state: 'ready', r2_key: file.copy });
    const work = (await claim())!;
    expect(work.objectId).toBe(last.id);
    await finish(work, 'copy', 980);
    expect(await open(file.token)).toMatchObject({ state: 'ready', r2_key: last.copy });
    expect((await row(file.copy))!.state).toBe('purge_pending');
  });

  it('says when it gives the former content, and never gives one that nobody could open', async () => {
    const good = await copied();
    await replaceWith(good.material, await object());
    expect(await open(good.token)).toMatchObject({ state: 'ready', former: true });
    await finish((await claim())!, 'copy', 980);
    expect(await open(good.token)).toMatchObject({ state: 'ready', former: false });

    const bad = await shared();
    await finish((await claim())!, 'foreign');
    expect(await open(bad.token)).toMatchObject({ verdict: 'foreign', former: false });
    await replaceWith(bad.material, await object());
    expect(await open(bad.token)).toMatchObject({ state: 'preparing', former: false });
  });

  it('is «later» after failing again and again', async () => {
    const file = await shared();
    for (let n = 0; n < 5; n += 1) {
      const work = (await claim())!;
      expect(await finish(work, null, null, 'STORAGE_UNAVAILABLE')).toBe(true);
      expect(await claim()).toBeNull();
      await passed(file.id);
    }
    expect(await open(file.token)).toMatchObject({ state: 'later', r2_key: null });
    await finish((await claim())!, 'as_is');
    expect(await open(file.token)).toMatchObject({ state: 'ready' });
  });

  it('is no row for a closed or unknown address', async () => {
    const file = await copied();
    await close(file.material);
    expect(await open(file.token)).toBeUndefined();
    expect(await open('x'.repeat(43))).toBeUndefined();
  });
});

describe('the queue', () => {
  const old = async (count: number, priority: number) => {
    const files = [];
    for (let n = 0; n < count; n += 1) files.push(await shared());
    await db.root(
      'update private.space_share_files set priority=$1 where object_id=any($2::uuid[])',
      [priority, files.map(file => file.id)]
    );
    return files;
  };

  it('serves people, then ads, then old links', async () => {
    const [plain] = await old(1, 2);
    const [ad] = await old(1, 1);
    const person = await shared();
    const order = [];
    for (let n = 0; n < 3; n += 1) {
      const work = (await claim())!;
      order.push(work.objectId);
      await finish(work, 'as_is');
    }
    expect(order).toEqual([person.id, ad!.id, plain!.id]);
  });

  it('does old links two at a time and ten a minute, and lets a person by', async () => {
    const files = await old(12, 2);
    const [first, second] = [(await claim())!, (await claim())!];
    expect(await claim()).toBeNull();
    await finish(first, 'as_is');
    await finish(second, 'as_is');
    for (let n = 0; n < 8; n += 1) await finish((await claim())!, 'as_is');
    expect(await claim()).toBeNull();
    const person = await shared();
    expect((await claim())!.objectId).toBe(person.id);
    await db.root(
      "update private.space_share_files set claimed_at=claimed_at-interval '2 minutes'"
    );
    expect(files.map(file => file.id)).toContain((await claim())!.objectId);
  });

  it('never does more than four at once', async () => {
    for (let n = 0; n < 5; n += 1) await shared();
    for (let n = 0; n < 4; n += 1) expect(await claim()).not.toBeNull();
    expect(await claim()).toBeNull();
  });

  it('waits with old links until their space was looked up in ads', async () => {
    const [plain] = await old(1, 2);
    await db.root('insert into private.space_share_unranked(team_id) values($1)', [team]);
    expect(await claim()).toBeNull();
    await db.root('select private.space_share_tick()');
    expect((await claim())!.objectId).toBe(plain!.id);
  });

  it('moves an old link to the front when somebody opens it', async () => {
    const [plain] = await old(1, 2);
    await db.root('insert into private.space_share_unranked(team_id) values($1)', [team]);
    await open(plain!.token);
    expect((await claim())!.objectId).toBe(plain!.id);
  });

  it('gives a file of a worker that died to the next one, with its upload', async () => {
    const file = await shared();
    const dead = (await claim())!;
    expect(await progress(dead, 'upload-1', false)).toBe(true);
    expect(await claim()).toBeNull();
    await passed(file.id);
    const next = (await claim())!;
    expect(next).toMatchObject({ objectId: file.id, uploadId: 'upload-1' });
    expect(await finish(dead, 'as_is')).toBe(false);
    expect(await progress(dead, 'upload-1', false)).toBe(false);
    expect(await progress(next, 'upload-1', true)).toBe(true);
    expect(await claim()).toMatchObject({ objectId: file.id, uploadId: 'upload-1' });
  });
});

describe('closing and deleting', () => {
  it('drops the work of a link closed meanwhile, and its stored bytes', async () => {
    const file = await shared();
    const work = (await claim())!;
    await close(file.material);
    expect(await progress(work, 'upload-1', false)).toBe(false);
    expect(await finish(work, 'copy', 990)).toBe(false);
    expect((await row(file.copy))!.state).toBe('purge_pending');
    expect((await purges()).map(item => item.key)).toEqual([file.copy]);
  });

  it('takes up a file that came back from the trash before it was ready', async () => {
    const file = await shared();
    const lifecycle = (to: string) =>
      db.root(
        `update public.team_materials set lifecycle=$2,
           trashed_at=case when $2='trashed' then now() end where id=$1`,
        [file.material, to]
      );
    await lifecycle('trashed');
    expect(await claim()).toBeNull();
    await lifecycle('active');
    expect(await claim()).toMatchObject({ objectId: file.id });
  });

  it('does not put files back from the trash before the one somebody waits for', async () => {
    const back = await shared();
    await db.root(
      "update private.space_share_files set priority=2,queued_at=now()-interval '1 day'"
    );
    await db.root(
      "update public.team_materials set lifecycle='trashed',trashed_at=now() where id=$1",
      [back.material]
    );
    await db.root(
      "update public.team_materials set lifecycle='active',trashed_at=null where id=$1",
      [back.material]
    );
    const wanted = await shared();
    expect((await claim())!.objectId).toBe(wanted.id);
    expect((await claim())!.objectId).toBe(back.id);
  });

  it('is let go by the tick when closing found the file busy', async () => {
    const file = await copied();
    // What closing leaves behind when somebody else holds the object: the row and the copy.
    await db.root('set session_replication_role = replica');
    await close(file.material);
    await db.root('set session_replication_role = origin');
    expect((await row(file.copy))?.state).toBe('committed');
    await db.root('select private.space_share_tick()');
    expect((await row(file.copy))?.state).toBe('purge_pending');
    expect((await row(file.key))?.state).toBe('committed');
  });

  it('drops the work of an original deleted meanwhile', async () => {
    const file = await shared();
    const work = (await claim())!;
    await db.root('delete from public.team_materials where id=$1', [file.material]);
    expect(await finish(work, 'copy', 990)).toBe(false);
    expect((await row(file.copy))!.state).toBe('purge_pending');
    expect(await claim()).toBeNull();
  });

  it('removes the copy with the last link that needs it, and keeps the file', async () => {
    const file = await copied();
    const other = await material(file);
    await issue(other);
    await close(file.material);
    expect((await row(file.copy))!.state).toBe('committed');
    await close(other);
    const list = await purges();
    expect(list.map(item => item.key)).toEqual([file.copy]);
    await purged(list[0]!);
    expect((await row(file.copy))!.state).toBe('purged');
    expect((await row(file.key))!.state).toBe('committed');
  });

  it('takes back a copy that nobody began to delete', async () => {
    const file = await copied();
    await close(file.material);
    const token = await issue(file.material);
    expect(await open(token)).toMatchObject({ state: 'ready', r2_key: file.copy });
    expect(await purges()).toEqual([]);
  });

  it('makes a new copy after a deletion that has begun, never beside it', async () => {
    const file = await copied();
    await close(file.material);
    const [item] = await purges();
    const token = await issue(file.material);
    expect(await open(token)).toMatchObject({ state: 'preparing' });
    expect(await claim()).toBeNull();
    await purged(item!);
    await passed(file.id);
    await finish((await claim())!, 'copy', 990);
    expect(await open(token)).toMatchObject({ state: 'ready', r2_key: file.copy });
  });
});
