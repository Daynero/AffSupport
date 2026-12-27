-- 064: a paid translation of a transcript that will never arrive gives its чарунки back by itself.
--
-- The translation runs in an edge function, after the charge. When the function dies half-way the
-- row stands `processing`, and until now it was closed and refunded only by the next person who
-- opened that video or asked for it again (private.transcript_translation_expire). Two people
-- stayed charged for nothing:
--   1. the one whose video nobody opened afterwards;
--   2. the one whose video, or whole space, was deleted for good meanwhile: the row goes with it,
--      and with the row the only thing that knew of the debit.
--
-- private.refund_stale_transcript_translations (every five minutes) does both. For the first it
-- calls the same function the readers call. For the second it needs no trace of its own: the debit
-- and its month hold are written together with the row, and finishing, failing and expiring all
-- settle the hold. A hold still open with no row left was therefore paid for and never delivered.
-- It is done here and not by a trigger on the deletion, which would take the credit lock inside the
-- transaction that deletes a video, and could refuse the deletion.
--
-- A run takes few at a time: the credit lock of each person it refunds is held until it ends.
--
-- Holds of other features are told apart by the key: this one is made of the translation's own id.
--
-- Additive: one function, one cron job. Reverse step in ROLLBACK.md.

create function private.refund_stale_transcript_translations(p_limit integer default 20)
returns integer
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_row record;
  v_user uuid;
  v_count integer := 0;
begin
  if p_limit is null or p_limit not between 1 and 1000 then
    raise exception 'INVALID_INPUT' using errcode = 'PT409';
  end if;

  for v_row in
    select t.id from private.transcript_translations t
    where t.status = 'processing'
      and t.created_at < now() - private.transcript_translation_stale_after()
    order by t.created_at
    limit p_limit
    for update skip locked
  loop
    begin
      perform private.transcript_translation_expire(array[v_row.id]);
      v_count := v_count + 1;
    exception when others then
      -- One that cannot be refunded keeps none of the others waiting; it is tried again.
      raise warning 'transcript translation refund failed: %', sqlstate;
    end;
  end loop;

  for v_row in
    select h.op_key from private.ai_month_holds h
    where h.state = 'held'
      and h.op_key = 'transcript_translation:' || replace(h.subject_id::text, '-', '')
      and h.created_at < now() - private.transcript_translation_stale_after()
      and not exists (select 1 from private.transcript_translations t where t.id = h.subject_id)
    order by h.created_at
    limit p_limit
  loop
    begin
      select l.user_id into v_user from private.ai_credit_ledger l
      where l.op_key = v_row.op_key and l.kind = 'debit';
      if found then
        perform public.service_ai_credit_refund(v_user, v_row.op_key);
        v_count := v_count + 1;
      else
        -- The account is gone and its ledger with it: nobody to refund, only the hold to close.
        perform public.service_ai_credit_settle(v_row.op_key);
      end if;
    exception when others then
      raise warning 'deleted transcript translation refund failed: %', sqlstate;
    end;
  end loop;
  return v_count;
end;
$$;

revoke all on function private.refund_stale_transcript_translations(integer)
  from public, anon, authenticated;

do $$
begin
  if exists (select 1 from pg_extension where extname = 'pg_cron') then
    perform cron.schedule('soty-transcript-translations-stale-refund', '*/5 * * * *',
      'select private.refund_stale_transcript_translations()');
  end if;
end;
$$;
