-- Quick catalogs took their variant number when each row's catalog intent began. Since the
-- batch is made by eight lanes at once (20261227500000), the rows of one video reserved their
-- numbers in whatever order the lanes reached them: beta 2026-12-05, «Каталог 3» became
-- bc-clip-b_v3_catalog and «Каталог 4» bc-clip-b_v2_catalog. People read the rows top to bottom
-- and expect the numbers to follow.
--
-- The number is now reserved when the batch is admitted, row by row in ordinal order, under the
-- same per-video lock every allocation takes; the row's intent takes its reserved number, as a
-- launch's does (20261215100000). A reservation counts as taken only while its row is still
-- being made, so a failed or canceled row frees its number again, like a canceled intent.
-- A reservation never blocks admission: if it cannot be made, the row allocates as before.
begin;

create table private.quick_catalog_variant_reservations (
  request_key text primary key,
  attempt_id uuid not null,
  ordinal integer not null,
  team_id uuid not null,
  video_material_id uuid not null,
  variant integer not null check (variant > 0),
  created_at timestamptz not null default now(),
  foreign key (attempt_id, ordinal)
    references private.quick_catalog_rows(attempt_id, ordinal) on delete cascade
);
create unique index quick_catalog_variant_reserved
  on private.quick_catalog_variant_reservations(team_id, video_material_id, variant);
revoke all on table private.quick_catalog_variant_reservations from public, anon, authenticated;
-- Every table naming a material keeps the attachment cleanup fence (20261205122000).
create trigger task_cleanup_reference_fence before insert or update on private.quick_catalog_variant_reservations
  for each row execute function private.guard_task_cleanup_reference();

-- One allocation rule for every caller: catalogs, live intents, live launch reservations, and
-- now the reservations of quick catalog rows still being made.
create or replace function private.next_catalog_variant(p_team uuid, p_video uuid)
returns integer language sql stable security definer set search_path = '' as $$
  select coalesce(max(v), 0) + 1 from (
    select coalesce(c.variant, 1) v from public.team_product_catalogs c
     where c.team_id = p_team and c.video_material_id = p_video
    union all
    select i.variant from private.catalog_generation_intents i
     where i.team_id = p_team and i.video_material_id = p_video
       and i.replaces_material_id is null and i.state <> 'canceled'
    union all
    select r.variant from private.launch_catalog_name_reservations r
      join public.team_launch_generations g on g.id = r.generation_id and g.team_id = r.team_id
     where r.team_id = p_team and r.video_material_id = p_video and g.state not like 'cancel%'
    union all
    select q.variant from private.quick_catalog_variant_reservations q
      join private.quick_catalog_rows row_record
        on row_record.attempt_id = q.attempt_id and row_record.ordinal = q.ordinal
     where q.team_id = p_team and q.video_material_id = p_video
       and row_record.state in ('pending', 'running')
  ) numbers;
$$;
revoke all on function private.next_catalog_variant(uuid, uuid) from public, anon, authenticated;

-- The number a quick catalog row reserved, while no live catalog or other intent holds it.
create function private.quick_reserved_catalog_variant(p_team uuid, p_video uuid, p_key text)
returns integer language sql stable security definer set search_path = '' as $$
  select q.variant from private.quick_catalog_variant_reservations q
   where q.request_key = p_key and q.team_id = p_team and q.video_material_id = p_video
     and not exists (select 1 from public.team_product_catalogs c
                      where c.team_id = p_team and c.video_material_id = p_video
                        and coalesce(c.variant, 1) = q.variant)
     and not exists (select 1 from private.catalog_generation_intents i
                      where i.team_id = p_team and i.video_material_id = p_video
                        and i.replaces_material_id is null and i.state <> 'canceled'
                        and i.variant = q.variant);
$$;
revoke all on function private.quick_reserved_catalog_variant(uuid, uuid, text) from public, anon, authenticated;

-- Reserve at admission, once per statement so the rows go in ordinal order whatever order the
-- insert produced them in.
create function private.reserve_quick_catalog_variants() returns trigger
language plpgsql security definer set search_path = '' as $$
declare row_record record; video uuid;
begin
  for row_record in select a.attempt_id, a.ordinal, a.team_id, a.child_key, a.request
                      from added a order by a.attempt_id, a.ordinal loop
    if coalesce(row_record.request->>'videoMaterialId', '') !~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
       or coalesce(row_record.request->>'replacesMaterialId', '') <> '' then
      continue;
    end if;
    video := (row_record.request->>'videoMaterialId')::uuid;
    begin
      perform pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended(row_record.team_id::text || 'catalog-variant' || video::text, 0));
      insert into private.quick_catalog_variant_reservations(request_key, attempt_id, ordinal, team_id, video_material_id, variant)
      values ('product-catalog:' || row_record.child_key, row_record.attempt_id, row_record.ordinal,
              row_record.team_id, video, private.next_catalog_variant(row_record.team_id, video))
      on conflict do nothing;
    exception when others then
      null;
    end;
  end loop;
  return null;
end $$;
revoke all on function private.reserve_quick_catalog_variants() from public, anon, authenticated;
create trigger reserve_quick_catalog_variants after insert on private.quick_catalog_rows
  referencing new table as added
  for each statement execute function private.reserve_quick_catalog_variants();

-- The intent allocation: a launch's reserved number, a quick row's, the shared rule otherwise.
do $allocate$
declare d text;
begin
  select pg_get_functiondef('private.catalog_image_begin_intent_legacy(uuid,uuid,uuid,text,jsonb,uuid)'::regprocedure) into d;
  if strpos(d, $find$v:=coalesce(private.launch_reserved_catalog_variant(p_team,p_video,p_key),private.next_catalog_variant(p_team,p_video));$find$) = 0 then
    raise exception 'QUICK_CATALOG_VARIANT_RESERVATION_PATCH_MISSING';
  end if;
  d := replace(d,
    $find$v:=coalesce(private.launch_reserved_catalog_variant(p_team,p_video,p_key),private.next_catalog_variant(p_team,p_video));$find$,
    $replace$v:=coalesce(private.launch_reserved_catalog_variant(p_team,p_video,p_key),private.quick_reserved_catalog_variant(p_team,p_video,p_key),private.next_catalog_variant(p_team,p_video));$replace$);
  execute d;
end $allocate$;

commit;
