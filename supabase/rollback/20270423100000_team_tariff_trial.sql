-- Takes 20270423100000 back. Every plan bought on the trial becomes what it was before it first.
-- `billing_invoices.trial` stays: without the mark those invoices would read as sales.
begin;
set local lock_timeout = '5s';

do $over$
declare person uuid;
begin
  update private.billing_settings as s set trial_enabled = false where s.id;
  for person in select t.user_id from private.billing_trials as t order by t.user_id loop
    perform private.trial_end(person, true);
  end loop;
end
$over$;

create or replace function pg_temp.trial_edit(p_function regprocedure, p_old text, p_new text, p_times integer default 1)
returns void language plpgsql as $$
declare
  body text := pg_get_functiondef(p_function);
begin
  if (length(body) - length(replace(body, p_old, ''))) <> length(p_old) * p_times then
    raise exception 'TEAM_TARIFF_PATCH_MISSING: % in %', left(p_old, 80), p_function;
  end if;
  execute replace(body, p_old, p_new);
end;
$$;

do $back$
begin
  perform pg_temp.trial_edit('private.tariff_payment_left(uuid)', '    if step.stood_days is not null then
      -- The plan stood still: the paid days that were ahead of it are ahead of it again.
      select array_agg(case when d >= step.stood_from then d + step.stood_days else d end order by i)
      into fell from unnest(fell) with ordinality as x(d, i);
      fell := coalesce(fell, ''{}'');
      had := step.until;
      continue;
    end if;

    -- Approving a Google account leaves its event without `before`: the event ahead of it knows the day.
    first_day :=',
    '    -- Approving a Google account leaves its event without `before`: the event ahead of it knows the day.
    first_day :=');
  perform pg_temp.trial_edit('private.tariff_payment_left(uuid)', 'row_number() over (order by p.created_at, p.id), null, null, null, null,',
    'row_number() over (order by p.created_at, p.id), null, null,');
  perform pg_temp.trial_edit('private.tariff_payment_left(uuid)', 'e.undone_at is null and e.after ? ''endsOn'' and not (e.after ? ''trial'')',
    'e.undone_at is null and e.after ? ''endsOn''');
  perform pg_temp.trial_edit('private.tariff_payment_left(uuid)', '           e.kind, (e.after ->> ''stoodDays'')::integer as stood_days, (e.after ->> ''stoodFrom'')::date as stood_from,
           e.after ? ''promo'' as promo,',
    '           e.kind, e.after ? ''promo'' as promo,');
  perform pg_temp.trial_edit('private.tariff_payment_days(uuid,date,boolean)', 'e.undone_at is null and not (e.after ? ''promo'') and not (e.after ?| array[''trial'', ''stoodDays''])',
    'e.undone_at is null and not (e.after ? ''promo'')');
  perform pg_temp.trial_edit('private.space_tariff_state(uuid,timestamptz)', 'where owner_admin.user_id = owner)
     and not private.trial_space(p_team) then',
    'where owner_admin.user_id = owner) then');
  perform pg_temp.trial_edit('private.team_buyer_limit(uuid)', 'where team.id = p_team and not private.trial_space(p_team))',
    'where team.id = p_team)');
  perform pg_temp.trial_edit('private.team_seat_limit(uuid)', 'where team.id = p_team and not private.trial_space(p_team)
',
    'where team.id = p_team
');
  perform pg_temp.trial_edit('private.team_pool_diagnosis(uuid)', 'private.billing_open_to((select tm.owner_id from public.teams as tm where tm.id = p_team))',
    'private.billing_is_open()');
  perform pg_temp.trial_edit('private.pool_plan(uuid)', 'and private.billing_open_to(live.owner_id)',
    'and private.billing_is_open()');
  perform pg_temp.trial_edit('private.pool_plan(uuid)', 'select tariff.id, plan.code, team.owner_id,',
    'select tariff.id, plan.code,');
  perform pg_temp.trial_edit('private.queue_tariff_notices(timestamptz)', 'where candidate.team_id is not null
      and not exists (select 1 from private.billing_trials as kept where kept.tariff_id = candidate.id)
',
    'where candidate.team_id is not null
');
  perform pg_temp.trial_edit('private.billing_switch_tariff(uuid)', 'if not exists (select 1 from private.billing_trials as kept where kept.tariff_id = tariff.id) then
    perform private.queue_space_tariff_letter(tariff.id, ''renewed'');
  end if;',
    'perform private.queue_space_tariff_letter(tariff.id, ''renewed'');');
  perform pg_temp.trial_edit('private.billing_switch_tariff(uuid)', 'private.space_tariff_snapshot(previous), private.space_tariff_snapshot(tariff)
            || case when exists (select 1 from private.billing_trials as kept where kept.tariff_id = tariff.id)
                 then jsonb_build_object(''trial'', true) else ''{}''::jsonb end);',
    'private.space_tariff_snapshot(previous), private.space_tariff_snapshot(tariff));');
  perform pg_temp.trial_edit('public.redeem_promo_code(text)', '    if exists (select 1 from private.billing_trials as kept where kept.tariff_id = existing.id) then
      return private.promo_reject(uid, ''PROMO_HAS_PLAN'');
    end if;
    -- A plan outside the four known ones is never replaced by a code.
',
    '    -- A plan outside the four known ones is never replaced by a code.
');
  perform pg_temp.trial_edit('private.billing_change(uuid,text,integer,integer,integer)', '  lost_days := case when private.billing_on_trial(tariff.owner_id)
      and not exists (select 1 from private.billing_trials as kept where kept.tariff_id = tariff.id) then 0
    else greatest(0, tariff.ends_on - today - credit_days) end;',
    '  lost_days := greatest(0, tariff.ends_on - today - credit_days);');
  perform pg_temp.trial_edit('private.billing_take_back(uuid)', '  if inv.trial and private.trial_refunded(inv.id) then
    return null;
  end if;

  if inv.kind = ''adjust'' and not exists (
    select 1 from private.billing_credits',
    '  if inv.kind = ''adjust'' and not exists (
    select 1 from private.billing_credits');
  perform pg_temp.trial_edit('private.billing_take_back(uuid)', '|| jsonb_build_object(''invoiceId'', inv.id)
            || case when inv.trial then jsonb_build_object(''trial'', true) else ''{}''::jsonb end);',
    '|| jsonb_build_object(''invoiceId'', inv.id));');
  perform pg_temp.trial_edit('private.billing_fulfil(uuid)', 'if change.starts <> ''later'' and not inv.trial then',
    'if change.starts <> ''later'' then');
  perform pg_temp.trial_edit('private.billing_fulfil(uuid)', '|| jsonb_build_object(''invoiceId'', inv.id)
            || case when inv.trial then jsonb_build_object(''trial'', true) else ''{}''::jsonb end);',
    '|| jsonb_build_object(''invoiceId'', inv.id));');
  perform pg_temp.trial_edit('private.billing_fulfil(uuid)', '  perform set_config(''soty.billing'', ''off'', true);
  if inv.trial then
    perform private.trial_keep(inv.user_id, tariff.id, previous);
  end if;
',
    '  perform set_config(''soty.billing'', ''off'', true);
');
  perform pg_temp.trial_edit('private.billing_settle(uuid)', 'exit when part <= 0 or inv.trial;',
    'exit when part <= 0;');
  perform pg_temp.trial_edit('private.billing_settle(uuid)', 'if not inv.trial and inv.user_id is not null and private.plan_paid_since(inv.user_id) is null then',
    'if inv.user_id is not null and private.plan_paid_since(inv.user_id) is null then');
  perform pg_temp.trial_edit('private.billing_settle(uuid)', 'if not inv.trial then perform private.referral_bind_paid(inv.id); end if;',
    'perform private.referral_bind_paid(inv.id);');
  perform pg_temp.trial_edit('private.billing_settle(uuid)', 'if not inv.trial then perform private.referral_lay_parts(inv.user_id); end if;',
    'perform private.referral_lay_parts(inv.user_id);', 3);
  perform pg_temp.trial_edit('private.billing_settle(uuid)', 'where i.id = p_invoice for update;
  if inv.trial and not private.billing_on_trial(inv.user_id) then
    return ''trial_over'';
  end if;',
    'where i.id = p_invoice for update;');
  perform pg_temp.trial_edit('public.service_billing_apply_event(text,text,text,uuid,text,integer,text,timestamptz,text)', '(provider.sandbox and not provider.enabled
       and not private.trial_invoice_open(p_invoice, p_provider))',
    '(provider.sandbox and not provider.enabled)');
  perform pg_temp.trial_edit('public.service_billing_create(uuid,uuid,integer,uuid,text,text,integer,integer,integer,text,integer,boolean,text,text,integer,text)', 'now() + make_interval(mins => settings.invoice_minutes), referral, on_trial
',
    'now() + make_interval(mins => settings.invoice_minutes), referral
');
  perform pg_temp.trial_edit('public.service_billing_create(uuid,uuid,integer,uuid,text,text,integer,integer,integer,text,integer,boolean,text,text,integer,text)', 'provider, expires_at, referral_code, trial
  ) values (',
    'provider, expires_at, referral_code
  ) values (');
  perform pg_temp.trial_edit('public.service_billing_create(uuid,uuid,integer,uuid,text,text,integer,integer,integer,text,integer,boolean,text,text,integer,text)', 'case when on_trial or p_kind is distinct from ''plan''',
    'case when p_kind is distinct from ''plan''');
  perform pg_temp.trial_edit('public.service_billing_create(uuid,uuid,integer,uuid,text,text,integer,integer,integer,text,integer,boolean,text,text,integer,text)', '>= (case when on_trial then settings.trial_invoices_per_day else settings.invoices_per_day end) then',
    '>= settings.invoices_per_day then');
  perform pg_temp.trial_edit('public.service_billing_create(uuid,uuid,integer,uuid,text,text,integer,integer,integer,text,integer,boolean,text,text,integer,text)', 'on_trial := private.billing_on_trial(p_user);
  if on_trial then
    p_use_bonus := false;
  end if;
  select * into provider from private.billing_providers as p
  where p.kind = p_method and case when on_trial then p.sandbox else p.enabled and settings.enabled end;',
    'select * into provider from private.billing_providers as p where p.kind = p_method and p.enabled;');
  perform pg_temp.trial_edit('public.service_billing_create(uuid,uuid,integer,uuid,text,text,integer,integer,integer,text,integer,boolean,text,text,integer,text)', 'if not private.billing_open_to(p_user) then',
    'if not settings.enabled or not exists (select 1 from private.billing_providers as p where p.enabled) then');
  perform pg_temp.trial_edit('public.service_billing_create(uuid,uuid,integer,uuid,text,text,integer,integer,integer,text,integer,boolean,text,text,integer,text)', '  refused jsonb;
  on_trial boolean;
begin',
    '  refused jsonb;
begin');
  perform pg_temp.trial_edit('private.billing_unused(uuid)', 'where not on_trial and p.tariff_id = p_tariff and p.billing_payment_id is null',
    'where p.tariff_id = p_tariff and p.billing_payment_id is null');
  perform pg_temp.trial_edit('private.billing_unused(uuid)', 'and i.period_to > today and i.trial = on_trial',
    'and i.period_to > today');
  perform pg_temp.trial_edit('private.billing_unused(uuid)', 'from public.space_tariffs as t where t.id = p_tariff;
  on_trial := private.billing_on_trial(tariff.owner_id);',
    'from public.space_tariffs as t where t.id = p_tariff;');
  perform pg_temp.trial_edit('private.billing_unused(uuid)', '  src record;
  on_trial boolean;
begin',
    '  src record;
begin');
  perform pg_temp.trial_edit('private.billing_terms(uuid,uuid,text,text,integer,integer,integer,text,integer)', 'where i.tariff_id = tariff.id and i.kind = ''plan'' and i.status = ''paid'' and i.trial = on_trial',
    'where i.tariff_id = tariff.id and i.kind = ''plan'' and i.status = ''paid''');
  perform pg_temp.trial_edit('private.billing_terms(uuid,uuid,text,text,integer,integer,integer,text,integer)', 'if p_kind = ''cells'' and not on_trial then',
    'if p_kind = ''cells'' then');
  perform pg_temp.trial_edit('private.billing_terms(uuid,uuid,text,text,integer,integer,integer,text,integer)', '  tariff_id := tariff.id;
  if on_trial and exists (
    select 1 from private.billing_trials as kept join public.space_tariffs as held on held.id = kept.tariff_id
    where kept.user_id = p_user and held.revoked_at is null and held.id is distinct from tariff.id
  ) then
    reason := ''SPACE_LIMIT'';
    return;
  end if;
',
    '  tariff_id := tariff.id;
');
  perform pg_temp.trial_edit('private.billing_terms(uuid,uuid,text,text,integer,integer,integer,text,integer)', '  yearly boolean;
  on_trial boolean := private.billing_on_trial(p_user);
begin',
    '  yearly boolean;
begin');
  perform pg_temp.trial_edit('public.admin_list_billing_invoices(boolean)', 'or (x.attention is not null and not x.trial)',
    'or x.attention is not null');
  perform pg_temp.trial_edit('private.billing_invoice_json(private.billing_invoices)', '''refundedAt'', to_jsonb(p_invoice.refunded_at)
  ) || case when p_invoice.trial then jsonb_build_object(''trial'', true) else ''{}''::jsonb end;',
    '''refundedAt'', to_jsonb(p_invoice.refunded_at)
  );');
  perform pg_temp.trial_edit('public.billing_quote(uuid,text,text,integer,integer,integer,text,integer)', '''bonusCents'', case when private.billing_on_trial(uid) then 0 else private.billing_bonus_free(uid) end,',
    '''bonusCents'', private.billing_bonus_free(uid),');
  perform pg_temp.trial_edit('public.billing_quote(uuid,text,text,integer,integer,integer,text,integer)', 'if not private.billing_open_to(uid) then',
    'if not private.billing_is_open() then');
  perform pg_temp.trial_edit('public.billing_overview()', 'order by x.created_at desc limit 24) as i), ''[]''::jsonb))
    || case when private.billing_on_trial(uid) then jsonb_build_object(''trial'', true) else ''{}''::jsonb end;',
    'order by x.created_at desc limit 24) as i), ''[]''::jsonb));');
  perform pg_temp.trial_edit('public.billing_overview()', '''bonusCents'', case when private.billing_on_trial(uid) then 0
      else greatest(0, private.billing_bonus_balance(uid)) end,',
    '''bonusCents'', greatest(0, private.billing_bonus_balance(uid)),');
  perform pg_temp.trial_edit('public.billing_overview()', 'from private.billing_providers as p
      where case when private.billing_on_trial(uid) then p.sandbox else p.enabled end),',
    'from private.billing_providers as p where p.enabled),');
  perform pg_temp.trial_edit('public.billing_overview()', 'if not private.billing_open_to(uid) then',
    'if not private.billing_is_open() then');
  perform pg_temp.trial_edit('public.billing_open()', 'from public.referral_settings as s where s.id), false) and not private.billing_on_trial(auth.uid()))
      || case when private.billing_on_trial(auth.uid()) then jsonb_build_object(''trial'', true) else ''{}''::jsonb end',
    'from public.referral_settings as s where s.id), false))');
  perform pg_temp.trial_edit('public.billing_open()', 'case when private.billing_open_to(auth.uid())',
    'case when private.billing_is_open()');
  perform pg_temp.trial_edit('private.task_cleanup_exempt_tables()', '    (''private'', ''ai_credit_boosts'', ''id,user_id,reason'', ''money and allowances''),
    (''private'', ''billing_trials'', ''user_id,added_by,tariff_id,was_plan,was_source'', ''money and allowances''),
',
    '    (''private'', ''ai_credit_boosts'', ''id,user_id,reason'', ''money and allowances''),
');
end
$back$;

drop function public.admin_billing_trials();
drop function public.admin_set_billing_trial(boolean);
drop function public.admin_set_billing_trial_person(uuid, boolean);
drop function public.service_billing_trial_invoice(uuid, uuid);
drop function public.billing_trial_rewind(integer);
drop function private.trial_alone(uuid);
drop function private.trial_end(uuid, boolean);
drop function private.trial_refunded(uuid);
drop function private.trial_back(private.billing_trials, boolean);
drop function private.trial_keep(uuid, uuid, public.space_tariffs);
drop function private.trial_space(uuid);
drop function private.trial_invoice_open(uuid, text);
drop function private.billing_open_to(uuid);
drop function private.billing_on_trial(uuid);
drop table private.billing_trials;
drop trigger billing_trial_mark_stays on private.billing_invoices;
drop function private.billing_trial_mark_stays();
drop index private.billing_invoices_trial_idx;
alter table private.billing_settings drop column trial_enabled, drop column trial_invoices_per_day;
commit;
