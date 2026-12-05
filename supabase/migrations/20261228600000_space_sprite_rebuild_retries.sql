-- Hover frames made again: a failed attempt waits and comes back, it does not use the job up
-- (next, 2026-12-05: every job of «Goor (R2)» ended `failed` within seconds).
--
-- What happened. The page that remakes a sprite reads the whole original from the files host.
-- That read was cut in the browser now and then («Failed to fetch» after a 200 — reproduced right
-- after a <video> of the same file had been opened on the page), and the page went straight on to
-- the next job two seconds later. Three cut reads in a row and a job was `failed` for good: the
-- whole queue of the space was used up in about a minute, and TR_30 stayed on its two frames.
--
-- What changes:
-- 1. A job has a time before which it is not taken (`next_attempt_at`). A failed attempt puts it
--    back 1, 4, 16, 64 then 256 minutes later; only the eighth failure, or a file the browser
--    cannot draw or should not read (`DERIVATIVE_UNSUPPORTED`, `SOURCE_TOO_LARGE`), is the end.
-- 2. Every job that ended `failed` before this goes back to the queue, its attempts cleared.
--
-- The page (same change) reads the original in ranges, each retried, and names the step that
-- failed instead of PROCESS_FAILED. Forward-only; reverse steps in ROLLBACK.md.

alter table private.space_sprite_rebuilds
  add column next_attempt_at timestamptz not null default now();

drop index private.space_sprite_rebuilds_open_idx;
create index space_sprite_rebuilds_open_idx on private.space_sprite_rebuilds (team_id, next_attempt_at)
  where state in ('pending', 'claimed');

create function private.patch_function_0286s(p_function regprocedure, p_find text, p_replace text)
returns void language plpgsql set search_path = '' as $$
declare d text; n integer;
begin
  d := pg_catalog.pg_get_functiondef(p_function);
  n := (pg_catalog.length(d) - pg_catalog.length(pg_catalog.replace(d, p_find, ''))) / pg_catalog.length(p_find);
  if n <> 1 then raise exception 'PATCH_0286S_ANCHOR: % (% found, 1 expected)', p_function, n; end if;
  execute pg_catalog.replace(d, p_find, p_replace);
end $$;

-- The claim: a lease that ran out counts as one failed attempt, eight are the end, and a job
-- waiting for its time is not taken.
select private.patch_function_0286s(
  'public.service_claim_space_sprite_rebuild(uuid,uuid,text)'::regprocedure,
  $f$   where team_id = p_team and state = 'claimed' and lease_until < now() and attempts >= 3;$f$,
  $f$   where team_id = p_team and state = 'claimed' and lease_until < now() and attempts >= 8;$f$);
select private.patch_function_0286s(
  'public.service_claim_space_sprite_rebuild(uuid,uuid,text)'::regprocedure,
  $f$       and rebuild.attempts < 3
$f$,
  $f$       and rebuild.attempts < 8
       and rebuild.next_attempt_at <= now()
$f$);
select private.patch_function_0286s(
  'public.service_claim_space_sprite_rebuild(uuid,uuid,text)'::regprocedure,
  $f$     order by rebuild.created_at, rebuild.object_id$f$,
  $f$     order by rebuild.next_attempt_at, rebuild.created_at, rebuild.object_id$f$);

-- The outcome: a failure waits and comes back.
select private.patch_function_0286s(
  'public.service_finish_space_sprite_rebuild(uuid,uuid,uuid,text,jsonb)'::regprocedure,
  $f$  v_state := case when rebuild.attempts >= 3 then 'failed' else 'pending' end;
  update private.space_sprite_rebuilds
     set state = v_state, claim_id = null, lease_hash = null, lease_until = null,$f$,
  $f$  v_state := case
    when rebuild.attempts >= 8 or v_code in ('DERIVATIVE_UNSUPPORTED', 'SOURCE_TOO_LARGE') then 'failed'
    else 'pending'
  end;
  update private.space_sprite_rebuilds
     set state = v_state, claim_id = null, lease_hash = null, lease_until = null,
         next_attempt_at = now() + interval '1 minute' * power(4, least(greatest(rebuild.attempts, 1) - 1, 4)),$f$);

drop function private.patch_function_0286s(regprocedure, text, text);

-- What the cut reads used up comes back.
update private.space_sprite_rebuilds
   set state = 'pending', attempts = 0, error_code = null, next_attempt_at = now(), updated_at = now()
 where state = 'failed';
