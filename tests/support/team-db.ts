import { readFileSync, readdirSync } from 'node:fs';
import { setImmediate as setImmediateNow } from 'node:timers';
import { PGlite, type Extensions } from '@electric-sql/pglite';

/**
 * A real Postgres (PGlite/wasm) with the repository's migrations applied, for
 * testing SQL functions the way callers actually reach them: through
 * `security definer` boundaries, with `auth.uid()` set to a specific person.
 *
 * The whole chain applies in well under a second, so each suite gets its own
 * database and no test has to clean up after another.
 */

const MIGRATIONS_DIR = 'supabase/migrations';

/**
 * Supabase provides these; a bare Postgres does not. They are stubs, not
 * reimplementations — each exists only so a migration that references it can
 * parse and run. A test that depends on the *behavior* of one of these (Vault
 * encryption, cron scheduling, storage policies) is testing Supabase, not this
 * repository, and belongs in the pgTAP suite instead.
 */
const SUPABASE_STUBS = `
  create role anon;
  create role authenticated;
  create role service_role bypassrls;

  create schema auth;
  create table auth.users (
    id uuid primary key,
    email text,
    email_confirmed_at timestamptz,
    last_sign_in_at timestamptz,
    -- Supabase's own column: private.ai_daily_grant (093) reads it to tell a current account.
    created_at timestamptz default now(),
    raw_user_meta_data jsonb not null default '{}'::jsonb
  );
  -- Supabase-owned Auth session shape only. Real JWT/Auth behavior remains in
  -- canonical native acceptance tests, never reconstructed by this stub.
  create table auth.sessions (id uuid primary key,user_id uuid not null,not_after timestamptz);
  create function auth.uid() returns uuid language sql stable
  as $$ select nullif(current_setting('request.jwt.claim.sub', true), '')::uuid $$;

  create schema extensions;
  -- PGlite does not bundle pgcrypto. These shape/equality stubs exercise ACLs
  -- and receipt behavior, not cryptographic strength. Native pgTAP checks HMAC
  -- against an independently calculated SHA-256 vector.
  create function extensions.digest(text, text) returns bytea language sql immutable
  as $$ select decode(md5($1), 'hex') $$;
  create function extensions.digest(bytea, text) returns bytea language sql immutable
  as $$ select decode(md5($1), 'hex') $$;
  create function extensions.gen_random_bytes(integer) returns bytea language sql volatile
  as $$ select substring(decode(repeat(md5(random()::text), ($1 / 16) + 1), 'hex') from 1 for $1) $$;
  create function extensions.hmac(bytea, bytea, text) returns bytea language sql immutable
  as $$ select decode(md5(encode($1,'hex')||encode($2,'hex'))||md5(encode($2,'hex')||encode($1,'hex')),'hex') $$;

  create schema vault;
  create table vault.secrets (
    id uuid primary key default gen_random_uuid(),
    secret text not null,
    name text,
    description text,
    created_at timestamptz not null default now()
  );
  create view vault.decrypted_secrets as
    select id, secret as decrypted_secret, name, created_at from vault.secrets;
  create function vault.create_secret(text, text, text) returns uuid language plpgsql
  as $$ declare created uuid; begin
    insert into vault.secrets(secret, name, description) values ($1, $2, $3)
    returning id into created; return created;
  end $$;
  create function vault.update_secret(uuid, text) returns void language sql
  as $$ update vault.secrets set secret = $2 where id = $1 $$;
  create function vault.delete_secret(uuid) returns void language sql
  as $$ delete from vault.secrets where id = $1 $$;

  create schema storage;
  create table storage.buckets (
    id text primary key,
    name text not null,
    public boolean not null default false,
    file_size_limit bigint,
    allowed_mime_types text[]
  );
  create table storage.objects (
    id uuid primary key default gen_random_uuid(),
    bucket_id text,
    name text,
    owner uuid
  );
  create function storage.foldername(text) returns text[] language sql immutable
  as $$ select string_to_array($1, '/') $$;

  create schema net;
  create function net.http_post(url text, body jsonb, params jsonb, headers jsonb, timeout_milliseconds integer)
  returns bigint language sql as $$ select 0::bigint $$;

  create schema cron;
  create table cron.job (jobid bigint primary key, jobname text, active boolean not null default true);
  create function cron.schedule(text, text, text) returns bigint language sql
  as $$ select 0::bigint $$;
  create function cron.unschedule(bigint) returns boolean language sql
  as $$ select true $$;

  create publication supabase_realtime;
`;

