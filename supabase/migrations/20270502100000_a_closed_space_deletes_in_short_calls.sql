-- A closed space: a big folder is deleted in calls that end in time.
--
-- `public.closed_space_delete_files` took portions of a hundred files for 3 s and left the rest to the next
-- call. Beta, 2027-01-01, a folder of 6 000 files: a call was cancelled at the 8 s a person's statement has,
-- so nothing of it was deleted. The journals of `public.team_materials` are deferred constraint triggers:
-- they ran in the COMMIT, where nothing looked at the clock. On a quiet machine the call took 3.1 to 3.5 s
-- for 700 to 1 000 files and its COMMIT 3.0 to 5.1 s more; one portion alone took up to 1.7 s, and a new one
-- was begun whenever the 3 s were not over.
--
-- Now a portion is 25 files, its deferred triggers run inside it, and the next one begins only when the
-- longest so far still fits into 3.5 s. The first is always taken, so every call moves. Each call is a
-- transaction of its own: files go first and the folder last, so a call that got lost leaves the folder
-- where it was with what is left in it. The same folder there: 3.4 to 3.6 s for 425 files, the COMMIT nothing.
--
-- Every deferrable constraint here is initially deferred, so `all deferred` is what a call starts with.
-- Same signature, answer and grants. Rollback: ROLLBACK.md.
begin;
set local lock_timeout = '1900ms';

do $edit$
declare
  body text;
  changed text;
begin
  select p.prosrc into strict body from pg_catalog.pg_proc p
    where p.oid = 'public.closed_space_delete_files(uuid, uuid[])'::regprocedure;
  if pg_catalog.md5(body) = 'db23d0dfaa07f24d700bd41a850c3822' then return; end if;
  if pg_catalog.md5(body) <> '48f8676e3dd9f1f5886c503aeaa2150a' then
    raise exception 'CLOSED_SPACE_DELETE_BODY_MOVED';
  end if;
  changed := pg_catalog.pg_get_functiondef('public.closed_space_delete_files(uuid, uuid[])'::regprocedure);
  changed := pg_catalog.replace(changed,
$old$  kept integer := 0;
  outcome record;
$old$, $new$  kept integer := 0;
  outcome record;
  began timestamptz;
  longest interval := '0';
$new$);
  changed := pg_catalog.replace(changed,
$old$    and (tried = 0 or clock_timestamp() < statement_timestamp() + interval '3 seconds') loop
    portion := chosen[tried + 1 : tried + 100];
$old$, $new$    and (tried = 0 or clock_timestamp() + longest < statement_timestamp() + interval '3500 milliseconds') loop
    began := clock_timestamp();
    portion := chosen[tried + 1 : tried + 25];
$new$);
  changed := pg_catalog.replace(changed,
$old$    tried := tried + cardinality(portion);
  end loop;
$old$, $new$    tried := tried + cardinality(portion);
    -- 20270502100000: the journals of a row wait for the end of the call. They run here, where the
    -- clock sees them, and wait again for the next portion.
    set constraints all immediate;
    set constraints all deferred;
    longest := greatest(longest, clock_timestamp() - began);
  end loop;
$new$);
  execute changed;
  select p.prosrc into strict body from pg_catalog.pg_proc p
    where p.oid = 'public.closed_space_delete_files(uuid, uuid[])'::regprocedure;
  if pg_catalog.md5(body) <> 'db23d0dfaa07f24d700bd41a850c3822' then
    raise exception 'CLOSED_SPACE_DELETE_PATCH_MISSING';
  end if;
end;
$edit$;

commit;
