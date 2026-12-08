-- A draw of the picture pool for a catalog whose rows name their own garment and colour hands
-- the pictures out in a few set statements, not row by row against a 750 ms clock (owner,
-- 2026-12-08: space «КАТАЛОГИ», a manual update of a 300-product catalog failed three times with
-- GLOBAL_IMAGE_POOL_UNAVAILABLE and once went through with the same rows).
--
-- Why it failed: every picture of the production pool is classified (598, mode 'matched'), and a
-- catalog whose texts are kept asks for one garment and colour per row — 218 different pairs in
-- that catalog. Rows that do not all ask for the same pair skip the set-based path and went row
-- by row: for every row a walk over up to 598 candidates (each one checked against the rows
-- already chosen), then a `select … for update skip locked`, an assignment and an alias read.
-- The whole loop was bounded at 750 ms and answered GLOBAL_IMAGE_POOL_UNAVAILABLE past it — a
-- clock, not an empty pool. Production's Postgres log names that line (plpgsql line 82, the
-- 750 ms check) for all 13 refusals of 07–08.12. Measured on a copy of the pool's shape (598
-- pictures, the catalog's own 300 rows) on the beta Postgres under load: old 200–400 ms for 300
-- rows, 330–390 ms for 400, refused at 750 ms for 1 000 and 2 500; production is slower and
-- crosses the bound. This body: 45–190 ms for 300, 50–60 ms for 400, 70–80 ms for 1 000,
-- 125–430 ms for 2 500.
--
-- Now:
--  * The rows are matched to pictures in one statement. Each requested pair takes its own
--    pictures in turn (all different before any repeats); a pair with no picture of its own takes
--    an unclassified picture; a row that asks for nothing takes the pictures no pair took first.
--    The pictures are locked once, `for update skip locked`, as before; assignments, issued
--    slots and aliases are written exactly as the set-based path always wrote them.
--  * No clock bound on the work itself. A draw that is cancelled (statement timeout) or meets a
--    lock is GLOBAL_IMAGE_ALLOCATION_UNKNOWN, as before: the caller retries the same intent.
--  * The refusals say what happened:
--      GLOBAL_IMAGE_POOL_UNAVAILABLE   — the pool has no usable picture at all;
--      IMAGE_TEXT_PAIRING_CONFLICT     — a row's kept text names a garment and colour (or no single
--                                        one) that no usable picture has: no retry can help, the
--                                        texts must be refreshed or edited — the same code and
--                                        sentence the updater uses when a picture does not fit a
--                                        kept text;
--      GLOBAL_IMAGE_ALLOCATION_UNKNOWN — the pictures exist but others hold them right now:
--                                        retryable.
--
-- One draw still asks for at most 400 pictures (recipes hold 400); a longer catalog repeats the
-- drawn pictures (supabase/functions/_shared/catalog-image-draw.ts). The queue of 20261229000000
-- (one draw at a time per pool environment) and the reuse of a finished recipe are unchanged.
-- Only the function body changes: no table, grant or client contract moves.

begin;

create or replace function public.service_catalog_global_allocate(p_actor uuid, p_team uuid, p_catalog uuid, p_intent uuid, p_count integer, p_epoch bigint, p_scope text default 'create'::text, p_pairs jsonb default '[]'::jsonb)
 returns jsonb
 language plpgsql
 security definer
 set search_path to ''
 set lock_timeout to '50ms'
as $function$
declare cfg private.catalog_global_policy%rowtype; identity_row private.catalog_global_identities%rowtype;
 recipe private.catalog_global_recipes%rowtype; result jsonb:='[]';
 cursor_id uuid:=gen_random_uuid(); started timestamptz:=clock_timestamp();
 picked_ids uuid[]; uniform_pair jsonb; epoch_now bigint; eligible_ids uuid[]; locked_ids uuid[];
 missing_pair boolean; any_row boolean;
