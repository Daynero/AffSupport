import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { LaunchBatchCommand } from '../packages/shared/src/team/launch-batch';
import type { ServiceRpcClient } from '../supabase/functions/_shared/credentials';
import { TeamFunctionError } from '../supabase/functions/_shared/errors';
import {
  acceptLaunchBatch,
  recoverLaunchBatchAdmission
} from '../supabase/functions/drive-ops/launch-batch';
import { launchConfig } from './fixtures/launches';
import { assignLaunchFixture } from './support/launch-assignment';
import { createTeamTestDb, createUser, without, type TeamTestDb } from './support/team-db';

/**
 * What a content manager does not write (20270427100000), on the real migration chain. The same calls are made
 * without the migration first: a refusal that was there anyway would prove nothing.
 */

const NAME = '20270427100000_content_manager_writes.sql';
const id = (n: number) => `10000000-0000-4000-8000-00000000e0${String(n).padStart(2, '0')}`;
const [OWNER, ADMIN, BUYER, DESIGNER, LATER] = [1, 2, 3, 4, 5].map(id) as [
  string,
  string,
  string,
  string,
  string
];
const MATERIAL = id(20);
const DENIED = 'PERMISSION_DENIED';

let db: TeamTestDb;
let team: string;
let agent: string;
let placement: string;
let config: ReturnType<typeof launchConfig>;
const tag: Record<string, string> = {};

const one = async <T>(user: string, sql: string, args: unknown[] = []) =>
  (await db.asUser<{ v: T }>(user, `select ${sql} as v`, args))[0]!.v;

/** What a call answers a person; nothing of it is kept. */
async function asked(user: string | null, sql: string, args: unknown[]): Promise<string> {
  let said = 'done';
  await db.db
    .transaction(async tx => {
      if (user) await tx.query(`select set_config('request.jwt.claim.sub', $1, true)`, [user]);
      try {
        await tx.query(`select ${sql}`, args);
      } catch (error) {
        said = (error as Error).message;
      }
      await tx.rollback();
    })
    .catch(() => undefined);
  return said;
}

const service: ServiceRpcClient = {
  rpc: async (name, args) => {
    const keys = Object.keys(args);
    try {
      const rows = await db.root<{ v: unknown }>(
        `select public.${name}(${keys.map((key, n) => `${key} => $${n + 1}`).join(', ')}) as v`,
        keys.map(key => args[key])
      );
      return { data: rows[0]!.v, error: null };
    } catch (error) {
      return { data: null, error: { message: (error as Error).message } };
    }
  }
};

async function draft(by: string) {
  const saved = await one<{ id: string }>(
    by,
    'public.save_launch_draft($1, null, null, $2, $3, null)',
    [team, randomUUID(), config]
  );
  const version = await assignLaunchFixture(db, by, team, saved.id, agent);
  const sources = await one<unknown>(by, 'public.get_launch_sources($1, $2)', [team, saved.id]);
  const complete = await one<{ version: string }>(
    by,
    'public.save_launch_draft($1, $2, $3, $4, $5, $6)',
    [team, saved.id, version, randomUUID(), config, sources]
  );
  return {
    launchId: saved.id,
    expectedVersion: complete.version,
    childRequestKey: randomUUID()
  };
}
const batch = (actor: string, items: LaunchBatchCommand['items']): LaunchBatchCommand => ({
  teamId: team,
  expectedActorId: actor,
  requestKey: randomUUID(),
  items
});
const give = (user: string, duty: string | null) =>
  db.asUser(OWNER, 'select public.set_member_duty($1, $2, $3)', [team, user, duty]);

