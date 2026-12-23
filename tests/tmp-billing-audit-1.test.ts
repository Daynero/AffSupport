import { afterAll, beforeAll, expect, it } from 'vitest';
import { createTeamTestDb, createUser, type TeamTestDb } from './support/team-db';

/**
 * 099 — the money rules in the database: one payment is one plan, a refund takes back exactly
 * what it paid for, and nobody buys for, reads or cancels another person's invoice.
 * The provider is the stand-in; its events come in the core's words, already verified.
 */

let harness: TeamTestDb;
let seq = 0;
const uuid = (n: number) => `97000000-0000-4000-8000-${String(n).padStart(12, '0')}`;

interface Invoice {
  id: string;
  status: string;
  amountCents: number;
  bonusCents: number;
  dueCents: number;
}
interface Created {
  ok: boolean;
  code?: string;
  replay?: boolean;
  amountCents?: number;
  invoice?: Invoice;
}

async function person(): Promise<string> {
  seq += 1;
  const id = uuid(1000 + seq);
  await createUser(harness, {
    id,
    email: `buyer-${seq}@billing.test`,
    displayName: `Buyer ${seq}`
  });
  return id;
}

async function space(owner: string): Promise<string> {
  return (
    await harness.root<{ id: string }>(
      `with created as (insert into public.teams (name, owner_id) values ('Billing', $1) returning id),
            member as (insert into public.team_members (team_id, user_id, base_role)
                       select id, $1, 'admin' from created)
       select id from created`,
      [owner]
    )
  )[0]!.id;
}

interface Choice {
  team: string | null;
  cents: number;
  kind?: string;
  plan?: string | null;
  people?: number | null;
  storage?: number | null;
  period?: string | null;
  cells?: number | null;
  bonus?: boolean;
  request?: string;
}
async function create(user: string, c: Choice): Promise<Created> {
  seq += 1;
  return (
    await harness.root<{ r: Created }>(
      `select public.service_billing_create($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11) as r`,
      [
        user,
        c.request ?? uuid(500000 + seq),
        c.cents,
        c.team,
        c.kind ?? 'plan',
        c.plan ?? null,
        c.people ?? null,
        c.storage ?? null,
        c.period === undefined ? 'month' : c.period,
        c.cells ?? null,
        c.bonus ?? false
      ]
    )
  )[0]!.r;
}

async function event(
  kind: string,
  invoice: string,
  options: { id?: string; payment?: string | null; cents?: number | null; currency?: string } = {}
): Promise<string> {
  seq += 1;
  return (
    await harness.root<{ r: { outcome: string } }>(
      `select public.service_billing_apply_event('sandbox', $1, $2, $3, $4, $5, $6, now(), null) as r`,
      [
        options.id ?? `evt-${seq}`,
        kind,
        invoice,
        options.payment === undefined ? `pay-${invoice}` : options.payment,
        options.cents ?? null,
        options.currency ?? 'USD'
      ]
    )
  )[0]!.r.outcome;
}

const tariffOf = async (team: string) =>
  (
    await harness.root<{
      plan_code: string;
      days: number;
      extra_seats: number;
      extra_storage_gb: number;
      live: boolean;
    }>(
      `select plan_code, ends_on - private.kyiv_today() as days, extra_seats, extra_storage_gb,
              revoked_at is null as live
         from public.space_tariffs where team_id = $1 order by created_at desc limit 1`,
      [team]
    )
  )[0];
const monthDays = async (months = 1) =>
  (
    await harness.root<{ d: number }>(
      `select (private.kyiv_today() + make_interval(months => $1))::date - private.kyiv_today() as d`,
      [months]
    )
  )[0]!.d;
const invoiceRow = async (id: string) =>
  (
    await harness.root<{ status: string; attention: string | null }>(
      'select status, attention from private.billing_invoices where id = $1',
      [id]
    )
  )[0]!;
const count = async (sql: string, params: unknown[]) =>
  (await harness.root<{ n: number }>(`select count(*)::int as n from ${sql}`, params))[0]!.n;

const failure = (work: Promise<unknown>) =>
  work.then(
    () => 'no error',
    (error: Error) => error.message
  );

