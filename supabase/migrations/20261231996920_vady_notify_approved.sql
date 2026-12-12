-- Vady: tell a listener the moment a finding becomes «approved».
--
-- `npm run vady-listen` (scripts/vady-listen.mjs) holds one connection with LISTEN vady_approved and
-- announces the finding to the coordinator, so nobody has to poll. The payload is the finding's id
-- and nothing else; the listener reads the rest through the analytics projection. A status that
-- stays «approved», or becomes anything else, says nothing. The notification is delivered when the
-- transaction commits and is lost, by design, when nobody listens: the listener reads what is
-- waiting at every start and reconnect.
--
-- Additive: one trigger function, one trigger, no grant. Rollback: ROLLBACK.md.
begin;

create function private.vady_notify_approved()
returns trigger language plpgsql security definer set search_path = '' as $$
begin
  perform pg_catalog.pg_notify('vady_approved', new.id::text);
  return null;
end;
$$;
revoke all on function private.vady_notify_approved() from public, anon, authenticated, service_role;

create trigger vady_findings_notify_approved
  after update of status on public.vady_findings
  for each row
  when (new.status = 'approved' and old.status is distinct from new.status)
  execute function private.vady_notify_approved();

commit;
