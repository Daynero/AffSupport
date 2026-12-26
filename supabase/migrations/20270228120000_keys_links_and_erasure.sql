-- Three things a member could take or destroy beyond what they were given.
--
--   * A 2FA key of a social account went to everybody who may look at the space, and kept working
--     after they left it. The code is now worked out here; the key goes only to those who manage
--     the accounts ("edit"), one account at a time.
--   * "Copy link" handed the file itself to a member without "Download". Issuing a link asks for
--     "Download" now. Links already issued keep working.
--   * An editor, whose role is described as "without deleting", erased social accounts, their
--     agents and tags for good. Erasing asks for "Delete". An editor archives accounts, as before,
--     and removes a tag with a way back.
--
-- Stored keys are not touched. Signatures and grants of the existing functions are unchanged. A
-- page open since before this keeps working: an editor's is as it was, others lose the code button
-- until they reload. Reverse steps are in ROLLBACK.md.
begin;
set local lock_timeout = '1900ms';

-- 1. The key stays here, the code goes out ---------------------------------------------------

-- RFC 6238 with what every service issues: SHA-1, thirty seconds, six digits. The same arithmetic
-- as packages/shared/src/totp.ts.
create or replace function private.totp_code(p_secret text, p_at timestamptz)
returns text
language plpgsql
immutable
set search_path = ''
as $$
declare
  alphabet constant text := 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';
  key bytea := ''::bytea;
  digest bytea;
  value integer := 0;
  bits integer := 0;
  digit integer;
  start integer;
begin
  for place in 1..char_length(p_secret) loop
    digit := strpos(alphabet, substr(p_secret, place, 1)) - 1;
    if digit < 0 then raise exception 'TWO_FACTOR_SECRET_INVALID' using errcode = '22023'; end if;
    value := (value << 5) | digit;
    bits := bits + 5;
    if bits >= 8 then
      bits := bits - 8;
      key := key || set_byte('\x00'::bytea, 0, (value >> bits) & 255);
      value := value & ((1 << bits) - 1);
    end if;
  end loop;
  digest := extensions.hmac(
    int8send(floor(extract(epoch from p_at) / 30)::bigint), key, 'sha1'
  );
  start := get_byte(digest, length(digest) - 1) & 15;
  return lpad((
    (
      ((get_byte(digest, start) & 127) << 24)
      | (get_byte(digest, start + 1) << 16)
      | (get_byte(digest, start + 2) << 8)
      | get_byte(digest, start + 3)
    ) % 1000000
  )::text, 6, '0');
end;
$$;

revoke all on function private.totp_code(text, timestamptz)
from public, anon, authenticated, service_role;

-- Which accounts have a key at all: where the code button is drawn.
create or replace function public.list_team_account_two_factor_accounts(p_team uuid)
returns table (account_id uuid)
language plpgsql
stable
security definer
set search_path = ''
as $$
begin
  if auth.uid() is null or not private.can(p_team, 'view', auth.uid()) then
    raise exception 'PERMISSION_DENIED' using errcode = '42501';
  end if;
  return query
  select account.id
  from private.team_account_two_factor as credential
  join public.team_accounts as account on account.id = credential.account_id
  where account.team_id = p_team
  order by account.created_at, account.id;
end;
$$;

create or replace function public.get_team_account_two_factor_code(p_team uuid, p_account uuid)
returns table (code text, expires_in_ms integer)
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  asked_at timestamptz := clock_timestamp();
  stored text;
begin
  if auth.uid() is null or not private.can(p_team, 'view', auth.uid()) then
    raise exception 'PERMISSION_DENIED' using errcode = '42501';
  end if;
  select decrypted.decrypted_secret into stored
  from private.team_account_two_factor as credential
  join public.team_accounts as account on account.id = credential.account_id
  join vault.decrypted_secrets as decrypted on decrypted.id = credential.vault_secret_id
  where account.id = p_account and account.team_id = p_team;
  if stored is null then
    raise exception 'NOT_FOUND' using errcode = 'P0002';
  end if;
  return query select
    private.totp_code(stored, asked_at),
    30000 - (floor(extract(epoch from asked_at) * 1000)::bigint % 30000)::integer;
end;
$$;

