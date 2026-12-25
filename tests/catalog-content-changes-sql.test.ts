import { randomBytes, randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createTeamTestDb, createUser, type TeamTestDb } from './support/team-db';

/**
 * 091 wave 5 (20270126100000): «Change a catalog's content» in the database. A change writes the
 * records under the catalog's lock and keeps only the fields it changed; an undo writes them back
 * through the same path; the catalog is leased to the change the way the 081 editor leases it.
 */

const OWNER = '09100000-0000-4000-8000-000000000001';
const STRANGER = '09100000-0000-4000-8000-000000000002';
const TEAM = '09100000-0000-4000-8000-000000000011';
const ROOT = '09100000-0000-4000-8000-000000000101';
const BATCH = '09100000-0000-4000-8000-0000000b0001';
// A second space, whose owner stops being an R2 pilot: its space is no longer allowed.
const OTHER = '09100000-0000-4000-8000-000000000003';
const TEAM2 = '09100000-0000-4000-8000-000000000012';
const ROOT2 = '09100000-0000-4000-8000-000000000102';

let db: TeamTestDb;
const TEAM_ONE = TEAM;
const ROOT_ONE = ROOT;
const OWNER_ONE = OWNER;

type Json = Record<string, any>;

beforeAll(async () => {
  db = await createTeamTestDb({
    throughMigration: '20270217100000_catalog_content_find_everywhere.sql'
  });
  await createUser(db, { id: OWNER, email: 'content-owner@example.invalid' });
  await createUser(db, { id: STRANGER, email: 'content-stranger@example.invalid' });
  await db.root(
    'insert into public.storage_r2_pilots(user_id,max_space_bytes) values($1,1000000000)',
    [OWNER]
  );
  await db.root('begin');
  await db.root(
    "insert into public.teams(id,name,owner_id,storage_backend,storage_pilot) values($1,'Content R2',$2,'r2',true)",
    [TEAM, OWNER]
  );
  await db.root(
    "insert into public.team_members(team_id,user_id,base_role) values($1,$2,'admin') on conflict do nothing",
    [TEAM, OWNER]
  );
  await db.root(
    "insert into public.team_materials(id,team_id,name,kind) values($1,$2,'Content R2','folder')",
    [ROOT, TEAM]
  );
  await db.root('update public.teams set storage_root_material_id=$2 where id=$1', [TEAM, ROOT]);
  await db.root('commit');
  await db.root(
    'insert into public.team_catalog_updaters(team_id) values($1) on conflict do nothing',
    [TEAM]
  );
  await createUser(db, { id: OTHER, email: 'content-other@example.invalid' });
  await db.root(
    'insert into public.storage_r2_pilots(user_id,max_space_bytes) values($1,1000000000)',
    [OTHER]
  );
  await db.root('begin');
  await db.root(
    "insert into public.teams(id,name,owner_id,storage_backend,storage_pilot) values($1,'Other R2',$2,'r2',true)",
    [TEAM2, OTHER]
  );
  await db.root(
    "insert into public.team_members(team_id,user_id,base_role) values($1,$2,'admin') on conflict do nothing",
    [TEAM2, OTHER]
  );
  await db.root(
    "insert into public.team_materials(id,team_id,name,kind) values($1,$2,'Other R2','folder')",
    [ROOT2, TEAM2]
  );
  await db.root('update public.teams set storage_root_material_id=$2 where id=$1', [TEAM2, ROOT2]);
  await db.root('commit');
  await db.root(
    'insert into public.team_catalog_updaters(team_id) values($1) on conflict do nothing',
    [TEAM2]
  );
}, 300_000);
afterAll(async () => {
  await db?.close();
});

const hex = (bytes: number) => randomBytes(bytes).toString('hex');

/** An R2 catalog with its feed recorded; `scheduled` gives it an updater item (a lease to take). */
async function catalog(input: {
  link?: string;
  count?: number;
  snapshot?: Json;
  scheduled?: boolean;
  team?: string;
}): Promise<string> {
  const TEAM = input.team ?? TEAM_ONE;
  const ROOT = TEAM === TEAM_ONE ? ROOT_ONE : ROOT2;
  const OWNER = TEAM === TEAM_ONE ? OWNER_ONE : OTHER;
  const object = randomUUID();
  const video = randomUUID();
  const id = randomUUID();
  const content = hex(32);
  await db.root(
    "insert into public.space_objects(id,team_id,content_id,byte_size,content_type,r2_key) values($1,$2,$3,1000,'video/mp4',$4)",
    [object, TEAM, content, `t/${TEAM}/o/${content}`]
  );
  await db.root(
    "insert into public.team_materials(id,team_id,parent_folder_id,name,kind,category,mime_type,space_object_id) values($1,$2,$3,$4,'file','video','video/mp4',$5)",
    [video, TEAM, ROOT, `Clip ${video}.mp4`, object]
  );
  await db.root(
    "insert into public.team_materials(id,team_id,parent_folder_id,name,kind,category,companion_of,companion_kind) values($1,$2,$3,$4,'file','other',$5,'product_catalog')",
    [id, TEAM, ROOT, `Catalog ${id}`, video]
  );
  const feed = hex(16);
  await db.root(
    "insert into public.team_product_catalogs(material_id,team_id,video_material_id,created_by,source_link,product_count,sheet_url,video_link,settings_snapshot) values($1,$2,$7,$8,$3,$4,$5,'https://videos.test/v/x.mp4',$6)",
    [
      id,
      TEAM,
      input.link ?? 'https://offer.test/?s=1',
      input.count ?? 3,
      `https://videos.test/feeds/${feed}.csv`,
      input.snapshot ?? {},
      video,
      OWNER
    ]
  );
  await db.root('select public.service_record_catalog_feed($1,$2,1000,0)', [id, feed]);
  await db.root(
    'insert into public.team_catalog_update_profiles(catalog_material_id,team_id,refresh_images,refresh_texts,grow_products,random_link_variation,restitch) values($1,$2,true,true,false,false,false) on conflict (catalog_material_id) do update set refresh_texts=true',
    [id, TEAM]
  );
  if (input.scheduled)
    await db.root(
      "insert into public.team_catalog_updater_items(catalog_material_id,team_id,update_interval,next_run_at) values($1,$2,'1d',now()+interval '1 day')",
      [id, TEAM]
    );
  return id;
}

