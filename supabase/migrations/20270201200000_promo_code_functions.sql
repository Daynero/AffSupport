-- 093 W4+W5 (2/3): activating a promo code without an administrator, recording the source of a
-- person, and the administrator's list of codes.
--
-- The one thing a person controls is the text of the code. The plan, the number of days, the
-- bonus and the seats all come from the code's row; nothing else is read from the caller.
--
-- A refusal is an ANSWER ({ ok: false, code }), not an exception: an exception would roll back
-- the failed attempt that the limit of five an hour counts. Real faults (no session, no
-- confirmed address) still raise.

-- ---------------------------------------------------------------------------------------------
-- Helpers (private; nobody calls them directly).

-- Records a failed attempt and answers with its stable code.
create function private.promo_reject(p_user uuid, p_code text)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
begin
  insert into public.promo_attempts (user_id, reason) values (p_user, p_code);
  return jsonb_build_object('ok', false, 'code', p_code);
end;
$$;

create function private.promo_code_json(p_code public.promo_codes)
returns jsonb
language sql
stable
security definer
set search_path = ''
as $$
  select jsonb_build_object(
    'id', p_code.id,
    'code', p_code.code,
    'planCode', p_code.plan_code,
    'days', p_code.days,
    'thenPlanCode', p_code.then_plan_code,
    'thenDays', p_code.then_days,
    'bonusCredits', p_code.bonus_credits,
    'maxRedemptions', p_code.max_redemptions,
    'expiresAt', to_jsonb(p_code.expires_at),
    'ownerLabel', p_code.owner_label,
    'active', p_code.active,
    'createdAt', to_jsonb(p_code.created_at),
    'redemptions', (select count(*) from public.promo_redemptions as r where r.code_id = p_code.id),
    'activeNow', (
      select count(distinct r.user_id)
      from public.promo_redemptions as r
      where r.code_id = p_code.id
        and exists (
          select 1 from public.space_tariffs as t
          where t.owner_id = r.user_id
            and (t.revoked_at is null or t.revoked_at > private.tariff_now())
            and private.tariff_now() < private.kyiv_day_end(t.ends_on + 3)
        )
    )
  );
$$;

revoke all on function private.promo_reject(uuid, text) from public, anon, authenticated;
revoke all on function private.promo_code_json(public.promo_codes) from public, anon, authenticated;

-- ---------------------------------------------------------------------------------------------
-- The activation.

create function public.redeem_promo_code(p_code text)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  uid uuid := auth.uid();
  norm text := upper(btrim(coalesce(p_code, '')));
  email text;
  promo public.promo_codes%rowtype;
  new_plan public.tariff_plans%rowtype;
  existing public.space_tariffs%rowtype;
  tariff public.space_tariffs%rowtype;
  today date := private.kyiv_today();
  recent integer;
  stopped boolean;
  code_rank integer;
  existing_rank integer;
  team uuid;
  candidates integer;
  capacity integer;
  new_ends date;
  new_extra integer := 0;
  outcome text;
  was_allowed boolean := false;
  event_kind text;
