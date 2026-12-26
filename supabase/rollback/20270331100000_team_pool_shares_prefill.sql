-- Takes supabase/prefill/20270331100000_team_pool_shares.sql back: the two columns go, with what was
-- written in them. Nothing reads them before the migration. Refuses once 20270331100000 is there: its own
-- file in this directory takes them then.
--
-- `psql -X -v ON_ERROR_STOP=1 -f`, as the role that ran the prefill. Stop the prefill first. The columns go
-- one by one, each when its table is free; run again, it takes what is left.
set lock_timeout = '250ms';

do $columns$
declare
  target text;
begin
  if to_regclass('private.space_pools') is not null then
    raise exception 'TEAM_POOL_PREFILL_KEPT: 20270331100000 is there and needs the columns' using errcode = '55000';
  end if;
  foreach target in array array['public.space_objects', 'private.catalog_video_r2_copies'] loop
    for attempt in 1..200 loop
      exit when not exists (select 1 from pg_attribute as a
        where a.attrelid = target::regclass and a.attname = 'charged_to' and not a.attisdropped);
      begin
        execute format('lock table %s in access exclusive mode nowait', target);
        execute format('alter table %s drop column charged_to', target);
      exception when lock_not_available then
        if attempt = 200 then
          raise;
        end if;
        perform pg_sleep(0.05);
      end;
    end loop;
    commit;
  end loop;
end
$columns$;

reset lock_timeout;
