-- The first list of a folder, a new token for a computer that has one, and the daily cleaning.

-- 1. The list ----------------------------------------------------------------------------------

-- One page of everything in the space, the trash included, by the key of a row and not by its number: a
-- number moves while the pages are read, the key does not. So the pages together are no picture of one
-- moment. They are made one by the changes after `cursor`, which every page repeats from the first:
--   a row that came or changed behind the reader has a newer number than the cursor;
--   a row erased meanwhile left a tombstone with a newer number, or, if that is cleaned too, the cursor is
--   too old: `expired`, start again.
-- One statement: the cursor of the first page and its rows come from one snapshot.
--   closed   the space is not opened
--   expired  the cursor of the first page leads nowhere any more
--   ok       `after`: the key to ask the next page with, null on the last one
set local lock_timeout = '1950ms';

create function private.space_folder_list(
  p_team uuid, p_after uuid, p_cursor bigint, p_limit integer default 1000
) returns jsonb
language sql volatile security definer set search_path = '' as $$
  with stream as (
    select s.epoch, s.seq, s.min_seq,
           p_cursor is null or p_cursor between s.min_seq and s.seq as reachable
      from private.space_folder_streams s where s.team_id = p_team and s.opened_at is not null
  ), page as materialized (
    select e.material_id, private.space_folder_item(e) as item
      from private.space_folder_entries e
     where e.team_id = p_team and e.state <> 'gone' and (p_after is null or e.material_id > p_after)
       and (select reachable from stream)
     order by e.material_id limit least(greatest(p_limit, 1), 1000)
  ), bounds as (
    select count(*) = least(greatest(p_limit, 1), 1000) as more,
           (array_agg(page.material_id order by page.material_id desc))[1] as last_id
      from page
  )
  select case
    when stream.seq is null then jsonb_build_object('kind', 'closed')
    when not stream.reachable then jsonb_build_object('kind', 'expired', 'epoch', stream.epoch, 'seq', stream.seq)
    else jsonb_build_object('kind', 'ok', 'epoch', stream.epoch, 'cursor', coalesce(p_cursor, stream.seq),
      'after', case when bounds.more then bounds.last_id end,
      'items', coalesce((select jsonb_agg(page.item order by page.material_id) from page), '[]'::jsonb)) end
    from bounds left join stream on true;
$$;

-- A page for a computer. `cursor` and `after` are those of the page before; neither for the first one. No
-- name of the channel here, only its hash: the name comes with the changes, which every list ends with.
-- `expiresAt` tells the computer when to ask for a new token, `mountId` is its name in a `rights` signal.
create function public.service_space_folder_snapshot(
  p_token_hash text, p_host_hash text, p_after uuid default null, p_cursor bigint default null,
  p_limit integer default 1000
) returns jsonb
language plpgsql volatile security definer set search_path = '' as $$
declare
  entered record;
  m private.space_folder_mounts%rowtype;
  v_page jsonb;
begin
  select * into entered from private.space_folder_enter(p_token_hash, p_host_hash);
  if entered.refusal is not null then return entered.refusal; end if;
  m := entered.mount;

  v_page := private.space_folder_list(m.team_id, p_after, p_cursor, p_limit);
  if v_page ->> 'kind' = 'closed' then return private.space_folder_closed_meanwhile(m.id); end if;
  return v_page || private.space_folder_role(m) || jsonb_build_object(
    'mountId', m.id, 'device', m.device, 'person', m.user_id, 'expiresAt', m.expires_at,
    'rootId', (select t.storage_root_material_id from public.teams t where t.id = m.team_id),
    'channelHash', (select private.space_folder_channel_hash(s.channel)
      from private.space_folder_streams s where s.team_id = m.team_id));
end;
$$;

-- 2. A new token -------------------------------------------------------------------------------

-- The computer makes the new token, keeps it, and only then sends its hash with the pass it has. The old
-- token works for ten more minutes, and the same request again, with either of the two, gets the same
-- answer: the first one may have been lost. TOKEN_USED: this pass was already renewed with another
-- token, or the new one belongs to something else.
--
-- A pass past its term is not renewed: the person signs in. A space that is not paid for does renew:
-- its folder stays, and a late payment must not end in a sign-in on every computer.
create function public.service_space_folder_renew(
  p_token_hash text, p_host_hash text, p_new_token_hash text
) returns jsonb
language plpgsql volatile security definer set search_path = '' as $$
declare
  m private.space_folder_mounts%rowtype;
  v_standing jsonb;
  v_answer text;
begin
  -- Two such requests at once, the second one a repeat: it waits here and finds the work done.
  select * into m from private.space_folder_mounts x
   where x.token_hash = p_token_hash or x.old_token_hash = p_token_hash for update;
  v_standing := private.space_folder_standing(m, p_host_hash, p_token_hash);
  if v_standing ->> 'kind' <> 'ok' then return v_standing; end if;
  v_answer := private.space_folder_allowed(m.team_id, m.user_id);
  if v_answer in ('RIGHT_LOST', 'FOLDER_OFF') then
    return private.space_folder_over(m.team_id, 'refused', v_answer);
  end if;

  if m.token_hash <> p_new_token_hash then
    if m.token_hash <> p_token_hash or exists (
      select 1 from private.space_folder_mounts x
       where x.token_hash = p_new_token_hash or x.old_token_hash = p_new_token_hash) then
      return jsonb_build_object('kind', 'refused', 'reason', 'TOKEN_USED');
    end if;
    update private.space_folder_mounts x set
      token_hash = p_new_token_hash, old_token_hash = p_token_hash,
      old_token_until = now() + interval '10 minutes', expires_at = now() + interval '90 days'
     where x.id = m.id returning * into m;
  end if;
  return jsonb_build_object('kind', 'ok', 'expiresAt', m.expires_at,
    'channelHash', (select private.space_folder_channel_hash(s.channel)
      from private.space_folder_streams s where s.team_id = m.team_id));
