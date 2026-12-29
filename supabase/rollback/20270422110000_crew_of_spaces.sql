-- Takes 20270422110000 back: no team of spaces, and every space is on its own tariff again. Who was in
-- a team is lost. Goes after the rollbacks of the migrations that stand on it (20270422120000 and the
-- tariff of the team, 20270423*).
--   psql -v ON_ERROR_STOP=1 -f supabase/rollback/20270422110000_crew_of_spaces.sql
begin;
set local lock_timeout = '1900ms';

drop trigger teams_crew_archived on public.teams;

do $doors$
declare made regprocedure;
begin
  for made in
    select p.oid::regprocedure from pg_proc as p join pg_namespace as n on n.oid = p.pronamespace
     where (n.nspname = 'public' and (p.proname like 'crew\_%' or p.proname like 'admin\_crew\_%'))
        or (n.nspname = 'private' and (p.proname like 'crew\_%'
             or p.proname in ('space_home', 'space_on_team', 'space_on_team_at', 'person_label')))
  loop
    execute format('drop function %s', made);
  end loop;
end
$doors$;

drop table private.crew_past, private.crew_asks, private.crew_spaces;
alter table private.billing_price_rules drop column team_clips_month;

commit;