async function context(ids: string[], fields = 'link', actor = OWNER): Promise<Json[]> {
  return (
    await db.root<{ v: { catalogs: Json[] } }>(
      'select public.service_catalog_content_context($1,$2,$3::uuid[],$4) v',
      [TEAM, actor, ids, fields]
    )
  )[0]!.v.catalogs;
}

async function revision(id: string, fields = 'link') {
  return (await context([id], fields))[0]!.revision as string;
}

async function begin(
  id: string,
  change: string,
  request: { kind: string; params?: Json; revision: string; patch: Json },
  owner = 'w1'
): Promise<Json> {
  return (
    await db.root<{ v: Json }>(
      'select public.service_begin_catalog_content_change($1,$2,$3,$4,$5,$6,$7) v',
      [
        TEAM,
        OWNER,
        id,
        change,
        BATCH,
        owner,
        { params: { kind: request.kind, mode: 'replace' }, ...request }
      ]
    )
  )[0]!.v;
}

async function settle(change: string, outcome: string, owner = 'w1', code: string | null = null) {
  return (
    await db.root<{ v: Json }>(
      'select public.service_settle_catalog_content_change($1,$2,$3,$4) v',
      [change, owner, outcome, code]
    )
  )[0]!.v;
}

async function undo(change: string, undoId: string, owner = 'u1'): Promise<Json> {
  return (
    await db.root<{ v: Json }>(
      'select public.service_begin_catalog_content_undo($1,$2,$3,$4,$5) v',
      [TEAM, OWNER, change, undoId, owner]
    )
  )[0]!.v;
}

const record = async (id: string) =>
  (
    await db.root<{ source_link: string; settings_snapshot: Json }>(
      'select source_link,settings_snapshot from public.team_product_catalogs where material_id=$1',
      [id]
    )
  )[0]!;
const journal = async (change: string) =>
  (
    await db.root<Json>('select * from private.catalog_content_changes where change_id=$1', [
      change
    ])
  )[0]!;
const item = async (id: string) =>
  (
    await db.root<Json>(
      'select lease_owner,lease_expires_at,round_due_at from public.team_catalog_updater_items where catalog_material_id=$1',
      [id]
    )
  )[0];
const sheetBusy = async (id: string) =>
  (await db.root<{ b: boolean }>('select private.catalog_sheet_busy($1) b', [id]))[0]!.b;