async function paidPlan(plan = 'solo', cents = 2000) {
  const user = await person();
  const team = await space(user);
  const made = await create(user, { team, plan, cents });
  expect(made.ok, JSON.stringify(made)).toBe(true);
  expect(await event('paid', made.invoice!.id, { cents })).toBe('paid');
  return { user, team, invoice: made.invoice!.id };
}


let ADMIN = '';
const probe = async (name: string, run: () => Promise<unknown>) => {
  let r: unknown;
  try { r = await run(); } catch (e) { r = 'THROW ' + (e as Error).message; }
  process.stdout.write(`\n@@ ${name}: ${JSON.stringify(r)}\n`);
};
const adm = async (sql: string, p: unknown[] = []) => {
  try { return (await harness.asUser<{ r: unknown }>(ADMIN, `select ${sql} as r`, p))[0]!.r; }
  catch (e) { return 'ERR ' + (e as Error).message; }
};
const avail = async (u: string) => Number((await harness.root<{ n: string }>('select private.referral_available($1) as n', [u]))[0]!.n);
const held = async (i: string) => (await harness.root<{ n: number }>('select private.billing_bonus_held($1) as n', [i]))[0]!.n;
async function bonus(user: string, usd: number) {
  const f = await paidPlan();
  await harness.root(
    `insert into public.referral_accruals (payment_id, referrer_id, referred_id, percent, amount_usd, confirm_after)
     select id, $1, payer_id, 15, $3, private.kyiv_today() - 1 from public.tariff_payments where payer_id = $2`, [user, f.user, usd]);
  return f;
}
const expire = async (id: string) => {
  await harness.root(`update private.billing_invoices set created_at = now() - interval '9 days', expires_at = now() - interval '1 hour' where id = $1`, [id]);
  await harness.root('select private.billing_expire()');
};
const tid = async (team: string) => (await harness.root<{ id: string }>('select id from public.space_tariffs where team_id=$1 order by created_at desc limit 1', [team]))[0]!.id;
const member = async (team: string) => {
  const m = await person();
  await harness.root(`insert into public.team_members (team_id, user_id, base_role) values ($1, $2, 'viewer')`, [team, m]);
};
async function adjust(user: string, team: string, people: number | null, storage: number | null) {
  const c = { team, kind: 'adjust', people, storage, period: null };
  const q = await create(user, { ...c, cents: 1 });
  const made = await create(user, { ...c, cents: q.amountCents! });
  const o = await event('paid', made.invoice!.id, { cents: q.amountCents! });
  return { id: made.invoice!.id, cents: q.amountCents!, o };
}

beforeAll(async () => {
  harness = await createTeamTestDb();
  await harness.root(`update private.billing_providers set enabled = true where code = 'sandbox'`);
  await harness.root(`update private.billing_settings set enabled = true, provider = 'sandbox', invoices_per_day = 1000`);
  ADMIN = await person();
  await harness.root('insert into public.admin_users (user_id) values ($1)', [ADMIN]);
}, 150_000);
afterAll(() => harness.close());