/** Every way in that no trigger of the role stands on, by the name of what it calls. */
async function answers(user: string) {
  const finance = [team, agent, '2026-09-15', 'spend', '12.34', '0', 'UTC'];
  const item = await draft(OWNER);
  const intent = batch(user, [item]);
  const service_args = [team, user, intent.requestKey, intent];
  const run = (
    await db.root<{ id: string }>('select id from public.team_agent_runs where team_id = $1', [
      team
    ])
  )[0]!.id;
  const calls: Record<string, [string | null, string, unknown[]]> = {
    'batch context': [null, 'public.service_launch_batch_context($1, $2, $3, $4)', service_args],
    'batch accept': [
      null,
      `public.service_accept_launch_batch($1, $2, $3, $4, '[]')`,
      service_args
    ],
    'launch accept': [
      null,
      `public.service_accept_launch_generation($1, $2, $3, $4, $5, repeat('a', 64), $6, '{}', '{}')`,
      [team, item.launchId, user, item.expectedVersion, randomUUID(), config]
    ],
    'launch sources': [
      null,
      'public.service_launch_sources($1, $2, $3)',
      [team, item.launchId, user]
    ],
    'finance value': [
      user,
      'public.set_team_agent_finance_value($1, $2, $3, $4, $5, $6, $7, $8, $9)',
      [...finance, randomUUID(), placement]
    ],
    'finance clear': [
      user,
      `public.clear_team_agent_finance_values($1, '2026-09-15', 'spend', '[]', 'UTC', $2)`,
      [team, randomUUID()]
    ],
    'finance undo': [
      user,
      'public.undo_team_agent_finance_clear($1, $2, $3)',
      [team, randomUUID(), randomUUID()]
    ],
    'finance import': [
      user,
      `public.import_team_agent_finance_legacy($1, $2, 'spend', '2026-09-15', '1', 'USD', 'UTC', $3)`,
      [team, randomUUID(), randomUUID()]
    ],
    'launch names': [
      user,
      'public.set_launch_name_templates($1, null, $2, null, null)',
      [team, randomUUID()]
    ],
    'tag on': [user, 'public.attach_team_agent_label($1, $2, $3)', [team, agent, tag.free]],
    'tag on again': [user, 'public.attach_team_agent_label($1, $2, $3)', [team, agent, tag.hung]],
    'tag off': [user, 'public.detach_team_agent_label($1, $2, $3)', [team, agent, tag.hung]],
    'tag off again': [user, 'public.detach_team_agent_label($1, $2, $3)', [team, agent, tag.free]],
    'tag made': [user, `public.create_team_label($1, 'New', 'red', 'agent')`, [team]],
    'tag renamed': [user, `public.update_team_label($1, $2, 'Other', 'red')`, [team, tag.free]],
    'tag deleted': [user, 'public.delete_team_label($1, $2)', [team, tag.free]],
    'tag back': [user, 'public.restore_team_label($1, $2)', [team, tag.gone]],
    'tag erased': [user, 'public.erase_removed_team_label($1, $2)', [team, tag.gone]],
    'run added': [user, `public.add_team_agent_run($1, $2, 'mine')`, [team, agent]],
    'run added once': [
      user,
      `public.add_team_agent_run_once($1, $2, $3, 'mine')`,
      [team, randomUUID(), agent]
    ],
    'run renamed': [user, `public.update_team_agent_run($1, $2, 'mine')`, [team, run]],
    'run deleted': [user, 'public.delete_team_agent_run($1, $2)', [team, run]],
    'runs cleared': [user, 'public.clear_team_agent_runs($1, $2)', [team, agent]],
    'run marked': [user, `public.set_team_agent_run_marker($1, $2, 'red')`, [team, run]],
    'marks cleared': [user, 'public.clear_team_agent_run_markers($1)', [team]],
    '2FA key': [
      user,
      `public.set_team_account_two_factor_seed($1, (select account_id from public.team_account_agents where id = $2), null)`,
      [team, agent]
    ]
  };
  const said: Record<string, string> = {};
  for (const [name, call] of Object.entries(calls)) said[name] = await asked(...call);
  return said;
}

/** Rows a person reads from the tables themselves, as the site does. */
async function direct(user: string) {
  let rows: Record<string, number> = {};
  await db.db.transaction(async tx => {
    await tx.query(`select set_config('request.jwt.claim.sub', $1, true)`, [user]);
    await tx.query('set local role authenticated');
    rows = (
      await tx.query<Record<string, number>>(
        `select (select count(id) from public.team_agent_runs)::int as runs,
                (select count(id) from public.team_agent_labels)::int as tags,
                (select count(launch_id) from public.team_launch_signals)::int as signals`
      )
    ).rows[0]!;
  });
  return rows;
}