end;
$$;

-- 3. The daily cleaning ------------------------------------------------------------------------

-- One space, under the lock of its stream row, which the caller has. True when there is nothing left to
-- do today.
--   * a computer 30 days past its term falls asleep: it stays `active`, but nobody sends a signal for it;
--   * tombstones, remembered requests and uploads older than 30 days go, a portion of each at a time;
--   * a space that nobody has had as a folder for 30 days gives its copy of the tree back.
create function private.space_folder_clean_space(p_team uuid, p_portion integer) returns boolean
language plpgsql volatile security definer set search_path = '' as $$
declare
  v_asleep integer;
  v_forgotten integer;
  v_sent integer;
begin
  update private.space_folder_mounts m set asleep_at = now()
   where m.team_id = p_team and m.state = 'active' and m.asleep_at is null
     and m.expires_at < now() - interval '30 days';
  get diagnostics v_asleep = row_count;
  if v_asleep > 0 then
    update private.space_folder_streams s set mounts = s.mounts - v_asleep where s.team_id = p_team;
  end if;

  delete from private.space_folder_ops o where o.team_id = p_team and (o.device, o.op) in (
    select old.device, old.op from private.space_folder_ops old
     where old.team_id = p_team and old.created_at < now() - interval '30 days'
     order by old.created_at limit p_portion);
  get diagnostics v_forgotten = row_count;
  delete from private.space_folder_uploads u where u.id in (
    select old.id from private.space_folder_uploads old
     where old.team_id = p_team and old.started_at < now() - interval '30 days'
     order by old.started_at limit p_portion);
  get diagnostics v_sent = row_count;
  if greatest(v_forgotten, v_sent,
      private.space_folder_purge(p_team, now() - interval '30 days', p_portion)) >= p_portion then
    return false;
  end if;

  if exists (
    select 1 from private.space_folder_streams s
     where s.team_id = p_team and s.mounts = 0 and s.opened_at < now() - interval '30 days')
     and not exists (
    select 1 from private.space_folder_mounts m
     where m.team_id = p_team and greatest(m.closed_at, m.asleep_at) >= now() - interval '30 days') then
    return private.space_folder_retire(p_team) <> 'busy';
  end if;
  return true;
end;
$$;

-- One run of the cleaning: the opened spaces it has not been to today, fifty at most and not longer than a
-- second, because it holds their stream rows until it ends and whoever changes such a space waits. A space
-- that is being changed right now is left for the next run. Without opened spaces this is two empty
-- searches. Answers how many spaces it has finished with.
create function private.space_folder_clean(p_portion integer default 5000) returns integer
language plpgsql volatile security definer set search_path = '' as $$
declare
  v_team uuid;
  v_done boolean;
  v_count integer := 0;
begin
  for v_team in
    select s.team_id from private.space_folder_streams s
     where s.opened_at is not null and s.cleaned_at < now() - interval '20 hours'
     order by s.cleaned_at limit 50 for update skip locked
  loop
    begin
      v_done := private.space_folder_clean_space(v_team, p_portion);
    exception when others then
      -- One space with a fault does not keep the others dirty; it is tried again tomorrow.
      raise warning 'space folder cleaning of %: % %', v_team, sqlstate, sqlerrm;
      v_done := true;
    end;
    if v_done then
      update private.space_folder_streams s set cleaned_at = now() where s.team_id = v_team;
      v_count := v_count + 1;
    end if;
    exit when pg_catalog.clock_timestamp() > now() + interval '1 second';
  end loop;

  -- A computer that wakes up within 400 days of its closing still hears why its folder is over. Longer than
  -- that it is only "sign in again", closed or asleep, so the row can go. Not while the computer knows the
  -- name the channel has now: without the row nobody would change that name when its person loses the right.
  delete from private.space_folder_mounts m where m.id in (
    select old.id from private.space_folder_mounts old
     where coalesce(old.closed_at, old.asleep_at) < now() - interval '400 days'
       and not exists (
         select 1 from private.space_folder_streams s
          where s.team_id = old.team_id and s.channel_epoch = old.channel_epoch)
     limit 1000 for update skip locked);
  return v_count;
end;
$$;

revoke all on function
  private.space_folder_list(uuid, uuid, bigint, integer),
  private.space_folder_clean_space(uuid, integer),
  private.space_folder_clean(integer),
  public.service_space_folder_snapshot(text, text, uuid, bigint, integer),
  public.service_space_folder_renew(text, text, text)
from public, anon, authenticated, service_role;
grant execute on function
  public.service_space_folder_snapshot(text, text, uuid, bigint, integer),
  public.service_space_folder_renew(text, text, text)
to service_role;

-- Sixty short runs in one quiet hour, not one long run: each gives the stream rows back when it ends.
do $cron$
begin
  if exists (select 1 from pg_catalog.pg_namespace where nspname = 'cron') then
    perform cron.schedule('soty-space-folder-cleaning', '* 2 * * *', 'select private.space_folder_clean()');
  end if;
end;
$cron$;
