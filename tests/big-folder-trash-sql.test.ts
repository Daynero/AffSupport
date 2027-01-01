import { readFileSync } from 'node:fs';
import { PGlite } from '@electric-sql/pglite';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  apart,
  bigFolderLife,
  inNamedOrder,
  live,
  MISCOUNTED,
  standing
} from './support/big-folder-world';
import { changes, snapshotDatabase, WORKING_STUBS } from './support/database-snapshot';
import { createTeamTestDb, teamSession, type TeamTestDb } from './support/team-db';
import { pool } from './support/team-pool';

const BEFORE = '20270502100000_a_closed_space_deletes_in_short_calls.sql';
const NAME = '20270503100000_a_big_folder_goes_to_the_trash_in_time.sql';
const [LAY, TAKE] = ['migrations', 'rollback'].map(kind =>
  readFileSync(`supabase/${kind}/${NAME}`, 'utf8')
) as [string, string];

/** Another database with everything the first one holds. */
async function twin(of: TeamTestDb): Promise<TeamTestDb> {
  const copy = teamSession(await PGlite.create({ loadDataDir: await of.db.dumpDataDir('none') }));
  await copy.root("select set_config('soty.drive_catalog_sync', 'on', false)");
  return copy;
}

let empty: TeamTestDb;
beforeAll(async () => {
  empty = await createTeamTestDb({ throughMigration: BEFORE });
}, 240_000);
afterAll(async () => {
  await empty?.close();
});

describe.each([1, 2, 5])('spaces that live the same life before and after (%i)', seed => {
  it('stand alike after every step', async () => {
    const old = await twin(empty);
    let fresh: TeamTestDb | undefined;
    try {
      const life = bigFolderLife(old, seed);
      await life.begin();
      fresh = await twin(old);
      await inNamedOrder(old);
      await fresh.db.exec(LAY);
      const told = new Set<string>();
      for (let n = 0; n < 70; n += 1) {
        const step = await life.next();
        if (!step) continue;
        const what = `step ${n}, ${step.told}: ${JSON.stringify(step.calls)}`;
        expect(await live(fresh, step), what).toBe(await live(old, step));
        expect(apart(await standing(old), await standing(fresh)), what).toEqual([]);
        expect(await fresh.root(MISCOUNTED), what).toEqual([]);
        told.add(step.told);
      }
      expect([...told]).toEqual(expect.arrayContaining(['trash', 'restore', 'move', 'file']));
    } finally {
      await old.close();
      await fresh?.close();
    }
  }, 240_000);
});

it('the catalogs a file speaks for are the ones it spoke for', async () => {
  const at = await twin(empty);
  try {
    await bigFolderLife(at, 9).begin();
    // The question itself, asked of every material in the words of both bodies.
    const question = (text: string) =>
      /for id in\s+(select candidate from [\s\S]*?order by candidate)\s+loop/
        .exec(text.slice(text.search(/function private\.track_catalog_settings_observation/i)))![1]!
        .replace(/\bmaterial\b(?!\.)(?!_id)/g, 'm.id');
    const answers = [TAKE, LAY].map(text =>
      at.root<{ id: string; catalogs: string[] }>(
        `select m.id, array(${question(text)}) as catalogs from public.team_materials m order by m.id`
      )
    );
    const [was, is] = await Promise.all(answers);
    expect(is).toEqual(was);
    expect(was!.filter(row => row.catalogs.length).length).toBeGreaterThan(5);
  } finally {
    await at.close();
  }
}, 120_000);

it('a folder is written down once, however many files it holds', async () => {
  const at = await twin(empty);
  try {
    await at.db.exec(LAY);
    const p = pool(at);
    await p.openPaying();
    const t = await p.solo();
    const folder = async (files: number) => {
      const [{ id }] = await at.root<{ id: string }>(
        `insert into public.team_materials (team_id, parent_folder_id, name, kind)
         values ($1, $2, $3, 'folder') returning id`,
        [t.id, t.root, `of ${files}`]
      );
      await at.root(
        `with made as (
           insert into public.space_objects (team_id, content_id, byte_size, content_type, r2_key)
           select $1::uuid, hash, 1000, 'video/mp4', 't/' || $1::text || '/o/' || hash
             from (select encode(sha256(convert_to($2::text || n, 'UTF8')), 'hex') as hash
                     from generate_series(1, $3::int) n) hashes
           returning id, content_id)
         insert into public.team_materials (team_id, parent_folder_id, name, kind, category, mime_type, space_object_id)
         select $1::uuid, $2::text, content_id || '.mp4', 'file', 'video', 'video/mp4', id from made`,
        [t.id, id, files]
      );
      return id;
    };
    const [few, many] = [await folder(4), await folder(120)];
    const calls = async (action: 'trash' | 'restore', id: string) => {
      const seen = () =>
        at.root<{ name: string; n: number }>(
          `select funcname as name, calls::int as n from pg_stat_user_functions
            where funcname in ('space_object_account', 'space_material_ref_sync', 'space_usage_add',
              'space_author_add', 'space_object_recharge', 'space_restore_weighs')`
        );
      await at.root("set track_functions = 'all'");
      await at.root('select pg_stat_reset()');
      const answer = await live(at, {
        told: action,
        calls: [
          [
            'select public.service_mutate_space_materials($1, $2, $3::jsonb) as r',
            [t.owner, t.id, JSON.stringify({ action, materialIds: [id] })]
          ]
        ]
      });
      expect(answer).not.toContain('refused');
      await at.root('select pg_stat_force_next_flush()');
      await at.root('select 1');
      return Object.fromEntries((await seen()).map(row => [row.name, row.n]));
    };
    for (const action of ['trash', 'restore'] as const) {
      const small = await calls(action, few);
      expect(small.space_usage_add).toBeGreaterThan(0);
      expect(await calls(action, many)).toEqual(small);
    }
  } finally {
    await at.close();
  }
}, 120_000);

it('goes back letter for letter, and can be laid again', async () => {
  const at = await twin(empty);
  try {
    await at.db.exec(WORKING_STUBS);
    const was = await snapshotDatabase(at);
    await at.db.exec(LAY);
    const laid = await snapshotDatabase(at);
    expect(changes(was, laid)).not.toEqual([]);
    for (let twice = 0; twice < 2; twice += 1) await at.db.exec(TAKE);
    expect(changes(was, await snapshotDatabase(at))).toEqual([]);
    await at.db.exec(LAY);
    expect(changes(laid, await snapshotDatabase(at))).toEqual([]);
  } finally {
    await at.close();
  }
}, 120_000);