beforeAll(async () => {
  db = await createTeamTestDb();
  for (const [n, user] of [OWNER, ADMIN, BUYER, DESIGNER, LATER].entries())
    await createUser(db, { id: user, email: `writes-${n}@example.test` });
  await db.root('insert into public.admin_users (user_id) values ($1)', [OWNER]);
  team = (await db.asUser<{ id: string }>(OWNER, `select id from public.create_team('Crew')`))[0]!
    .id;
  for (const [user, role] of [
    [ADMIN, 'admin'],
    [BUYER, 'editor'],
    [DESIGNER, 'editor'],
    [LATER, 'editor']
  ])
    await db.root(
      'insert into public.team_members (team_id, user_id, base_role) values ($1, $2, $3)',
      [team, user, role]
    );
  await give(DESIGNER, 'content');

  const account = (
    await db.asUser<{ id: string }>(
      OWNER,
      `select id from public.create_team_account($1, 'g1', p_starts_on => date '2026-01-01')`,
      [team]
    )
  )[0]!.id;
  agent = (
    await one<{ id: string }>(
      OWNER,
      `public.add_team_account_agent($1, $2, '1234567892', p_starts_on => date '2026-01-01')`,
      [team, account]
    )
  ).id;
  placement = (
    await db.root<{ id: string }>(
      'select id from public.team_agent_placements where agent_row_id = $1',
      [agent]
    )
  )[0]!.id;
  for (const name of ['free', 'hung', 'gone'])
    tag[name] = (
      await db.asUser<{ id: string }>(
        OWNER,
        `select id from public.create_team_label($1, $2, 'red', 'agent')`,
        [team, name]
      )
    )[0]!.id;
  await one(OWNER, 'public.attach_team_agent_label($1, $2, $3)', [team, agent, tag.hung]);
  await db.asUser(OWNER, 'select public.delete_team_label($1, $2)', [team, tag.gone]);

  const credential = (
    await db.root<{ id: string }>(
      `insert into private.google_drive_credentials
         (connected_by, google_permission_id, google_account_email, vault_secret_id, scope)
       values ($1, 'writes-google', 'writes@synthetic.invalid', gen_random_uuid(),
         'https://www.googleapis.com/auth/drive.file') returning id`,
      [OWNER]
    )
  )[0]!.id;
  const connection = (
    await db.root<{ id: string }>(
      `insert into public.team_drive_connections
         (team_id, credential_id, root_folder_id, root_folder_name, drive_kind, state)
       values ($1, $2, 'root', 'Root', 'my_drive', 'connected') returning id`,
      [team, credential]
    )
  )[0]!.id;
  await db.root(
    `insert into public.team_materials (id, team_id, connection_id, drive_file_id, parent_folder_id, name, kind,
       category, mime_type, size_bytes, checksum, drive_version)
     values ($1, $2, $3, 'synthetic-video', 'root', 'Video.mp4', 'file', 'video', 'video/mp4', 100,
       repeat('a', 32), '1')`,
    [MATERIAL, team, connection]
  );
  const named = async (kind: string) =>
    (
      await one<{ id: string }>(OWNER, `public.create_launch_dictionary($1, $2, 'Synthetic', $3)`, [
        team,
        kind,
        randomUUID()
      ])
    ).id;
  config = launchConfig({
    agentRowId: agent,
    materialId: MATERIAL,
    buyerId: await named('buyers'),
    offerId: await named('offers')
  });
  await draft(OWNER);
  // Last: a run of an ad account holds it from a launch.
  await db.root(
    `insert into public.team_agent_runs (team_id, agent_row_id, created_by, note) values ($1, $2, $3, 'run')`,
    [team, agent, OWNER]
  );
}, 120_000);
afterAll(() => db?.close());

