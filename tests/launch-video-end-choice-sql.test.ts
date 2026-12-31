import { readFileSync } from 'node:fs';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  applyMigrationsAfter,
  createTeamTestDb,
  type TeamTestDb,
  without
} from './support/team-db';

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
const EFFECTIVE = 'private.effective_restitch_defaults_json(uuid,uuid)';
/** The database suite puts a stub in its place; later migrations edit the text of the real one. */
const FREEZE = 'private.freeze_launch_catalog_resources(uuid,uuid,uuid)';

let db: TeamTestDb;
let next = 0;
let was: string[];
let freeze: string;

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
  freeze = await body(FREEZE);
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
  was = [await body(ACCEPT), await body(DEFAULTS), await body(EFFECTIVE)];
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
  beforeAll(async () => {
    const stub = await body(FREEZE);
    await db.db.exec(freeze);
    await applyMigrationsAfter(db, BEFORE);
    await db.db.exec(stub);
  }, 120_000);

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

  it('counts the pictures behind the end the Launch chose, not behind the space’s', async () => {
    // The space ends on its own videos and has no picture of its own.
    await db.db.exec(`
      update public.team_restitch_defaults set end_kind='video', source_mode='drive', start_enabled=false
        where team_id=pg_temp.team();
      select private.replace_restitch_sources(pg_temp.team(),null,'end',
        jsonb_build_array(jsonb_build_object('materialId',pg_temp.video(1))));`);
    const forEnd = async (end: End) =>
      (
        await db.db.query<{ v: Record<string, unknown> }>(
          'select public.service_restitch_settings_for_end(pg_temp.team(),pg_temp.owner(),$1) v',
          [end]
        )
      ).rows[0]!.v;
    const video = await forEnd('video');
    expect(video).toMatchObject({ endKind: 'video', builtin: { end: false } });
    expect(video).not.toHaveProperty('automaticEndFrame');
    // Soty's standard picture stands in, instead of a video left without its end.
    const picture = await forEnd('image');
    expect(picture).toMatchObject({ automaticEndFrame: true, builtin: { end: true } });
    expect(picture).not.toHaveProperty('endKind');
    // The settings read for the member's own end are what they were.
    const own = await db.db.query<{ v: Record<string, unknown> }>(
      'select private.effective_restitch_defaults_json(pg_temp.team(),pg_temp.owner()) v'
    );
    expect(own.rows[0]!.v).toEqual(video);

    // A variation is drawn by what its set froze: a video end needs no picture, a picture end does.
    const draw = (settings: Record<string, unknown>) =>
      db.db.query(
        'select public.service_draw_restitch_screens_for_settings(pg_temp.team(),pg_temp.owner(),$1::jsonb)',
        [JSON.stringify(settings)]
      );
    await expect(draw(video)).resolves.toBeTruthy();
    await expect(draw({ ...video, endKind: 'image' })).rejects.toThrow('RESTITCH_POOL_EMPTY');
    await expect(
      db.db.query(
        "select public.service_restitch_settings_for_end(pg_temp.team(),pg_temp.owner(),'film')"
      )
    ).rejects.toThrow('INVALID_INPUT');
  });

  it('draws on an open page for the end of the set, not for the member’s own', async () => {
    // The member ends on a picture; the space has only videos for the end and nothing for the start.
    await db.db.exec(
      "update public.team_restitch_defaults set end_kind='image' where team_id=pg_temp.team()"
    );
    const owner = (await db.db.query<{ id: string }>('select pg_temp.owner() id')).rows[0]!.id;
    const draw = (user: string, end: string) =>
      db.asUser<{ v: { screens: unknown[] } }>(
        user,
        'select public.draw_restitch_screens_for_end(pg_temp.team(),$1) v',
        [end]
      );
    expect((await draw(owner, 'video'))[0]!.v.screens).toEqual([]);
    await expect(draw(owner, 'film')).rejects.toThrow('INVALID_INPUT');
    await expect(draw('05791050-0000-4000-8000-000000000999', 'video')).rejects.toThrow(
      'RESTITCH_FORBIDDEN'
    );
  });

  it('draws a member’s variations from the pool their settings were counted for', async () => {
    const MEMBER = '05791050-0000-4000-8000-000000000002';
    const PICTURE = '05791050-0000-4000-8000-000000000150';
    await db.db.exec(`
      insert into auth.users(id,aud,role,email,raw_app_meta_data,raw_user_meta_data) values
        ('${MEMBER}','authenticated','authenticated','launch-variants-member@test.invalid','{}','{}');
      insert into public.team_members(team_id,user_id,base_role) values (pg_temp.team(),'${MEMBER}','admin')
        on conflict do nothing;
      insert into public.space_objects(id,team_id,content_id,byte_size,content_type,r2_key,state,md5) values
        ('05791050-0000-4000-8000-000000000250',pg_temp.team(),repeat('a',64),900,'image/png',
          't/'||pg_temp.team()||'/o/'||repeat('a',64),'committed',repeat('b',32));
      insert into public.team_materials(id,team_id,parent_folder_id,name,kind,category,mime_type,space_object_id,size_bytes)
        values ('${PICTURE}',pg_temp.team(),'05791050-0000-4000-8000-000000000101','own.png','file','image','image/png',
          '05791050-0000-4000-8000-000000000250',900);
      insert into public.team_member_restitch_preferences(team_id,user_id,use_owner,configured,end_enabled,source_mode)
        values (pg_temp.team(),'${MEMBER}',false,true,false,'drive');
      select private.replace_restitch_sources(pg_temp.team(),'${MEMBER}','start',
        jsonb_build_array(jsonb_build_object('materialId','${PICTURE}')));`);
    const draw = (actor: string) =>
      db.db.query<{ v: { screens: Array<{ materialId: string }> } }>(
        `select public.service_draw_restitch_screens_for_settings(pg_temp.team(),$1,
          private.effective_restitch_defaults_json(pg_temp.team(),'${MEMBER}')) v`,
        [actor]
      );
    expect((await draw(MEMBER)).rows[0]!.v.screens).toMatchObject([
      { slot: 'start', materialId: PICTURE }
    ]);
  });

  it('saves the choice for an offer, and only the two there are', async () => {
    await saveProfile({ restitchTail: 'video' });
    await saveProfile({ restitchTail: 'image' });
    await saveProfile({});
    await expect(saveProfile({ restitchTail: 'film' })).rejects.toThrow('INVALID_INPUT');
    await expect(saveProfile({ unknown: 1 })).rejects.toThrow('INVALID_INPUT');
  });

  it('goes back by ROLLBACK.md to the very bodies it replaced, and forward again', async () => {
    const section = readFileSync('supabase/migrations/ROLLBACK.md', 'utf8').split(
      '## 20270311100000_launch_video_end_choice.sql'
    )[1]!;
    const undo = /```sql\n([\s\S]*?)```/u.exec(section)![1]!;
    // The levels of a re-stitch were laid on the same body later, and come off first.
    await without(db, '20270424120000_team_restitch_pools.sql', async () => {
      const applied = [await body(ACCEPT), await body(DEFAULTS), await body(EFFECTIVE)];
      await db.db.exec(undo);
      expect([await body(ACCEPT), await body(DEFAULTS), await body(EFFECTIVE)]).toEqual(was);
      const again = readFileSync(
        'supabase/migrations/20270311100000_launch_video_end_choice.sql',
        'utf8'
      );
      await db.db.exec(again);
      await db.db.exec(again);
      expect([await body(ACCEPT), await body(DEFAULTS), await body(EFFECTIVE)]).toEqual(applied);
    });
  });
});