describe('a link change', () => {
  it('writes the record, leases the catalog, settles and answers a repeat with its receipt', async () => {
    const id = await catalog({ scheduled: true });
    const [entry] = await context([id]);
    expect(entry).toMatchObject({ state: 'ok', busy: null, productCount: 3, refreshTexts: true });
    expect(entry!.record).toMatchObject({ sourceLink: 'https://offer.test/?s=1', creatives: null });
    const change = randomUUID();
    const request = {
      kind: 'link',
      params: { kind: 'link', mode: 'replace', value: 'https://new.test/?s=2' },
      revision: entry!.revision,
      patch: { sourceLink: 'https://new.test/?s=2' }
    };
    const plan = await begin(id, change, request);
    expect(plan).toMatchObject({
      changeId: change,
      state: 'accepted',
      leaseOwner: 'w1',
      changeKind: 'link',
      outputKind: 'link',
      backend: 'r2',
      productCount: 3,
      record: { sourceLink: 'https://new.test/?s=2' },
      receipt: { state: 'output_pending', rows: 3, undoable: false }
    });
    expect((await record(id)).source_link).toBe('https://new.test/?s=2');
    const row = await journal(change);
    expect(row.before).toEqual({ sourceLink: 'https://offer.test/?s=1' });
    expect(row.after).toEqual({ sourceLink: 'https://new.test/?s=2' });
    expect((await item(id))!.lease_owner).toBe(`catalog-content:${change}`);
    // The editor (081) does not enter while the change holds the catalog; nor does a second change.
    expect(await sheetBusy(id)).toBe(true);
    expect((await context([id]))[0]!.busy).toBe('editing');

    // Settled by another writer: refused; by its own: applied, the lease given back.
    await expect(settle(change, 'applied', 'w2')).rejects.toThrow('WRONG_STATE');
    expect(await settle(change, 'applied')).toMatchObject({ state: 'applied', undoable: true });
    expect((await item(id))!.lease_owner).toBeNull();
    expect(await sheetBusy(id)).toBe(false);

    // The same change again: its receipt; the same id with another action: a conflict.
    // (20270127100000: a settled one answers from the journal, before any lock.)
    expect(await begin(id, change, request)).toMatchObject({
      state: 'done',
      receipt: { state: 'applied' }
    });
    await expect(
      begin(id, change, { ...request, params: { ...request.params, value: 'https://x.test/' } })
    ).rejects.toThrow('REQUEST_REUSE_CONFLICT');
    // A preview read before the change: the record moved.
    await expect(begin(id, randomUUID(), request)).rejects.toThrow('SOURCE_CHANGED');
  });

  it('refuses a link that is not https, has a space or is too long; and a stranger', async () => {
    const id = await catalog({});
    const rev = await revision(id);
    for (const link of [
      'http://plain.test/',
      'javascript:alert(1)',
      'https://a.test/ b',
      `https://a.test/${'x'.repeat(2000)}`
    ])
      await expect(
        begin(id, randomUUID(), { kind: 'link', revision: rev, patch: { sourceLink: link } })
      ).rejects.toThrow('INVALID_INPUT');
    await expect(context([id], 'link', STRANGER)).rejects.toThrow('PERMISSION_DENIED');
    // Nothing to change: no change is recorded.
    expect(
      await begin(id, randomUUID(), {
        kind: 'link',
        revision: rev,
        patch: { sourceLink: 'https://offer.test/?s=1' }
      })
    ).toEqual({ state: 'nothing' });
  });

  it('changes the own link of one block of a catalog of several creatives', async () => {
    const id = await catalog({
      count: 3,
      snapshot: {
        _catalogCreativeKind: 'video',
        _catalogCreatives: [
          {
            ordinal: 0,
            materialId: randomUUID(),
            alias: 'a',
            kind: 'video',
            sourceLink: 'https://a.test/?c=1'
          },
          {
            ordinal: 1,
            materialId: randomUUID(),
            alias: 'b',
            kind: 'video',
            sourceLink: 'https://b.test/?c=2'
          }
        ],
        _catalogRowCreatives: [0, 0, 1]
      }
    });
    const [entry] = await context([id]);
    expect(entry!.record).toMatchObject({
      creatives: [
        { k: 0, sourceLink: 'https://a.test/?c=1' },
        { k: 1, sourceLink: 'https://b.test/?c=2' }
      ],
      rowCreatives: [0, 0, 1]
    });
    const change = randomUUID();
    const plan = await begin(id, change, {
      kind: 'link',
      revision: entry!.revision,
      patch: { creatives: [{ k: 0, sourceLink: 'https://a.test/?c=9' }] }
    });
    expect(plan.receipt.rows).toBe(2);
    const snapshot = (await record(id)).settings_snapshot;
    expect(snapshot._catalogCreatives[0].sourceLink).toBe('https://a.test/?c=9');
    expect(snapshot._catalogCreatives[1].sourceLink).toBe('https://b.test/?c=2');
    expect(snapshot._catalogCreatives[0].alias).toBe('a');
    expect((await journal(change)).before).toEqual({
      creatives: [{ k: 0, sourceLink: 'https://a.test/?c=1' }]
    });
  });
});

describe('undo', () => {
  it('writes the change back; again is its receipt; after a later change it is refused', async () => {
    const id = await catalog({});
    const first = randomUUID();
    await begin(id, first, {
      kind: 'link',
      revision: await revision(id),
      patch: { sourceLink: 'https://x.test/1' }
    });
    await settle(first, 'applied');

    const back = randomUUID();
    const plan = await undo(first, back);
    expect(plan).toMatchObject({
      changeId: back,
      changeKind: 'undo',
      outputKind: 'link',
      state: 'accepted',
      record: { sourceLink: 'https://offer.test/?s=1' }
    });
    expect((await journal(first)).state).toBe('undone');
    expect((await record(id)).source_link).toBe('https://offer.test/?s=1');
    await settle(back, 'applied', 'u1');
    // The same undo again: the undo's receipt; another undo of it: the change's own receipt.
    expect((await undo(first, back)).receipt).toMatchObject({ changeId: back, state: 'applied' });
    expect(await undo(first, randomUUID())).toMatchObject({
      state: 'undone',
      receipt: { changeId: first, state: 'undone', undoable: false }
    });

    const second = randomUUID();
    await begin(id, second, {
      kind: 'link',
      revision: await revision(id),
      patch: { sourceLink: 'https://x.test/2' }
    });
    await settle(second, 'applied');
    const third = randomUUID();
    await begin(id, third, {
      kind: 'link',
      revision: await revision(id),
      patch: { sourceLink: 'https://x.test/3' }
    });
    await settle(third, 'applied');
    await expect(undo(second, randomUUID())).rejects.toThrow('SOURCE_CHANGED');
    // Thirty days on, the change is gone from reach.
    await db.root(
      "update private.catalog_content_changes set expires_at=now()-interval '1 minute' where change_id=$1",
      [third]
    );
    await expect(undo(third, randomUUID())).rejects.toThrow('NOT_FOUND');
  });
});