-- The key itself, for the field where it is changed. No key is an answer, not an error.
create or replace function public.get_team_account_two_factor_seed(p_team uuid, p_account uuid)
returns text
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  stored text;
begin
  if auth.uid() is null or not private.can(p_team, 'edit', auth.uid()) then
    raise exception 'PERMISSION_DENIED' using errcode = '42501';
  end if;
  if not exists (
    select 1 from public.team_accounts as account
    where account.id = p_account and account.team_id = p_team
  ) then
    raise exception 'NOT_FOUND' using errcode = 'P0002';
  end if;
  select decrypted.decrypted_secret into stored
  from private.team_account_two_factor as credential
  join vault.decrypted_secrets as decrypted on decrypted.id = credential.vault_secret_id
  where credential.account_id = p_account;
  return stored;
end;
$$;

revoke all on function public.list_team_account_two_factor_accounts(uuid)
from public, anon, authenticated, service_role;
grant execute on function public.list_team_account_two_factor_accounts(uuid) to authenticated;
revoke all on function public.get_team_account_two_factor_code(uuid, uuid)
from public, anon, authenticated, service_role;
grant execute on function public.get_team_account_two_factor_code(uuid, uuid) to authenticated;
revoke all on function public.get_team_account_two_factor_seed(uuid, uuid)
from public, anon, authenticated, service_role;
grant execute on function public.get_team_account_two_factor_seed(uuid, uuid) to authenticated;

-- Pages open since before this ask for every key at once, on every read of the accounts. An error
-- would take the whole list away from a viewer, so they get no keys instead.
create or replace function public.list_team_account_two_factor_seeds(p_team uuid)
returns table (account_id uuid, secret text)
language plpgsql stable security definer set search_path = '' as $$
begin
  if auth.uid() is null or not private.can(p_team, 'view', auth.uid()) then
    raise exception 'PERMISSION_DENIED' using errcode = '42501';
  end if;
  if not private.can(p_team, 'edit', auth.uid()) then
    return;
  end if;
  return query
  select account.id, decrypted.decrypted_secret
  from private.team_account_two_factor credential
  join public.team_accounts account on account.id = credential.account_id
  join vault.decrypted_secrets decrypted on decrypted.id = credential.vault_secret_id
  where account.team_id = p_team
  order by account.created_at, account.id;
end;
$$;

-- 2. A link is the file ----------------------------------------------------------------------

-- Anyone holding it saves the file, so it takes the same permission as saving it.
create or replace function public.space_share_link_get_or_create(p_team uuid, p_material uuid) returns text
language plpgsql security definer set search_path = '' as $$
declare
  v_actor uuid := auth.uid();
  v_token text;
begin
  if v_actor is null or not private.team_profile_active(v_actor)
     or not private.can(p_team, 'download', v_actor) then
    raise exception 'FORBIDDEN' using errcode = '42501';
  end if;
  if not exists (
    select 1
    from public.teams team
    join public.team_materials material on material.team_id = team.id
    join public.space_objects object on object.id = material.space_object_id and object.team_id = team.id
    where team.id = p_team and team.status = 'active' and team.storage_backend = 'r2'
      and material.id = p_material and material.kind <> 'folder'
      and material.lifecycle = 'active'
      and object.kind = 'original' and object.state = 'committed'
  ) then
    raise exception 'NOT_FOUND' using errcode = 'P0002';
  end if;
  select link.token into v_token from public.space_share_links link
  where link.material_id = p_material and link.revoked_at is null;
  if v_token is not null then
    return v_token;
  end if;
  insert into public.space_share_links (team_id, material_id, token, created_by)
  values (
    p_team, p_material,
    translate(rtrim(encode(extensions.gen_random_bytes(32), 'base64'), '='), '+/', '-_'),
    v_actor
  )
  on conflict (material_id) where revoked_at is null do nothing
  returning token into v_token;
  if v_token is null then
    select link.token into v_token from public.space_share_links link
    where link.material_id = p_material and link.revoked_at is null;
  end if;
  return v_token;
end;
$$;

-- 3. Erasing takes "Delete" ------------------------------------------------------------------

-- Both bodies are the live ones: 20261202142000 put the lock first.
create or replace function public.delete_team_account(p_team uuid, p_account uuid)
returns table (ok boolean)
language plpgsql
security definer
set search_path = ''
as $$
declare
  actor uuid := auth.uid();
