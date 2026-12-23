-- A deleted space waits seven days and can come back. Deleting used to be half of two things: the
-- files of an R2 space stayed for ever (nothing asked for them), while the videos and pictures its
-- catalogs link were erased at once, under tables that Facebook went on reading.
--
-- Now the deletion closes the space (people, file links, background work) and writes one row here.
-- What Facebook reads is left as it stands until the seven days end, so an advert neither breaks
-- silently nor loses its products to a deletion made by mistake. 20270309110000 erases the rest.

begin;

-- ---------------------------------------------------------------------------------------------
-- 1. The trash of spaces, and the journal of what became of each.
--
-- No foreign keys: the row outlives the space it names. A space archived before this migration has
-- no row, and nothing here ever erases a space without one.
create table private.space_removals (
  team_ref uuid primary key,
  owner_ref uuid not null,
  -- The plan the deletion gave back, to be taken again if the space returns.
  tariff_ref uuid,
  removed_at timestamptz not null default clock_timestamp(),
  purge_after timestamptz not null,
  restored_at timestamptz,
  erasing_at timestamptz,
  erased_at timestamptz,
  erased_rows bigint not null default 0 check (erased_rows >= 0),
  -- The tables that would not let their rows go, with the code: what to look at if it never ends.
  last_refusal text,
  check (purge_after > removed_at),
  check (restored_at is null or erasing_at is null),
  check (erased_at is null or erasing_at is not null)
);
create index space_removals_owner_idx on private.space_removals (owner_ref)
  where restored_at is null and erased_at is null;
create index space_removals_due_idx on private.space_removals (purge_after)
  where restored_at is null and erased_at is null;
alter table private.space_removals enable row level security;
alter table private.space_removals force row level security;
revoke all on private.space_removals from public, anon, authenticated, service_role;

create function private.space_removal_term() returns interval
language sql immutable set search_path = '' as $$ select interval '7 days' $$;
revoke all on function private.space_removal_term() from public, anon, authenticated;

-- ---------------------------------------------------------------------------------------------
-- 2. Deleting. The checks are those of 20261224340000.
create or replace function public.delete_space(p_team uuid)
returns table (ok boolean)
language plpgsql
security definer
set search_path = ''
as $$
declare
  actor uuid := auth.uid();
  space_owner uuid;
  bound_tariff uuid;
  removed timestamptz := clock_timestamp();
begin
  if actor is null then
    raise exception 'AUTH_REQUIRED' using errcode = '28000';
  end if;
  -- Membership first, as `leave_team` does: a stranger cannot tell an existing space from none.
  if private.team_role(p_team, actor) is null then
    raise exception 'NOT_FOUND' using errcode = 'P0002';
  end if;

  select team.owner_id into space_owner
  from public.teams as team
  where team.id = p_team and team.status = 'active'
  for update;
  if space_owner is null then
    raise exception 'NOT_FOUND' using errcode = 'P0002';
  end if;
  if space_owner <> actor then
    raise exception 'PERMISSION_DENIED' using errcode = '42501';
  end if;
  -- Other people's work is in it: the space is theirs to keep, under a new owner.
  if exists (
    select 1 from public.team_members as member
    where member.team_id = p_team and member.status = 'active' and member.user_id <> actor
  ) then
    raise exception 'OWNER_TRANSFER_REQUIRED' using errcode = '42501';
  end if;

  perform private.record_team_audit(p_team, actor, 'team.deleted', '{}'::jsonb, 'succeeded', null);

  update public.teams as team set status = 'archived' where team.id = p_team;

  -- The gate is closed now: a catalog the updater was keeping on a schedule is paused.
  perform private.apply_tariff_pauses(p_team);

  -- A live paid tariff goes back to its owner, for the next space they create.
  update public.space_tariffs as tariff
     set team_id = null, updated_at = clock_timestamp()
   where tariff.team_id = p_team and tariff.revoked_at is null
     and tariff.ends_on >= private.kyiv_today()
  returning tariff.id into bound_tariff;

  insert into private.space_removals (team_ref, owner_ref, tariff_ref, removed_at, purge_after)
  values (p_team, actor, bound_tariff, removed, removed + private.space_removal_term())
  on conflict (team_ref) do update set
    owner_ref = excluded.owner_ref, tariff_ref = excluded.tariff_ref, removed_at = excluded.removed_at,
    purge_after = excluded.purge_after, restored_at = null;

  return query select true;
end;
$$;

-- ---------------------------------------------------------------------------------------------
-- 3. Coming back, whole. Only the owner, only while the seven days last.
create function public.restore_space(p_team uuid)
returns table (ok boolean)
language plpgsql
security definer
set search_path = ''
as $$
declare
  actor uuid := auth.uid();
  removal private.space_removals;
  is_r2 boolean;
  tariff uuid;
  seats integer;