describe('prices and texts', () => {
  it('rewrites 2 500 rows in one pass, keeps only what changed, switches refresh texts off and back', async () => {
    const rows = Array.from({ length: 2500 }, (_, i) => ({
      title: `Title ${i % 7}`,
      description: `Description ${i % 5}`,
      price: 10 + (i % 3),
      imageLink: 'https://images.test/x.png',
      brand: 'Brand'
    }));
    const id = await catalog({
      count: 2500,
      snapshot: {
        title: 'Title 0',
        description: 'Description 0',
        price: 10,
        imageLink: 'https://images.test/x.png',
        rows
      }
    });
    const [entry] = await context([id], 'price');
    expect(entry!.record.rowsUsable).toBe(true);
    expect(entry!.record.rows).toHaveLength(2500);
    expect(entry!.record.rows[1]).toEqual({ price: 11, salePrice: null, saleWindow: null });
    const version = (
      await db.root<{ version: string }>(
        'select version from public.team_catalog_update_profiles where catalog_material_id=$1',
        [id]
      )
    )[0]!.version;

    const change = randomUUID();
    const patch = {
      rows: rows.map((_, i) => [
        i,
        i % 2 === 0 ? { price: 20, salePrice: 15 } : { price: 10 + (i % 3) }
      ]),
      flat: { price: 20 }
    };
    const started = performance.now();
    const plan = await begin(id, change, { kind: 'price', revision: entry!.revision, patch });
    const took = performance.now() - started;
    expect(plan.receipt.rows).toBe(1250);
    expect(took).toBeLessThan(20_000);
    const after = (await record(id)).settings_snapshot;
    expect(after.rows[0]).toEqual({ ...rows[0], price: 20, salePrice: 15 });
    expect(after.rows[1]).toEqual(rows[1]);
    expect(after.price).toBe(20);
    const row = await journal(change);
    // Only even rows changed: their price and their (absent) sale price, from a dictionary.
    expect(row.before.rows).toHaveLength(2500);
    expect(row.before.dict).toEqual(expect.arrayContaining([10, 11, 12, null]));
    expect(row.before.dict.length).toBeLessThanOrEqual(4);
    expect(row.after.dict).toEqual(expect.arrayContaining([15, 20]));
    expect(row.before.flat).toEqual({ price: 10 });
    expect(row.before.profile).toEqual({ refreshTexts: true });
    expect(row.after.profile).toEqual({ refreshTexts: false });
    expect(row.counts).toMatchObject({ changed: 1250, refreshTextsOff: true });
    const profile = (
      await db.root<{ refresh_texts: boolean; version: string }>(
        'select refresh_texts,version from public.team_catalog_update_profiles where catalog_material_id=$1',
        [id]
      )
    )[0]!;
    expect(profile.refresh_texts).toBe(false);
    expect(Number(profile.version)).toBe(Number(version) + 1);
    await settle(change, 'applied');

    const back = randomUUID();
    await undo(change, back);
    expect((await record(id)).settings_snapshot).toEqual({
      title: 'Title 0',
      description: 'Description 0',
      price: 10,
      imageLink: 'https://images.test/x.png',
      rows
    });
    expect(
      (
        await db.root<{ refresh_texts: boolean }>(
          'select refresh_texts from public.team_catalog_update_profiles where catalog_material_id=$1',
          [id]
        )
      )[0]!.refresh_texts
    ).toBe(true);
  }, 120_000);

  it('changes the flat fields of a catalog without rows (every row repeats them)', async () => {
    const id = await catalog({
      count: 4,
      snapshot: {
        title: 'Old',
        description: 'Text',
        price: 5,
        imageLink: 'https://images.test/x.png'
      }
    });
    const [entry] = await context([id], 'text');
    expect(entry!.record).toMatchObject({
      rowsUsable: false,
      rows: null,
      flat: { title: 'Old', description: 'Text', price: 5 }
    });
    const change = randomUUID();
    const plan = await begin(id, change, {
      kind: 'text',
      revision: entry!.revision,
      patch: { flat: { title: 'New' } }
    });
    expect(plan.receipt.rows).toBe(4);
    expect((await record(id)).settings_snapshot.title).toBe('New');
  });

  it('refuses a value Meta would not take', async () => {
    const rows = [
      { title: 'A', description: 'a', price: 10, imageLink: 'https://i.test/a.png' },
      { title: 'B', description: 'b', price: 10, imageLink: 'https://i.test/b.png' }
    ];
    const id = await catalog({
      count: 2,
      snapshot: { title: 'A', description: 'a', price: 10, imageLink: 'https://i.test/a.png', rows }
    });
    const rev = await revision(id, 'price');
    for (const patch of [
      { rows: [[0, { price: 0 }]] },
      { rows: [[0, { salePrice: 10 }]] },
      { rows: [[0, { title: 'a\tb' }]] },
      { rows: [[0, { color: 'red' }]] },
      { rows: [[2, { price: 5 }]] },
      {
        rows: [
          [0, { price: 5 }],
          [0, { price: 6 }]
        ]
      }
    ])
      await expect(
        begin(id, randomUUID(), { kind: 'price', revision: rev, patch })
      ).rejects.toThrow('INVALID_INPUT');
  });
});

