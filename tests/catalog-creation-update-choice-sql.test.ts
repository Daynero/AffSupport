import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createTeamTestDb, createUser, type TeamTestDb } from './support/team-db';

/**
 * 091 (20270123100000): the update choice made in the creation window travels in the settings
 * snapshot as `updateRequested`; the trigger applies it when the catalog row is inserted.
 */

const OWNER = '91000000-0000-4000-8000-000000000001';
const VIEWER = '91000000-0000-4000-8000-000000000002';
const SHEET_MIME = 'application/vnd.google-apps.spreadsheet';

let harness: TeamTestDb;
let teamId: string;
let connectionId: string;
let seq = 0;

async function material(name: string, category: string | null, mime: string) {
  seq += 1;
  return (
    await harness.root<{ id: string }>(
      `insert into public.team_materials
         (team_id, connection_id, drive_file_id, parent_folder_id, name, kind, category, mime_type)
       values ($1, $2, $3, 'root', $4, 'file', $5, $6) returning id`,
      [teamId, connectionId, `drive-${seq}`, name, category, mime]
    )
  )[0]!.id;
}

/** A catalog the way creation leaves it; `snapshot` is what the edge wrote. */
async function catalog(snapshot: Record<string, unknown>, createdBy: string | null = OWNER) {
  const image = snapshot._catalogCreativeKind === 'image';
  const video = image
    ? await material(`i${seq}.png`, 'image', 'image/png')
    : await material(`v${seq}.mp4`, 'video', 'video/mp4');
  const sheet = await material(`sheet ${seq}`, 'other', SHEET_MIME);
  const record = {
    sourceLink: 'https://offer.example.test/?sub=1',
    productCount: 3,
    sheetUrl: `https://docs.google.com/spreadsheets/d/${sheet}/edit`,
    videoLink: image ? null : 'https://drive.google.com/file/d/video/view?usp=sharing',
    settingsSnapshot: {
      title: 'T',
      description: 'D',
      price: 10,
      imageLink: 'https://i.test/a.png',
      ...snapshot
    },
    createdBy
  };
  const linked = await harness.root<{ result: { linked: boolean } }>(
    'select public.service_link_product_catalog_companion($1, $2, $3, null, $4) as result',
    [teamId, video, sheet, JSON.stringify(record)]
  );
  expect(linked[0]!.result.linked).toBe(true);
  return sheet;
}

/** A second space (its owner an admin, so it is open), with a Drive connection; runs `fn` against it. */
async function inNewSpace<T>(name: string, fn: (teamId: string) => Promise<T>): Promise<T> {
  const owner = `91000000-0000-4000-8000-0000000001${String(++seq).padStart(2, '0')}`;
  await createUser(harness, { id: owner, email: `${name}@choice.test`, displayName: name });
  await harness.root(`insert into public.admin_users (user_id) values ($1)`, [owner]);
  const space = (
    await harness.asUser<{ id: string }>(owner, 'select id from public.create_team($1)', [name])
  )[0]!.id;
  const credential = await harness.root<{ id: string }>(
    `insert into private.google_drive_credentials
       (google_permission_id, google_account_email, scope, vault_secret_id, connected_by)
     values ($2, $3, 'https://www.googleapis.com/auth/drive.file', gen_random_uuid(), $1) returning id`,
    [owner, `perm-${name}`, `${name}@example.test`]
  );
  const conn = (
    await harness.root<{ id: string }>(
      `insert into public.team_drive_connections
         (team_id, credential_id, root_folder_id, root_folder_name, drive_kind, state, connected_at)
       values ($1, $2, 'root', 'Root', 'my_drive', 'connected', now()) returning id`,
      [space, credential[0]!.id]
    )
  )[0]!.id;
  const saved = [teamId, connectionId];
  teamId = space;
  connectionId = conn;
  try {
    return await fn(space);
  } finally {
    [teamId, connectionId] = saved as [string, string];
  }
}

const profile = async (id: string) =>
  (
    await harness.root<Record<string, unknown>>(
      'select * from public.team_catalog_update_profiles where catalog_material_id = $1',
      [id]
    )
  )[0]!;
const item = async (id: string) =>
  (
    await harness.root<{
      update_interval: string | null;
      paused_interval: string | null;
      due_in_s: number | null;
    }>(
      `select update_interval, paused_interval,
              extract(epoch from (next_run_at - now()))::float8 as due_in_s
         from public.team_catalog_updater_items where catalog_material_id = $1`,
      [id]
    )
  )[0];

