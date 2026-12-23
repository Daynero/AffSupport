import type { TeamTestDb } from './team-db';
import { createUser } from './team-db';

/**
 * Creations, sets, quick rows and checks in every combination the per-minute catalog probes ask
 * about (20270220110000), generated in SQL. Everything is derived from `salt` and the row number,
 * so a run repeats exactly. Foreign keys and triggers are off while it writes: the probes read
 * these tables, and building each row through the product would test the product instead.
 */
export const TICK_OWNER = '79200000-0000-4000-8000-000000000001';
const STRANGER = '79200000-0000-4000-8000-000000000002';

export interface TickShape {
  salt: string;
  intents: number;
  /** Percent of creations in a state other than registered/canceled. */
  openPercent: number;
  /** Creations are spread over this many days back from now. */
  spreadDays: number;
  /** Bytes of filler in every checkpoint. */
  checkpointBytes: number;
  /** Percent of variant sets still preparing. */
  preparingPercent: number;
  /** Percent of quick rows canceled one by one (attempts: the same). */
  canceledPercent: number;
  /** Percent of creations in R2 spaces. */
  r2Percent: number;
}

export async function prepareTickTeams(h: TeamTestDb): Promise<{ r2: string; drive: string }> {
  await createUser(h, { id: TICK_OWNER, email: 'tick@example.invalid' });
  await createUser(h, { id: STRANGER, email: 'tick-stranger@example.invalid' });
  await h.root('insert into public.admin_users(user_id) values($1)', [TICK_OWNER]);
  const made: string[] = [];
  for (const name of ['Tick R2', 'Tick Drive'])
    made.push(
      (
        await h.asUser<{ id: string }>(TICK_OWNER, 'select id from public.create_team($1)', [name])
      )[0]!.id
    );
  await h.root('set session_replication_role = replica');
  await h.root("update public.teams set storage_backend = 'r2' where id = $1", [made[0]]);
  await h.root(
    "update public.teams set storage_backend = 'drive', storage_root_material_id = null where id = $1",
    [made[1]]
  );
  await h.root('set session_replication_role = origin');
  return { r2: made[0]!, drive: made[1]! };
}