describe('busy and the background pass', () => {
  it('a catalog with a round open is «queued», not changed', async () => {
    const id = await catalog({ scheduled: true });
    const rev = await revision(id);
    await db.root(
      'update public.team_catalog_updater_items set round_due_at=now() where catalog_material_id=$1',
      [id]
    );
    expect((await context([id]))[0]!.busy).toBe('queued');
    expect(
      await begin(id, randomUUID(), {
        kind: 'link',
        revision: rev,
        patch: { sourceLink: 'https://q.test/' }
      })
    ).toEqual({ state: 'busy', reason: 'queued' });
    expect((await record(id)).source_link).toBe('https://offer.test/?s=1');
  });

  it('takes over a change whose writer went away, and leaves a feed it cannot patch to a round', async () => {
    const id = await catalog({ scheduled: true });
    const change = randomUUID();
    await begin(id, change, {
      kind: 'link',
      revision: await revision(id),
      patch: { sourceLink: 'https://due.test/' }
    });
    // Not due while the writer's lease runs.
    expect(
      (
        await db.root<{ v: Json[] }>(
          "select public.service_due_catalog_content_changes('pass',3) v"
        )
      )[0]!.v.map(p => p.changeId)
    ).not.toContain(change);
    await db.root(
      "update private.catalog_content_changes set lease_until=now()-interval '1 second' where change_id=$1",
      [change]
    );
    await db.root(
      "update public.team_catalog_updater_items set lease_expires_at=now()-interval '1 second' where catalog_material_id=$1",
      [id]
    );
    const due = (
      await db.root<{ v: Json[] }>("select public.service_due_catalog_content_changes('pass',3) v")
    )[0]!.v;
    const plan = due.find(p => p.changeId === change)!;
    expect(plan).toMatchObject({
      leaseOwner: 'pass',
      attempts: 2,
      record: { sourceLink: 'https://due.test/' }
    });
    expect((await item(id))!.lease_owner).toBe(`catalog-content:${change}`);

    const receipt = await settle(change, 'round', 'pass', 'PROCESS_RESULT_UNCERTAIN');
    expect(receipt).toMatchObject({ state: 'output_by_round', undoable: true });
    const after = (await item(id))!;
    expect(after.lease_owner).toBeNull();
    expect(after.round_due_at).not.toBeNull();
  });

  it('keeps the cleanup fence whole and shows analytics no value', async () => {
    expect(
      (await db.root<{ ok: boolean }>('select private.task_cleanup_coverage_verified() ok'))[0]!.ok
    ).toBe(true);
    const columns = (
      await db.root<{ column_name: string }>(
        "select column_name from information_schema.columns where table_schema='public' and table_name='analytics_catalog_content_changes'"
      )
    ).map(c => c.column_name);
    expect(columns).toContain('counts');
    expect(columns).not.toContain('before');
    expect(columns).not.toContain('after');
    expect(columns).not.toContain('params');
  });
});