begin
  perform private.account_workspace_lock(p_team, auth.uid());
  if actor is null or not private.can(p_team, 'delete', actor) then
    raise exception 'PERMISSION_DENIED' using errcode = '42501';
  end if;
  if not exists (
    select 1 from public.team_accounts as account
    where account.id = p_account and account.team_id = p_team
  ) then
    raise exception 'NOT_FOUND' using errcode = 'P0002';
  end if;

  delete from public.team_accounts as account
  where account.id = p_account and account.team_id = p_team;
  return query select true;
end;
$$;

create or replace function public.delete_team_account_agent(p_team uuid, p_agent uuid)
returns table (ok boolean)
language plpgsql
security definer
set search_path = ''
as $$
declare
  actor uuid := auth.uid();
begin
  perform private.account_workspace_lock(p_team, auth.uid());
  if actor is null or not private.can(p_team, 'delete', actor) then
    raise exception 'PERMISSION_DENIED' using errcode = '42501';
  end if;
  if not exists (
    select 1 from public.team_account_agents as agent
    where agent.id = p_agent and agent.team_id = p_team
  ) then
    raise exception 'NOT_FOUND' using errcode = 'P0002';
  end if;

  delete from public.team_account_agents as agent
  where agent.id = p_agent and agent.team_id = p_team;
  return query select true;
end;
$$;

-- 4. A tag comes off with a way back ---------------------------------------------------------

-- A removed tag leaves team_labels, so every list, filter and copy goes on without knowing of it.
-- What it was on is kept beside it. Not named team_*: a removed tag is no reference to a file, and
-- must not keep one from the cleanup of attachments.
create table if not exists private.removed_labels (
  label_id uuid primary key,
  team_id uuid not null references public.teams(id) on delete cascade,
  scope text not null,
  name text not null,
  color text not null,
  created_by uuid not null,
  created_at timestamptz not null,
  carriers uuid[] not null default '{}',
  removed_by uuid not null,
  removed_at timestamptz not null default clock_timestamp()
);
create index if not exists removed_labels_team_idx on private.removed_labels (team_id, scope, removed_at desc);
alter table private.removed_labels enable row level security;
alter table private.removed_labels force row level security;
revoke all on table private.removed_labels from public, anon, authenticated, service_role;

create or replace function public.delete_team_label(p_team uuid, p_label uuid)
returns table (ok boolean)
language plpgsql
security definer
set search_path = ''
as $$
declare
  actor uuid := auth.uid();
  label_row public.team_labels%rowtype;
begin
  if actor is null or not private.can(p_team, 'edit', actor) then
    raise exception 'PERMISSION_DENIED' using errcode = '42501';
  end if;
  -- Nothing can be tagged with it from here on, so what is read next is all there is.
  select label.* into label_row
  from public.team_labels as label
  where label.id = p_label and label.team_id = p_team
  for update;
  if label_row.id is null then
    raise exception 'NOT_FOUND' using errcode = 'P0002';
  end if;

  insert into private.removed_labels
    (label_id, team_id, scope, name, color, created_by, created_at, carriers, removed_by)
  values (
    label_row.id, p_team, label_row.scope, label_row.name, label_row.color,
    label_row.created_by, label_row.created_at,
    case label_row.scope
      when 'task' then array(
        select link.task_id from public.team_task_label_links as link where link.label_id = p_label
      )
      when 'agent' then array(
        select link.agent_row_id from public.team_agent_labels as link where link.label_id = p_label
      )
      else array(
        select link.material_id from public.team_material_label_links as link
        where link.label_id = p_label
      )
    end,
    actor
  );
  delete from public.team_labels as label
  where label.id = p_label and label.team_id = p_team;
  return query select true;
end;
$$;

create or replace function public.list_removed_team_labels(p_team uuid, p_scope text default 'task')
returns table (id uuid, name text, color text, usage_count bigint, removed_at timestamptz)
language plpgsql
stable
security definer
set search_path = ''
as $$
begin
  if auth.uid() is null or not private.can(p_team, 'edit', auth.uid()) then
    raise exception 'PERMISSION_DENIED' using errcode = '42501';
  end if;
  return query
  select removed.label_id, removed.name, removed.color,
         cardinality(removed.carriers)::bigint, removed.removed_at
  from private.removed_labels as removed
  where removed.team_id = p_team and removed.scope = p_scope
  order by removed.removed_at desc, removed.label_id
  limit 100;
end;
$$;

