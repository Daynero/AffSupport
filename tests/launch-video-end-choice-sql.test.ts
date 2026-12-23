import { readFileSync } from 'node:fs';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { applyMigrationsAfter, createTeamTestDb, type TeamTestDb } from './support/team-db';

/**
 * 20270311100000: a Launch's own choice of what closes its video. The acceptance compared the
 * settings of the Launch with the space's own, so «Зашити відео» never started in a space whose
 * end is a picture, and a picture could not be told apart in a space whose end is a video.
 *
 * The R2 space, its videos and the hand-made Launches are the ones of the database suite.
 */
const BEFORE = '20270221105000_a_trashed_folder_leaves_empty.sql';
const FIXTURE = 'supabase/tests/database/launch-space-catalog-variants.test.sql';
const ACCEPT =
  'public.service_accept_launch_catalog_video_generation(uuid,uuid,uuid,text,text,text,jsonb,jsonb,jsonb,jsonb)';
const DEFAULTS = 'private.validate_launch_defaults_row()';

let db: TeamTestDb;
let next = 0;
let was: string[];

const body = async (name: string) =>
  (await db.db.query<{ d: string }>('select pg_get_functiondef($1::regprocedure) d', [name]))
    .rows[0]!.d;

type End = 'image' | 'video';
/** The Launch asks for `asked`, drive-ops freezes `sent`; the space's own end is `space`. */
async function accept(space: End, asked: End, sent: End, change = '{}') {
  const g = (next += 1);
  await db.db.query(
    'update public.team_restitch_defaults set end_kind=$1 where team_id=pg_temp.team()',
    [space]
  );
  await db.db.query('select pg_temp.generation($1)', [g]);
  await db.db.query('select pg_temp.accept_end($1,$2,$3,$4::jsonb)', [g, asked, sent, change]);
  const set = await db.db.query<{ settings: Record<string, unknown> }>(
    'select settings from private.space_catalog_variant_sets where id=pg_temp.id(8,$1)',
    [10 * g]
  );
  return set.rows[0]!.settings;
}
const saveProfile = (catalog: Record<string, unknown>) =>
  db.db.query('insert into tail_profiles(config) values ($1::jsonb)', [
    JSON.stringify({
      catalog: {
        productCount: 4,
        restitchEnabled: true,
        finalDurationMode: 'custom',
        customFinalDurationSeconds: 2700,
        catalogVideoProtocolVersion: 1,
        videoVariationCount: 1,
        videoPublication: { mode: 'immediate' },
        ...catalog
      }
    })
  ]);

beforeAll(async () => {
  db = await createTeamTestDb({ throughMigration: BEFORE });
  const fixture = readFileSync(FIXTURE, 'utf8').split('-- 1. One re-stitched video')[0]!;
  // Supabase's own columns, which the harness leaves out of its auth.users.
  await db.db.exec(`alter table auth.users add column if not exists aud text,
    add column if not exists role text, add column if not exists raw_app_meta_data jsonb`);
  await db.db.exec(fixture.replace(/^begin;\nselect plan\(\d+\);/u, ''));
  await db.db.exec(`
    insert into public.team_restitch_defaults(team_id,configured,updated_by) values (pg_temp.team(),true,pg_temp.owner())
      on conflict (team_id) do update set configured=true;
    create function pg_temp.accept_end(g int, asked text, sent text, p_change jsonb) returns jsonb language plpgsql as $$
    declare config jsonb := pg_temp.config(1,2,2); video jsonb := pg_temp.video_admission(g,1,2); settings jsonb;
    begin
      if asked = 'video' then config := jsonb_set(config,'{catalog,restitchTail}','"video"'); end if;
      settings := (pg_temp.settings()-'endKind') || p_change
        || case when sent = 'video' then '{"endKind":"video"}'::jsonb else '{}'::jsonb end;
      video := video || jsonb_build_object('settings',settings,
        'settingsDigest',encode(sha256(convert_to(private.launch_video_settings_json(settings),'UTF8')),'hex'));
      return public.service_accept_launch_catalog_video_generation(pg_temp.team(),pg_temp.id(3,g),pg_temp.owner(),'1',
        'launch-key-'||g,'digest',config,
        jsonb_build_object('materialType','video','restitchSettingsVersion',
          private.launch_restitch_settings_version(pg_temp.team(),pg_temp.owner())),
        '{"advertisingUrl":"https://offer.test/?s=1"}',video);
    end $$;
    create temporary table tail_profiles(team_id uuid, config jsonb,
      sub_config jsonb default '{"schemaVersion":1,"sub1":[],"sub2":[],"sub3":[]}');
    create trigger validate_tail_profile before insert on tail_profiles
      for each row execute function private.validate_launch_defaults_row();
  `);
  was = [await body(ACCEPT), await body(DEFAULTS)];
}, 240_000);
afterAll(async () => {
  await db?.close();
});