describe('a content manager', () => {
  it('writes nothing of accounts, spending or launches, whichever way it is asked', async () => {
    const without_it = await without(db, NAME, () => answers(DESIGNER));
    const open = Object.entries(without_it).filter(([, said]) => said !== DENIED);
    // Each of these went past the check of the role before.
    expect(open.map(([name]) => name)).toEqual(Object.keys(without_it));

    const said = await answers(DESIGNER);
    expect(Object.entries(said).filter(([, answer]) => answer !== DENIED)).toEqual([]);
  }, 60_000);

  it('starts no batch through the route of the site', async () => {
    const start = async () =>
      acceptLaunchBatch(service, DESIGNER, batch(DESIGNER, [await draft(OWNER)]));
    await expect(start()).rejects.toMatchObject({ code: DENIED });
  });

  it('reads no runs and tags of ad accounts, and still hears that something changed', async () => {
    const mine = await direct(DESIGNER);
    expect(mine).toMatchObject({ runs: 0, tags: 0 });
    expect(mine.signals).toBeGreaterThan(0);
    expect(await direct(BUYER)).toMatchObject({ runs: 1, tags: 1 });
  });

  it('keeps the tags of files and tasks, a cabinet named in a task, and quick catalogs', async () => {
    for (const scope of ['material', 'task']) {
      const [made] = await db.asUser<{ id: string }>(
        DESIGNER,
        `select id from public.create_team_label($1, 'Mine', 'red', $2)`,
        [team, scope]
      );
      const label = [team, made!.id];
      await db.asUser(DESIGNER, `select public.update_team_label($1, $2, 'Ours', 'blue')`, label);
      await db.asUser(DESIGNER, 'select public.delete_team_label($1, $2)', label);
      await db.asUser(DESIGNER, 'select public.restore_team_label($1, $2)', label);
      await db.asUser(DESIGNER, 'select public.delete_team_label($1, $2)', label);
      await db.asUser(DESIGNER, 'select public.erase_removed_team_label($1, $2)', label);
    }
    const [task] = await db.asUser<{ id: string }>(
      DESIGNER,
      `select id from public.create_team_task($1, 'Cut a video')`,
      [team]
    );
    await db.asUser(DESIGNER, 'select public.attach_team_task_agent($1, $2, $3)', [
      team,
      task!.id,
      agent
    ]);
    expect(
      await asked(DESIGNER, 'public.cancel_quick_catalog_unfinished($1, $2, $3)', [
        team,
        randomUUID(),
        DESIGNER
      ])
    ).not.toBe(DENIED);
  });
});

describe('everybody else', () => {
  it('is answered as before', async () => {
    for (const user of [OWNER, ADMIN, BUYER]) {
      const before = await without(db, NAME, () => answers(user));
      // A buyer does not erase a tag for good, and did not before.
      expect(Object.keys(before).filter(name => before[name] === DENIED)).toEqual(
        user === BUYER ? ['tag erased'] : []
      );
      expect(await answers(user)).toEqual(before);
    }
  }, 60_000);

  it('starts a batch', async () => {
    await db.root('delete from public.team_agent_runs where team_id = $1', [team]);
    const accepted = await acceptLaunchBatch(service, BUYER, batch(BUYER, [await draft(BUYER)]));
    expect(accepted.items[0]!.admission).toBe('accepted');
  });
});

it('closes a waiting batch of somebody who became a content manager meanwhile', async () => {
  const input = batch(LATER, [await draft(LATER)]);
  const lost = {
    readNameTemplates: () => Promise.reject(new TeamFunctionError('TEAM_TRANSPORT_UNAVAILABLE'))
  };
  await acceptLaunchBatch(service, LATER, input, lost);
  const waiting = () =>
    db.root<{ admission_pending: boolean; error_code: string | null }>(
      `select item.admission_pending, item.error_code from private.launch_batch_items as item
         join private.launch_batches as b on b.id = item.batch_id where b.actor_id = $1`,
      [LATER]
    );
  expect(await waiting()).toMatchObject([{ admission_pending: true }]);
  await give(LATER, 'content');
  await db.root(
    `update private.launch_batch_items set admission_next_attempt_at = clock_timestamp() - interval '1 second'
      where admission_pending`
  );
  expect(await recoverLaunchBatchAdmission(service)).toBeNull();
  expect(await waiting()).toEqual([{ admission_pending: false, error_code: DENIED }]);
});

it('goes back before the role, which says so instead of breaking everybody', async () => {
  const role = readFileSync('supabase/rollback/20270422100000_content_manager.sql', 'utf8');
  await expect(db.db.exec(role)).rejects.toThrow('CONTENT_MANAGER_');
  await db.db.exec('rollback');
  const bodies = () =>
    db.root(
      `select p.oid::regprocedure::text as name, md5(pg_get_functiondef(p.oid)) as body, p.proacl::text as acl
         from pg_proc p join pg_namespace n on n.oid = p.pronamespace
        where n.nspname in ('public', 'private') and p.prokind = 'f' order by 1`
    );
  const now = await bodies();
  const back = await without(db, NAME, bodies);
  expect(back).not.toEqual(now);
  expect(await bodies()).toEqual(now);
});