begin
  if uid is null or not private.team_profile_active(uid) then
    raise exception 'PERMISSION_DENIED' using errcode = '42501';
  end if;
  email := private.team_confirmed_email(uid)::text;
  if email is null then
    raise exception 'PERMISSION_DENIED' using errcode = '42501';
  end if;

  -- Lock order is fixed: the person first, then the code. Two people on one code only meet on
  -- the code's row lock; one person on two codes is serialised by the first lock.
  perform pg_advisory_xact_lock(hashtextextended('promo_user:' || uid::text, 715));

  delete from public.promo_attempts where user_id = uid and created_at < now() - interval '1 day';
  select count(*) into recent from public.promo_attempts
  where user_id = uid and created_at > now() - interval '1 hour';
  if recent >= 5 then
    return jsonb_build_object('ok', false, 'code', 'PROMO_RATE_LIMITED');
  end if;

  if norm !~ '^[A-Z0-9]{4,24}$' then
    return private.promo_reject(uid, 'PROMO_NOT_FOUND');
  end if;
  select * into promo from public.promo_codes as c where c.code = norm for update;
  if promo.id is null then
    return private.promo_reject(uid, 'PROMO_NOT_FOUND');
  end if;
  select * into new_plan from public.tariff_plans as p where p.code = promo.plan_code and p.active;
  if not promo.active
     or (promo.expires_at is not null and promo.expires_at <= now())
     or new_plan.code is null
     or private.tariff_plan_rank(promo.plan_code) is null then
    return private.promo_reject(uid, 'PROMO_EXPIRED');
  end if;
  -- One account, one activation of a code; and one student code per account for all time.
  if exists (select 1 from public.promo_redemptions as r where r.code_id = promo.id and r.user_id = uid)
     or (promo.plan_code = 'student' and exists (
           select 1 from public.promo_redemptions as r
           join public.promo_codes as c on c.id = r.code_id
           where r.user_id = uid and c.plan_code = 'student')) then
    return private.promo_reject(uid, 'PROMO_ALREADY_USED');
  end if;
  if (select count(*) from public.promo_redemptions as r where r.code_id = promo.id) >= promo.max_redemptions then
    return private.promo_reject(uid, 'PROMO_EXHAUSTED');
  end if;

  perform private.claim_space_tariffs(uid);
  code_rank := private.tariff_plan_rank(promo.plan_code);

  select * into existing from public.space_tariffs as t
  where t.owner_id = uid and t.revoked_at is null
  order by t.ends_on desc, t.created_at desc
  limit 1
  for update;

  if existing.id is not null then
    stopped := existing.ends_on + 3 < today;
    -- A plan outside the four known ones is never replaced by a code.
    existing_rank := coalesce(private.tariff_plan_rank(existing.plan_code), 99);
    if not stopped and code_rank < existing_rank then
      -- The code is not spent: the refusal records an attempt, not a redemption.
      return private.promo_reject(uid, 'PROMO_LOWER_PLAN');
    end if;
    team := existing.team_id;
    if stopped then
      outcome := 'restarted';
      new_ends := today + promo.days;
      new_extra := 0;
      event_kind := 'extended';
    elsif code_rank > existing_rank then
      -- A paid (administrator's) tariff of another plan is never touched by a code, and a trial's
      -- remaining days are never converted into a higher plan: the code replaces the trial.
      if existing.source <> 'trial' then
        return private.promo_reject(uid, 'PROMO_HAS_PLAN');
      end if;
      outcome := 'upgraded';
      new_ends := today + promo.days;
      new_extra := 0;
      event_kind := 'updated';
    else
      outcome := 'extended';
      new_ends := greatest(existing.ends_on, today) + promo.days;
      new_extra := existing.extra_seats;
      event_kind := 'extended';
    end if;
    capacity := new_plan.base_seats + new_extra;
    if team is not null then
      if capacity < private.team_seats_used(team) then
        return private.promo_reject(uid, 'PROMO_SEATS_IN_USE');
      end if;
      was_allowed := private.team_workspace_allowed(team);
    end if;
    update public.space_tariffs as t
       set plan_code = new_plan.code,
           ends_on = new_ends,
           extra_seats = new_extra,
           external_ref = coalesce(t.external_ref, 'code:' || norm),
           updated_at = clock_timestamp()
     where t.id = existing.id
    returning * into tariff;
    insert into public.space_tariff_events (tariff_id, team_id, actor_id, kind, before, after)
    values (tariff.id, tariff.team_id, uid, event_kind,
            private.space_tariff_snapshot(existing),
            private.space_tariff_snapshot(tariff) || jsonb_build_object('promo', norm));
  else
    -- No live tariff. A person with exactly one space of their own and no tariff on it gets the
    -- tariff on that space; otherwise it waits for the space they create (the same path an
    -- administrator's grant to an address takes).
    select count(*), min(tm.id::text)::uuid into candidates, team
    from public.teams as tm
    where tm.owner_id = uid and tm.status = 'active'
      and not exists (select 1 from public.space_tariffs as o
                      where o.team_id = tm.id and o.revoked_at is null);
    if candidates <> 1 then
      team := null;
    elsif new_plan.base_seats < private.team_seats_used(team) then
      return private.promo_reject(uid, 'PROMO_SEATS_IN_USE');
    else
      was_allowed := private.team_workspace_allowed(team);
    end if;
    outcome := 'granted';
    insert into public.space_tariffs (
      owner_email, owner_id, team_id, plan_code, extra_seats, ends_on, source, external_ref,
      claimed_at, bound_at
    ) values (
      email, uid, team, new_plan.code, 0, today + promo.days, 'trial', 'code:' || norm,
      clock_timestamp(), case when team is not null then clock_timestamp() end
    ) returning * into tariff;
    insert into public.space_tariff_events (tariff_id, team_id, actor_id, kind, after)
    values (tariff.id, tariff.team_id, uid, 'granted',
            private.space_tariff_snapshot(tariff) || jsonb_build_object('promo', norm));
  end if;

  -- Bonus cells go the way an administrator's bonus does: a row in the bonus ledger, under the
  -- same per-person lock.
  if promo.bonus_credits is not null then
    perform pg_advisory_xact_lock(hashtextextended('ai_credits:' || uid::text, 0));
    insert into private.ai_credit_bonuses (user_id, amount, note)
    values (uid, promo.bonus_credits, 'promo ' || norm);
  end if;

  insert into public.promo_redemptions (code_id, user_id, plan_code, days, outcome, tariff_id, bonus_credits)
  values (promo.id, uid, new_plan.code, promo.days, outcome, tariff.id, promo.bonus_credits);

  insert into public.acquisition_sources (user_id, kind, value)
  values (uid, 'code', norm)
  on conflict (user_id) do nothing;

  perform private.after_space_tariff_change(tariff.team_id, was_allowed);

  return jsonb_build_object(
    'ok', true,
    'outcome', outcome,
    'planCode', tariff.plan_code,
    'endsOn', tariff.ends_on::text,
    'teamId', tariff.team_id,
    'bonusCredits', promo.bonus_credits
  );
end;
$$;

-- ---------------------------------------------------------------------------------------------
-- The source of a person: written once, never rewritten.

create function public.record_acquisition_source(p_kind text, p_value text)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  uid uuid := auth.uid();
  clean text := coalesce(btrim(p_value), '');
  written integer;
begin
  if uid is null then
    raise exception 'PERMISSION_DENIED' using errcode = '42501';
  end if;
  if p_kind is null or p_kind not in ('code', 'ref', 'src', 'direct') then
    raise exception 'INVALID_INPUT' using errcode = '22023';
  end if;
  if p_kind = 'direct' then
    clean := '';
  elsif clean !~ '^[A-Za-z0-9_-]{1,64}$' then
    raise exception 'INVALID_INPUT' using errcode = '22023';
  elsif p_kind = 'code' then
    clean := upper(clean);
  end if;
  insert into public.acquisition_sources (user_id, kind, value)
  values (uid, p_kind, clean)
  on conflict (user_id) do nothing;
  get diagnostics written = row_count;
  return jsonb_build_object('recorded', written > 0);
end;
$$;

-- ---------------------------------------------------------------------------------------------
-- Administrator.

create function public.admin_create_promo_code(
  p_code text,
  p_plan text,
  p_days integer,
  p_max_redemptions integer,
  p_expires_at timestamptz default null,
  p_owner_label text default null,
  p_bonus_credits integer default null,
  p_then_plan text default null,
  p_then_days integer default null
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  actor uuid := private.require_tariff_admin();
  norm text := upper(btrim(coalesce(p_code, '')));
  created public.promo_codes%rowtype;
begin
  if norm = '' then
    norm := upper(substr(md5(gen_random_uuid()::text), 1, 8));
  end if;
  if norm !~ '^[A-Z0-9]{4,24}$'
     or private.tariff_plan_rank(p_plan) is null
     or not exists (select 1 from public.tariff_plans as p where p.code = p_plan and p.active)
     or p_days is null or p_days not between 1 and 366
     or p_max_redemptions is null or p_max_redemptions not between 1 and 100000
     or (p_bonus_credits is not null and p_bonus_credits not between 1 and 100000)
     or (p_owner_label is not null and char_length(btrim(p_owner_label)) > 120)
     or (p_then_plan is null) <> (p_then_days is null)
     or (p_then_plan is not null and (
           private.tariff_plan_rank(p_then_plan) is null
           or p_then_days not between 1 and 366
           or not exists (select 1 from public.tariff_plans as p where p.code = p_then_plan and p.active))) then
    raise exception 'INVALID_INPUT' using errcode = '22023';
  end if;
  begin
    insert into public.promo_codes (
      code, plan_code, days, then_plan_code, then_days, bonus_credits, max_redemptions,
      expires_at, owner_label, created_by
    ) values (
      norm, p_plan, p_days, p_then_plan, p_then_days, p_bonus_credits, p_max_redemptions,
      p_expires_at, nullif(btrim(p_owner_label), ''), actor
    ) returning * into created;
  exception when unique_violation then
    raise exception 'PROMO_CODE_EXISTS' using errcode = 'P0001';
  end;
  return private.promo_code_json(created);
end;
$$;

create function public.admin_set_promo_code_active(p_id uuid, p_active boolean)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  updated public.promo_codes%rowtype;
begin
  perform private.require_tariff_admin();
  if p_active is null then
    raise exception 'INVALID_INPUT' using errcode = '22023';
  end if;
  update public.promo_codes as c
     set active = p_active, updated_at = clock_timestamp()
   where c.id = p_id
  returning * into updated;
  if updated.id is null then
    raise exception 'NOT_FOUND' using errcode = 'P0002';
  end if;
  return private.promo_code_json(updated);
end;
$$;

create function public.admin_list_promo_codes()
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
begin
  perform private.require_tariff_admin();
  return coalesce((
    select jsonb_agg(private.promo_code_json(c) order by c.created_at desc, c.id)
    from public.promo_codes as c
  ), '[]'::jsonb);
end;
$$;

-- Who activated one code, newest first.
create function public.admin_list_promo_redemptions(p_code uuid)
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
begin
  perform private.require_tariff_admin();
  return coalesce((
    select jsonb_agg(jsonb_build_object(
      'email', users.email,
      'at', to_jsonb(r.created_at),
      'outcome', r.outcome,
      'planCode', r.plan_code
    ) order by r.created_at desc)
    from (select * from public.promo_redemptions as x where x.code_id = p_code
          order by x.created_at desc limit 500) as r
    left join auth.users as users on users.id = r.user_id
  ), '[]'::jsonb);
end;
$$;

-- The source beside each tariff's owner in the tariffs list.
create function public.admin_list_acquisition_sources()
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
begin
  perform private.require_tariff_admin();
  return coalesce((
    select jsonb_agg(jsonb_build_object('ownerId', s.user_id, 'kind', s.kind, 'value', s.value))
    from public.acquisition_sources as s
    where exists (select 1 from public.space_tariffs as t where t.owner_id = s.user_id)
  ), '[]'::jsonb);
end;
$$;

revoke all on function public.redeem_promo_code(text) from public, anon;
revoke all on function public.record_acquisition_source(text, text) from public, anon;
revoke all on function public.admin_create_promo_code(text, text, integer, integer, timestamptz, text, integer, text, integer) from public, anon;
revoke all on function public.admin_set_promo_code_active(uuid, boolean) from public, anon;
revoke all on function public.admin_list_promo_codes() from public, anon;
revoke all on function public.admin_list_promo_redemptions(uuid) from public, anon;
revoke all on function public.admin_list_acquisition_sources() from public, anon;
grant execute on function public.redeem_promo_code(text) to authenticated;
grant execute on function public.record_acquisition_source(text, text) to authenticated;
grant execute on function public.admin_create_promo_code(text, text, integer, integer, timestamptz, text, integer, text, integer) to authenticated;
grant execute on function public.admin_set_promo_code_active(uuid, boolean) to authenticated;
grant execute on function public.admin_list_promo_codes() to authenticated;
grant execute on function public.admin_list_promo_redemptions(uuid) to authenticated;
grant execute on function public.admin_list_acquisition_sources() to authenticated;
