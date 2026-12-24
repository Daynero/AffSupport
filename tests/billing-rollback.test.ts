import { readFileSync } from 'node:fs';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  applyMigrationsAfter,
  createTeamTestDb,
  createUser,
  type TeamTestDb
} from './support/team-db';

/**
 * 099 — supabase/rollback/20270225_billing.sql takes the four payment migrations back. One
 * database for the file: the line without them, with rows of its own, then forward and back.
 */

const BEFORE_BILLING = '20270225000000';
const AFTER_BILLING = '20270225300001';
const BEFORE_EXPANSION = '20270324110000';
const BILLING = [
  '20270225050000_helper_not_admin_error_code.sql',
  '20270225100000_billing_tables.sql',
  '20270225200000_billing_functions.sql',
  '20270225300000_billing_analytics.sql'
];
const ROLLBACK = readFileSync('supabase/rollback/20270225_billing.sql', 'utf8');
const AFTER_EXPANSION = '20270325100001';
const EXPANSION_ROLLBACK = readFileSync('supabase/rollback/20270324_team_expansion.sql', 'utf8');

const OWNER = '99000000-0000-4000-8000-000000000001';
const TARIFF = '99000000-0000-4000-8000-000000000002';

/** pg_cron and the migration history, working: the harness only has their names. */
const WORKING_STUBS = `
  alter table cron.job add column schedule text, add column command text;
  create or replace function cron.schedule(text, text, text) returns bigint language sql as $$
    insert into cron.job (jobid, jobname, schedule, command)
    select coalesce(max(jobid), 0) + 1, $1, $2, $3 from cron.job returning jobid $$;
  create or replace function cron.unschedule(bigint) returns boolean language sql as $$
    delete from cron.job where jobid = $1 returning true $$;
  create function cron.unschedule(text) returns boolean language sql as $$
    delete from cron.job where jobname = $1 returning true $$;
  select cron.schedule('soty-of-the-line', '* * * * *', 'select 1');
  create schema supabase_migrations;
  create table supabase_migrations.schema_migrations (version text primary key, name text);
  insert into supabase_migrations.schema_migrations values ('20270221105000', 'of_the_line');
`;

const SCHEMAS = `n.nspname not in ('pg_catalog', 'information_schema') and n.nspname not like 'pg\\_%'`;
/** Rights with the defaults written out, so «never granted» and «granted the default» are equal. */
const acl = (column: string, kind: string, owner: string) =>
  `(select string_agg(a::text, ' ' order by a::text) from unnest(coalesce(${column}, acldefault('${kind}', ${owner}))) as a)`;

