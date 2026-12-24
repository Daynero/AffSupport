/**
 * 099 — two things at once to one person's money, on a real PostgreSQL with real locks. The SQL
 * tests run on one connection and cannot show this.
 *
 * What two acts leave behind must be what they leave one after the other, in either order. Each
 * pair is run both ways apart; then the second starts while the first still holds its transaction;
 * then both start together. A result neither order gives, and a deadlock, are failures.
 *
 * It switches paying on and makes people, so it runs only on a throwaway database: in CI after
 * `npx supabase db start`.
 */
import { randomUUID } from 'node:crypto';
import pg from 'pg';

if (!process.env.CI)
  throw new Error('This check writes: it runs only on a throwaway database, in CI.');
const TARGET = 'postgresql://postgres:postgres@127.0.0.1:54322/postgres';
const RACES = Number(process.env.RACES ?? 12);

const clients = Array.from({ length: 3 }, () => new pg.Client({ connectionString: TARGET }));
const [control, left, right] = clients;
/** @type {(sql: string, args?: unknown[], on?: pg.Client) => Promise<any[]>} */
const rows = async (sql, args = [], on = control) => (await on.query(sql, args)).rows;
const value = async (sql, args, on) => (await rows(sql, args, on))[0]?.v;

let seq = 0;
async function person() {
  const id = randomUUID();
  seq += 1;
  await rows(
    `insert into auth.users (id, email, email_confirmed_at, last_sign_in_at) values ($1, $2, now(), now())`,
    [id, `race-${seq}-${id.slice(0, 8)}@billing.test`]
  );
  await rows(
    `insert into public.profiles (id, display_name, account_status) values ($1, 'Racer', 'active')
     on conflict (id) do update set account_status = 'active'`,
    [id]
  );
  return id;
}
const space = owner =>
  value(
    `with made as (insert into public.teams (name, owner_id, storage_backend) values ('Race', $1, 'r2') returning id),
          member as (insert into public.team_members (team_id, user_id, base_role)
                     select id, $1, 'admin' from made)
     select id as v from made`,
    [owner]
  );

const create = (c, on = control) =>
  value(
    `select public.service_billing_create($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, 'card') as v`,
    [
      c.user,
      c.request ?? randomUUID(),
      c.cents,
      c.team,
      c.kind ?? 'plan',
      c.plan ?? null,
      c.buyers ?? null,
      c.helpers ?? null,
      c.storage ?? null,
      (c.kind ?? 'plan') === 'plan' ? 'month' : null,
      c.cells ?? null,
      c.bonus ?? false
    ],
    on
  );
/** An invoice at the server's own price. */
async function order(choice) {
  const asked = await create({ ...choice, cents: -1 });
  const made = await create({ ...choice, cents: asked.amountCents });
  if (!made.ok) throw new Error(`not made: ${JSON.stringify([choice, asked, made])}`);
  return { id: made.invoice.id, cents: made.invoice.dueCents };
}
const event = (kind, invoice, on = control, id = randomUUID()) =>
  value(
    `select public.service_billing_apply_event('sandbox', $1, $2, $3, $4, $5, 'USD', now(), null) as v`,
    [id, kind, invoice.id, `pay-${invoice.id}`, kind === 'paid' ? invoice.cents : null],
    on
  );
async function paid(choice) {
  const invoice = await order(choice);
  if (invoice.cents > 0) await event('paid', invoice);
  return invoice;
}
async function asUser(user, sql, args, on) {
  await rows(
    `select set_config('request.jwt.claim.sub', $1, true),
            set_config('request.jwt.claims', json_build_object('sub', $1::text, 'role', 'authenticated')::text, true)`,
    [user],
    on
  );
  await on.query('set local role authenticated');
  await rows(sql, args, on);
  await on.query('reset role');
}
/** The person's plan as it is `days` later: every day written down moves back. */
const pass = (team, days) =>
  rows(
    `with t as (update public.space_tariffs set ends_on = ends_on - $2::integer where team_id = $1 returning id),
          s as (update private.billing_scheduled as s set current_ends_on = s.current_ends_on - $2::integer
                  from t where s.tariff_id = t.id)
     update private.billing_invoices as i
        set period_from = i.period_from - $2::integer, period_to = i.period_to - $2::integer
       from t where i.tariff_id = t.id`,
    [team, days]
  );