beforeAll(async () => {
  harness = await createTeamTestDb();
  await createUser(harness, { id: OWNER, email: 'owner@choice.test', displayName: 'Owner' });
  await createUser(harness, { id: VIEWER, email: 'viewer@choice.test', displayName: 'Viewer' });
  await harness.root(`insert into public.admin_users (user_id) values ($1)`, [OWNER]);
  teamId = (
    await harness.asUser<{ id: string }>(OWNER, 'select id from public.create_team($1)', ['Choice'])
  )[0]!.id;
  await harness.root(
    `insert into public.team_members (team_id, user_id, base_role) values ($1, $2, 'viewer')`,
    [teamId, VIEWER]
  );
  const credential = await harness.root<{ id: string }>(
    `insert into private.google_drive_credentials
       (google_permission_id, google_account_email, scope, vault_secret_id, connected_by)
     values ('perm-choice', 'owner@example.test', 'https://www.googleapis.com/auth/drive.file',
             gen_random_uuid(), $1) returning id`,
    [OWNER]
  );
  connectionId = (
    await harness.root<{ id: string }>(
      `insert into public.team_drive_connections
         (team_id, credential_id, root_folder_id, root_folder_name, drive_kind, state, connected_at)
       values ($1, $2, 'root', 'Root', 'my_drive', 'connected', now()) returning id`,
      [teamId, credential[0]!.id]
    )
  )[0]!.id;
}, 180_000);

afterAll(async () => {
  await harness?.close();
});

describe('the trigger seeds the profile from the creation choice', () => {
  it('a snapshot without the key seeds as before (space defaults)', async () => {
    const p = await profile(await catalog({}));
    expect(p).toMatchObject({
      refresh_images: true,
      refresh_texts: true,
      grow_products: false,
      change_ids: true,
      restitch: false
    });
    expect(p.grow_count).toBeNull();
  });

  it('each switch asked wins over the opposite default', async () => {
    const off = await profile(
      await catalog({
        updateRequested: {
          refreshImages: false,
          refreshTexts: false,
          changeIds: false,
          randomLinkVariation: false
        }
      })
    );
    expect(off).toMatchObject({
      refresh_images: false,
      refresh_texts: false,
      change_ids: false,
      random_link_variation: false
    });
    const on = await profile(
      await catalog({ updateRequested: { growProducts: true, restitch: true } })
    );
    expect(on).toMatchObject({ grow_products: true, restitch: true });
  });

  it('restitch asked off beats restitchRequested', async () => {
    const p = await profile(
      await catalog({ restitchRequested: true, updateRequested: { restitch: false } })
    );
    expect(p.restitch).toBe(false);
  });

  it('growCount: a number, an explicit null, out of range, and only with growth on', async () => {
    expect(
      (await profile(await catalog({ updateRequested: { growProducts: true, growCount: 7 } })))
        .grow_count
    ).toBe(7);
    expect(
      (await profile(await catalog({ updateRequested: { growProducts: true, growCount: null } })))
        .grow_count
    ).toBeNull();
    expect(
      (await profile(await catalog({ updateRequested: { growProducts: true, growCount: 2501 } })))
        .grow_count
    ).toBeNull();
    expect(
      (await profile(await catalog({ updateRequested: { growProducts: true, growCount: 2500 } })))
        .grow_count
    ).toBe(2500);
    expect(
      (await profile(await catalog({ updateRequested: { growProducts: false, growCount: 7 } })))
        .grow_count
    ).toBeNull();
  });

  it('a creator without the process right gets the defaults', async () => {
    const p = await profile(
      await catalog(
        { updateRequested: { growProducts: true, restitch: true, updateInterval: '1d' } },
        VIEWER
      )
    );
    expect(p).toMatchObject({ grow_products: false, restitch: false });
  });

  it('values of the wrong type are ignored and never fail the creation', async () => {
    const id = await catalog({
      updateRequested: {
        growProducts: 'yes',
        growCount: 'x',
        restitch: 1,
        updateInterval: 5,
        refreshTexts: []
      }
    });
    expect(await profile(id)).toMatchObject({
      grow_products: false,
      restitch: false,
      refresh_texts: true
    });
    expect(await item(id)).toBeUndefined();
    const notObject = await catalog({ updateRequested: 'grow' });
    expect(await profile(notObject)).toMatchObject({ grow_products: false });
  });

  it('a catalog of images keeps its limits whatever was asked', async () => {
    const p = await profile(
      await catalog({
        _catalogCreativeKind: 'image',
        updateRequested: {
          refreshImages: true,
          growProducts: true,
          restitch: true,
          randomLinkVariation: true
        }
      })
    );
    expect(p).toMatchObject({
      refresh_images: false,
      grow_products: false,
      restitch: false,
      random_link_variation: false
    });
  });

  it('several videos grow only when R2 and re-stitching allow it (here: not, a Google space)', async () => {
    const p = await profile(
      await catalog({
        _catalogCreatives: [{ ordinal: 0 }, { ordinal: 1 }],
        updateRequested: { growProducts: true, restitch: true }
      })
    );
    expect(p).toMatchObject({ grow_products: false, restitch: true });
  });
});