describe('before the migration', () => {
  it('refuses a video end in a space whose end is a picture, and the opposite', async () => {
    await expect(accept('image', 'video', 'video')).rejects.toThrow('SOURCE_CHANGED');
    await expect(accept('video', 'image', 'image')).rejects.toThrow('SOURCE_CHANGED');
    expect(await accept('image', 'image', 'image')).not.toHaveProperty('endKind');
  });

  it('refuses to save the choice for an offer', async () => {
    await saveProfile({});
    await expect(saveProfile({ restitchTail: 'video' })).rejects.toThrow('INVALID_INPUT');
  });
});

describe('after the migration', () => {
  beforeAll(() => applyMigrationsAfter(db, BEFORE), 120_000);

  it.each<[End, End]>([
    ['image', 'video'],
    ['image', 'image'],
    ['video', 'video'],
    ['video', 'image']
  ])('a space of «%s» makes the «%s» the Launch asked for', async (space, asked) => {
    const settings = await accept(space, asked, asked);
    expect(settings.endKind).toBe(asked === 'video' ? 'video' : undefined);
  });

  it('refuses an end nobody chose', async () => {
    await expect(accept('image', 'image', 'video')).rejects.toThrow('SOURCE_CHANGED');
    await expect(accept('image', 'video', 'image')).rejects.toThrow('SOURCE_CHANGED');
    await expect(accept('image', 'video', 'image', '{"endKind":"film"}')).rejects.toThrow(
      'SOURCE_CHANGED'
    );
  });

  it('still accepts a drive-ops that passes on the space’s own video end', async () => {
    expect(await accept('video', 'image', 'video')).toMatchObject({ endKind: 'video' });
  });

  it('still refuses any other setting that differs', async () => {
    await expect(accept('image', 'video', 'video', '{"fitMode":"blur"}')).rejects.toThrow(
      'SOURCE_CHANGED'
    );
  });

  it('a Drive space never takes a video end, and is not stopped by a choice it ignores', async () => {
    const allowed = async (sent: string | null, tail: string | null) =>
      (
        await db.db.query<{ ok: boolean }>(
          'select private.launch_video_end_allowed(gen_random_uuid(),$1::jsonb,null,$2::jsonb) ok',
          [sent, tail]
        )
      ).rows[0]!.ok;
    expect(await allowed(null, '"video"')).toBe(true);
    expect(await allowed('"video"', '"video"')).toBe(false);
  });

  it('saves the choice for an offer, and only the one value there is', async () => {
    await saveProfile({ restitchTail: 'video' });
    await saveProfile({});
    await expect(saveProfile({ restitchTail: 'image' })).rejects.toThrow('INVALID_INPUT');
    await expect(saveProfile({ unknown: 1 })).rejects.toThrow('INVALID_INPUT');
  });

  it('goes back by ROLLBACK.md to the very bodies it replaced, and forward again', async () => {
    const section = readFileSync('supabase/migrations/ROLLBACK.md', 'utf8').split(
      '## 20270311100000_launch_video_end_choice.sql'
    )[1]!;
    const undo = /```sql\n([\s\S]*?)```/u.exec(section)![1]!;
    const applied = [await body(ACCEPT), await body(DEFAULTS)];
    await db.db.exec(undo);
    expect([await body(ACCEPT), await body(DEFAULTS)]).toEqual(was);
    const again = readFileSync(
      'supabase/migrations/20270311100000_launch_video_end_choice.sql',
      'utf8'
    );
    await db.db.exec(again);
    await db.db.exec(again);
    expect([await body(ACCEPT), await body(DEFAULTS)]).toEqual(applied);
  });
});
