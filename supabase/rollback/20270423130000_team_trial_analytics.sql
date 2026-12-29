-- Undoes 20270423130000: before that of 20270423110000, whose functions it reads. The column `trial` of
-- analytics_billing_invoices stays, as the mark on the invoice does.
begin;
set local lock_timeout = '5s';
drop view if exists public.analytics_crew_spaces;
drop function if exists private.crew_diagnosis(uuid);
commit;