describe('review fixes', () => {
  const due = async (limit = 3) =>
    (
      await db.root<{ v: Json[] }>('select public.service_due_catalog_content_changes($1,$2) v', [
        'pass',
        limit
      ])
    )[0]!.v;
  const writerGone = async (change: string, id: string) => {
    await db.root(
      "update private.catalog_content_changes set lease_until=now()-interval '1 second' where change_id=$1",
      [change]
    );
    await db.root(
      "update public.team_catalog_updater_items set lease_expires_at=now()-interval '1 second' where catalog_material_id=$1",
      [id]
    );
  };

  it('a repeat or the pass during a video publication takes nothing and writes nothing', async () => {
    const id = await catalog({ scheduled: true });
    const change = randomUUID();
    const request = {
      kind: 'link',
      revision: await revision(id),
      patch: { sourceLink: 'https://pub.test/' }
    };
    await begin(id, change, request);
    await writerGone(change, id);
    // A publication job of the catalog (its policy and target are not this suite's: FKs off).
    await db.root("set session_replication_role = 'replica'");
    await db.root(
      "insert into private.catalog_video_publication_jobs(catalog_material_id,team_id,revision,command_id,target_id,actor_id,state) values($1,$2,1,gen_random_uuid(),gen_random_uuid(),$3,'applying')",
      [id, TEAM, OWNER]
    );
    await db.root("set session_replication_role = 'origin'");
    expect((await context([id]))[0]!.busy).toBe('editing');
    expect(
      await db.root<{ b: string }>('select private.catalog_content_blocker($1,$2,$3) b', [
        TEAM,
        id,
        change
      ])
    ).toEqual([{ b: 'publication' }]);
    const repeat = await begin(id, change, request, 'w2');
    expect(repeat.leaseOwner).not.toBe('w2');
    expect(new Date((await item(id))!.lease_expires_at).getTime()).toBeLessThan(Date.now());
    expect((await due()).map(p => p.changeId)).not.toContain(change);
    expect(new Date((await journal(change)).lease_until).getTime()).toBeGreaterThan(Date.now());

    // The publication done: the pass takes it.
    await db.root(
      'delete from private.catalog_video_publication_jobs where catalog_material_id=$1',
      [id]
    );
    await writerGone(change, id);
    expect((await due()).map(p => p.changeId)).toContain(change);
  });

  it('one change in a space that is not allowed does not stop the pass for the others', async () => {
    const blocked = await catalog({ team: TEAM2, scheduled: true });
    const free = await catalog({ scheduled: true });
    const stuck = randomUUID();
    const other = randomUUID();
    const old = randomUUID();
    const insert = (
      change: string,
      team: string,
      id: string,
      state: string,
      created: string,
      expires: string
    ) =>
      db.root(
        "insert into private.catalog_content_changes(change_id,batch_id,team_id,catalog_material_id,actor_id,kind,request_digest,params,before,after,counts,state,created_at,expires_at) values($1,$2,$3,$4,$5,'link',repeat('a',64),'{}','{}','{}','{}',$6,now()-$7::interval,now()+$8::interval)",
        [change, BATCH, team, id, team === TEAM ? OWNER : OTHER, state, created, expires]
      );
    await insert(stuck, TEAM2, blocked, 'accepted', '2 hours', '30 days');
    await insert(other, TEAM, free, 'accepted', '1 hour', '30 days');
    await insert(old, TEAM, free, 'applied', '31 days', '-1 day');
    await db.root('delete from public.storage_r2_pilots where user_id=$1', [OTHER]);
    expect(
      (await db.root<{ ok: boolean }>('select private.team_workspace_allowed($1) ok', [TEAM2]))[0]!
        .ok
    ).toBe(false);

    // Oldest first: the stuck one is asked first and waits; the pass goes on to the other.
    const plans = (await due(10)).map(p => p.changeId);
    expect(plans).toContain(other);
    expect(plans).not.toContain(stuck);
    const row = await journal(stuck);
    expect(row.state).toBe('accepted');
    expect(row.error_code).toBe('SPACE_BLOCKED');
    expect(new Date(row.lease_until).getTime()).toBeGreaterThan(Date.now());
    expect(
      await db.root('select 1 from private.catalog_content_changes where change_id=$1', [old])
    ).toEqual([]);
  });

  it('a failed change still in the records may be given back', async () => {
    const id = await catalog({});
    const change = randomUUID();
    await begin(id, change, {
      kind: 'link',
      revision: await revision(id),
      patch: { sourceLink: 'https://failed.test/' }
    });
    await db.root(
      "update private.catalog_content_changes set state='failed',error_code='PROCESS_RESULT_UNCERTAIN',lease_owner=null,lease_until=null where change_id=$1",
      [change]
    );
    const receipt = (
      await db.root<{ v: Json }>('select private.catalog_content_receipt($1) v', [change])
    )[0]!.v;
    expect(receipt).toMatchObject({ state: 'refused', undoable: true });
    await undo(change, randomUUID());
    expect((await record(id)).source_link).toBe('https://offer.test/?s=1');
  });

  it('refuses a link with a control character', async () => {
    for (const code of [1, 31, 127])
      expect(
        (
          await db.root<{ ok: boolean }>('select private.catalog_content_link_ok($1) ok', [
            `https://a.test/${String.fromCharCode(code)}`
          ])
        )[0]!.ok
      ).toBe(false);
  });
});

describe('second review', () => {
  it('a change that waited for a paused space reaches a round without that old word', async () => {
    const id = await catalog({ scheduled: true });
    const change = randomUUID();
    await db.root(
      "insert into private.catalog_content_changes(change_id,batch_id,team_id,catalog_material_id,actor_id,kind,request_digest,params,before,after,counts,state,error_code,created_at) values($1,$2,$3,$4,$5,'link',repeat('b',64),'{}','{}','{}','{}','accepted','SPACE_BLOCKED',now()-interval '25 hours')",
      [change, BATCH, TEAM, id, OWNER]
    );
    await db.root("select public.service_due_catalog_content_changes('pass',3)");
    const receipt = (
      await db.root<{ v: Json }>('select private.catalog_content_receipt($1) v', [change])
    )[0]!.v;
    expect(receipt.state).toBe('output_by_round');
    expect(receipt.code).not.toBe('SPACE_BLOCKED');
  });
});

describe('a video swap in progress (20270125100000)', () => {
  it('holds the catalog as «updating» until it is applied', async () => {
    const id = await catalog({ scheduled: true });
    const video = (
      await db.root<{ v: string }>(
        'select video_material_id v from public.team_product_catalogs where material_id=$1',
        [id]
      )
    )[0]!.v;
    const swap = randomUUID();
    await db.root(
      "insert into private.catalog_video_swaps(id,team_id,actor_id,catalog_material_id,to_material_id,to_content_id,target) values($1,$2,$3,$4,$5,'content','{}')",
      [swap, TEAM, OWNER, id, video]
    );
    expect((await context([id]))[0]!.busy).toBe('updating');
    const rev = await revision(id);
    expect(
      await begin(id, randomUUID(), {
        kind: 'link',
        revision: rev,
        patch: { sourceLink: 'https://swap.test/' }
      })
    ).toEqual({ state: 'busy', reason: 'updating' });
    expect((await record(id)).source_link).toBe('https://offer.test/?s=1');

    await db.root(
      "update private.catalog_video_swaps set state='applied',applied_at=now() where id=$1",
      [swap]
    );
    expect((await context([id]))[0]!.busy).toBeNull();
    expect(
      (
        await begin(id, randomUUID(), {
          kind: 'link',
          revision: rev,
          patch: { sourceLink: 'https://swap.test/' }
        })
      ).state
    ).toBe('accepted');
  });
});

