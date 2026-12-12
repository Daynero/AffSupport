-- A catalog being made keeps its big data beside its checkpoint, not inside it (owner,
-- 2026-12-05: «abc роби, базу не збільшуємо» — variant A).
--
-- While a catalog is made, `private.catalog_generation_intents.checkpoint` held every row of it:
-- the sheet (`sheetRows`), the recipe (`rowRecipe`), the drawn pictures (`images`) and texts
-- (`texts`) — 9 MB of text at 2 500 products (production, 2026-12-05). A checkpoint is written
-- ten to sixteen times a catalog, nearly always with a few small keys, and every write rewrote
-- the whole value: `checkpoint || patch` builds a new 9 MB jsonb, the row's triggers serialize
-- it again, and the WAL carries it. One write took 5–8 s at 2 500 products with eight catalogs
-- at once; 11–22 s of every catalog went there.
--
-- Now those four keys live in `private.catalog_generation_intent_parts`, one row each, written
-- once when they are made. The checkpoint keeps only small state, so every other write is small.
--
--   * Writing: `service_checkpoint_catalog_intent` and `service_plan_catalog_resources` put the
--     four keys of a patch into the parts table and merge only the rest into the checkpoint.
--   * Reading: every function that read one of the four keys from a checkpoint reads it through
--     `private.catalog_intent_part(id, checkpoint, key)`: the part if there is one, else the
--     checkpoint's own key. `catalog_image_begin_intent_legacy`, which hands the checkpoint to
--     the Edge Function, hands it whole (`private.catalog_intent_full_checkpoint`), so the
--     function sees the same object as before.
--   * An intent begun before this migration still has the keys inside its checkpoint. It is read
--     as it is, and its first checkpoint write moves them out, once. Nothing is backfilled.
--
-- Additive: one new table, four new functions, nine anchored patches. Each patch requires its
-- anchor exactly as often as it was counted on production (2026-12-05) and refuses otherwise.

begin;

create table private.catalog_generation_intent_parts (
  intent_id uuid not null references private.catalog_generation_intents(id) on delete cascade,
  part text not null check (part in ('sheetRows', 'rowRecipe', 'images', 'texts')),
  value jsonb not null,
  written_at timestamptz not null default clock_timestamp(),
  primary key (intent_id, part)
);
alter table private.catalog_generation_intent_parts enable row level security;
revoke all on table private.catalog_generation_intent_parts from public, anon, authenticated;
-- Every table that may name a material keeps the attachment cleanup fence (20261205122000).
create trigger task_cleanup_reference_fence before insert or update on private.catalog_generation_intent_parts
  for each row execute function private.guard_task_cleanup_reference();

-- The four keys that live beside the checkpoint.
create function private.catalog_intent_part_names() returns text[]
language sql immutable set search_path to '' as $$
  select array['sheetRows', 'rowRecipe', 'images', 'texts']
$$;

-- One key of a checkpoint: the part if it was written beside it, else the checkpoint's own key
-- (an intent begun before 20261228900000).
create function private.catalog_intent_part(p_intent uuid, p_checkpoint jsonb, p_part text) returns jsonb
language sql stable security definer set search_path to '' as $$
  select coalesce(
    (select part.value from private.catalog_generation_intent_parts as part
      where part.intent_id = p_intent and part.part = p_part),
    p_checkpoint -> p_part)
$$;

-- The checkpoint as one object, its parts merged back in: what the Edge Function reads.
create function private.catalog_intent_full_checkpoint(p_intent uuid, p_checkpoint jsonb) returns jsonb
language sql stable security definer set search_path to '' as $$
  select coalesce(p_checkpoint, '{}'::jsonb) || coalesce(
    (select pg_catalog.jsonb_object_agg(part.part, part.value)
       from private.catalog_generation_intent_parts as part where part.intent_id = p_intent),
    '{}'::jsonb)
$$;

-- Writes the four keys of a patch beside the checkpoint and returns the rest of the patch.
-- `p_current` is the checkpoint as stored: an intent begun before this migration has its keys in
-- it, and they move out here, once, unless a newer part is already written.
create function private.catalog_intent_store_parts(p_intent uuid, p_current jsonb, p_patch jsonb) returns jsonb
language plpgsql volatile security definer set search_path to '' as $$
begin
  insert into private.catalog_generation_intent_parts as part (intent_id, part, value)
  select p_intent, entry.key, entry.value
    from pg_catalog.jsonb_each(coalesce(p_current, '{}'::jsonb)) as entry
   where entry.key = any(private.catalog_intent_part_names())
  on conflict (intent_id, part) do nothing;
  insert into private.catalog_generation_intent_parts as part (intent_id, part, value)
  select p_intent, entry.key, entry.value
    from pg_catalog.jsonb_each(coalesce(p_patch, '{}'::jsonb)) as entry
   where entry.key = any(private.catalog_intent_part_names())
  on conflict (intent_id, part) do update set value = excluded.value, written_at = clock_timestamp();
  return coalesce(p_patch, '{}'::jsonb) - private.catalog_intent_part_names();
end $$;

revoke all on function private.catalog_intent_part_names() from public, anon, authenticated;
revoke all on function private.catalog_intent_part(uuid, jsonb, text) from public, anon, authenticated;
revoke all on function private.catalog_intent_full_checkpoint(uuid, jsonb) from public, anon, authenticated;
revoke all on function private.catalog_intent_store_parts(uuid, jsonb, jsonb) from public, anon, authenticated;