/** Everything a migration can leave behind: one row per object, as Postgres itself prints it. */
const CATALOG: Record<string, string> = {
  functions: `select p.oid::regprocedure::text as name, pg_get_functiondef(p.oid) as body,
      ${acl('p.proacl', 'f', 'p.proowner')} as rights, p.proowner::regrole::text as owner,
      obj_description(p.oid, 'pg_proc') as comment
    from pg_proc p join pg_namespace n on n.oid = p.pronamespace
    where ${SCHEMAS} and p.prokind in ('f', 'p')`,
  relations: `select c.oid::regclass::text as name, c.relkind::text as kind,
      c.relrowsecurity as rls, c.relforcerowsecurity as forced, c.reloptions as options,
      case when c.relkind in ('r', 'v', 'm', 'p') then ${acl('c.relacl', 'r', 'c.relowner')}
           when c.relkind = 'S' then ${acl('c.relacl', 's', 'c.relowner')} end as rights,
      c.relowner::regrole::text as owner, obj_description(c.oid, 'pg_class') as comment
    from pg_class c join pg_namespace n on n.oid = c.relnamespace where ${SCHEMAS}`,
  columns: `select a.attrelid::regclass::text || '.' || a.attname as name,
      row_number() over (partition by a.attrelid order by a.attnum) as position,
      format_type(a.atttypid, a.atttypmod) as type, a.attnotnull as required,
      pg_get_expr(d.adbin, d.adrelid) as "default", a.attidentity::text as identity,
      a.attgenerated::text as generated, a.attacl::text as rights,
      col_description(a.attrelid, a.attnum) as comment
    from pg_attribute a join pg_class c on c.oid = a.attrelid
    join pg_namespace n on n.oid = c.relnamespace
    left join pg_attrdef d on d.adrelid = a.attrelid and d.adnum = a.attnum
    where ${SCHEMAS} and a.attnum > 0 and not a.attisdropped`,
  constraints: `select k.conrelid::regclass::text || '.' || k.conname as name,
      pg_get_constraintdef(k.oid) as body, k.convalidated as valid
    from pg_constraint k join pg_namespace n on n.oid = k.connamespace
    where ${SCHEMAS} and k.conrelid <> 0`,
  indexes: `select i.indexrelid::regclass::text as name, pg_get_indexdef(i.indexrelid) as body,
      i.indisvalid as valid
    from pg_index i join pg_class c on c.oid = i.indexrelid
    join pg_namespace n on n.oid = c.relnamespace where ${SCHEMAS}`,
  triggers: `select t.tgrelid::regclass::text || '.' || t.tgname as name,
      pg_get_triggerdef(t.oid) as body, t.tgenabled::text as enabled
    from pg_trigger t join pg_class c on c.oid = t.tgrelid
    join pg_namespace n on n.oid = c.relnamespace where ${SCHEMAS} and not t.tgisinternal`,
  policies: `select format('%I.%I.%s', schemaname, tablename, policyname) as name,
      to_jsonb(p)::text as body from pg_policies p`,
  views: `select c.oid::regclass::text as name, pg_get_viewdef(c.oid) as body
    from pg_class c join pg_namespace n on n.oid = c.relnamespace
    where ${SCHEMAS} and c.relkind in ('v', 'm')`,
  types: `select t.oid::regtype::text as name, t.typtype::text as kind
    from pg_type t join pg_namespace n on n.oid = t.typnamespace where ${SCHEMAS}`,
  schemas: `select n.nspname as name, ${acl('n.nspacl', 'n', 'n.nspowner')} as rights
    from pg_namespace n where ${SCHEMAS}`,
  published: `select format('%s.%I.%I', pubname, schemaname, tablename) as name
    from pg_publication_tables`,
  jobs: `select jobname as name, schedule, command, active from cron.job`,
  history: `select version as name from supabase_migrations.schema_migrations`,
  plans: `select code as name, to_jsonb(p)::text as body from public.tariff_plans p`,
  codes: `select code as name from public.team_error_codes`,
  tariffs: `select id::text as name, to_jsonb(t)::text as body from public.space_tariffs t`,
  payments: `select id::text as name, to_jsonb(t)::text as body from public.tariff_payments t`,
  members: `select id::text as name, to_jsonb(t)::text as body from public.team_members t`,
  events: `select id::text as name, to_jsonb(t)::text as body from public.space_tariff_events t`
};

type Snapshot = Map<string, string>;
let harness: TeamTestDb;

async function snapshot(): Promise<Snapshot> {
  const seen: Snapshot = new Map();
  for (const [part, sql] of Object.entries(CATALOG))
    for (const { name, ...rest } of await harness.root<{ name: string }>(sql)) {
      const key = `${part}: ${name}`;
      if (seen.has(key)) throw new Error(`two rows for ${key}`);
      seen.set(key, JSON.stringify(rest));
    }
  return seen;
}

/** What differs, by name: an empty list is an equal database. */
function changes(before: Snapshot, after: Snapshot): string[] {
  const found: string[] = [];
  for (const [key, value] of before)
    if (!after.has(key)) found.push(`- ${key}`);
    else if (after.get(key) !== value) found.push(`~ ${key}\n  ${value}\n  ${after.get(key)}`);
  for (const key of after.keys()) if (!before.has(key)) found.push(`+ ${key}`);
  return found;
}

async function forward(): Promise<void> {
  const applied = await applyMigrationsAfter(harness, BEFORE_BILLING, AFTER_BILLING);
  expect(applied.map(step => step.file)).toEqual(BILLING);
  for (const file of BILLING)
    await harness.root('insert into supabase_migrations.schema_migrations values ($1, $2)', [
      file.slice(0, 14),
      file.slice(15, -4)
    ]);
}

