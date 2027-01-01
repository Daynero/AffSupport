-- Takes 20270502100000 back: a closed space deletes in portions of a hundred files for 3 s again.
--   psql -v ON_ERROR_STOP=1 -f supabase/rollback/20270502100000_a_closed_space_deletes_in_short_calls.sql
begin;
set local lock_timeout = '1900ms';

do $edit$
declare
  body text;
  changed text;
begin
  select p.prosrc into strict body from pg_catalog.pg_proc p
    where p.oid = 'public.closed_space_delete_files(uuid, uuid[])'::regprocedure;
  if pg_catalog.md5(body) = '48f8676e3dd9f1f5886c503aeaa2150a' then return; end if;
  if pg_catalog.md5(body) <> 'db23d0dfaa07f24d700bd41a850c3822' then
    raise exception 'CLOSED_SPACE_DELETE_BODY_MOVED';
  end if;
  changed := pg_catalog.pg_get_functiondef('public.closed_space_delete_files(uuid, uuid[])'::regprocedure);
  changed := pg_catalog.replace(changed,
$old$  kept integer := 0;
  outcome record;
  began timestamptz;
  longest interval := '0';
$old$, $new$  kept integer := 0;
  outcome record;
$new$);
  changed := pg_catalog.replace(changed,
$old$    and (tried = 0 or clock_timestamp() + longest < statement_timestamp() + interval '3500 milliseconds') loop
    began := clock_timestamp();
    portion := chosen[tried + 1 : tried + 25];
$old$, $new$    and (tried = 0 or clock_timestamp() < statement_timestamp() + interval '3 seconds') loop
    portion := chosen[tried + 1 : tried + 100];
$new$);
  changed := pg_catalog.replace(changed,
$old$    tried := tried + cardinality(portion);
    -- 20270502100000: the journals of a row wait for the end of the call. They run here, where the
    -- clock sees them, and wait again for the next portion.
    set constraints all immediate;
    set constraints all deferred;
    longest := greatest(longest, clock_timestamp() - began);
  end loop;
$old$, $new$    tried := tried + cardinality(portion);
  end loop;
$new$);
  execute changed;
  select p.prosrc into strict body from pg_catalog.pg_proc p
    where p.oid = 'public.closed_space_delete_files(uuid, uuid[])'::regprocedure;
  if pg_catalog.md5(body) <> '48f8676e3dd9f1f5886c503aeaa2150a' then
    raise exception 'CLOSED_SPACE_DELETE_PATCH_MISSING';
  end if;
end;
$edit$;

commit;
