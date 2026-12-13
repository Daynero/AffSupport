-- Vady 2026-12-12 (#10, work place R2): a catalog creation whose video set has a variation out of
-- its three runs checkpoints `interrupted` with `variantsFailed`, and the 30 s next_attempt_at that
-- every interrupted checkpoint gets made the recovery pass resume it for ever (4 days seen).
-- Such an intent is parked (next_attempt_at = infinity), as a quick-catalog row ends failed.
-- A person can still resume it from the browser; only the automatic pass stops taking it.
create or replace function private.catalog_intent_variants_failed_park() returns trigger
language plpgsql set search_path='' as $$
begin
  if new.state='interrupted' and new.checkpoint->>'variantsFailed'='true'
     and new.checkpoint->>'safeErrorCode'='PROCESS_FAILED' then
    new.next_attempt_at:='infinity';
  end if;
  return new;
end $$;
revoke all on function private.catalog_intent_variants_failed_park() from public,anon,authenticated;

drop trigger if exists catalog_intent_variants_failed_park on private.catalog_generation_intents;
create trigger catalog_intent_variants_failed_park
  before insert or update on private.catalog_generation_intents
  for each row execute function private.catalog_intent_variants_failed_park();