-- The same tag, on everything it was on that is still there.
create or replace function public.restore_team_label(p_team uuid, p_label uuid)
returns table (ok boolean)
language plpgsql
security definer
set search_path = ''
as $$
declare
  actor uuid := auth.uid();
  kept private.removed_labels%rowtype;
begin
  if actor is null or not private.can(p_team, 'edit', actor) then
    raise exception 'PERMISSION_DENIED' using errcode = '42501';
  end if;
  select removed.* into kept
  from private.removed_labels as removed
  where removed.label_id = p_label and removed.team_id = p_team
  for update;
  if kept.label_id is null then
    raise exception 'NOT_FOUND' using errcode = 'P0002';
  end if;
  if (select count(*) from public.team_labels as existing
      where existing.team_id = p_team and existing.scope = kept.scope) >= 60 then
    raise exception 'WRONG_STATE' using errcode = '23514';
  end if;
  if exists (
    select 1 from public.team_labels as existing
    where existing.team_id = p_team and existing.scope = kept.scope
      and lower(existing.name) = lower(kept.name)
  ) then
    raise exception 'NAME_CONFLICT' using errcode = '23505';
  end if;

  -- The carriers first, then the space's signal the inserts below raise: whoever deletes a task
  -- takes them in that order. Deleting a social account raises the signal before it reaches its ad
  -- accounts, so for those the accounts' own lock comes first, as in every change to them.
  if kept.scope = 'task' then
    perform 1 from public.team_tasks as task
    where task.team_id = p_team and task.id = any(kept.carriers) order by task.id for key share;
  elsif kept.scope = 'agent' then
    perform private.account_workspace_lock(p_team, actor);
    perform 1 from public.team_account_agents as agent
    where agent.team_id = p_team and agent.id = any(kept.carriers) order by agent.id for key share;
  end if;

  insert into public.team_labels (id, team_id, created_by, name, color, scope, created_at)
  values (
    kept.label_id, p_team,
    -- Its author's account may be gone since; the row needs somebody.
    coalesce((select person.id from auth.users as person where person.id = kept.created_by), actor),
    kept.name, kept.color, kept.scope, kept.created_at
  );
  if kept.scope = 'task' then
    insert into public.team_task_label_links (team_id, task_id, label_id, attached_by)
    select p_team, task.id, kept.label_id, actor
    from public.team_tasks as task
    where task.team_id = p_team and task.id = any(kept.carriers);
  elsif kept.scope = 'agent' then
    insert into public.team_agent_labels (team_id, agent_row_id, label_id, attached_by)
    select p_team, agent.id, kept.label_id, actor
    from public.team_account_agents as agent
    where agent.team_id = p_team and agent.id = any(kept.carriers);
  else
    insert into public.team_material_label_links (team_id, material_id, label_id, attached_by)
    select p_team, material.id, kept.label_id, actor
    from public.team_materials as material
    where material.team_id = p_team and material.id = any(kept.carriers)
      -- A file being erased right now takes no new tag, and must not hold back the rest.
      and not exists (
        select 1 from private.task_attachment_cleanup as cleanup
        where cleanup.material_id = material.id and cleanup.state = 'claimed'
      )
    order by material.id;
  end if;
  delete from private.removed_labels as removed where removed.label_id = kept.label_id;
  return query select true;
end;
$$;

create or replace function public.erase_removed_team_label(p_team uuid, p_label uuid)
returns table (ok boolean)
language plpgsql
security definer
set search_path = ''
as $$
begin
  if auth.uid() is null or not private.can(p_team, 'delete', auth.uid()) then
    raise exception 'PERMISSION_DENIED' using errcode = '42501';
  end if;
  delete from private.removed_labels as removed
  where removed.label_id = p_label and removed.team_id = p_team;
  if not found then
    raise exception 'NOT_FOUND' using errcode = 'P0002';
  end if;
  return query select true;
end;
$$;

revoke all on function public.list_removed_team_labels(uuid, text)
from public, anon, authenticated, service_role;
grant execute on function public.list_removed_team_labels(uuid, text) to authenticated;
revoke all on function public.restore_team_label(uuid, uuid)
from public, anon, authenticated, service_role;
grant execute on function public.restore_team_label(uuid, uuid) to authenticated;
revoke all on function public.erase_removed_team_label(uuid, uuid)
from public, anon, authenticated, service_role;
grant execute on function public.erase_removed_team_label(uuid, uuid) to authenticated;

commit;