-- Patching helpers, dropped at the end. A literal anchor, or every `<row>.checkpoint -> '<key>'`
-- of the four keys, must occur exactly as often as counted, or nothing is changed.
create function private.patch_function_02289_literal(
  p_target regprocedure, p_find text, p_replace text, p_expected integer
) returns void language plpgsql set search_path to '' as $$
declare
  body text := pg_catalog.pg_get_functiondef(p_target);
  found integer := (pg_catalog.length(body) - pg_catalog.length(pg_catalog.replace(body, p_find, '')))
                   / pg_catalog.length(p_find);
begin
  if found <> p_expected then
    raise exception 'CHECKPOINT_PARTS_ANCHOR % in %: % found, % expected', p_find, p_target, found, p_expected;
  end if;
  execute pg_catalog.replace(body, p_find, p_replace);
end $$;

create function private.patch_function_02289_reads(p_target regprocedure, p_expected integer)
returns void language plpgsql set search_path to '' as $$
declare
  pattern constant text := '([a-z_]+)\.checkpoint\s*->\s*''(sheetRows|rowRecipe|images|texts)''';
  body text := pg_catalog.pg_get_functiondef(p_target);
  found integer;
begin
  select pg_catalog.count(*) into found from pg_catalog.regexp_matches(body, pattern, 'g');
  if found <> p_expected then
    raise exception 'CHECKPOINT_PARTS_READS in %: % found, % expected', p_target, found, p_expected;
  end if;
  execute pg_catalog.regexp_replace(body, pattern,
    'private.catalog_intent_part(\1.id, \1.checkpoint, ''\2'')', 'g');
end $$;

-- Writing.
select private.patch_function_02289_literal(
  'public.service_checkpoint_catalog_intent(uuid,uuid,uuid,uuid,text,text,jsonb,uuid,jsonb)'::regprocedure,
  $f$checkpoint=case when p_checkpoint='{}'::jsonb then checkpoint else checkpoint||p_checkpoint end$f$,
  $r$checkpoint=case when p_checkpoint='{}'::jsonb then checkpoint else (checkpoint-private.catalog_intent_part_names())||private.catalog_intent_store_parts(p_intent,checkpoint,p_checkpoint) end$r$,
  1);
select private.patch_function_02289_literal(
  'public.service_plan_catalog_resources(uuid,uuid,uuid,uuid,text)'::regprocedure,
  $f$checkpoint=checkpoint||frozen,$f$,
  $r$checkpoint=(checkpoint-private.catalog_intent_part_names())||private.catalog_intent_store_parts(p_intent,checkpoint,frozen),$r$,
  1);
select private.patch_function_02289_literal(
  'public.service_plan_catalog_resources(uuid,uuid,uuid,uuid,text)'::regprocedure,
  $f$checkpoint=checkpoint||jsonb_build_object('texts',texts,'images',images,'poolResourcesReady',true),$f$,
  $r$checkpoint=(checkpoint-private.catalog_intent_part_names())||private.catalog_intent_store_parts(p_intent,checkpoint,jsonb_build_object('texts',texts,'images',images,'poolResourcesReady',true)),$r$,
  1);

-- Reading.
select private.patch_function_02289_reads('public.service_plan_catalog_resources(uuid,uuid,uuid,uuid,text)'::regprocedure, 4);
select private.patch_function_02289_reads('private.catalog_baseline_video_rows(uuid,uuid,uuid,bigint)'::regprocedure, 2);
select private.patch_function_02289_reads('public.service_authorize_launch_permission_cleanup(uuid,uuid,uuid,text,text,text,uuid,text)'::regprocedure, 3);
select private.patch_function_02289_literal(
  'public.service_authorize_launch_permission_cleanup(uuid,uuid,uuid,text,text,text,uuid,text)'::regprocedure,
  $f$known.checkpoint ? 'images'$f$,
  $r$private.catalog_intent_part(known.id, known.checkpoint, 'images') is not null$r$,
  1);
select private.patch_function_02289_reads('public.service_begin_initial_catalog_publication(uuid,uuid,uuid,uuid)'::regprocedure, 3);
select private.patch_function_02289_reads('public.service_catalog_publication_cells_context(uuid,uuid)'::regprocedure, 1);
select private.patch_function_02289_reads('public.service_catalog_update_kept_ids(uuid,text)'::regprocedure, 2);
-- What the Edge Function reads: the checkpoint whole, parts merged back.
select private.patch_function_02289_literal(
  'private.catalog_image_begin_intent_legacy(uuid,uuid,uuid,text,jsonb,uuid)'::regprocedure,
  $f$'checkpoint',r.checkpoint$f$,
  $r$'checkpoint',private.catalog_intent_full_checkpoint(r.id,r.checkpoint)$r$,
  2);

drop function private.patch_function_02289_literal(regprocedure, text, text, integer);
drop function private.patch_function_02289_reads(regprocedure, integer);

do $verify$
begin
  if not private.task_cleanup_coverage_verified() then
    raise exception 'CHECKPOINT_PARTS_CLEANUP_COVERAGE';
  end if;
end $verify$;

commit;