/** All that money and a plan leave behind, without ids, times or the order of rows. */
const trace = user =>
  value(
    `select jsonb_build_object(
       'plans', (select jsonb_agg(p order by p::text) from (
          select t.plan_code, t.extra_seats, t.helper_seats, t.extra_storage_gb,
                 t.ends_on - private.kyiv_today() as days, t.revoked_at is null as live,
                 t.team_id is not null as bound,
                 (select s.plan_code || ' in ' || (s.current_ends_on - private.kyiv_today())
                    from private.billing_scheduled as s where s.tariff_id = t.id) as next
            from public.space_tariffs as t where t.owner_id = $1) as p),
       'invoices', (select jsonb_agg(i order by i::text) from (
          select i.kind, i.plan_code, i.status, i.attention, i.amount_cents, i.bonus_cents,
                 i.given_at is not null as given
            from private.billing_invoices as i where i.user_id = $1) as i),
       'payments', (select jsonb_agg(p order by p::text) from (
          select p.amount_cents, p.kept_cents from private.billing_payments as p
            join private.billing_invoices as i on i.id = p.invoice_id where i.user_id = $1) as p),
       'cells', (select coalesce(sum(amount), 0) from private.ai_credit_bonuses where user_id = $1),
       'bonus', private.referral_available($1),
       'friend', (select coalesce(sum(a.amount_usd), 0) from public.referral_accruals as a
                    join public.tariff_payments as p on p.id = a.payment_id
                   where p.payer_id = $1 and a.voided_at is null))::text as v`,
    [user]
  );

const buyer = async () => {
  const user = await person();
  const friend = await person();
  await rows(
    `insert into public.referral_attributions (referred_id, referrer_id, code) values ($1, $2, 'RACE')`,
    [user, friend]
  );
  return { user, team: await space(user) };
};
const withPlan = async plan => {
  const who = await buyer();
  return { ...who, first: await paid({ ...who, plan }) };
};
const job = name => (_, on) => rows(`select private.${name}()`, [], on);

/** Two acts and what stands before them. */
const PAIRS = {
  'one event told twice': {
    before: async () => {
      const who = await buyer();
      return { ...who, one: await order({ ...who, plan: 'solo' }), event: randomUUID() };
    },
    acts: [
      (w, on) => event('paid', w.one, on, w.event),
      (w, on) => event('paid', w.one, on, w.event)
    ]
  },
  'one payment in two events': {
    before: async () => {
      const who = await buyer();
      return { ...who, one: await order({ ...who, plan: 'solo' }) };
    },
    acts: [(w, on) => event('paid', w.one, on), (w, on) => event('paid', w.one, on)]
  },
  'money and its return': {
    before: async () => {
      const who = await buyer();
      return { ...who, one: await order({ ...who, plan: 'solo' }) };
    },
    acts: [(w, on) => event('paid', w.one, on), (w, on) => event('refunded', w.one, on)]
  },
  'money and «Скасувати»': {
    before: async () => {
      const who = await buyer();
      return { ...who, one: await order({ ...who, plan: 'solo' }) };
    },
    acts: [
      (w, on) => event('paid', w.one, on),
      (w, on) => asUser(w.user, 'select public.billing_cancel($1)', [w.one.id], on)
    ]
  },
  'one press sent twice': {
    before: async () => ({ ...(await buyer()), request: randomUUID() }),
    acts: [0, 1].map(
      () => (w, on) => create({ ...w, plan: 'solo', cents: 2000, request: w.request }, on)
    )
  },
  'two tabs press «Оплатити»': {
    before: buyer,
    acts: [0, 1].map(() => (w, on) => create({ ...w, plan: 'solo', cents: 2000 }, on))
  },
  'two tabs spend one bonus': {
    before: async () => {
      const who = await buyer();
      const other = await withPlan('solo');
      await rows(
        `insert into public.referral_accruals (payment_id, referrer_id, referred_id, percent, amount_usd, confirm_after)
         select id, $1, payer_id, 15, 25, private.kyiv_today() - 1 from public.tariff_payments where payer_id = $2
         on conflict (payment_id) do update set referrer_id = excluded.referrer_id, amount_usd = 25,
           confirm_after = excluded.confirm_after`,
        [who.user, other.user]
      );
      return { ...who, second: await space(who.user) };
    },
    acts: [
      (w, on) => create({ ...w, plan: 'solo', cents: 2000, bonus: true }, on),
      (w, on) => create({ ...w, plan: 'lead', cents: 6900, bonus: true }, on)
    ]
  },
  'both tabs are paid': {
    before: async () => {
      const who = await buyer();
      const one = await order({ ...who, plan: 'solo' });
      return { ...who, one, two: await order({ ...who, plan: 'solo' }) };
    },
    acts: [(w, on) => event('paid', w.one, on), (w, on) => event('paid', w.two, on)]
  },
  'a renewal and a pack': {
    before: async () => {
      const who = await withPlan('solo');
      const one = await order({ ...who, plan: 'solo' });
      const two = await order({ ...who, kind: 'adjust', storage: 10 });
      return { ...who, one, two };
    },
    acts: [(w, on) => event('paid', w.one, on), (w, on) => event('paid', w.two, on)]
  },
  'a dearer plan and the return of the earlier one': {
    before: async () => {
      const who = await withPlan('solo');
      return { ...who, one: await order({ ...who, plan: 'lead' }) };
    },
    acts: [(w, on) => event('paid', w.one, on), (w, on) => event('refunded', w.first, on)]
  },
  'both of two plans are returned': {
    before: async () => {
      const who = await withPlan('solo');
      return { ...who, one: await paid({ ...who, plan: 'lead' }) };
    },
    acts: [(w, on) => event('refunded', w.one, on), (w, on) => event('refunded', w.first, on)]
  },
  'cells told twice': {
    before: async () => {
      const who = await withPlan('solo');
      return { ...who, one: await order({ ...who, kind: 'cells', cells: 500 }) };
    },
    acts: [(w, on) => event('paid', w.one, on), (w, on) => event('paid', w.one, on)]
  },
  'the cheaper plan takes its place while it is returned': {
    before: async () => {
      const who = await withPlan('lead');
      const one = await paid({ ...who, plan: 'solo' });
      await pass(who.team, 40);
      return { ...who, one };
    },
    acts: [job('billing_switch'), (w, on) => event('refunded', w.one, on)]
  },
  'the switch runs twice': {
    before: async () => {
      const who = await withPlan('lead');
      await paid({ ...who, plan: 'solo' });
      await pass(who.team, 40);
      return who;
    },
    acts: [job('billing_switch'), job('billing_switch')]
  },
  'money while the invoice runs out': {
    before: async () => {
      const who = await buyer();
      const one = await order({ ...who, plan: 'solo' });
      await rows(
        `update private.billing_invoices set created_at = now() - interval '3 days',
           expires_at = now() - interval '1 hour' where id = $1`,
        [one.id]
      );
      return { ...who, one };
    },
    acts: [(w, on) => event('paid', w.one, on), job('billing_expire')]
  },
  'a return while the unfinished are finished': {
    before: () => withPlan('solo').then(who => ({ ...who, one: who.first })),
    acts: [(w, on) => event('refunded', w.one, on), job('billing_finish')]
  }
};

