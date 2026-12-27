import type { TeamTestDb } from './team-db';

/** What a rollback test compares: everything a migration can leave behind, before it and after. */

/** pg_cron and the migration history, working: the harness only has their names. */
export const WORKING_STUBS = `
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

export type Snapshot = Map<string, string>;
export async function snapshotDatabase(harness: TeamTestDb): Promise<Snapshot> {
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
export function changes(before: Snapshot, after: Snapshot): string[] {
  const found: string[] = [];
  for (const [key, value] of before)
    if (!after.has(key)) found.push(`- ${key}`);
    else if (after.get(key) !== value) found.push(`~ ${key}\n  ${value}\n  ${after.get(key)}`);
  for (const key of after.keys()) if (!before.has(key)) found.push(`+ ${key}`);
  return found;
}