describe('an accepted reinsert naming the catalog (088)', () => {
  it('holds the catalog as «updating» until it is applied', async () => {
    const id = await catalog({ scheduled: true });
    const video = (
      await db.root<{ v: string }>(
        'select video_material_id v from public.team_product_catalogs where material_id=$1',
        [id]
      )
    )[0]!.v;
    const candidate = randomUUID();
    // Its run (team_operations) is not this suite's: FKs off for the fixture row.
    await db.root("set session_replication_role = 'replica'");
    await db.root(
      "insert into private.catalog_reinsert_candidates(id,team_id,actor_id,video_material_id,operation_id,source_content_id,state,accepted_content_id,accepted_at,targets) values($1,$2,$3,$4,gen_random_uuid(),'x','accepted','y',now(),$5)",
      [
        candidate,
        TEAM,
        OWNER,
        video,
        JSON.stringify([{ catalogId: randomUUID() }, { catalogId: id }])
      ]
    );
    await db.root("set session_replication_role = 'origin'");
    expect((await context([id]))[0]!.busy).toBe('updating');
    const rev = await revision(id);
    expect(
      await begin(id, randomUUID(), {
        kind: 'link',
        revision: rev,
        patch: { sourceLink: 'https://re.test/' }
      })
    ).toEqual({ state: 'busy', reason: 'updating' });

    await db.root("set session_replication_role = 'replica'");
    await db.root(
      "update private.catalog_reinsert_candidates set state='applied',applied_at=now() where id=$1",
      [candidate]
    );
    await db.root("set session_replication_role = 'origin'");
    expect((await context([id]))[0]!.busy).toBeNull();
  });
});

describe('after the live check (20270127100000)', () => {
  it('a repeat of a settled undo, and a new undo of an undone change, answer from the journal', async () => {
    const id = await catalog({});
    const change = randomUUID();
    await begin(id, change, {
      kind: 'link',
      revision: await revision(id),
      patch: { sourceLink: 'https://l.test/1' }
    });
    await settle(change, 'applied');
    const back = randomUUID();
    await undo(change, back);
    await settle(back, 'applied', 'u1');
    // A long holder of the catalog's row would not delay these: they take no lock (the hold's own
    // wait is bounded by lock_timeout, which one PGlite connection cannot show).
    expect(await undo(change, back)).toMatchObject({
      state: 'done',
      receipt: { changeId: back, state: 'applied' }
    });
    expect(await undo(change, randomUUID())).toMatchObject({
      state: 'undone',
      receipt: { changeId: change, state: 'undone' }
    });
  });

  it('the receipt says an undo would be refused: changed later, or the catalog gone', async () => {
    const id = await catalog({});
    const first = randomUUID();
    await begin(id, first, {
      kind: 'link',
      revision: await revision(id),
      patch: { sourceLink: 'https://l.test/a' }
    });
    await settle(first, 'applied');
    const receiptOf = async (change: string) =>
      (await db.root<{ v: Json }>('select private.catalog_content_receipt($1) v', [change]))[0]!.v;
    expect(await receiptOf(first)).toMatchObject({ undoable: true });
    expect((await receiptOf(first)).undoBlocked).toBeUndefined();
    const second = randomUUID();
    await begin(id, second, {
      kind: 'link',
      revision: await revision(id),
      patch: { sourceLink: 'https://l.test/b' }
    });
    await settle(second, 'applied');
    expect(await receiptOf(first)).toMatchObject({
      undoable: false,
      undoUntil: null,
      undoBlocked: 'changed_later'
    });
    await expect(undo(first, randomUUID())).rejects.toThrow('SOURCE_CHANGED');
    expect(await receiptOf(second)).toMatchObject({ undoable: true });
    await db.root(
      "update public.team_materials set lifecycle='trashed',trashed_at=now() where id=$1",
      [id]
    );
    expect(await receiptOf(second)).toMatchObject({ undoable: false, undoBlocked: 'gone' });
  });

  it('«Update now» makes the context say «queued» at once (the preview asks the same blocker)', async () => {
    const id = await catalog({ scheduled: true });
    expect((await context([id]))[0]!.busy).toBeNull();
    await db.asUser(OWNER, 'select public.run_team_catalog_update_now($1,$2::uuid[])', [
      TEAM,
      [id]
    ]);
    expect((await context([id]))[0]!.busy).toBe('queued');
  });
});