/** Rewrites that let a production migration run outside Supabase. */
function portable(sql: string): string {
  return (
    sql
      // citext lives in a Supabase-managed extensions schema; the columns using
      // it are compared case-insensitively by the functions themselves.
      .replace(/create extension if not exists citext with schema extensions;/g, '')
      .replaceAll('extensions.citext', 'text')
      // pg_cron and pg_net cannot be installed into PGlite; the stub schemas
      // above stand in for the scheduler and the outbound HTTP call.
      .replace(/create extension if not exists pg_cron with schema pg_catalog;/g, '')
      .replace(/create extension if not exists pg_net with schema extensions;/g, '')
  );
}

export interface TeamTestDb {
  db: PGlite;
  /** Run SQL as a given user, exactly as PostgREST would set the JWT claim. */
  asUser: <T = Record<string, unknown>>(
    userId: string | null,
    sql: string,
    params?: unknown[]
  ) => Promise<T[]>;
  /** Run SQL with no authenticated user and full privileges (fixtures). */
  root: <T = Record<string, unknown>>(sql: string, params?: unknown[]) => Promise<T[]>;
  close: () => Promise<void>;
  /** Whether spaces join the picture pool as 20261223320000 makes them (off by default). */
  joinPicturePoolOnCreate?: boolean;
}

const PICTURE_POOL_MIGRATION = '20261223320000_new_spaces_join_image_pool.sql';
/** Undo 20261223320000 for a suite that drives the space's own images. */
const KEEP_OUT_OF_PICTURE_POOL = `do $$ begin
  if exists (select 1 from pg_catalog.pg_trigger where tgname = 'teams_join_catalog_global_pilot') then
    alter table public.teams disable trigger teams_join_catalog_global_pilot;
    delete from private.catalog_global_pilot_teams
     where note in ('joined on creation', 'pilot for all, 2026-11-23');
  end if;
end $$;`;

/** Bound once: a suite with fake timers must not stop the turn below. */
const afterThisTurn = setImmediateNow;

/**
 * PGlite computes on this very thread and resolves in microtasks, so a suite that only awaits the
 * database never returns to the event loop. After 60 s of that, vitest gives up on its own message
 * («Timeout calling "onTaskUpdate"») and fails a run whose every test passed. One turn after each
 * call lets its answers in. A single call cannot be interrupted: keep each one well under a minute.
 */
function letTheLoopTurn(db: PGlite): void {
  const turning =
    <A extends unknown[], R>(call: (...args: A) => Promise<R>) =>
    async (...args: A): Promise<R> => {
      try {
        return await call(...args);
      } finally {
        await new Promise<void>(resolve => afterThisTurn(() => resolve()));
      }
    };
  db.query = turning(db.query.bind(db)) as PGlite['query'];
  db.exec = turning(db.exec.bind(db)) as PGlite['exec'];
}

export async function createTeamTestDb(
  options: {
    throughMigration?: string;
    /** PGlite contrib extensions to load (e.g. pg_trgm), so a migration can create them. */
    extensions?: Extensions;
    /** Model Supabase's public service-role table defaults when testing view ACLs. */
    supabaseServiceDefaultPrivileges?: boolean;
    /**
     * 20261223320000 makes every space join the picture pool as it is created. Suites
     * written before it drive the space's own images, so the join is off unless a suite
     * asks for it; the join itself is covered by catalog-global-pilot-new-spaces.test.sql.
     */
    joinPicturePoolOnCreate?: boolean;
    /**
     * 20270101200000 stops reading Google spaces, so the claim, wake and resync functions do nothing
     * for them. Suites that drive the sync machinery switch it back on for their own database;
     * the suite of the stop itself passes false.
     */
    driveCatalogSync?: boolean;
    /** An empty server to build it in, instead of PGlite (`./local-postgres`). */
    connection?: PGlite;
  } = {}
): Promise<TeamTestDb> {
  const db =
    options.connection ??
    (await PGlite.create(options.extensions ? { extensions: options.extensions } : {}));
  if (!options.connection) letTheLoopTurn(db);
  await db.exec(SUPABASE_STUBS);
  if (options.supabaseServiceDefaultPrivileges)
    await db.exec('alter default privileges in schema public grant all on tables to service_role;');

  const files = readdirSync(MIGRATIONS_DIR)
    .filter(
      name =>
        name.endsWith('.sql') && (!options.throughMigration || name <= options.throughMigration)
    )
    .sort();
  for (const file of files) {
    const sql = portable(readFileSync(`${MIGRATIONS_DIR}/${file}`, 'utf8'));
    try {
      await db.exec(sql);
    } catch (error) {
      throw new Error(`migration ${file} failed to apply: ${String(error)}`, { cause: error });
    }
  }

  if (!options.joinPicturePoolOnCreate) await db.exec(KEEP_OUT_OF_PICTURE_POOL);
  if (options.driveCatalogSync !== false)
    await db.exec("select set_config('soty.drive_catalog_sync', 'on', false)");

  return {
    ...teamSession(db),
    joinPicturePoolOnCreate: options.joinPicturePoolOnCreate === true
  };
}