describe('an old snapshot (no updateRequested) seeds exactly as the previous trigger body did', () => {
  // Previous body: refresh_images = default and kind null; refresh_texts = default; grow = default and kind
  // null; grow_count = space.grow_count when growing; change_ids = default; random_link_variation =
  // coalesce(space value, snapshot randomLinkVariation <> false, true) and kind null;
  // restitch = (default_restitch or restitchRequested) and kind is distinct from image.
  const old = { randomLinkVariation: false, restitchRequested: true };

  it('in a space with a space row', async () => {
    await inNewSpace('oldrow', async space => {
      await harness.root(
        `insert into public.team_catalog_updaters
           (team_id, refresh_images, refresh_texts, grow_products, grow_count, change_ids, default_restitch)
         values ($1, false, false, true, 9, false, false)
         on conflict (team_id) do update set refresh_images = false, refresh_texts = false,
           grow_products = true, grow_count = 9, change_ids = false, default_restitch = false,
           random_link_variation = null`,
        [space]
      );
      expect(await profile(await catalog(old))).toMatchObject({
        refresh_images: false,
        refresh_texts: false,
        grow_products: true,
        grow_count: 9,
        change_ids: false,
        random_link_variation: false,
        restitch: true
      });
    });
  });

  it('in a space without a space row', async () => {
    await inNewSpace('oldnorow', async space => {
      await harness.root('delete from public.team_catalog_updaters where team_id = $1', [space]);
      expect(await profile(await catalog(old))).toMatchObject({
        refresh_images: true,
        refresh_texts: true,
        grow_products: false,
        grow_count: null,
        change_ids: true,
        random_link_variation: false,
        restitch: true
      });
    });
  });
});

describe('several videos in an R2 space', () => {
  it('grow when asked, with re-stitching on; not without it', async () => {
    const owner = '91000000-0000-4000-8000-000000000201';
    await createUser(harness, { id: owner, email: 'r2multi@choice.test', displayName: 'R2' });
    await harness.root('insert into public.admin_users(user_id) values($1)', [owner]);
    await harness.root(
      'insert into public.storage_r2_pilots(user_id,max_space_bytes) values($1,100000000000)',
      [owner]
    );
    // A space is R2 from the start: its backend cannot be changed later.
    await harness.root('begin');
    const space = (
      await harness.root<{ id: string }>(
        "insert into public.teams(name,owner_id,storage_backend,storage_pilot) values('R2 multi',$1,'r2',true) returning id",
        [owner]
      )
    )[0]!.id;
    await harness.root(
      "insert into public.team_members(team_id,user_id,base_role) values($1,$2,'admin')",
      [space, owner]
    );
    const folder = (
      await harness.root<{ id: string }>(
        "insert into public.team_materials(team_id,name,kind) values($1,'R2 multi','folder') returning id",
        [space]
      )
    )[0]!.id;
    await harness.root('update public.teams set storage_root_material_id=$2 where id=$1', [
      space,
      folder
    ]);
    await harness.root('commit');
    const r2material = async (category: string, mime: string) => {
      const n = ++seq;
      const object = (
        await harness.root<{ id: string }>(
          "insert into public.space_objects(team_id,content_id,byte_size,content_type,r2_key) values($1::uuid,$2::text,9000000,$3,'t/'||($1::uuid)::text||'/o/'||$2::text) returning id",
          [space, String(n).padStart(64, '0'), mime]
        )
      )[0]!.id;
      return (
        await harness.root<{ id: string }>(
          "insert into public.team_materials(team_id,space_object_id,name,kind,category,mime_type,size_bytes,parent_folder_id) values($1,$2,$3,'file',$4,$5,9000000,$6) returning id",
          [space, object, `r2-${n}`, category, mime, folder]
        )
      )[0]!.id;
    };
    const a = await r2material('video', 'video/mp4');
    const b = await r2material('video', 'video/mp4');
    const made = async (updateRequested: Record<string, unknown>) => {
      const sheet = await r2material('other', 'text/csv');
      await harness.root(
        `insert into public.team_product_catalogs
           (material_id,team_id,video_material_id,source_link,product_count,sheet_url,video_link,settings_snapshot,created_by,variant,feed_id)
         values($1,$2,$3,'https://example.test/source',3,'https://example.test/feed','https://videos.test/x.mp4',$4,$5,1,$6)`,
        [
          sheet,
          space,
          a,
          JSON.stringify({
            _catalogCreatives: [
              { ordinal: 0, materialId: a, alias: 'A', kind: 'video' },
              { ordinal: 1, materialId: b, alias: 'B', kind: 'video' }
            ],
            _catalogRowCreatives: ['0', '1', '0'],
            updateRequested
          }),
          owner,
          String(seq).padStart(32, 'f')
        ]
      );
      return profile(sheet);
    };
    expect(await made({ growProducts: true, growCount: 5, restitch: true })).toMatchObject({
      grow_products: true,
      grow_count: 5,
      restitch: true
    });
    expect(await made({ growProducts: true, restitch: false })).toMatchObject({
      grow_products: false,
      restitch: false
    });
  });
});