describe('find → replace, and undo under a later change (20270217100000)', () => {
  const IMAGE = 'https://images.test/x.png';
  const rows = [
    { title: 'Soft polo', description: 'Knit', price: 25, salePrice: 20, imageLink: IMAGE },
    { title: 'Tee', description: 'A polo', price: 40, imageLink: IMAGE },
    { title: 'Cap', description: 'Wool', price: 30, imageLink: IMAGE }
  ];
  const snapshot = { title: 'Soft polo', description: 'Knit', price: 25, imageLink: IMAGE, rows };
  const refresh = async (id: string) =>
    (
      await db.root<{ refresh_texts: boolean }>(
        'select refresh_texts from public.team_catalog_update_profiles where catalog_material_id=$1',
        [id]
      )
    )[0]!.refresh_texts;
  const receiptOf = async (change: string) =>
    (await db.root<{ v: Json }>('select private.catalog_content_receipt($1) v', [change]))[0]!.v;
  const change = async (id: string, kind: string, patch: Json, params: Json = { kind }) => {
    const change = randomUUID();
    const plan = await begin(id, change, {
      kind,
      params,
      revision: await revision(id, kind),
      patch
    });
    expect(plan.state).toBe('accepted');
    await settle(change, 'applied');
    return { change, plan };
  };
  const giveBack = async (change: string) => {
    const back = randomUUID();
    await undo(change, back);
    await settle(back, 'applied', 'u1');
    return back;
  };

  it('writes links and row values as one change, counts a row once, and gives all of it back', async () => {
    const id = await catalog({ snapshot, link: 'https://offer.test/?s=polo' });
    const [entry] = await context([id], 'find');
    expect(entry!.record.rows[0]).toEqual({
      title: 'Soft polo',
      description: 'Knit',
      price: 25,
      salePrice: 20,
      saleWindow: null
    });
    expect(entry!.record.flat).toEqual({ title: 'Soft polo', description: 'Knit', price: 25 });
    const action = { kind: 'find', find: 'polo', replace: 'shirt', in: ['link', 'title'] };
    const done = await change(
      id,
      'find',
      {
        sourceLink: 'https://offer.test/?s=shirt',
        flat: { title: 'Soft shirt' },
        rows: [
          [0, { title: 'Soft shirt' }],
          [1, { description: 'A shirt' }]
        ]
      },
      action
    );
    expect(done.plan).toMatchObject({
      outputKind: 'find',
      changedFields: ['description', 'link', 'title'],
      receipt: { rows: 3, action }
    });
    const written = await record(id);
    expect(written.source_link).toBe('https://offer.test/?s=shirt');
    expect(written.settings_snapshot.rows.map((r: Json) => [r.title, r.description])).toEqual([
      ['Soft shirt', 'Knit'],
      ['Tee', 'A shirt'],
      ['Cap', 'Wool']
    ]);
    expect(await refresh(id)).toBe(false);

    const back = await giveBack(done.change);
    expect(await record(id)).toEqual({
      source_link: 'https://offer.test/?s=polo',
      settings_snapshot: snapshot
    });
    expect(await refresh(id)).toBe(true);
    // An undo asked for nothing of its own.
    expect((await receiptOf(back)).action).toBeUndefined();
  });

  it('counts the rows of one block’s link and the rows of a text together, once each', async () => {
    const id = await catalog({
      snapshot: {
        ...snapshot,
        _catalogCreativeKind: 'video',
        _catalogCreatives: ['a', 'b'].map((alias, ordinal) => ({
          ordinal,
          materialId: randomUUID(),
          alias,
          kind: 'video',
          sourceLink: `https://${alias}.test/`
        })),
        _catalogRowCreatives: [0, 1, 1]
      }
    });
    const { plan } = await change(id, 'find', {
      creatives: [{ k: 0, sourceLink: 'https://c.test/' }],
      rows: [
        [0, { title: 'X' }],
        [2, { title: 'Y' }]
      ]
    });
    expect(plan.receipt.rows).toBe(2);
  });

  it('a link found and replaced leaves «refresh texts» on; the profile is not a patch’s to write', async () => {
    const id = await catalog({ snapshot });
    await change(id, 'find', { sourceLink: 'https://only.test/' });
    expect(await refresh(id)).toBe(true);
    await expect(
      begin(id, randomUUID(), {
        kind: 'find',
        revision: await revision(id, 'find'),
        patch: { profile: { refreshTexts: true } }
      })
    ).rejects.toThrow('INVALID_INPUT');
  });

  it.each([
    ['the first first', [0, 1, 2]],
    ['the last first', [2, 1, 0]],
    ['the middle first', [1, 0, 2]]
  ])('gives «refresh texts» back with the last undo of a chain: %s', async (_name, order) => {
    const id = await catalog({ snapshot });
    const chain = [
      await change(id, 'price', { flat: { price: 50 }, rows: [[0, { price: 50 }]] }),
      await change(id, 'text', { flat: { title: 'New' }, rows: [[0, { title: 'New' }]] }),
      await change(id, 'find', { rows: [[1, { description: 'A shirt' }]] })
    ];
    for (const [step, index] of order.entries()) {
      expect(await refresh(id)).toBe(false);
      await giveBack(chain[index]!.change);
      expect(await refresh(id)).toBe(step === 2);
    }
    expect((await record(id)).settings_snapshot).toEqual(snapshot);
  });
});
