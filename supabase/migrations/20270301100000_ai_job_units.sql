-- Studio: a paid job that makes several things charges only for the ones not paid for yet.
--
-- An auto-inserts job is a talk read once and N variations laid from that reading. Asking for one
-- variation more used to be a new job: the whole price again, for an answer the server already had.
--
-- `subject` is what the job is about, as a digest the edge function makes of the request itself;
-- `units` is how many things were asked of it. What a person has paid for is the largest `units`
-- among their finished jobs of that subject, read here from the journal: no number of the caller's
-- is believed. A job whose money came back is `failed` and counts for nothing.
--
-- service_ai_job_claim_units is a new function beside service_ai_job_claim, which is not touched:
-- the other paid steps, and the function deployed before this one, go on as they were.
--
-- Additive: two empty columns, one check, one index, one function. Reverse step in ROLLBACK.md.

set local lock_timeout = '950ms';

alter table private.ai_jobs add column subject text;
alter table private.ai_jobs add column units integer;
alter table private.ai_jobs add constraint ai_jobs_units_check check (
  (subject is null) = (units is null)
  and (subject is null or subject ~ '^[0-9a-f]{64}$')
  and (units is null or units between 1 and 1000)
);
create index ai_jobs_subject on private.ai_jobs (user_id, feature, subject)
  where subject is not null;

-- Claims a key before anything is charged, and says what the job costs.
--   'claimed'  a new row: charge `price`. With `result`, the answer was paid for before and only
--              the units are new: nothing is to be asked of the model again.
--   'done'     nothing to pay: this key, or as many units of this subject, was paid for already.
--   'price'    it costs more than the button said; nothing was written.
--   'running'  this key, or another job of the same subject, is being answered now.
--   'spent'    the key failed and its money came back.
create function public.service_ai_job_claim_units(
  p_user uuid,
  p_feature text,
  p_op_key text,
  p_subject text,
  p_units integer,
  p_full_price integer,
  p_unit_price integer,
  p_expected_price integer
)
returns jsonb
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_row private.ai_jobs;
  v_paid private.ai_jobs;
  v_price integer;
begin
  if p_user is null or p_op_key is null
     or p_subject is null or p_subject !~ '^[0-9a-f]{64}$'
     or p_units is null or p_units not between 1 and 1000
     or p_full_price is null or p_full_price <= 0
     or p_unit_price is null or p_unit_price <= 0
     or p_expected_price is null or p_expected_price < 0
     or not exists (select 1 from private.ai_features f where f.id = p_feature)
     or not starts_with(p_op_key, p_feature || ':') then
    raise exception 'INVALID_INPUT' using errcode = 'PT409';
  end if;
  -- One subject at a time: two requests for three and for four variations, sent together, must
  -- not both count from what was paid before either of them. Then the key, as every claim does.
  perform pg_advisory_xact_lock(
    hashtextextended('ai_subject:' || p_user::text || ':' || p_feature || ':' || p_subject, 0)
  );
  perform pg_advisory_xact_lock(hashtextextended('ai_job:' || p_op_key, 0));

  select * into v_row from private.ai_jobs j where j.op_key = p_op_key;
  if found then
    -- A row without a subject was written before this function was: its key still speaks for it.
    if v_row.user_id <> p_user
       or (v_row.subject is not null and (v_row.subject <> p_subject or v_row.units <> p_units)) then
      raise exception 'KEY_REUSED' using errcode = 'PT409';
    end if;
    if v_row.state = 'done' then
      return jsonb_build_object('state', 'done', 'result', v_row.result);
    end if;
    if v_row.state = 'running' and v_row.updated_at > now() - interval '5 minutes' then
      return jsonb_build_object('state', 'running');
    end if;
    if v_row.state = 'running' then
      -- The run that held the key died before it could finish or give the money back.
      update private.ai_jobs set state = 'failed', updated_at = now() where op_key = p_op_key;
      perform public.service_ai_credit_refund(p_user, p_op_key);
    end if;
    return jsonb_build_object('state', 'spent');
  end if;

  -- What another request of the same subject is about to pay for is not known yet: it is waited for.
  if exists (
    select 1 from private.ai_jobs j
    where j.user_id = p_user and j.feature = p_feature and j.subject = p_subject
      and j.state = 'running' and j.updated_at > now() - interval '5 minutes'
  ) then
    return jsonb_build_object('state', 'running');
  end if;

  select * into v_paid from private.ai_jobs j
  where j.user_id = p_user and j.feature = p_feature and j.subject = p_subject and j.state = 'done'
  order by j.units desc, j.updated_at desc
  limit 1;
  if v_paid.op_key is null then
    v_price := p_full_price;
  elsif v_paid.units >= p_units then
    return jsonb_build_object('state', 'done', 'result', v_paid.result);
  else
    -- Never more than the whole job would cost.
    v_price := least(p_full_price, (p_units - v_paid.units) * p_unit_price);
  end if;
  if v_price > p_expected_price then
    return jsonb_build_object('state', 'price', 'price', v_price);
  end if;

  insert into private.ai_jobs (op_key, feature, user_id, state, price, subject, units)
  values (p_op_key, p_feature, p_user, 'running', v_price, p_subject, p_units);
  return jsonb_build_object('state', 'claimed', 'price', v_price, 'result', v_paid.result);
end;
$$;

revoke all on function public.service_ai_job_claim_units(uuid, text, text, text, integer, integer, integer, integer)
  from public, anon, authenticated;
grant execute on function public.service_ai_job_claim_units(uuid, text, text, text, integer, integer, integer, integer)
  to service_role;