export async function seedTick(
  h: TeamTestDb,
  teams: { r2: string; drive: string },
  shape: TickShape
): Promise<void> {
  // h(n, name): 0…99, the same for the same salt.
  await h.db.exec(`
    create or replace function pg_temp.h(n integer, name text) returns integer language sql immutable
      as $$ select (('x' || substr(md5('${shape.salt}' || name || n), 1, 7))::bit(28)::integer) % 100 $$;
    create or replace function pg_temp.u(name text, n integer) returns uuid language sql immutable
      as $$ select md5('${shape.salt}' || name || n)::uuid $$;
    set session_replication_role = replica;
    delete from private.space_catalog_variants; delete from private.space_catalog_variant_sets;
    delete from private.catalog_video_sets; delete from private.catalog_initial_publication_reverify;
    delete from private.catalog_initial_publication_checks; delete from private.catalog_video_publication_policies;
    delete from private.catalog_video_publication_jobs; delete from private.quick_catalog_rows;
    delete from private.quick_catalog_attempts; delete from public.team_product_catalogs;
    delete from private.catalog_generation_intents; delete from public.team_materials;

    create temp table if not exists seed (n integer primary key, team uuid, r2 boolean, state text);
    truncate seed;
    insert into seed
    select n, case when pg_temp.h(n, 'r2') < ${shape.r2Percent} then '${teams.r2}'::uuid else '${teams.drive}'::uuid end,
      pg_temp.h(n, 'r2') < ${shape.r2Percent},
      case when pg_temp.h(n, 'open') < ${shape.openPercent}
        then (array['interrupted','create_started','created','finalized','reserved','planned','cleanup_pending'])[1 + pg_temp.h(n, 'which') % 7]
        when pg_temp.h(n, 'closed') < 90 then 'registered' else 'canceled' end
    from generate_series(1, ${shape.intents}) n;

    insert into private.catalog_generation_intents(id, team_id, video_material_id, actor_id, request_key,
      request_digest, request_payload, variant, state, checkpoint, result, created_at, next_attempt_at, lease_expires_at)
    select pg_temp.u('intent', n), team, pg_temp.u('video', n),
      case when pg_temp.h(n, 'actor') < 92 then '${TICK_OWNER}'::uuid else '${STRANGER}'::uuid end,
      case when pg_temp.h(n, 'key') < 90 then 'product-catalog:' || pg_temp.u('child', n)
        else 'launch:' || pg_temp.u('child', n) || ':catalog' end,
      'digest',
      jsonb_build_object('catalogVideoProtocolVersion', case when pg_temp.h(n, 'protocol') < 92 then 1 else 2 end,
        'restitchEnabled', pg_temp.h(n, 'restitch') < 50,
        'videoPublication', jsonb_build_object('mode', case when pg_temp.h(n, 'mode') < 30 then 'scheduled' else 'immediate' end)),
      1, state,
      jsonb_strip_nulls(jsonb_build_object(
        'materialId', case when pg_temp.h(n, 'malformed') < 5 then 'not-a-uuid' else pg_temp.u('catalog', n)::text end,
        'initialVideoPlan', case when pg_temp.h(n, 'plan') < 85 then jsonb_build_object('setId', null, 'x', 1) end))
      || jsonb_build_object('filler', (select coalesce(string_agg(md5(n || ':' || g), ''), '')
           from generate_series(1, ${Math.floor(shape.checkpointBytes / 32)}) g)),
      case when state = 'registered' then jsonb_build_object('catalog', jsonb_build_object('materialId', pg_temp.u('catalog', n))) end,
      now() - make_interval(secs => (n::double precision / ${shape.intents}) * ${shape.spreadDays} * 86400),
      case when pg_temp.h(n, 'next') < 12 then null when pg_temp.h(n, 'next') < 30 then now() + interval '1 day' + make_interval(secs => n)
        -- Some share one instant: the id decides their order.
        when pg_temp.h(n, 'next') < 45 then now() - interval '1 hour' else now() - make_interval(secs => 60 + n) end,
      case when pg_temp.h(n, 'lease') < 60 then null when pg_temp.h(n, 'lease') < 80 then now() + interval '1 day' else now() - interval '1 day' end
    from seed;

    insert into public.team_materials(id, team_id, connection_id, drive_file_id, space_object_id, parent_folder_id, name, kind, category, mime_type, drive_version, lifecycle, trashed_at)
    select pg_temp.u('catalog', n), team, case when not r2 then pg_temp.u('connection', 1) end, case when not r2 then 'sheet-' || n end,
      case when r2 then pg_temp.u('object', n) end, 'folder', 'Catalog ' || n, 'file', 'other', 'text/csv', 'v1',
      case when pg_temp.h(n, 'gone') < 85 then 'active' else 'trashed' end,
      case when pg_temp.h(n, 'gone') < 85 then null else now() end
    from seed where state = 'registered';
    insert into public.team_product_catalogs(material_id, team_id, source_link, product_count, sheet_url, settings_snapshot, video_link)
    select pg_temp.u('catalog', n), team, 'https://l.test/' || n, 5, 'https://s.test/' || n, '{}', 'https://v.test/' || n
    from seed where state = 'registered' and pg_temp.h(n, 'record') < 90;

    insert into private.catalog_video_publication_jobs(catalog_material_id, team_id, revision, command_id, target_id, actor_id, id, state, blocked_reason)
    select pg_temp.u('catalog', n), team, 1, pg_temp.u('intent', n), pg_temp.u('target', n), '${TICK_OWNER}', pg_temp.u('job', n),
      case when pg_temp.h(n, 'job') < 70 then 'blocked' else 'published' end,
      case when pg_temp.h(n, 'job') < 50 then 'legacy_adoption_required' when pg_temp.h(n, 'job') < 70 then 'stale_job' end
    from seed where state = 'registered' and pg_temp.h(n, 'check') < 40;
    insert into private.catalog_initial_publication_checks(intent_id, team_id, actor_id, catalog_material_id, job_id, fence, file_id, connection_id, root_folder_id, state)
    select pg_temp.u('intent', n), team, '${TICK_OWNER}', pg_temp.u('catalog', n), pg_temp.u('job', n), pg_temp.u('fence', n), 'file', pg_temp.u('connection', 1), 'root',
      case when pg_temp.h(n, 'reading') < 60 then 'reading' else 'verified' end
    from seed where state = 'registered' and pg_temp.h(n, 'check') < 40;
    insert into private.catalog_initial_publication_reverify(intent_id, team_id, attempts, retry_after, exhausted_at)
    select pg_temp.u('intent', n), team, 1, now() + case when pg_temp.h(n, 'pace') < 12 then interval '1 day' else interval '-1 day' end,
      case when pg_temp.h(n, 'pace') between 12 and 17 then now() end
    from seed where pg_temp.h(n, 'pace') < 25;
    insert into private.catalog_video_publication_policies(catalog_material_id, team_id, actor_id, revision, mode, target_id)
    select pg_temp.u('catalog', n), team, '${TICK_OWNER}', 1, 'immediate', pg_temp.u('target', n)
    from seed where state = 'registered' and pg_temp.h(n, 'policy') < 20;

    insert into private.catalog_video_sets(id, team_id, actor_id, source_material_id, source_version, settings_snapshot, settings_digest,
      requested_count, product_count, recipe_revision, assignment_seed, assignment_version, catalog_intent_id, state)
    select pg_temp.u('set', n), team, case when pg_temp.h(n, 'actor') < 92 then '${TICK_OWNER}'::uuid else '${STRANGER}'::uuid end,
      pg_temp.u('video', n), 'v1', '{}', repeat('a', 64), 1, 5, 1, repeat('b', 64), 1, pg_temp.u('intent', n),
      case when pg_temp.h(n, 'ready') < 75 then 'ready' when pg_temp.h(n, 'ready') < 76 then 'cancel_requested' else 'canceled' end
    from seed where not r2;

    -- Up to two sets a creation (two source videos), one to three variants each.
    insert into private.space_catalog_variant_sets(id, team_id, actor_id, catalog_intent_id, source_material_id, source_content_id, settings, settings_digest, variant_count, state)
    select pg_temp.u('space-set' || k, n), team, case when pg_temp.h(n, 'actor') < 92 then '${TICK_OWNER}'::uuid else '${STRANGER}'::uuid end,
      pg_temp.u('intent', n), pg_temp.u('source' || k, n), repeat('c', 64), '{}', repeat('d', 64), 1 + pg_temp.h(n, 'variants') % 3,
      case when pg_temp.h(n, 'preparing' || k) < ${shape.preparingPercent} then 'preparing' when pg_temp.h(n, 'preparing' || k) < 97 then 'ready' else 'canceled' end
    from seed, generate_series(1, 2) k
    where pg_temp.h(n, 'sets' || k) < 60 / k and (r2 or pg_temp.h(n, 'odd') < 10);
    insert into public.team_materials(id, team_id, connection_id, drive_file_id, space_object_id, parent_folder_id, name, kind, category, mime_type, drive_version, lifecycle, trashed_at)
    select pg_temp.u('output' || k || o, n), team, case when not r2 then pg_temp.u('connection', 1) end,
      case when not r2 then 'output-' || k || '-' || o || '-' || n end,
      case when r2 then pg_temp.u('output-object' || k || o, n) end, 'folder', 'Output', 'file', 'video', 'video/mp4', 'v1',
      case when pg_temp.h(n, 'lost' || o) < 5 then 'trashed' else 'active' end, case when pg_temp.h(n, 'lost' || o) < 5 then now() end
    from seed, generate_series(1, 2) k, generate_series(0, 2) o
    where pg_temp.h(n, 'sets' || k) < 60 / k and (r2 or pg_temp.h(n, 'odd') < 10) and o < 1 + pg_temp.h(n, 'variants') % 3;
    insert into private.space_catalog_variants(set_id, ordinal, request_id, team_id, attempt, output_material_id)
    select pg_temp.u('space-set' || k, n), o, pg_temp.u('request' || k || o, n), team, case when pg_temp.h(n, 'tired' || o) < 5 then 3 else 1 end,
      case when pg_temp.h(n, 'made' || o) < 85 then pg_temp.u('output' || k || o, n) end
    from seed, generate_series(1, 2) k, generate_series(0, 2) o
    where pg_temp.h(n, 'sets' || k) < 60 / k and (r2 or pg_temp.h(n, 'odd') < 10) and o < 1 + pg_temp.h(n, 'variants') % 3;

    -- Five rows an attempt; a row's child is the creation of the same number.
    insert into private.quick_catalog_attempts(id, team_id, actor_id, attempt_key, canceled_at)
    select pg_temp.u('attempt', a), case when pg_temp.h(a, 'attempt-r2') < ${shape.r2Percent} then '${teams.r2}'::uuid else '${teams.drive}'::uuid end,
      '${TICK_OWNER}', pg_temp.u('attempt-key', a), case when pg_temp.h(a, 'attempt-canceled') < ${shape.canceledPercent} then now() end
    from generate_series(0, ${Math.floor(shape.intents / 5)}) a;
    insert into private.quick_catalog_rows(attempt_id, team_id, ordinal, child_key, request, state, canceled_at)
    select a.id, a.team_id, 1 + n % 5, pg_temp.u('child', n), '{}', case when pg_temp.h(n, 'row-canceled') < ${shape.canceledPercent} then 'canceled' else 'ready' end,
      case when pg_temp.h(n, 'row-canceled') < ${shape.canceledPercent} then now() end
    from seed join private.quick_catalog_attempts a on a.id = pg_temp.u('attempt', n / 5);
    set session_replication_role = origin;
    analyze;
  `);
}

/** A copy of a listing under another name, its page widened so that every row is compared. */
export async function copyFunction(
  h: TeamTestDb,
  signature: string,
  from: string,
  to: string,
  edits: [string, string][] = []
): Promise<void> {
  const [row] = await h.root<{ d: string }>('select pg_get_functiondef($1::text::regprocedure) d', [
    signature
  ]);
  let body = row!.d;
  for (const [find, replace] of [[from, to] as [string, string], ...edits]) {
    if (!body.includes(find)) throw new Error(`${signature}: «${find}» is not in the body`);
    body = body.replace(find, () => replace);
  }
  await h.db.exec(body);
}
