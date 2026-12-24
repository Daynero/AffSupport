-- 099 payments (3/3): what the read-only analytics role may see.
--
-- Invoices with their steps, and the journal. No person, email, space, page address, provider
-- reference, payment id or body hash: an invoice id is enough to follow one payment.

begin;

create or replace view public.analytics_billing_invoices with (security_invoker = false) as
  select i.id, i.kind, i.plan_code, i.months, i.provider, i.status, i.attention,
         i.amount_cents, i.bonus_cents,
         coalesce((select sum(p.amount_cents) from private.billing_payments as p
                    where p.invoice_id = i.id and p.currency = 'USD'), 0)::bigint
           as received_cents,
         coalesce((select sum(p.amount_cents - p.kept_cents) from private.billing_payments as p
                    where p.invoice_id = i.id and p.currency = 'USD'), 0)::bigint
           as refunded_cents,
         (i.checkout_url is not null) as page_opened,
         i.created_at, i.expires_at, i.paid_at, i.refunded_at, i.updated_at,
         -- The money went back and what it bought is still there.
         (i.status = 'refunded' and i.given_at is not null) as take_back_pending
    from private.billing_invoices as i;

create or replace view public.analytics_billing_journal with (security_invoker = false) as
  select j.id, j.invoice_id, j.provider, j.kind, j.outcome, j.amount_cents, j.currency,
         (j.event_id is not null) as from_provider, j.occurred_at, j.created_at
    from private.billing_journal as j;

revoke all on public.analytics_billing_invoices, public.analytics_billing_journal
  from public, anon, authenticated, service_role;

do $$ begin
  if exists (select 1 from pg_roles where rolname = 'wishly_analytics_ro') then
    grant select on public.analytics_billing_invoices, public.analytics_billing_journal to wishly_analytics_ro;
  end if;
end $$;

commit;
