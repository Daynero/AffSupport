-- A requested R2 trash can be confirmed by its current, same-team postcondition.
-- Keep Drive receipts and historical observations on their existing path.
alter table private.team_bulk_trash_items add column if not exists r2_confirmed_at timestamptz;

-- Capture the first observed postcondition once. Restoring a file later must not
-- revive an already completed request or make Retry trash it again.
create or replace function private.confirm_r2_bulk_trash() returns trigger
language plpgsql security definer set search_path='' as $$
begin
 if new.connection_id is null and private.space_is_r2(new.team_id) then
   update private.team_bulk_trash_items i
   set r2_confirmed_at=new.trashed_at
   from private.team_bulk_trash_groups g
   where i.group_id=g.id and g.team_id=new.team_id and i.material_id=new.id
     and i.r2_confirmed_at is null and i.requested_at<=new.trashed_at;
 end if;
 return null;
end
$$;
revoke all on function private.confirm_r2_bulk_trash() from public,anon,authenticated;

create trigger confirm_r2_bulk_trash after update of lifecycle on public.team_materials
for each row when (old.lifecycle is distinct from new.lifecycle and new.lifecycle='trashed')
execute function private.confirm_r2_bulk_trash();

update private.team_bulk_trash_items i
set r2_confirmed_at=m.trashed_at
from private.team_bulk_trash_groups g, public.team_materials m, public.teams t
where i.group_id=g.id and i.material_id=m.id and g.team_id=m.team_id
  and t.id=g.team_id and t.storage_backend='r2' and m.connection_id is null
  and m.lifecycle='trashed' and i.requested_at<=m.trashed_at and i.r2_confirmed_at is null;

create or replace function private.bulk_trash_snapshot(p_group uuid) returns jsonb
language sql stable set search_path='' as $$
 select jsonb_build_object('id',g.id,'teamId',g.team_id,'actorId',g.actor_id,'items',coalesce((
 select jsonb_agg((jsonb_build_object('materialId',i.material_id,'idempotencyKey',i.idempotency_key,
 'state',case when o.state='succeeded' then 'confirmed' when o.state in ('failed','canceled') then 'failed'
 when o.state in ('pending','running') then 'running' when i.r2_confirmed_at is not null then 'confirmed' when i.requested_at is not null then 'unknown' else 'queued' end,
 'errorCode',case when o.state='succeeded' or i.r2_confirmed_at is not null then null else coalesce(o.error_code,i.error_code) end)
 || case when h.receipt->'historicalReceipt'->>'state' in ('changed','unknown')
 then jsonb_build_object('historicalReceipt',h.receipt->'historicalReceipt') else '{}'::jsonb end) order by i.material_id)
 from private.team_bulk_trash_items i left join public.team_operations o on o.team_id=g.team_id and o.actor_id=g.actor_id
 and o.kind='trash' and o.idempotency_key=i.idempotency_key
 left join lateral (select case when o.state='succeeded' then
 private.material_historical_receipt(g.team_id,g.actor_id,o.id,i.material_id,'trash',null) else null::jsonb end receipt) h on true
 where i.group_id=g.id),'[]'::jsonb))
 from private.team_bulk_trash_groups g where g.id=p_group
$$;