const failed = [];
async function act(on, run, who) {
  await on.query('begin');
  try {
    await run(who, on);
  } catch (error) {
    await on.query('rollback');
    const { code, message } = /** @type {pg.DatabaseError} */ (error);
    if (['40P01', '55P03', '40001'].includes(code ?? '')) throw error;
    return `refused ${message}`;
  }
  return null;
}
async function apart(pair, order) {
  const who = await pair.before();
  for (const index of order)
    if (!(await act(control, pair.acts[index], who))) await control.query('commit');
  return trace(who.user);
}
const done = async (on, refused) => refused ?? (await on.query('commit'), null);

for (const client of clients) await client.connect();
try {
  await rows(`update private.billing_providers set enabled = true where sandbox`);
  await rows(`update private.billing_settings set enabled = true`);
  for (const [name, pair] of Object.entries(PAIRS)) {
    try {
      const fair = new Set([await apart(pair, [0, 1]), await apart(pair, [1, 0])]);
      const tell = (how, result) => {
        if (fair.has(result)) return;
        failed.push(name);
        console.error(
          `FAIL ${name} (${how})\n  got  ${result}\n  fair ${[...fair].join('\n       ')}`
        );
      };
      let waited = 0;
      for (const [first, second] of [
        [0, 1],
        [1, 0]
      ]) {
        const who = await pair.before();
        const { rows: pid } = await right.query('select pg_backend_pid() as v');
        const held = await act(left, pair.acts[first], who);
        const other = act(right, pair.acts[second], who).then(refused => done(right, refused));
        for (let i = 0; i < 20; i += 1) {
          await new Promise(resolve => setTimeout(resolve, 20));
          if (await value('select cardinality(pg_blocking_pids($1)) > 0 as v', [pid[0].v])) {
            waited += 1;
            break;
          }
        }
        await done(left, held);
        await other;
        tell(first ? 'second held' : 'first held', await trace(who.user));
      }
      for (let race = 0; race < RACES; race += 1) {
        const who = await pair.before();
        await Promise.all(
          [left, right].map((on, index) => act(on, pair.acts[index], who).then(no => done(on, no)))
        );
        tell(`race ${race + 1}`, await trace(who.user));
      }
      console.log(
        `${failed.includes(name) ? 'FAIL' : 'ok  '} ${name}: ${fair.size} fair, waited ${waited}/2`
      );
    } catch (error) {
      failed.push(name);
      const { code = '', message, where = '' } = /** @type {pg.DatabaseError} */ (error);
      console.error(`FAIL ${name}: ${code} ${message} ${where}`);
      for (const client of clients) await client.query('rollback').catch(() => undefined);
    }
  }
} finally {
  await Promise.all(clients.map(client => client.end()));
}
if (failed.length) process.exitCode = 1;
console.log(
  failed.length ? `${new Set(failed).size} failed` : `all ${Object.keys(PAIRS).length} hold`
);
