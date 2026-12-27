import { readFileSync } from 'node:fs';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  applyMigrationsAfter,
  createTeamTestDb,
  createUser,
  type TeamTestDb
} from './support/team-db';

/**
 * 20270409100000: an update of a catalog re-stitches with the length and the end its creation was
 * given. A Launch of 30–40 minutes was updated with the space's 40–50 — by hand, by the schedule
 * and in the spare made ahead — because only the first videos carried the choice.
 *
 * The R2 catalog is the one of the database suite; the Drive one is made here. Every scenario
 * runs in a transaction that is rolled back.
 */
const BEFORE = '20270407120000_a_catalog_change_reads_its_rows_once.sql';
const MINE = '20270409100000_an_update_keeps_the_launch_choice.sql';
/** 20270409110000: nobody has to remember to put the old videos aside. */
const ROLLOUT = '20270409110000_old_restitches_are_set_aside_by_themselves.sql';
const CLEANUP = '20270408100000_task_files_are_searched_for_in_portions.sql';
const FIXTURE = 'supabase/tests/database/catalog-r2-scheduled-round-restitches.test.sql';

const D = {
  owner: 'd4090000-0000-4000-8000-000000000001',
  executor: 'd4090000-0000-4000-8000-000000000002'
};
const RANGE = {
  finalDurationMode: 'random-centered',
  customFinalDurationSeconds: 2100,
  finalDurationRangeSeconds: [1800, 2400]
};
const SPACE = { finalDurationMode: 'random-40-50' };

type Json = Record<string, unknown>;
type Place = { team: string; catalog: string; source: string; owner: string };
let db: TeamTestDb;
let r2: Place;
let drive: Place;

const one = async <T>(sql: string, params: unknown[] = []) =>
  (await db.db.query<{ v: T }>(sql, params)).rows[0]!.v;

async function rolledBack(work: () => Promise<void>) {
  await db.db.exec('begin');
  try {
    await work();
  } finally {
    await db.db.exec('rollback');
  }
}

/** The creation this catalog came from, as begin_catalog_intent leaves it. */
let variant = 900;
const created = (at: Place, key: string, payload: Json) =>
  one<string>(
    `insert into private.catalog_generation_intents(team_id,video_material_id,actor_id,request_key,
       request_digest,request_payload,variant,state,checkpoint)
     values ($1,$2,$3,$4,'digest',$5::jsonb,$6,'registered',jsonb_build_object('materialId',$7::text))
     returning id v`,
    [at.team, at.source, at.owner, key, JSON.stringify(payload), (variant += 1), at.catalog]
  );
const launch = (at: Place, extra: Json = {}) =>
  created(at, `launch:${crypto.randomUUID()}:catalog`, {
    catalogVideoProtocolVersion: 1,
    restitchEnabled: true,
    restitchDuration: RANGE,
    ...extra
  });
const spaceSettings = (at: Place, set: string) =>
  db.db.query(`update public.team_restitch_defaults set ${set} where team_id=$1`, [at.team]);

/** The settings each kind of update works with. */
const R2 = {
  async round(open: string) {
    await db.db.query(`select set_config('request.jwt.claim.sub',$1,true)`, [r2.owner]);
    await db.db.query(open);
    const sets = await db.db.query<{ v: Json }>(
      `select settings v from private.space_catalog_variant_sets
        where round_catalog_id=$1 and catalog_material_id is null and state='preparing'`,
      [r2.catalog]
    );
    expect(sets.rows).toHaveLength(3);
    return sets.rows.map(row => row.v);
  },
  manual: async () =>
    (
      await R2.round(
        'select public.run_team_catalog_update_now(pg_temp.team(), array[pg_temp.catalog()])'
      )
    )[0]!,
  schedule: async () => (await R2.round('select pg_temp.open_round()'))[0]!,
  spare: () => claim(r2, 'service_claim_space_restitch_job')
};
async function claim(at: Place, fn: string) {
  // One video of one variation: a catalog of several asks for a set of variations, not for a spare.
  await db.db.query(
    `update public.team_product_catalogs
        set settings_snapshot=settings_snapshot-'_catalogCreatives'-'_catalogRowCreatives' where material_id=$1`,
    [at.catalog]
  );
  await db.db.query(
    'update public.team_catalog_update_profiles set video_variant_count=1 where catalog_material_id=$1',
    [at.catalog]
  );
  await db.db.query('delete from private.catalog_restitch_jobs where team_id=$1', [at.team]);
  await db.db.query(
    `insert into private.catalog_restitch_jobs(catalog_material_id,team_id) values ($1,$2)`,
    [at.catalog, at.team]
  );
  await db.db.query(
    `insert into public.team_catalog_updater_items(catalog_material_id,team_id,update_interval,next_run_at)
     values ($1,$2,'1d',now()+interval '1 day')
     on conflict (catalog_material_id) do update
       set update_interval='1d', next_run_at=excluded.next_run_at, round_due_at=null`,
    [at.catalog, at.team]
  );
  await db.db.query(
    `select set_config('soty.background_recovery',
       (select id::text from private.team_recovery_delegations where team_id=$1 and revoked_at is null limit 1), true)`,
    [at.team]
  );
  const refused = await one<Json>(
    `select jsonb_build_object('job',private.catalog_restitch_job_blockers($2),
       'actor',private.catalog_restitch_actor_blockers($1,$3,current_setting('soty.background_recovery',true))) v`,
    [at.team, at.catalog, at.owner]
  );
  expect(JSON.stringify(refused)).toBe('{"job":[],"actor":[]}');
  const job = await one<Json | null>(
    `select public.${fn}($1,$2,decode(repeat('ab',32),'hex'),120) v`,
    [at.team, at.owner]
  );
  expect(job?.jobId).toBe(at.catalog);
  return (job!.catalogSettings ?? {}) as Json;
}
const DRIVE = {
  manual: async () =>
    (
      await one<Json>(
        `select public.service_accept_catalog_updater_variants($1,$2,$3,gen_random_uuid(),2,
           (select version from public.team_catalog_update_profiles where catalog_material_id=$3)) v`,
        [drive.team, drive.owner, drive.catalog]
      )
    ).settings_snapshot as Json,
  schedule: async () => {
    await db.db.query(
      `insert into public.team_catalog_updater_items(catalog_material_id,team_id,round_due_at,next_attempt_at)
       values ($1,$2,clock_timestamp(),clock_timestamp())
       on conflict (catalog_material_id) do update set round_due_at=excluded.round_due_at`,
      [drive.catalog, drive.team]
    );
    return one<Json>(
      'select settings_snapshot v from private.catalog_variant_round_snapshots where catalog_material_id=$1',
      [drive.catalog]
    );
  },
  spare: () => claim(drive, 'service_claim_restitch_job')
};
const basis = () => one<string>('select private.catalog_restitch_basis($1) v', [r2.catalog]);