describe('the trigger writes the schedule', () => {
  it('a valid interval makes the item due after that interval, and the space keeps its own', async () => {
    const before = await harness.root<{ update_interval: string | null }>(
      'select update_interval from public.team_catalog_updaters where team_id = $1',
      [teamId]
    );
    const id = await catalog({ updateRequested: { updateInterval: '6h' } });
    const row = await item(id);
    expect(row?.update_interval).toBe('6h');
    expect(row!.due_in_s!).toBeGreaterThan(6 * 3600 - 120);
    expect(row!.due_in_s!).toBeLessThanOrEqual(6 * 3600);
    const after = await harness.root<{ update_interval: string | null }>(
      'select update_interval from public.team_catalog_updaters where team_id = $1',
      [teamId]
    );
    expect(after[0]!.update_interval).toBe(before[0]?.update_interval ?? after[0]!.update_interval);
  });

  it('an invalid or null interval makes no item', async () => {
    expect(
      await item(await catalog({ updateRequested: { updateInterval: '2d' } }))
    ).toBeUndefined();
    expect(
      await item(await catalog({ updateRequested: { updateInterval: null } }))
    ).toBeUndefined();
  });

  it('a space on a tariff pause: the choice is not applied and no schedule is left behind', async () => {
    const pausedOwner = '91000000-0000-4000-8000-000000000003';
    await createUser(harness, {
      id: pausedOwner,
      email: 'paused@choice.test',
      displayName: 'Paused'
    });
    // The space is made while its owner is an admin, then the owner stops being one: no tariff, paused.
    await harness.root(`insert into public.admin_users (user_id) values ($1)`, [pausedOwner]);
    const paused = (
      await harness.asUser<{ id: string }>(pausedOwner, 'select id from public.create_team($1)', [
        'Paused'
      ])
    )[0]!.id;
    await harness.root(`delete from public.admin_users where user_id = $1`, [pausedOwner]);
    const credential = await harness.root<{ id: string }>(
      `insert into private.google_drive_credentials
         (google_permission_id, google_account_email, scope, vault_secret_id, connected_by)
       values ('perm-paused', 'paused@example.test', 'https://www.googleapis.com/auth/drive.file',
               gen_random_uuid(), $1) returning id`,
      [pausedOwner]
    );
    const conn = (
      await harness.root<{ id: string }>(
        `insert into public.team_drive_connections
           (team_id, credential_id, root_folder_id, root_folder_name, drive_kind, state, connected_at)
         values ($1, $2, 'root', 'Root', 'my_drive', 'connected', now()) returning id`,
        [paused, credential[0]!.id]
      )
    )[0]!.id;
    const allowed = (
      await harness.root<{ ok: boolean }>('select private.team_workspace_allowed($1) as ok', [
        paused
      ])
    )[0]!.ok;
    expect(allowed).toBe(false);
    await harness.root('select private.apply_tariff_pauses($1)', [paused]);
    // A catalog made while the space is paused: the creator has no right there, so the choice is
    // not applied and no schedule item is left that would never wake.
    const saved = teamId;
    const savedConnection = connectionId;
    teamId = paused;
    connectionId = conn;
    let id: string;
    try {
      id = await catalog(
        { updateRequested: { growProducts: true, updateInterval: '1d' } },
        pausedOwner
      );
    } finally {
      teamId = saved;
      connectionId = savedConnection;
    }
    expect(await item(id)).toBeUndefined();
    expect(await profile(id)).toMatchObject({ grow_products: false });
    // The pause ends: still no schedule, and nothing half-written for the recovery to trip on.
    await harness.root(`insert into public.admin_users (user_id) values ($1)`, [pausedOwner]);
    await harness.root('select private.register_workspace_recovery($1)', [paused]);
    await harness.root('select private.dispatch_workspace_recovery($1)', [paused]);
    expect(await item(id)).toBeUndefined();
  });

  it('a catalog with an interval opens a round when it comes due', async () => {
    const id = await catalog({ updateRequested: { updateInterval: '1h' } });
    await harness.root(
      `update public.team_catalog_updater_items set next_run_at = now() - interval '5 hours' where catalog_material_id = $1`,
      [id]
    );
    await harness.root('select public.service_open_catalog_updater_rounds()');
    const due = await harness.root<{ round_due_at: string | null }>(
      'select round_due_at from public.team_catalog_updater_items where catalog_material_id = $1',
      [id]
    );
    expect(due[0]!.round_due_at).not.toBeNull();
  });

  it('the trigger body carries the marker', async () => {
    const def = await harness.root<{ d: string }>(
      `select pg_get_functiondef('private.seed_catalog_update_profile()'::regprocedure) as d`
    );
    expect(def[0]!.d).toContain('20270123100000');
  });
});