begin
  if not private.team_profile_active(actor) then
    raise exception 'AUTH_REQUIRED' using errcode = '28000';
  end if;
  perform private.claim_space_tariffs(actor);
  -- The locks creating a space takes: the limit and the waiting plan are counted once.
  perform pg_advisory_xact_lock(hashtextextended('space-create:' || actor::text, 0));
  perform pg_advisory_xact_lock(hashtextextended(actor::text, 0));

  -- The team before its row here: the order deleting and erasing take them in.
  select team.storage_backend = 'r2' into is_r2 from public.teams as team
   where team.id = p_team and team.owner_id = actor and team.status = 'archived'
   for update;
  if is_r2 is null then
    raise exception 'NOT_FOUND' using errcode = 'P0002';
  end if;
  select * into removal from private.space_removals as r
   where r.team_ref = p_team and r.owner_ref = actor and r.restored_at is null
     and r.erasing_at is null and r.purge_after > clock_timestamp()
   for update;
  if removal.team_ref is null then
    raise exception 'NOT_FOUND' using errcode = 'P0002';
  end if;
  if is_r2 and private.r2_spaces_owned(actor) >= private.r2_space_limit(actor) then
    raise exception 'SPACE_LIMIT_REACHED' using errcode = 'P0001';
  end if;

  -- Its own plan if that still waits, or any other that does, as a new space would take. Its own
  -- that ended meanwhile comes back too: the space then says so, as it would have here.
  if not exists (select 1 from public.space_tariffs as t where t.team_id = p_team and t.revoked_at is null) then
    select t.id, plan.base_seats + t.extra_seats into tariff, seats
      from public.space_tariffs as t join public.tariff_plans as plan on plan.code = t.plan_code
     where t.owner_id = actor and t.team_id is null and t.revoked_at is null
       and (t.id = removal.tariff_ref or t.ends_on >= private.kyiv_today())
     order by t.ends_on >= private.kyiv_today() desc,
              plan.base_seats + t.extra_seats >= private.team_seats_used(p_team) desc,
              t.id is not distinct from removal.tariff_ref desc, t.ends_on, t.created_at
     limit 1 for update of t;
  end if;

  update public.teams as team set status = 'active' where team.id = p_team;
  if tariff is not null then
    -- Its owner was alone in it, so only invitations nobody answered can be too many for a smaller
    -- plan. The space opens; those can be sent again.
    if seats < private.team_seats_used(p_team) then
      update public.team_invitations as i set state = 'revoked', responded_at = clock_timestamp(), updated_at = clock_timestamp()
       where i.team_id = p_team and i.state = 'pending';
    end if;
    update public.space_tariffs as t
       set team_id = p_team, bound_at = clock_timestamp(), updated_at = clock_timestamp()
     where t.id = tariff;
    insert into public.space_tariff_events (tariff_id, team_id, actor_id, kind, after)
    values (tariff, p_team, actor, 'bound', jsonb_build_object('teamId', p_team));
  end if;
  update private.space_removals as r set restored_at = clock_timestamp() where r.team_ref = p_team;

  -- What was in the space's own trash waited for nobody meanwhile: its seven days go on from here.
  update public.team_materials as material
     set trashed_at = material.trashed_at + (clock_timestamp() - removal.removed_at)
   where material.team_id = p_team and material.lifecycle = 'trashed'
     and material.trashed_at <= removal.removed_at;

  perform private.restore_tariff_catalog_schedules(p_team);
  perform private.record_team_audit(p_team, actor, 'team.restored', '{}'::jsonb, 'succeeded', null);
  return query select true;
end;
$$;
revoke all on function public.restore_space(uuid) from public, anon;
grant execute on function public.restore_space(uuid) to authenticated;

-- What its owner can still bring back.
create function public.list_removed_spaces()
returns table (id uuid, name text, removed_at timestamptz, purge_after timestamptz)
language sql
stable
security definer
set search_path = ''
as $$
  select team.id, team.name, r.removed_at, r.purge_after
  from private.space_removals as r
  join public.teams as team on team.id = r.team_ref and team.owner_id = r.owner_ref and team.status = 'archived'
  where r.owner_ref = auth.uid() and private.team_profile_active(auth.uid())
    and r.restored_at is null and r.erasing_at is null and r.purge_after > clock_timestamp()
  order by r.removed_at desc;
$$;
revoke all on function public.list_removed_spaces() from public, anon;
grant execute on function public.list_removed_spaces() to authenticated;

-- ---------------------------------------------------------------------------------------------
-- 4. The window says until when, so the preview does. A space in the trash keeps its own trash:
--    expiring it would take from a space that may come back.
do $bodies$
declare
  d text := pg_catalog.pg_get_functiondef('public.get_space_removal_preview(uuid)'::regprocedure);
  mark text := '''role'', actor_role,
    ''otherMembers''';
  r2_trash text := 'where team.storage_backend = ''r2'' and material.connection_id is null and material.lifecycle = ''trashed''';
  fn regprocedure;
begin
  if pg_catalog.array_length(pg_catalog.string_to_array(d, mark), 1) <> 2 then
    raise exception 'get_space_removal_preview is not the body this migration knows';
  end if;
  execute pg_catalog.replace(d, mark, '''role'', actor_role,
    ''purgeAfter'', clock_timestamp() + private.space_removal_term(),
    ''otherMembers''');
  foreach fn in array array['public.service_expire_space_trash(integer)'::regprocedure,
                            'private.space_storage_sweeper_has_work()'::regprocedure] loop
    d := pg_catalog.pg_get_functiondef(fn);
    if pg_catalog.array_length(pg_catalog.string_to_array(d, r2_trash), 1) <> 2 then
      raise exception '% is not the body this migration knows', fn;
    end if;
    execute pg_catalog.replace(d, r2_trash, 'where team.storage_backend = ''r2'' and team.status = ''active''
        and material.connection_id is null and material.lifecycle = ''trashed''');
  end loop;
end $bodies$;

commit;