beforeAll(async () => {
  db = await createTeamTestDb({ throughMigration: BEFORE });
  await db.db.exec(`
    alter table auth.users add column if not exists aud text, add column if not exists role text,
      add column if not exists raw_app_meta_data jsonb;
    create function public.plan(int) returns text language sql as 'select null::text';
    create function public.is(anyelement, anyelement, text) returns text language sql as 'select null::text';
  `);
  const fixture = readFileSync(FIXTURE, 'utf8').split('-- 1. A scheduled round asks')[0]!;
  await db.db.exec(fixture.replace(/^begin;/u, ''));
  r2 = await one<Place>(
    `select jsonb_build_object('team',pg_temp.team(),'catalog',pg_temp.catalog(),
       'source',pg_temp.source(),'owner',pg_temp.owner()) v`
  );
  await db.db.query(
    `insert into public.team_restitch_defaults(team_id,configured,updated_by) values ($1,true,$2)
     on conflict (team_id) do update set configured=true`,
    [r2.team, r2.owner]
  );

  await createUser(db, { id: D.owner, email: 'update-choice@example.invalid' });
  await db.root('insert into public.admin_users(user_id) values ($1)', [D.owner]);
  const team = (
    await db.asUser<{ id: string }>(D.owner, "select id from public.create_team('Update choice')")
  )[0]!.id;
  const credential = await one<string>(
    `insert into private.google_drive_credentials(connected_by,google_permission_id,google_account_email,vault_secret_id,scope)
     values ($1,'update-choice','update-choice@example.invalid',gen_random_uuid(),'https://www.googleapis.com/auth/drive.file') returning id v`,
    [D.owner]
  );
  const connection = await one<string>(
    `insert into public.team_drive_connections(team_id,credential_id,root_folder_id,root_folder_name,drive_kind,state)
     values ($1,$2,'root','Root','my_drive','connected') returning id v`,
    [team, credential]
  );
  const material = (name: string, category: string, mime: string, of: string | null) =>
    one<string>(
      `insert into public.team_materials(team_id,connection_id,drive_file_id,name,kind,category,mime_type,size_bytes,
         checksum,drive_version,companion_of,companion_kind)
       values ($1,$2,$3,$3,'file',$4,$5,4,$6,'1',$7::uuid,case when $7::uuid is null then null else 'product_catalog' end)
       returning id v`,
      [team, connection, name, category, mime, 'a'.repeat(32), of]
    );
  const source = await material('source', 'video', 'video/mp4', null);
  const catalog = await material(
    'sheet',
    'other',
    'application/vnd.google-apps.spreadsheet',
    source
  );
  drive = { team, catalog, source, owner: D.owner };
  await db.db.query(
    `insert into public.team_product_catalogs(material_id,team_id,video_material_id,source_link,product_count,sheet_url,video_link,settings_snapshot)
     values ($1,$2,$3,'https://example.invalid/',3,'https://docs.google.com/spreadsheets/d/fixture/edit','https://drive.google.com/file/d/source/view','{}')`,
    [catalog, team, source]
  );
  await db.db.query(
    `insert into public.team_restitch_defaults(team_id,configured,updated_by) values ($1,true,$2)`,
    [team, D.owner]
  );
  await db.db.query(
    `insert into private.team_recovery_delegations(team_id,actor_id,installation_id,refresh_hash)
     values ($1,$2,$3,decode(repeat('aa',32),'hex'))`,
    [team, D.owner, D.executor]
  );
  await db.db.query(
    `update public.team_catalog_update_profiles set restitch=true, video_variant_count=2 where catalog_material_id=$1`,
    [catalog]
  );
  await db.db.query(
    `insert into public.team_catalog_updaters(team_id,state,restitch,started_at) values ($1,'running',true,now())
     on conflict (team_id) do update set state='running', restitch=true`,
    [team]
  );
}, 300_000);
afterAll(async () => {
  await db?.close();
});