begin
 if p_actor is null or not private.can(p_team,'upload',p_actor) then raise exception 'PERMISSION_DENIED' using errcode='42501'; end if;
 if p_catalog is null or p_intent is null or p_count is null or p_scope is null or p_epoch is null or p_count not between 1 and 400 or p_scope not in ('create','refresh','growth')
  or jsonb_typeof(p_pairs) is distinct from 'array' or jsonb_array_length(p_pairs)>400 then raise exception 'INVALID_INPUT'; end if;
 if not pg_try_advisory_xact_lock(hashtextextended('catalog-global-intent:'||p_intent::text,520)) then raise exception 'GLOBAL_IMAGE_ALLOCATION_UNKNOWN'; end if;
 select * into cfg from private.catalog_global_policy where singleton;
 if not private.catalog_global_is_active(p_team) or private.catalog_global_epoch(p_team)<>p_epoch then raise exception 'GLOBAL_IMAGE_POLICY_CONFLICT'; end if;
 if cfg.serving_revision is distinct from cfg.routing_revision or cfg.serving_verified_at is null or cfg.serving_verified_at<=clock_timestamp()-interval '120 seconds' then raise exception 'GLOBAL_IMAGE_READINESS_UNKNOWN'; end if;
 select * into identity_row from private.catalog_global_identities where id=p_catalog or material_id=p_catalog;
 if found and (identity_row.closed or identity_row.team_id is distinct from p_team) then raise exception 'PERMISSION_DENIED'; end if;
 if not found then
  insert into private.catalog_global_identities(id,team_id,actor_id,creation_intent) values(p_catalog,p_team,p_actor,p_catalog) on conflict(id) do nothing;
  select * into identity_row from private.catalog_global_identities where id=p_catalog;
  if identity_row.closed or identity_row.team_id is distinct from p_team then raise exception 'PERMISSION_DENIED'; end if;
 end if;
 if exists(select 1 from private.catalog_global_recipes where intent_id=p_intent and catalog_id<>identity_row.id) then raise exception 'IDEMPOTENCY_CONFLICT';end if;
 select * into recipe from private.catalog_global_recipes where intent_id=p_intent and scope=p_scope;
 if found then
  if recipe.catalog_id<>identity_row.id or recipe.requested_count<>p_count or recipe.epoch<>p_epoch then raise exception 'IDEMPOTENCY_CONFLICT'; end if;
  return jsonb_build_object('recipeId',recipe.id,'catalogId',recipe.catalog_id,'policyEpoch',recipe.epoch,'images',recipe.images,'reused',true);
 end if;
 -- 20261229000000: one draw at a time over the shared pool; a draw waits its turn (up to 6 s)
 -- instead of skipping the pictures the draws before it hold and refusing.
 perform set_config('lock_timeout','6s',true);
 perform pg_advisory_xact_lock(hashtextextended('catalog-global-draw:'||coalesce(cfg.environment,''),520));
 perform set_config('lock_timeout','50ms',true);
 started:=clock_timestamp();
 epoch_now:=private.catalog_global_epoch(p_team);
 -- The common unrestricted/single-bucket batch uses set operations and one image-lock scan.
 -- No per-row SQL, waiting, provider I/O or mutable URL generation is on this path.
 uniform_pair:=case when jsonb_array_length(p_pairs)>0 then p_pairs->0 else 'null'::jsonb end;
 if jsonb_array_length(p_pairs)=0 or (jsonb_array_length(p_pairs)=p_count and not exists(select 1 from jsonb_array_elements(p_pairs) v where v is distinct from uniform_pair)) then
  with locked as materialized (
   select i.id from private.catalog_global_images i
   where i.environment=cfg.environment and i.active and i.state='ready'
    and (uniform_pair='null'::jsonb or i.classification->>'mode'='unclassified' or (i.garment=uniform_pair->>'garment' and i.color=uniform_pair->>'color'))
    and i.content_proof_revision=cfg.routing_revision and i.content_expires_at>statement_timestamp()
    and exists(select 1 from private.catalog_global_aliases u where u.image_id=i.id and u.state='ready' and u.key_version=any(cfg.accepted_key_versions)
     and u.generation=coalesce((select a.generation from private.catalog_global_assignments a where a.catalog_id=identity_row.id and a.image_id=i.id),i.issued_seq/200+1))
   order by (i.id>=cursor_id) desc,i.id limit p_count for update of i skip locked
  ) select array_agg(id) into picked_ids from locked;
 end if;
 if coalesce(cardinality(picked_ids),0)<>p_count then
  -- 20261231650000: rows of different pairs (or more rows than pictures) are matched to pictures
  -- in one statement, never row by row against a clock.
  -- 1. The usable pictures any row could take: matched to a requested pair, unclassified, or any
  --    picture at all when some row asks for nothing.
  any_row:=jsonb_array_length(p_pairs)<p_count or exists(select 1 from jsonb_array_elements(p_pairs) w where w='null'::jsonb);
  with wanted_pair as (select distinct w->>'garment' g, w->>'color' c from jsonb_array_elements(p_pairs) w where w<>'null'::jsonb)
  select array_agg(i.id order by (i.id>=cursor_id) desc,i.id) into eligible_ids
  from private.catalog_global_images i
  where i.environment=cfg.environment and i.active and i.state='ready'
   and i.content_proof_revision=cfg.routing_revision and i.content_expires_at>statement_timestamp()
   and (any_row or i.classification->>'mode'='unclassified' or exists(select 1 from wanted_pair w where w.g=i.garment and w.c=i.color))
   and exists(select 1 from private.catalog_global_aliases u where u.image_id=i.id and u.state='ready' and u.key_version=any(cfg.accepted_key_versions)
    and u.generation=coalesce((select a.generation from private.catalog_global_assignments a where a.catalog_id=identity_row.id and a.image_id=i.id),i.issued_seq/200+1));
  if coalesce(cardinality(eligible_ids),0)=0 then
   -- Nothing fits any row: an empty pool, or rows that all ask for what no usable picture shows.
   if exists(select 1 from private.catalog_global_images i
    where i.environment=cfg.environment and i.active and i.state='ready'
     and i.content_proof_revision=cfg.routing_revision and i.content_expires_at>statement_timestamp()
     and exists(select 1 from private.catalog_global_aliases u where u.image_id=i.id and u.state='ready'
      and u.key_version=any(cfg.accepted_key_versions) and u.generation=i.issued_seq/200+1)) then
    raise exception 'IMAGE_TEXT_PAIRING_CONFLICT';
   end if;
   raise exception 'GLOBAL_IMAGE_POOL_UNAVAILABLE';
  end if;
  -- 2. Lock them once, without waiting; a picture another transaction holds is skipped.
  select array_agg(i.id order by (i.id>=cursor_id) desc,i.id) into locked_ids from (
   select i.id from private.catalog_global_images i where i.id=any(eligible_ids) and i.active and i.state='ready'
    and i.content_expires_at>clock_timestamp() and i.content_proof_revision=cfg.routing_revision
   for update skip locked) i;
  -- 3. Rows to pictures. A pair takes its own pictures in turn (all different before any repeats);
  --    a pair with none takes unclassified pictures in turn; a row that asks for nothing takes
  --    the pictures no pair took first, then repeats.
  with req as (
   select r.i row_index, r.i<jsonb_array_length(p_pairs) and p_pairs->r.i<>'null'::jsonb constrained,
    p_pairs->r.i->>'garment' g, p_pairs->r.i->>'color' c
   from generate_series(0,p_count-1) r(i)
  ), pool as (
   select l.id, l.ord, i.classification->>'mode'='unclassified' free, i.garment g, i.color c
   from unnest(coalesce(locked_ids,'{}'::uuid[])) with ordinality l(id,ord) join private.catalog_global_images i on i.id=l.id
  ), bucket as (
   select p.id, p.g, p.c, row_number() over (partition by p.g,p.c order by p.ord) k_i, count(*) over (partition by p.g,p.c) k
   from pool p where not p.free
  ), free_pool as (
   select p.id, row_number() over (order by p.ord) k_i, count(*) over () k from pool p where p.free
  ), pair_rows as (
   select q.row_index, q.g, q.c, row_number() over (partition by q.g,q.c order by q.row_index) rn, b.id is not null own
   from req q left join bucket b on b.k_i=1 and b.g=q.g and b.c=q.c where q.constrained
  ), pair_pick as (
   select r.row_index, b.id from pair_rows r join bucket b on r.own and b.g=r.g and b.c=r.c and b.k_i=((r.rn-1)%b.k)+1
  ), free_pick as (
   select f.row_index, u.id from (select r.row_index, row_number() over (order by r.row_index) fn from pair_rows r where not r.own) f
   join free_pool u on u.k_i=((f.fn-1)%u.k)+1
  ), taken as (
   select distinct id from pair_pick union select id from free_pick
  ), any_pool as (
   select p.id, row_number() over (order by (t.id is not null), p.ord) k_i, count(*) over () k
   from pool p left join taken t on t.id=p.id
  ), any_pick as (
   select a.row_index, l.id from (select q.row_index, row_number() over (order by q.row_index) an from req q where not q.constrained) a
   join any_pool l on l.k_i=((a.an-1)%l.k)+1
  ), picks as (
   select * from pair_pick union all select * from free_pick union all select * from any_pick
  ) select array_agg(id order by row_index) into picked_ids from picks;
  if coalesce(cardinality(picked_ids),0)<>p_count then
   -- Some row found no picture. Is it the pool (no usable picture fits that row at all) or the
   -- moment (fitting pictures exist, other transactions hold them)?
   select exists(
    select 1 from generate_series(0,least(jsonb_array_length(p_pairs),p_count)-1) r(i)
    where p_pairs->r.i<>'null'::jsonb
     and not exists(select 1 from private.catalog_global_images i where i.id=any(eligible_ids)
      and (i.classification->>'mode'='unclassified' or (i.garment=p_pairs->r.i->>'garment' and i.color=p_pairs->r.i->>'color'))))
   into missing_pair;
   if missing_pair then raise exception 'IMAGE_TEXT_PAIRING_CONFLICT';end if;
   raise exception 'GLOBAL_IMAGE_ALLOCATION_UNKNOWN';
  end if;
 end if;
 update private.catalog_global_images i set issued_seq=i.issued_seq+1 where i.id=any(picked_ids)
  and not exists(select 1 from private.catalog_global_assignments a where a.catalog_id=identity_row.id and a.image_id=i.id);
 insert into private.catalog_global_assignments(catalog_id,image_id,alias_id,issued_slot,generation)
  select identity_row.id,i.id,u.id,i.issued_seq,((i.issued_seq-1)/200)+1
  from private.catalog_global_images i join private.catalog_global_aliases u on u.image_id=i.id and u.generation=((i.issued_seq-1)/200)+1
  where i.id=any(picked_ids) and u.state='ready' and u.key_version=any(cfg.accepted_key_versions)
   and not exists(select 1 from private.catalog_global_assignments a where a.catalog_id=identity_row.id and a.image_id=i.id);
 select jsonb_agg(jsonb_build_object('kind','global','imageId',i.id,'assignmentId',a.id,'aliasId',u.id,
  'publicUrl',u.public_url,'generation',a.generation,'issuedSlot',a.issued_slot::text,'policyEpoch',epoch_now,'classification',i.classification) order by p.ordinality)
  into result from unnest(picked_ids) with ordinality p(id,ordinality)
  join private.catalog_global_assignments a on a.catalog_id=identity_row.id and a.image_id=p.id
  join private.catalog_global_images i on i.id=a.image_id join private.catalog_global_aliases u on u.id=a.alias_id;
 -- An alias that left 'ready' between the read and the write: the moment, not the pool.
 if coalesce(jsonb_array_length(result),0)<>p_count then raise exception 'GLOBAL_IMAGE_ALLOCATION_UNKNOWN';end if;
 insert into private.catalog_global_recipes(catalog_id,intent_id,scope,epoch,images,requested_count)
  values(identity_row.id,p_intent,p_scope,epoch_now,result,p_count) returning * into recipe;
 insert into private.catalog_global_journal(flow_id,attempt_id,team_id,actor_id,catalog_id,stage,counts)
  values(p_intent,p_intent,p_team,p_actor,identity_row.id,'allocated',jsonb_build_object('rows',p_count,'distinct',cardinality(array(select distinct unnest(picked_ids)))));
 return jsonb_build_object('recipeId',recipe.id,'catalogId',recipe.catalog_id,'policyEpoch',epoch_now,'images',result,'reused',false);
exception when lock_not_available or deadlock_detected or query_canceled then
 raise exception 'GLOBAL_IMAGE_ALLOCATION_UNKNOWN';
end $function$;

commit;
