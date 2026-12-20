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
    settingsSnapshot: { title: 'T', description: 'D', price: 10, imageLink: 'https://i.test/a.png', ...snapshot },
    createdBy
  };
  const linked = await harness.root<{ result: { linked: boolean } }>(
    'select public.service_link_product_catalog_companion($1, $2, $3, null, $4) as result',
    [teamId, video, sheet, JSON.stringify(record)]
  );
  expect(linked[0]!.result.linked).toBe(true);
  return sheet;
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
        updateRequested: { refreshImages: false, refreshTexts: false, changeIds: false, randomLinkVariation: false }
      })
    );
    expect(off).toMatchObject({
      refresh_images: false,
      refresh_texts: false,
      change_ids: false,
      random_link_variation: false
    });
    const on = await profile(await catalog({ updateRequested: { growProducts: true, restitch: true } }));
    expect(on).toMatchObject({ grow_products: true, restitch: true });
  });

  it('restitch asked off beats restitchRequested', async () => {
    const p = await profile(await catalog({ restitchRequested: true, updateRequested: { restitch: false } }));
    expect(p.restitch).toBe(false);
  });

  it('growCount: a number, an explicit null, out of range, and only with growth on', async () => {
    expect((await profile(await catalog({ updateRequested: { growProducts: true, growCount: 7 } }))).grow_count).toBe(7);
    expect((await profile(await catalog({ updateRequested: { growProducts: true, growCount: null } }))).grow_count).toBeNull();
    expect((await profile(await catalog({ updateRequested: { growProducts: true, growCount: 2501 } }))).grow_count).toBeNull();
    expect((await profile(await catalog({ updateRequested: { growProducts: true, growCount: 2500 } }))).grow_count).toBe(2500);
    expect((await profile(await catalog({ updateRequested: { growProducts: false, growCount: 7 } }))).grow_count).toBeNull();
  });

  it('a creator without the process right gets the defaults', async () => {
    const p = await profile(
      await catalog({ updateRequested: { growProducts: true, restitch: true, updateInterval: '1d' } }, VIEWER)
    );
    expect(p).toMatchObject({ grow_products: false, restitch: false });
  });

  it('values of the wrong type are ignored and never fail the creation', async () => {
    const id = await catalog({
      updateRequested: { growProducts: 'yes', growCount: 'x', restitch: 1, updateInterval: 5, refreshTexts: [] }
    });
    expect(await profile(id)).toMatchObject({ grow_products: false, restitch: false, refresh_texts: true });
    expect(await item(id)).toBeUndefined();
    const notObject = await catalog({ updateRequested: 'grow' });
    expect(await profile(notObject)).toMatchObject({ grow_products: false });
  });

  it('a catalog of images keeps its limits whatever was asked', async () => {
    const p = await profile(
      await catalog({
        _catalogCreativeKind: 'image',
        updateRequested: { refreshImages: true, growProducts: true, restitch: true, randomLinkVariation: true }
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
    expect(await item(await catalog({ updateRequested: { updateInterval: '2d' } }))).toBeUndefined();
    expect(await item(await catalog({ updateRequested: { updateInterval: null } }))).toBeUndefined();
  });

  it('a space on a tariff pause: the schedule is restored when the pause ends', async () => {
    const pausedOwner = '91000000-0000-4000-8000-000000000003';
    await createUser(harness, { id: pausedOwner, email: 'paused@choice.test', displayName: 'Paused' });
    const paused = (
      await harness.root<{ id: string }>(
        `insert into public.teams (name, owner_id) values ('Paused', $1) returning id`,
        [pausedOwner]
      )
    )[0]!.id;
    await harness.root(
      `insert into public.team_members (team_id, user_id, base_role) values ($1, $2, 'admin')`,
      [paused, pausedOwner]
    );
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
      await harness.root<{ ok: boolean }>('select private.team_workspace_allowed($1) as ok', [paused])
    )[0]!.ok;
    expect(allowed).toBe(false);
    await harness.root('select private.apply_tariff_pauses($1)', [paused]);
    // A catalog made while the space is paused, with a schedule asked.
    const saved = teamId;
    const savedConnection = connectionId;
    teamId = paused;
    connectionId = conn;
    let id: string;
    try {
      id = await catalog({ updateRequested: { updateInterval: '1d' } }, pausedOwner);
    } finally {
      teamId = saved;
      connectionId = savedConnection;
    }
    const held = await harness.root<{ paused_interval: string; update_interval: string | null; pause_ok: boolean }>(
      `select item.paused_interval, item.update_interval,
              exists (select 1 from private.workspace_pause_items pi
                       where pi.pause_id = item.tariff_pause_id and pi.resource_id = item.catalog_material_id
                         and pi.kind = 'catalog_schedule' and pi.previous_interval = '1d') as pause_ok
         from public.team_catalog_updater_items item where item.catalog_material_id = $1`,
      [id]
    );
    expect(held[0]).toMatchObject({ paused_interval: '1d', update_interval: null, pause_ok: true });
    // The pause ends: the recovery brings the schedule back.
    await harness.root(`insert into public.admin_users (user_id) values ($1)`, [pausedOwner]);
    await harness.root('select private.register_workspace_recovery($1)', [paused]);
    await harness.root('select private.dispatch_workspace_recovery($1)', [paused]);
    const back = await harness.root<{ update_interval: string | null; tariff_pause_id: string | null }>(
      'select update_interval, tariff_pause_id from public.team_catalog_updater_items where catalog_material_id = $1',
      [id]
    );
    expect(back[0]).toMatchObject({ update_interval: '1d', tariff_pause_id: null });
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