/**
 * 20270407120000: the settings journal says whether a catalog is live from the rows it holds. The
 * rule belongs to `private.live_catalog_sources`; here the two are held to one answer.
 */
describe('the settings journal and the rule of a live catalog', () => {
  it('agree on every kind and state of a creative and its sheet', async () => {
    const answers = new Set<boolean>();
    const agree = async (sheet: string) => {
      const [row] = await harness.root<{ journal: boolean; rule: boolean }>(
        `select (o.state ->> 'isActive')::boolean journal,
                exists (select 1 from private.live_catalog_sources live
                         where live.catalog_material_id = $1 and live.team_id = o.team_id) rule
           from private.catalog_settings_observation($1) o`,
        [sheet]
      );
      expect(row!.journal).toBe(row!.rule);
      answers.add(row!.journal);
      return row!.journal;
    };
    const video = await catalog({});
    const picture = await catalog({ _catalogCreativeKind: 'image' });
    expect(await agree(video)).toBe(true);
    expect(await agree(picture)).toBe(true);
    await harness.root('set session_replication_role = replica');
    try {
      const creative = `(select companion_of from public.team_materials where id = $1)`;
      for (const sheet of [video, picture])
        for (const category of ['video', 'image', 'other', null])
          for (const kind of ['image', 'video', null])
            for (const [own, its] of [
              ['active', 'active'],
              ['trashed', 'active'],
              ['active', 'trashed']
            ]) {
              await harness.root(
                `update public.team_materials set category = $2, lifecycle = $3::text, trashed_at = case when $3::text = 'trashed' then now() end where id = ${creative}`,
                [sheet, category, its]
              );
              await harness.root(
                "update public.team_materials set lifecycle = $2::text, trashed_at = case when $2::text = 'trashed' then now() end where id = $1",
                [sheet, own]
              );
              await harness.root(
                `update public.team_product_catalogs
                    set settings_snapshot = settings_snapshot || jsonb_build_object('_catalogCreativeKind', $2::text),
                        video_link = case when $2::text is distinct from 'image'
                          then 'https://drive.google.com/file/d/video/view?usp=sharing' end
                  where material_id = $1`,
                [sheet, kind]
              );
              await agree(sheet);
            }
      await harness.root(
        'update public.team_materials set companion_of = null, companion_kind = null where id = $1',
        [video]
      );
      expect(await agree(video)).toBe(false);
    } finally {
      await harness.root('set session_replication_role = origin');
    }
    expect(answers).toEqual(new Set([true, false]));
  });
});
