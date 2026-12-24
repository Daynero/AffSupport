-- О5: «Restore configuration» wrote an old version over the launch's settings, and what stood
-- there was gone: the history lists generated and hand-edited results, never a draft. The editor
-- now asks for the saved draft to be kept first, and lists what was kept as «Draft».
--
-- * private.launch_draft_snapshots holds the settings only (no result, no sources: those are
--   looked up again when a draft comes back). The newest 20 of a launch are kept; they go with it.
-- * keep_launch_draft keeps nothing that the history already shows: the settings of one of its 50
--   versions (list_launch_revisions), or a draft kept before (that one becomes the newest).
-- * list_launch_revisions is left alone: an editor opened before the release refuses a row kind it
--   does not know, so drafts come from a function of their own.
--
-- Additive; nothing existing is changed. ROLLBACK.md names the reverse step.

begin;

create table private.launch_draft_snapshots (
  id uuid primary key default gen_random_uuid(),
  team_id uuid not null,
  launch_id uuid not null,
  config jsonb not null check (jsonb_typeof(config) = 'object'),
  created_at timestamptz not null default clock_timestamp(),
  foreign key (launch_id, team_id) references public.team_launches (id, team_id) on delete cascade
);
create index launch_draft_snapshots_launch
  on private.launch_draft_snapshots (launch_id, created_at desc);
alter table private.launch_draft_snapshots enable row level security;
alter table private.launch_draft_snapshots force row level security;
revoke all on table private.launch_draft_snapshots from public, anon, authenticated;
create trigger task_cleanup_reference_fence
  before insert or update on private.launch_draft_snapshots
  for each row execute function private.guard_task_cleanup_reference();

create function public.keep_launch_draft(p_team uuid, p_launch uuid, p_notes boolean default false)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare l public.team_launches%rowtype; settings jsonb;
begin
  perform private.launch_access(p_team, 'edit');
  select * into l from public.team_launches
   where id = p_launch and team_id = p_team and archived_at is null for update;
  if not found then raise exception 'NOT_FOUND' using errcode = 'P0002'; end if;
  -- A restore leaves the notes alone, so a draft that differs in notes only is the same settings.
  -- p_notes: this one writes over them too, so they have to be in the history as they are.
  settings := case when p_notes then l.draft_config else l.draft_config - 'notes' end;
  if settings = '{}'::jsonb or exists (
    select 1 from (
      select v.config from public.team_launch_revisions v
       where v.team_id = p_team and v.launch_id = p_launch
       order by v.revision_no desc limit 50) r
     where case when p_notes then r.config else r.config - 'notes' end = settings
  ) then
    return jsonb_build_object('kept', false);
  end if;
  delete from private.launch_draft_snapshots s
   where s.launch_id = p_launch and s.config = l.draft_config;
  insert into private.launch_draft_snapshots (team_id, launch_id, config)
  values (p_team, p_launch, l.draft_config);
  delete from private.launch_draft_snapshots s
   where s.launch_id = p_launch and s.id not in (
     select k.id from private.launch_draft_snapshots k
      where k.launch_id = p_launch order by k.created_at desc, k.id limit 20);
  return jsonb_build_object('kept', true);
end $$;

create function public.list_launch_draft_snapshots(p_team uuid, p_launch uuid)
returns jsonb language plpgsql stable security definer set search_path = '' as $$
begin
  perform private.launch_access(p_team, 'view');
  if not exists (select 1 from public.team_launches where team_id = p_team and id = p_launch) then
    raise exception 'NOT_FOUND' using errcode = 'P0002';
  end if;
  return coalesce((
    select jsonb_agg(jsonb_build_object('id', s.id, 'createdAt', s.created_at, 'config', s.config)
                     order by s.created_at desc, s.id)
      from private.launch_draft_snapshots s
     where s.team_id = p_team and s.launch_id = p_launch), '[]'::jsonb);
end $$;

revoke all on function public.keep_launch_draft(uuid, uuid, boolean),
  public.list_launch_draft_snapshots(uuid, uuid) from public, anon;
grant execute on function public.keep_launch_draft(uuid, uuid, boolean),
  public.list_launch_draft_snapshots(uuid, uuid) to authenticated;

commit;