it('probes', async () => {
  await probe('T1 stuck bonus', async () => {
    const u = await person(); const team = await space(u); await bonus(u, 15);
    const inv = (await create(u, { team, plan: 'solo', cents: 2000, bonus: true })).invoice!;
    await event('pending', inv.id); await expire(inv.id);
    const a = await invoiceRow(inv.id); const f = await event('failed', inv.id);
    const m = await adm('public.admin_mark_billing_refunded($1)', [inv.id]);
    const r = await adm('public.admin_retry_billing_invoice($1)', [inv.id]);
    const c = await harness.asUser(u, 'select public.billing_cancel($1)', [inv.id]).then(() => 'ok');
    return { a, f, m, r, c, end: await invoiceRow(inv.id), held: await held(inv.id), avail: await avail(u) };
  });
  await probe('T2 currency money', async () => {
    const u = await person(); const team = await space(u); await bonus(u, 15);
    const inv = (await create(u, { team, plan: 'solo', cents: 2000, bonus: true })).invoice!;
    const p = await event('paid', inv.id, { cents: 90000, currency: 'UAH' });
    const m = await adm('public.admin_mark_billing_refunded($1)', [inv.id]);
    const r = await event('refunded', inv.id, { cents: 90000, currency: 'UAH' });
    return { p, m, r, end: await invoiceRow(inv.id), held: await held(inv.id), avail: await avail(u),
      pays: await count('private.billing_payments where invoice_id=$1', [inv.id]) };
  });
  for (const way of ['restored', 'currency', 'second'])
    await probe('T3 lost take-back via ' + way, async () => {
      const { user, team } = await paidPlan('lead', 3000);
      const a = await adjust(user, team, 5, 100);
      await member(team); await member(team); await member(team);
      const first = await event('refunded', a.id); const s1 = await invoiceRow(a.id);
      let mid;
      if (way === 'restored') { mid = await event('restored', a.id); }
      else if (way === 'currency') mid = await event('refunded', a.id, { cents: 100, currency: 'EUR' });
      else mid = await event('paid', a.id, { payment: 'x' + a.id, cents: 500 });
      const s2 = await invoiceRow(a.id);
      const last = await event('refunded', a.id, way === 'second' ? { payment: 'x' + a.id } : {});
      await harness.root(`delete from public.team_members where team_id=$1 and user_id<>$2`, [team, user]);
      const retry = await adm('public.admin_retry_billing_invoice($1)', [a.id]);
      return { first, s1, mid, s2, last, retry, end: await invoiceRow(a.id), tariff: await tariffOf(team) };
    });
  await probe('T4 restored before disputed', async () => {
    const { team, invoice } = await paidPlan();
    const a = await event('restored', invoice); const b = await event('disputed', invoice);
    return { a, b, inv: await invoiceRow(invoice), t: await tariffOf(team) };
  });
  await probe('T4b restore wipes a true partial refund', async () => {
    const { invoice } = await paidPlan();
    await event('refunded', invoice, { cents: 1500 }); await event('disputed', invoice, { cents: 2000 });
    const o = await event('restored', invoice);
    return { o, p: await harness.root('select amount_cents, refunded_cents from private.billing_payments where invoice_id=$1', [invoice]) };
  });
  await probe('T5 bonus out of nothing', async () => {
    const u = await person(); const team = await space(u); const f = await bonus(u, 20);
    const one = (await create(u, { team, plan: 'lead', cents: 3000, bonus: true })).invoice!;
    await harness.root(`update public.referral_accruals set voided_at=now() where referrer_id=$1`, [u]);
    const before = await avail(u);
    const two = await create(u, { team, plan: 'solo', cents: 2000, bonus: true });
    void f;
    return { one: one.bonusCents, before, two, t: await tariffOf(team) };
  });
  await probe('T6 adjust refund eats renewal seats', async () => {
    const { user, team, invoice } = await paidPlan('lead', 3000);
    const a = await adjust(user, team, 7, null);
    const q = await create(user, { team, plan: 'lead', people: 7, cents: 1 });
    const b = await create(user, { team, plan: 'lead', people: 7, cents: q.amountCents! });
    await event('paid', b.invoice!.id, { cents: q.amountCents! });
    const s0 = await tariffOf(team);
    await event('refunded', invoice); const s1 = await tariffOf(team);
    const r = await event('refunded', a.id);
    const pr = await harness.root('select kind, period_from::text, period_to::text from private.billing_invoices where team_id=$1', [team]);
    return { paidForRenewal: q.amountCents, s0, s1, r, inv: await invoiceRow(a.id), end: await tariffOf(team), pr };
  });
  await probe('T7 late payment of a canceled invoice', async () => {
    const u = await person(); const team = await space(u);
    const a = (await create(u, { team, plan: 'solo', cents: 2000 })).invoice!;
    const q = await create(u, { team, plan: 'lead', storage: 200, cents: 1, period: 'year' });
    const b = (await create(u, { team, plan: 'lead', storage: 200, cents: q.amountCents!, period: 'year' })).invoice!;
    await event('paid', b.id, { cents: q.amountCents! }); const s = await tariffOf(team);
    const o = await event('paid', a.id, { cents: 2000 });
    return { bought: q.amountCents, s, o, a: await invoiceRow(a.id), end: await tariffOf(team) };
  });
  await probe('T8 undo of end-now drops paid storage', async () => {
    const { user, team } = await paidPlan('lead', 3000); const a = await adjust(user, team, null, 200);
    const t = await tid(team);
    const mut = (action: string, input: string) => adm(
      `public.admin_mutate_space_tariff($1, gen_random_uuid(), (select updated_at from public.space_tariffs where id=$1), '${action}', '${input}')`, [t]);
    const s0 = await tariffOf(team); const m = await mut('end', '{"now":true}');
    const ev = (await harness.root<{ id: string }>(`select id from public.space_tariff_events where tariff_id=$1 and kind='ended_now'`, [t]))[0]?.id;
    const u = await adm('public.admin_undo_space_tariff_event($1)', [ev]);
    return { cents: a.cents, s0, m: typeof m === 'string' ? m : 'ok', u: typeof u === 'string' ? u : 'ok', end: await tariffOf(team) };
  });
  await probe('T8b undo of a plan change', async () => {
    const { user, team } = await paidPlan('lead', 3000); await adjust(user, team, null, 200);
    const t = await tid(team);
    const m = await adm(`public.admin_mutate_space_tariff($1, gen_random_uuid(), (select updated_at from public.space_tariffs where id=$1), 'update', '{"plan":"start","extraSeats":0}')`, [t]);
    const ev = (await harness.root<{ id: string }>(`select id from public.space_tariff_events where tariff_id=$1 and kind='updated'`, [t]))[0]?.id;
    const u = await adm('public.admin_undo_space_tariff_event($1)', [ev]);
    return { m: typeof m === 'string' ? m : 'ok', u: typeof u === 'string' ? u : 'ok', end: await tariffOf(team) };
  });
  await probe('T9 failed attempt then paid, with bonus', async () => {
    const u = await person(); const team = await space(u); await bonus(u, 10);
    const i = (await create(u, { team, plan: 'solo', cents: 2000, bonus: true })).invoice!;
    const f = await event('failed', i.id, { payment: 'try1' + i.id }); const p = await event('paid', i.id, { payment: 'try2' + i.id, cents: i.dueCents });
    return { due: i.dueCents, f, p, retry: await adm('public.admin_retry_billing_invoice($1)', [i.id]), inv: await invoiceRow(i.id), t: (await tariffOf(team)) ?? null };
  });
  await probe('T10 refund after an admin shortened the plan', async () => {
    const { user, team } = await paidPlan();
    const b = (await create(user, { team, plan: 'solo', cents: 2000 })).invoice!; await event('paid', b.id, { cents: 2000 });
    await harness.root(`update public.space_tariffs set ends_on = private.kyiv_today() + 35 where team_id=$1`, [team]);
    const r = await event('refunded', b.id); return { r, t: await tariffOf(team) };
  });
  await probe('T11 code days burnt by a refunded purchase', async () => {
    const u = await person(); const team = await space(u);
    await harness.root(`insert into public.space_tariffs (owner_email, owner_id, team_id, plan_code, extra_seats, ends_on, source, claimed_at, bound_at)
      select email, id, $2, 'solo', 0, private.kyiv_today() + 200, 'trial', now(), now() from auth.users where id=$1`, [u, team]);
    const i = (await create(u, { team, plan: 'lead', cents: 3000 })).invoice!;
    const p = await event('paid', i.id, { cents: 3000 }); const mid = await tariffOf(team);
    const r = await event('refunded', i.id); return { p, mid, r, t: await tariffOf(team) };
  });
  for (const code of ['55000', '40001', '42501'])
    await probe('T12 grant stopped by ' + code, async () => {
      const u = await person(); const team = await space(u);
      const i = (await create(u, { team, plan: 'solo', cents: 2000 })).invoice!;
      await harness.root(`create function private.t_no() returns trigger language plpgsql as $f$ begin raise exception 'BUSINESS' using errcode='${code}'; end; $f$`);
      await harness.root(`create trigger t_no before insert on public.space_tariffs for each row execute function private.t_no()`);
      const r = await event('paid', i.id, { id: 'e12' + code, cents: 2000 }).catch(e => 'THROW ' + (e as Error).message);
      await harness.root('drop trigger t_no on public.space_tariffs'); await harness.root('drop function private.t_no()');
      return { r, inv: await invoiceRow(i.id), pays: await count('private.billing_payments where invoice_id=$1', [i.id]), journal: await count(`private.billing_journal where event_id=$1`, ['e12' + code]) };
    });
  await probe('T14 acl', async () => harness.root(
    `select n.nspname||'.'||p.proname as f, has_function_privilege('anon',p.oid,'execute') a, has_function_privilege('authenticated',p.oid,'execute') u, has_function_privilege('service_role',p.oid,'execute') s, p.prosecdef d, p.proconfig::text c
     from pg_proc p join pg_namespace n on n.oid=p.pronamespace where p.proname ~ 'billing' or p.proname in ('record_tariff_payment','admin_record_tariff_payment','admin_void_tariff_payment','space_capacity_bytes')
     order by 1`));
  await probe('T15 money of an unknown or another invoice', async () => {
    const { invoice } = await paidPlan(); const o = await paidPlan();
    const a = await event('paid', uuid(77), { payment: 'lost1', cents: 5000 });
    const b = await event('paid', o.invoice, { payment: `pay-${invoice}`, cents: 9000 });
    const list = (await adm('public.admin_list_billing_invoices(true)')) as { id: string }[];
    return { a, b, seen: list.filter(x => [uuid(77), o.invoice].includes(x.id)).length };
  });
  await probe('T16 orders', async () => {
    const out: Record<string, number> = {};
    const evs = [['paid', 2000], ['refunded', 2000], ['paid', 2000], ['pending', null], ['refunded', 700]] as const;
    const perms: number[][] = []; const go = (p: number[], rest: number[]) => { if (!rest.length) perms.push(p); rest.forEach((x, i) => go([...p, x], rest.filter((_, j) => j !== i))); };
    go([], [0, 1, 2, 3, 4]);
    for (const p of perms) {
      const u = await person(); const team = await space(u);
      const i = (await create(u, { team, plan: 'solo', cents: 2000 })).invoice!;
      for (const k of p) await event(evs[k]![0], i.id, { cents: evs[k]![1] });
      const r = await invoiceRow(i.id); const t = await tariffOf(team);
      const live = await count('public.tariff_payments where payer_id=$1 and voided_at is null', [u]);
      const key = `${r.status}/${r.attention}/${t?.live ?? 'none'}/${live}`; out[key] = (out[key] ?? 0) + 1;
    }
    return out;
  });
  await probe('T17 admin record/void', async () => {
    const { team, user } = await paidPlan(); const t = await tid(team);
    const rec = () => adm('public.admin_record_tariff_payment($1, 20, private.kyiv_today_t(), null)', [t]);
    await harness.root(`create function private.kyiv_today_t() returns date language sql as 'select private.kyiv_today()'`);
    const a = await rec(); const b = await rec();
    const own = (await harness.root<{ id: string }>('select id from public.tariff_payments where tariff_id=$1 and billing_payment_id is not null', [t]))[0]!.id;
    const v = await adm('public.admin_void_tariff_payment($1)', [own]);
    const w = await adm('public.admin_void_tariff_payment($1)', [(a as { payment: { id: string } }).payment.id]);
    const st = await harness.asUser(user, 'select public.admin_void_tariff_payment($1)', [own]).catch(e => (e as Error).message);
    return { a, b, v, w, st };
  });
  await probe('T18 marking one of two payments', async () => {
    const { team, invoice } = await paidPlan(); await event('paid', invoice, { payment: 'dup' + invoice, cents: 2000 });
    const s = await invoiceRow(invoice); const m = await adm('public.admin_mark_billing_refunded($1)', [invoice]);
    return { s, m, t: await tariffOf(team) };
  });
  await probe('T19 no price', async () => {
    const { user, team } = await paidPlan('lead', 3000);
    await harness.root(`update public.tariff_plans set price_month_usd = null where code='lead'`);
    const r = await create(user, { team, kind: 'adjust', people: 500, storage: 2000, period: null, cents: 1 });
    await harness.root(`update public.tariff_plans set price_month_usd = 30 where code='lead'`); return r;
  });
  await probe('T20 old admin payment turns code days into paid', async () => {
    const u = await person(); const team = await space(u);
    await harness.root(`insert into public.space_tariffs (owner_email, owner_id, team_id, plan_code, extra_seats, ends_on, source, claimed_at, bound_at)
      select email, id, $2, 'solo', 0, private.kyiv_today() + 200, 'trial', now(), now() from auth.users where id=$1`, [u, team]);
    await harness.root(`insert into public.tariff_payments (tariff_id, payer_id, amount_usd, paid_on) values ($1, $2, 1, private.kyiv_today() - 300)`, [await tid(team), u]);
    return (await harness.asUser(u, `select public.billing_quote($1,'plan','lead',null,null,'month',null) as r`, [team]))[0];
  });
}, 150_000);