/** The calls of a suite on one connection to a database that is already built. */
export function teamSession(db: PGlite): TeamTestDb {
  const root = async <T = Record<string, unknown>>(sql: string, params: unknown[] = []) => {
    const result = await db.query<T>(sql, params);
    return result.rows;
  };

  const asUser = async <T = Record<string, unknown>>(
    userId: string | null,
    sql: string,
    params: unknown[] = []
  ) => {
    // set_config's third argument is `is_local`; false keeps the claim for the
    // rest of the session, which is what a PostgREST request looks like.
    await db.query('select set_config($1, $2, false)', ['request.jwt.claim.sub', userId ?? '']);
    try {
      const result = await db.query<T>(sql, params);
      return result.rows;
    } finally {
      await db.query('select set_config($1, $2, false)', ['request.jwt.claim.sub', '']);
    }
  };

  return { db, root, asUser, close: () => db.close() };
}

/**
 * Apply every migration after `afterMigration`, in version order, to a database
 * built with `throughMigration`. This is how a release reaches production: data
 * written under the old schema meets the new migrations, one-shot repairs
 * included. Returns each migration's file name and duration.
 */
export async function applyMigrationsAfter(
  harness: TeamTestDb,
  afterMigration: string,
  /** Exclusive upper bound, to replay one feature's range without the ones after it. */
  beforeMigration?: string,
  /** Only these, when two features may land in either order. */
  only: (file: string) => boolean = () => true
): Promise<{ file: string; ms: number }[]> {
  const files = readdirSync(MIGRATIONS_DIR)
    .filter(
      name =>
        name.endsWith('.sql') &&
        name > afterMigration &&
        (beforeMigration === undefined || name < beforeMigration) &&
        only(name)
    )
    .sort();
  const applied: { file: string; ms: number }[] = [];
  for (const file of files) {
    const sql = portable(readFileSync(`${MIGRATIONS_DIR}/${file}`, 'utf8'));
    const started = performance.now();
    try {
      await harness.db.exec(sql);
    } catch (error) {
      throw new Error(`migration ${file} failed to apply over existing data: ${String(error)}`, {
        cause: error
      });
    }
    // A database replayed past the pool migration keeps the suite's choice: the migration
    // also enrols every space that already exists.
    if (file === PICTURE_POOL_MIGRATION && !harness.joinPicturePoolOnCreate)
      await harness.db.exec(KEEP_OUT_OF_PICTURE_POOL);
    applied.push({ file, ms: performance.now() - started });
  }
  return applied;
}

/**
 * Work done with a later migration taken out by its own rollback, and put back after. An older migration
 * that patches a function by its text can be replayed or taken out only without the ones laid on it, as
 * ROLLBACK.md says; `file` is the name both files share.
 */
export async function without<T>(
  harness: TeamTestDb,
  file: string,
  work: () => Promise<T>
): Promise<T> {
  await harness.db.exec(readFileSync(`supabase/rollback/${file}`, 'utf8'));
  const done = await work();
  await harness.db.exec(
    `begin; ${portable(readFileSync(`${MIGRATIONS_DIR}/${file}`, 'utf8'))} commit;`
  );
  return done;
}

/** Create a confirmed account the team functions will accept as an actor. */
export async function createUser(
  harness: TeamTestDb,
  input: { id: string; email: string; displayName?: string }
): Promise<string> {
  await harness.root(
    `insert into auth.users (id, email, email_confirmed_at, last_sign_in_at)
     values ($1, $2, now(), now())`,
    [input.id, input.email]
  );
  await harness.root(
    `insert into public.profiles (id, display_name, account_status)
     values ($1, $2, 'active')
     on conflict (id) do update set display_name = excluded.display_name`,
    [input.id, input.displayName ?? input.email]
  );
  return input.id;
}