/** Runs the file as psql with ON_ERROR_STOP does: a failure ends the transaction. */
async function back(file = ROLLBACK): Promise<string | null> {
  try {
    await harness.db.exec(file);
    return null;
  } catch (error) {
    await harness.db.exec('rollback');
    return error instanceof Error ? error.message : String(error);
  }
}

let line: Snapshot;
let paid: Snapshot;

beforeAll(async () => {
  harness = await createTeamTestDb({ throughMigration: BEFORE_BILLING });
  await harness.db.exec(WORKING_STUBS);
  await createUser(harness, { id: OWNER, email: 'owner@rollback.test' });
  // Rows of the line that 099 widens: a space with its member, a tariff, a payment, an event.
  await harness.root(
    `with space as (insert into public.teams (name, owner_id) values ('Line', $1) returning id),
          member as (insert into public.team_members (team_id, user_id, base_role)
                     select id, $1, 'admin' from space),
          tariff as (insert into public.space_tariffs (id, owner_email, owner_id, team_id, plan_code, ends_on)
                     select $2, 'owner@rollback.test', $1, id, 'solo', current_date + 30 from space returning id, team_id),
          payment as (insert into public.tariff_payments (tariff_id, payer_id, amount_usd, paid_on)
                      select id, $1, 20, current_date from tariff)
     insert into public.space_tariff_events (tariff_id, team_id, kind) select id, team_id, 'granted' from tariff`,
    [OWNER, TARIFF]
  );
  line = await snapshot();
}, 600_000);

afterAll(async () => {
  await harness?.close();
});