describe('before the migration', () => {
  it.each(['manual', 'schedule'] as const)('an R2 %s update takes the space’s length', kind =>
    rolledBack(async () => {
      await launch(r2);
      expect(await R2[kind]()).toMatchObject(SPACE);
    })
  );
  it.each(['manual', 'schedule'] as const)('a Drive %s update takes the space’s length', kind =>
    rolledBack(async () => {
      await launch(drive);
      expect(await DRIVE[kind]()).toMatchObject(SPACE);
    })
  );
});

describe('after the migration', () => {
  let untouched: string;
  beforeAll(async () => {
    untouched = await basis();
    await applyMigrationsAfter(db, BEFORE, undefined, file =>
      [CLEANUP, MINE, ROLLOUT].includes(file)
    );
  }, 120_000);

  describe.each([
    ['R2', R2, () => r2],
    ['Drive', DRIVE, () => drive]
  ] as const)('%s', (_name, updates, at) => {
    describe.each(['manual', 'schedule', 'spare'] as const)('%s', kind => {
      it('re-stitches with the length the Launch was given', () =>
        rolledBack(async () => {
          await launch(at());
          expect(await updates[kind]()).toMatchObject({ ...RANGE, configured: true });
        }));

      it('keeps it when the space’s settings change afterwards', () =>
        rolledBack(async () => {
          await launch(at());
          await spaceSettings(
            at(),
            `final_duration_mode='custom', custom_final_duration_seconds=600, fit_mode='contain'`
          );
          expect(await updates[kind]()).toMatchObject({ ...RANGE, fitMode: 'contain' });
        }));

      it('without a recorded choice stays on the settings', () =>
        rolledBack(async () => {
          expect(await updates[kind]()).toMatchObject(SPACE);
        }));

      it('a creation without re-stitching chose nothing', () =>
        rolledBack(async () => {
          await launch(at(), { restitchEnabled: false });
          const settings = await updates[kind]();
          expect(settings).toMatchObject(SPACE);
          expect(settings).not.toHaveProperty('finalDurationRangeSeconds');
        }));
    });
  });

  it('a mode without its own seconds leaves the space’s number alone', () =>
    rolledBack(async () => {
      await launch(r2, {
        restitchDuration: { finalDurationMode: 'random-40-50', customFinalDurationSeconds: 900 }
      });
      expect(await R2.manual()).toMatchObject({ ...SPACE, customFinalDurationSeconds: 2700 });
      expect(await basis()).toBe(untouched);
    }));

  it('the choice outlives the first update, whose sets replace those of the creation', () =>
    rolledBack(async () => {
      await launch(r2);
      await db.db.query(
        `update private.space_catalog_variant_sets set catalog_material_id=null, state='canceled' where catalog_material_id=$1`,
        [r2.catalog]
      );
      expect(
        await one('select private.catalog_restitch_choice($1,$2) v', [r2.team, r2.catalog])
      ).toEqual({
        duration: RANGE,
        end: 'image'
      });
    }));

  it('the schedule sees the choice, and nothing new where there is none', () =>
    rolledBack(async () => {
      expect(await basis()).toBe(untouched);
      await launch(r2);
      expect(await basis()).not.toBe(untouched);
    }));

  describe('what was made ahead by the build before', () => {
    const setAside = (before = 'clock_timestamp()') =>
      one<Json>(`select private.set_aside_other_choice_restitches(${before}) v`);
    /** A scheduled round of a one-video catalog, that took a spare; what the next one decides. */
    const nextRound = async () => {
      const own = await basis();
      const attempt = (state: string, changes: Json, ago: string) =>
        one<string>(
          `insert into public.team_catalog_update_attempts(attempt_id,catalog_material_id,team_id,trigger_kind,
             round_due_at,started_at,ended_at,result,actual_changes,profile_snapshot)
           values (gen_random_uuid(),$1,$2,'schedule',now()-$5::interval,now()-$5::interval,
             case when $3='running' then null else now()-$5::interval end,$3,$4::jsonb,
             '{"restitch":true,"growProducts":false}') returning attempt_id v`,
          [r2.catalog, r2.team, state, JSON.stringify(changes), ago]
        );
      await attempt('success', { videoReplaced: true, _restitchBasis: own }, '2 hours');
      return async () => {
        const id = await attempt('running', {}, '1 second');
        return one<string | null>('select private.scheduled_restitch_stays($1,$2) v', [id, own]);
      };
    };
    const quiet = () =>
      db.db.query(
        'update public.team_catalog_updater_items set round_due_at=null, lease_expires_at=null where team_id=$1',
        [r2.team]
      );

    it('would stay in the catalog for good, and is made again once put aside', () =>
      rolledBack(async () => {
        await launch(r2);
        await quiet();
        const decides = await nextRound();
        await db.db.exec('savepoint stuck');
        expect(await decides()).toBe('RESTITCH_UNCHANGED');
        await db.db.exec('rollback to savepoint stuck');
        expect(await setAside()).toEqual({ done: 1, busy: 0, more: false });
        expect(await decides()).toBeNull();
      }));

    it('puts aside the spare and the sets of the old length, and keeps the right ones', () =>
      rolledBack(async () => {
        await R2.manual();
        await launch(r2);
        await db.db.query(
          `insert into public.team_catalog_restitch_copies(material_id,catalog_material_id,team_id,role,drive_file_id,shared_link,operation_id)
           values ($1,$2,$3,'spare','old','https://example.invalid/old',gen_random_uuid())`,
          [r2.source, r2.catalog, r2.team]
        );
        const waiting = () =>
          one<number>(
            `select count(*)::int v from private.space_catalog_variant_sets
              where round_catalog_id=$1 and catalog_material_id is null and state='preparing'`,
            [r2.catalog]
          );
        const spares = () =>
          one<number>(
            `select count(*)::int v from public.team_catalog_restitch_copies where catalog_material_id=$1 and role='spare'`,
            [r2.catalog]
          );
        expect(await setAside()).toEqual({ done: 0, busy: 1, more: false });
        expect([await spares(), await waiting()]).toEqual([1, 3]);
        await quiet();
        expect(await setAside()).toEqual({ done: 1, busy: 0, more: false });
        expect([await spares(), await waiting()]).toEqual([0, 0]);
      }));

    it('a second run with the same moment touches nothing made since', () =>
      rolledBack(async () => {
        await launch(r2);
        await quiet();
        await nextRound();
        await db.db.query(
          `insert into public.team_catalog_restitch_copies(material_id,catalog_material_id,team_id,role,drive_file_id,shared_link,operation_id,created_at)
           values ($1,$2,$3,'spare','new','https://example.invalid/new',gen_random_uuid(),now()-interval '10 minutes')`,
          [r2.source, r2.catalog, r2.team]
        );
        const state = () =>
          one<Json>(
            `select jsonb_build_object(
               'spares',(select count(*) from public.team_catalog_restitch_copies where catalog_material_id=$1 and role='spare'),
               'bases',(select count(*) from public.team_catalog_update_attempts
                         where catalog_material_id=$1 and actual_changes ? '_restitchBasis')) v`,
            [r2.catalog]
          );
        // The round is two hours old, the spare ten minutes: only the round is from before.
        expect(await setAside(`now()-interval '1 hour'`)).toEqual({
          done: 1,
          busy: 0,
          more: false
        });
        expect(await state()).toEqual({ spares: 1, bases: 0 });
        expect(await setAside(`now()-interval '1 hour'`)).toEqual({
          done: 0,
          busy: 0,
          more: false
        });
        expect(await state()).toEqual({ spares: 1, bases: 0 });
      }));

    it('a round after the moment that still took an old spare is seen too', () =>
      rolledBack(async () => {
        await launch(r2);
        await quiet();
        const decides = await nextRound();
        await db.db.query(
          `insert into public.team_catalog_restitch_copies(material_id,catalog_material_id,team_id,role,drive_file_id,shared_link,operation_id,created_at)
           values ($1,$2,$3,'in_use','old','https://example.invalid/old',gen_random_uuid(),now()-interval '1 day')`,
          [r2.source, r2.catalog, r2.team]
        );
        expect(await setAside(`now()-interval '3 hours'`)).toEqual({
          done: 1,
          busy: 0,
          more: false
        });
        expect(await decides()).toBeNull();
      }));

    it('a spare begun before the moment and uploaded after it is an old one', () =>
      rolledBack(async () => {
        await launch(r2);
        await quiet();
        const operation = await one<string>(
          `insert into private.catalog_restitch_operations(operation_id,catalog_material_id,team_id,created_at)
           values (gen_random_uuid(),$1,$2,now()-interval '2 hours') returning operation_id v`,
          [r2.catalog, r2.team]
        );
        await db.db.query(
          `insert into public.team_catalog_restitch_copies(material_id,catalog_material_id,team_id,role,drive_file_id,shared_link,operation_id,created_at)
           values ($1,$2,$3,'spare','late','https://example.invalid/late',$4,now()-interval '10 minutes')`,
          [r2.source, r2.catalog, r2.team, operation]
        );
        expect(await setAside(`now()-interval '1 hour'`)).toMatchObject({ done: 1, busy: 0 });
        expect(await setAside(`now()-interval '1 hour'`)).toMatchObject({ done: 0, busy: 0 });
      }));

    it.each([true, false])('a kept set a later round took is seen: of another choice %s', other =>
      rolledBack(async () => {
        if (!other) await launch(r2);
        await R2.manual();
        if (other) await launch(r2);
        await db.db.query(
          `update private.space_catalog_variant_sets
              set catalog_material_id=$1, state='ready', created_at=now()-interval '1 day'
            where round_catalog_id=$1 and state='preparing'`,
          [r2.catalog]
        );
        await quiet();
        await db.db.query(
          `update public.team_catalog_update_attempts set result='cancelled', ended_at=now(),
              actual_changes=coalesce(actual_changes,'{}')-'_restitchBasis' where catalog_material_id=$1`,
          [r2.catalog]
        );
        const decides = await nextRound();
        // The round began after the moment; only the set it took is older.
        expect(await setAside(`now()-interval '3 hours'`)).toMatchObject({
          done: other ? 1 : 0,
          busy: 0
        });
        expect(await decides()).toBe(other ? null : 'RESTITCH_UNCHANGED');
      })
    );

    it('leaves a catalog without a choice alone', () =>
      rolledBack(async () => {
        await quiet();
        const decides = await nextRound();
        expect(await setAside()).toEqual({ done: 0, busy: 0, more: false });
        expect(await decides()).toBe('RESTITCH_UNCHANGED');
      }));
  });

  describe('the old ones go by themselves', () => {
    const step = () => one<string>('select private.restitch_choice_set_aside_step() v');
    const say = (name: string) =>
      db.db.query('select public.service_note_restitch_choice_build($1)', [name]);
    const rollout = () =>
      one<Json>('select to_jsonb(r) v from private.restitch_choice_rollout as r');
    const spokeAgo = (ago: string) =>
      db.db.exec(`update private.restitch_choice_rollout
        set drive_ops_at=now()-interval '${ago}', space_storage_at=now()-interval '${ago}',
            team_recovery_at=now()-interval '${ago}'`);
    /** What the portion answers, without six catalogs to make it say so. */
    const portionSays = (body: string) =>
      db.db.exec(`create or replace function private.set_aside_other_choice_restitches(
          p_before timestamptz, p_limit integer default 5) returns jsonb language plpgsql as
        $f$ begin ${body} end $f$`);
    const oldSpare = (at: Place, age = '1 day') =>
      db.db.query(
        `insert into public.team_catalog_restitch_copies(material_id,catalog_material_id,team_id,role,drive_file_id,shared_link,operation_id,created_at)
         values ($1,$2,$3,'spare','old','https://example.invalid/old',gen_random_uuid(),now()-interval '${age}')`,
        [at.source, at.catalog, at.team]
      );
    const spares = () =>
      one<number>(
        `select count(*)::int v from public.team_catalog_restitch_copies where role='spare' and drive_file_id='old'`
      );
    const quiet = () =>
      db.db.exec(
        'update public.team_catalog_updater_items set round_due_at=null, lease_expires_at=null'
      );

    it('waits for the word of all three functions, and a quarter of an hour more', () =>
      rolledBack(async () => {
        await launch(r2);
        await quiet();
        await oldSpare(r2);
        expect(await step()).toBe('waiting');
        await say('space-storage');
        await db.db.exec(
          `update private.restitch_choice_rollout set space_storage_at=now()-interval '2 days'`
        );
        expect(await step()).toBe('waiting');
        await say('drive-ops');
        await db.db.exec(
          `update private.restitch_choice_rollout set drive_ops_at=now()-interval '2 days'`
        );
        // team-recovery makes them too, with a copy of the same code.
        expect(await step()).toBe('waiting');
        await say('team-recovery');
        expect(await step()).toBe('waiting');
        expect(await spares()).toBe(1);
        // A later word of the same function moves nothing.
        const first = await rollout();
        await say('drive-ops');
        await say('space-storage');
        expect(await rollout()).toEqual(first);
        await spokeAgo('16 minutes');
        expect(await step()).toBe('finished');
        expect(await spares()).toBe(0);
        expect(await rollout()).toMatchObject({ done: 1, busy: 0 });
        expect(await step()).toBe('finished');
      }));

    it('comes back for a catalog that was busy, and not before ten minutes', () =>
      rolledBack(async () => {
        await launch(r2);
        await launch(drive);
        await oldSpare(r2);
        await oldSpare(drive);
        await quiet();
        // Leased, not due: a round that ends without a schedule takes its spare along by itself.
        await db.db.query(
          `insert into public.team_catalog_updater_items(catalog_material_id,team_id,lease_expires_at)
           values ($1,$2,now()+interval '1 hour')
           on conflict (catalog_material_id) do update set lease_expires_at=excluded.lease_expires_at`,
          [drive.catalog, drive.team]
        );
        await spokeAgo('1 hour');
        expect(await step()).toBe('busy');
        expect(await spares()).toBe(1);
        expect(await rollout()).toMatchObject({ done: 1, busy: 1, finished_at: null });
        await quiet();
        expect(await step()).toBe('waiting');
        await db.db.exec(
          `update private.restitch_choice_rollout set next_look_at=next_look_at-interval '11 minutes'`
        );
        expect(await step()).toBe('finished');
        expect(await spares()).toBe(0);
        expect(await rollout()).toMatchObject({ done: 2, busy: 0 });
      }));

    it('gives up after two weeks what can never be changed', () =>
      rolledBack(async () => {
        await launch(r2);
        await oldSpare(r2, '16 days');
        await db.db.query(
          `insert into public.team_catalog_updater_items(catalog_material_id,team_id,round_due_at)
           values ($1,$2,now()) on conflict (catalog_material_id) do update set round_due_at=now()`,
          [r2.catalog, r2.team]
        );
        await spokeAgo('15 days');
        expect(await step()).toBe('finished');
        expect(await rollout()).toMatchObject({ done: 0, busy: 1 });
      }));

    it('one that cannot be changed is left as it was, and the others go on', () =>
      rolledBack(async () => {
        await launch(r2);
        await launch(drive);
        await oldSpare(r2);
        await oldSpare(drive);
        await quiet();
        await db.db.exec(`
          create function pg_temp.refuse() returns trigger language plpgsql as
            $f$ begin raise exception 'WRONG_STATE' using errcode='55000'; end $f$;
          create trigger refuse before update on public.team_catalog_restitch_copies
            for each row when (old.catalog_material_id='${drive.catalog}') execute function pg_temp.refuse();`);
        await db.db.query(
          `insert into private.catalog_restitch_jobs(catalog_material_id,team_id,created_at)
           values ($1,$2,now()-interval '1 day')
           on conflict (catalog_material_id) do update set created_at=excluded.created_at`,
          [drive.catalog, drive.team]
        );
        expect(
          await one<Json>('select private.set_aside_other_choice_restitches(clock_timestamp()) v')
        ).toEqual({ done: 1, busy: 1, more: false });
        expect(await spares()).toBe(1);
        // Its job, deleted before the refusal, is back.
        expect(
          await one<number>(
            'select count(*)::int v from private.catalog_restitch_jobs where catalog_material_id=$1',
            [drive.catalog]
          )
        ).toBe(1);
      }));

    it('goes portion by portion', () =>
      rolledBack(async () => {
        await launch(r2);
        await launch(drive);
        await oldSpare(r2);
        await oldSpare(drive);
        await quiet();
        const portion = () =>
          one<Json>('select private.set_aside_other_choice_restitches(clock_timestamp(),1) v');
        expect(await portion()).toEqual({ done: 1, busy: 0, more: true });
        expect(await portion()).toEqual({ done: 1, busy: 0, more: false });
        expect(await portion()).toEqual({ done: 0, busy: 0, more: false });
      }));

    it('a round that is still writing keeps its catalog for later', () =>
      rolledBack(async () => {
        await launch(r2);
        await quiet();
        await db.db.query(
          `insert into public.team_catalog_update_attempts(attempt_id,catalog_material_id,team_id,trigger_kind,
             round_due_at,started_at,result,actual_changes,profile_snapshot)
           values (gen_random_uuid(),$1,$2,'schedule',now(),now()-interval '1 hour','running',
             '{"_restitchBasis":"x"}','{}')`,
          [r2.catalog, r2.team]
        );
        expect(
          await one<Json>('select private.set_aside_other_choice_restitches(clock_timestamp()) v')
        ).toEqual({ done: 0, busy: 1, more: false });
      }));

    it('goes on at once while there is more', () =>
      rolledBack(async () => {
        await spokeAgo('1 hour');
        await portionSays(`return '{"done":5,"busy":2,"more":true}'::jsonb;`);
        expect(await step()).toBe('more');
        expect(await step()).toBe('more');
        expect(await rollout()).toMatchObject({ done: 10, next_look_at: null, finished_at: null });
      }));

    for (const [name, code] of [
      ['fails', '55000'],
      ['runs out of time', '57014']
    ] as const)
      it(`a look that ${name} is tried again in an hour, and not for ever`, () =>
        rolledBack(async () => {
          await spokeAgo('1 hour');
          await portionSays(`raise exception 'no' using errcode='${code}';`);
          expect(await step()).toBe('busy');
          expect(await rollout()).toMatchObject({ done: 0, busy: null, finished_at: null });
          expect(
            await one<boolean>(
              `select next_look_at > now()+interval '50 minutes' v from private.restitch_choice_rollout`
            )
          ).toBe(true);
          expect(await step()).toBe('waiting');
          await spokeAgo('15 days');
          await db.db.exec('update private.restitch_choice_rollout set next_look_at=null');
          expect(await step()).toBe('finished');
        }));

    it('the job commits by itself, and takes itself off the schedule at the end', async () => {
      // Not rolled back: a procedure that commits cannot run inside a transaction.
      await db.db.exec(`
        create table public.unscheduled(id bigint);
        insert into cron.job(jobid,jobname) values (77001,'soty-restitch-choice-set-aside');
        create or replace function cron.unschedule(bigint) returns boolean language sql
          as $f$ insert into public.unscheduled values ($1); select true $f$;`);
      try {
        await db.db.exec('call private.run_restitch_choice_set_aside()');
        expect(await rollout()).toMatchObject({ next_look_at: null, finished_at: null });
        expect(await one<number>('select count(*)::int v from public.unscheduled')).toBe(0);
        await spokeAgo('1 hour');
        await db.db.exec('call private.run_restitch_choice_set_aside()');
        expect((await rollout()).finished_at).not.toBeNull();
        expect(await one<number>('select max(id)::int v from public.unscheduled')).toBe(77001);
      } finally {
        await db.db.exec(`
          drop table public.unscheduled;
          delete from cron.job where jobid=77001;
          create or replace function cron.unschedule(bigint) returns boolean language sql
            as $f$ select true $f$;
          update private.restitch_choice_rollout set drive_ops_at=null, space_storage_at=null,
            team_recovery_at=null, done=0, busy=null, next_look_at=null, finished_at=null;`);
      }
    });

    it('is not a table that stops the search for the files of tasks', async () => {
      expect(
        await one<string[] | null>(
          'select array_agg(t) v from private.task_cleanup_uncovered_tables() as t'
        )
      ).toBeNull();
      expect(
        await one<number>(
          `select count(*)::int v from private.task_cleanup_inventory() where table_name='restitch_choice_rollout'`
        )
      ).toBe(0);
    });

    it('takes the word of the service only, and only of these three', async () => {
      const fn = 'public.service_note_restitch_choice_build(text)';
      for (const [role, may] of [
        ['service_role', true],
        ['authenticated', false],
        ['anon', false]
      ] as const)
        expect(
          await one<boolean>('select has_function_privilege($1,$2,$3) v', [role, fn, 'execute'])
        ).toBe(may);
      await expect(say('catalog-sync')).rejects.toThrow('INVALID_INPUT');
    });
  });

  it('a removed re-stitch is left as the settings say it', () =>
    rolledBack(async () => {
      await launch(r2);
      await spaceSettings(r2, `operation='unstitch'`);
      expect(
        await one('select private.catalog_restitch_settings($1,$2,$3) v', [
          r2.team,
          r2.owner,
          r2.catalog
        ])
      ).toEqual(
        await one('select private.effective_restitch_defaults_json($1,$2) v', [r2.team, r2.owner])
      );
    }));

  describe('the end', () => {
    const windowKey = () => `product-catalog:${crypto.randomUUID()}`;
    const setOf = (intent: string, end: 'image' | 'video') =>
      db.db.query(
        `insert into private.space_catalog_variant_sets(id,team_id,actor_id,catalog_intent_id,source_material_id,
           source_content_id,settings,settings_digest,variant_count,state)
         values (gen_random_uuid(),$1,$2,$3,$4,$5,$6::jsonb,$7,1,'canceled')`,
        [
          r2.team,
          r2.owner,
          intent,
          r2.source,
          'a'.repeat(64),
          end === 'video' ? '{"endKind":"video"}' : '{}',
          'd'.repeat(64)
        ]
      );

    it.each(['manual', 'schedule', 'spare'] as const)(
      '%s: a video end in a space of pictures',
      kind =>
        rolledBack(async () => {
          await launch(r2, { restitchTail: 'video' });
          expect(await R2[kind]()).toMatchObject({ endKind: 'video', ...RANGE });
        })
    );

    it.each(['manual', 'schedule', 'spare'] as const)(
      '%s: a picture end in a space of videos',
      kind =>
        rolledBack(async () => {
          await spaceSettings(r2, `end_kind='video'`);
          await launch(r2);
          const settings = await R2[kind]();
          expect(settings).not.toHaveProperty('endKind');
          // Counted for the picture, not a video's settings with the key cut off.
          expect(settings).toMatchObject({ automaticEndFrame: true, builtin: { end: true } });
        })
    );

    it('a Launch that names none has the end of its first videos', () =>
      rolledBack(async () => {
        await setOf(await launch(r2), 'video');
        expect(await R2.manual()).toMatchObject({ endKind: 'video' });
      }));

    it('a window that names none stays on the person’s own', () =>
      rolledBack(async () => {
        const intent = await created(r2, windowKey(), {
          restitchEnabled: true,
          restitchDuration: RANGE
        });
        await setOf(intent, 'image');
        await spaceSettings(r2, `end_kind='video'`);
        expect(await R2.manual()).toMatchObject({ endKind: 'video', ...RANGE });
      }));

    it('a window’s own choice is kept too', () =>
      rolledBack(async () => {
        await spaceSettings(r2, `end_kind='video'`);
        await created(r2, windowKey(), { restitchEnabled: true, restitchTail: 'image' });
        expect(await R2.manual()).not.toHaveProperty('endKind');
      }));

    it('a Drive space has no video end', () =>
      rolledBack(async () => {
        await launch(drive, { restitchTail: 'video' });
        expect(await DRIVE.manual()).not.toHaveProperty('endKind');
      }));
  });

  it('draws a spare’s pictures only for a catalog of the space', () =>
    rolledBack(async () => {
      // The space of the fixture has no pictures: the draw got as far as its pool.
      await db.db.exec('savepoint own');
      await expect(
        one('select public.service_draw_catalog_restitch_screens($1,$2,$3::uuid[]) v', [
          r2.team,
          r2.catalog,
          []
        ])
      ).rejects.toThrow('RESTITCH_POOL_EMPTY');
      await db.db.exec('rollback to savepoint own');
      await expect(
        one('select public.service_draw_catalog_restitch_screens($1,$2,$3::uuid[]) v', [
          drive.team,
          r2.catalog,
          []
        ])
      ).rejects.toThrow('RESTITCH_INVALID');
    }));

  it('draws them for the end of the catalog, not for the space’s', () =>
    rolledBack(async () => {
      const picture = 'd4090000-0000-4000-8000-000000000150';
      const object = 'd4090000-0000-4000-8000-000000000250';
      await db.db.query(
        `insert into public.space_objects(id,team_id,content_id,byte_size,content_type,r2_key,state,md5)
         values ($1,$2::uuid,repeat('9',64),900,'image/png','t/'||$2::text||'/o/'||repeat('9',64),'committed',repeat('b',32))`,
        [object, r2.team]
      );
      await db.db.query(
        `insert into public.team_materials(id,team_id,parent_folder_id,name,kind,category,mime_type,space_object_id,size_bytes)
         select $1,$2,m.parent_folder_id,'end.png','file','image','image/png',$3,900
           from public.team_materials m where m.id=$4`,
        [picture, r2.team, object, r2.source]
      );
      await db.db.query(
        `select private.replace_restitch_sources($1,null,'end',jsonb_build_array(jsonb_build_object('materialId',$2::text)))`,
        [r2.team, picture]
      );
      const draw = async (fn: string, second: string, exclude: string[] = []) => {
        await db.db.exec('savepoint draw');
        try {
          return (
            await one<{ screens: Json[] }>(`select public.${fn}($1,$2,$3::uuid[]) v`, [
              r2.team,
              second,
              exclude
            ])
          ).screens.map(screen => screen.materialId);
        } catch (error) {
          await db.db.exec('rollback to savepoint draw');
          return (error as Error).message;
        }
      };
      const forCatalog = (exclude?: string[]) =>
        draw('service_draw_catalog_restitch_screens', r2.catalog, exclude);
      const forSpace = (exclude?: string[]) =>
        draw('service_draw_restitch_screens', r2.owner, exclude);

      // A picture is drawn for either end: under a video it is what stands in when no clip is made.
      // Only a picture end is refused without one.
      await spaceSettings(
        r2,
        `end_kind='video', source_mode='drive', start_enabled=false, end_enabled=true`
      );
      await db.db.exec('savepoint no_choice');
      await launch(r2);
      expect(await forCatalog()).toEqual([picture]);
      expect(await forCatalog([picture])).toBe('RESTITCH_POOL_EMPTY');
      expect(await forSpace([picture])).toEqual([]);

      await db.db.exec('rollback to savepoint no_choice');
      await launch(r2, { restitchTail: 'video' });
      await spaceSettings(r2, `end_kind='image'`);
      expect(await forCatalog([picture])).toEqual([]);
      expect(await forSpace([picture])).toBe('RESTITCH_POOL_EMPTY');
    }));

  it('is taken back by the one function ROLLBACK.md names', () =>
    rolledBack(async () => {
      const section = readFileSync('supabase/migrations/ROLLBACK.md', 'utf8')
        .split('## 20270409100000')[1]!
        .split('\n## ')[0]!;
      await db.db.exec(/```sql\n([\s\S]*?)```/u.exec(section)![1]!);
      await launch(r2);
      await launch(drive);
      expect(await DRIVE.manual()).toMatchObject(SPACE);
      expect(await basis()).toBe(untouched);
      expect(await R2.manual()).toMatchObject(SPACE);
    }));

  it('applied twice changes nothing', async () => {
    const bodies = () =>
      one<string>(
        `select string_agg(pg_get_functiondef(p.oid), '' order by p.oid::regprocedure::text) v
           from pg_proc p where strpos(p.prosrc,'catalog_restitch_settings') > 0`
      );
    const before = await bodies();
    await applyMigrationsAfter(db, BEFORE, undefined, file => [MINE, ROLLOUT].includes(file));
    expect(await bodies()).toBe(before);
  });

  it('is closed to everybody but the service', async () => {
    const may = (role: string, fn: string) =>
      one<boolean>('select has_function_privilege($1,$2,$3) v', [role, fn, 'execute']);
    const draw = 'public.service_draw_catalog_restitch_screens(uuid,uuid,uuid[])';
    expect(await may('service_role', draw)).toBe(true);
    expect(await may('authenticated', draw)).toBe(false);
    for (const fn of [
      'private.catalog_restitch_choice(uuid,uuid)',
      'private.catalog_restitch_settings(uuid,uuid,uuid)'
    ])
      expect(await may('authenticated', fn)).toBe(false);
  });
});
