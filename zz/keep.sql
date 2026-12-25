create table public.zz_mine as select * from mine;
create table public.zz_who as select pg_temp.owner() as owner, pg_temp.team() as team;
create table public.zz_took(phase text, n bigint, ms numeric, deleted text);
create function public.zz_go(p_phase text, p_from int, p_to int) returns void language plpgsql as $$
declare t0 timestamptz; a jsonb; w record; begin
  select * into w from public.zz_who;
  for i in p_from..p_to loop t0:=clock_timestamp();
    a:=public.service_empty_space_trash(w.owner, w.team, array[(select id from public.zz_mine where n=i)]);
    insert into public.zz_took values (p_phase,i,extract(epoch from clock_timestamp()-t0)*1000,a->>'deleted'); end loop; end $$;
create extension if not exists pg_stat_statements with schema extensions;