describe('rolling 099 back', () => {
  it('returns the database to the line', async () => {
    await forward();
    paid = await snapshot();
    // The comparison sees each kind of thing 099 brings, or an empty list below would say nothing.
    const brought = changes(line, paid).map(change => change.split('\n')[0]!);
    expect(brought).toEqual(
      expect.arrayContaining([
        '~ functions: transfer_ownership(uuid,uuid,text)',
        '~ functions: private.ai_daily_grant(uuid)',
        '+ functions: private.has_guest_limit(uuid)',
        '+ relations: private.billing_invoices',
        '+ columns: team_members.seat_kind',
        '~ constraints: space_tariffs.space_tariffs_source_check',
        '~ indexes: tariff_payments_once_idx',
        '~ indexes: space_tariffs_unbound_email_idx',
        '+ triggers: teams.teams_bind_paid_pilot_space',
        '+ views: analytics_billing_journal',
        '+ jobs: soty-billing-finish',
        '+ history: 20270225300000',
        '+ codes: HELPER_NOT_ADMIN',
        '~ plans: student'
      ])
    );

    expect(await back()).toBeNull();
    expect(changes(line, await snapshot())).toEqual([]);
  });

  it('lets 099 be applied again, to the same database as the first time', async () => {
    await forward();
    expect(changes(paid, await snapshot())).toEqual([]);
  });

  it('refuses while there is an invoice, and changes nothing', async () => {
    await harness.root(
      `insert into private.billing_invoices (user_id, request_id, kind, cells, price_cents, amount_cents, provider, expires_at)
       values ($1, gen_random_uuid(), 'cells', 100, 150, 150, 'sandbox', now() + interval '1 hour')`,
      [OWNER]
    );
    expect(await back()).toMatch(/BILLING_ROLLBACK_REFUSED: 1 invoices, 0 payments, 0 journal/);
    expect(changes(paid, await snapshot())).toEqual([]);
    expect(await harness.root('select status from private.billing_invoices')).toEqual([
      { status: 'open' }
    ]);
    await harness.root('delete from private.billing_invoices');
  });

  it('refuses while two plans of one email wait for a space', async () => {
    // 099 lets a plan that had a space wait beside another one; the old index does not.
    await harness.root(
      `insert into public.space_tariffs (owner_email, plan_code, ends_on, bound_at)
       values ('two@rollback.test', 'solo', current_date + 30, now()),
              ('Two@rollback.test', 'solo', current_date + 30, null)`
    );
    expect(await back()).toMatch(/BILLING_ROLLBACK_REFUSED: 1 emails have more than one plan/);
    await harness.root(
      `delete from public.space_tariffs where lower(owner_email::text) = 'two@rollback.test'`
    );
    expect(changes(paid, await snapshot())).toEqual([]);
  });

  it('refuses while a function that stays still calls one that goes', async () => {
    await harness.db.exec(
      `create function private.later_than_099() returns boolean language sql as $$ select private.has_guest_limit(null) $$`
    );
    expect(await back()).toMatch(/still in use by private\.later_than_099\(\)/);
    await harness.db.exec('drop function private.later_than_099()');
    expect(changes(paid, await snapshot())).toEqual([]);
    expect(await back()).toBeNull();
    expect(changes(line, await snapshot())).toEqual([]);
  });

  it('leaves what a later migration of the line holds as its own', async () => {
    // Beta and production are ahead of 099: it is applied last there, over 20270309100000, which
    // has the same index of waiting plans and the same body of space_tariff_reference_lost.
    // The expansion of a team's plan (20270324) is built on 099, so it is never there without it.
    await applyMigrationsAfter(harness, AFTER_BILLING, BEFORE_EXPANSION);
    const ahead = await snapshot();
    expect(ahead.get('indexes: space_tariffs_unbound_email_idx')).toContain('bound_at IS NULL');

    await forward();
    // The expansion of a team's plan stands on 099: it goes first, whole, and 099 waits for that.
    const under = await snapshot();
    await applyMigrationsAfter(harness, BEFORE_EXPANSION, AFTER_EXPANSION);
    expect(changes(under, await snapshot()).map(change => change.split('\n')[0]!)).toEqual(
      expect.arrayContaining([
        '+ functions: team_expansion(uuid)',
        '+ relations: private.billing_expansion_needs',
        '+ jobs: soty-expansion',
        '~ functions: service_admit_space_upload(uuid,jsonb)',
        '~ functions: private.tariff_notice_still_due(space_tariff_notices)'
      ])
    );
    expect(await back()).not.toBeNull();
    // An invitation nobody paid a seat for would take a paid one without this feature.
    const grown = await snapshot();
    await harness.root(
      `with sent as (
         insert into public.team_invitations (team_id, target_email, initial_role, accept_token_hash, inviter_id, expires_at)
         select t.team_id, 'waits@rollback.test', 'editor', decode(repeat('ab', 32), 'hex'), $1, now() + interval '7 days'
           from public.space_tariffs as t where t.id = $2 returning id, team_id)
       insert into private.billing_expansion_needs (team_id, resource, seat_kind, invitation_id, actor_id, operation_key)
       select team_id, 'seat', 'buyer', id, $1, 'invitation:' || id::text from sent`,
      [OWNER, TARIFF]
    );
    expect(await back(EXPANSION_ROLLBACK)).toMatch(
      /EXPANSION_ROLLBACK_REFUSED: 1 invitations wait for a seat to be paid for/
    );
    expect(changes(grown, await snapshot())).toEqual([]);
    await harness.root(
      `delete from public.team_invitations where target_email = 'waits@rollback.test'`
    );
    expect(await back(EXPANSION_ROLLBACK)).toBeNull();
    expect(changes(under, await snapshot())).toEqual([]);
    const both = changes(ahead, await snapshot()).map(change => change.split('\n')[0]!);
    expect(both).toContain('+ relations: private.billing_invoices');
    expect(both).not.toContain('~ indexes: space_tariffs_unbound_email_idx');
    expect(both).not.toContain('~ functions: private.space_tariff_reference_lost()');

    // Two plans of one email may wait under that rule, with 099 or without it.
    await harness.root(
      `insert into public.space_tariffs (owner_email, plan_code, ends_on, bound_at)
       values ('two@rollback.test', 'solo', current_date + 30, now()),
              ('Two@rollback.test', 'solo', current_date + 30, null)`
    );
    expect(await back()).toBeNull();
    await harness.root(
      `delete from public.space_tariffs where lower(owner_email::text) = 'two@rollback.test'`
    );
    expect(changes(ahead, await snapshot())).toEqual([]);
  }, 600_000);
});
