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

/**
 * 099 «Приведи друга» with money out: a payout, a school's codes and the cells, two at once.
 * Each pair names its own trace — what is left is not a buyer's plan.
 */
const WALLET = 'TQn9Y2khEsLJW1ChVWFMSMeRDow5KcbLSE';
/** A referrer with $25 past the hold, from one paid plan of a person they brought. */
const earned = async () => {
  const who = await buyer();
  const first = await paid({ ...who, plan: 'solo' });
  await rows(
    `update public.referral_accruals set amount_usd = 25, confirm_after = private.kyiv_today() - 1
      where referred_id = $1`,
    [who.user]
  );
  const referrer = await value(
    'select referrer_id as v from public.referral_attributions where referred_id = $1',
    [who.user]
  );
  return { ...who, first, referrer };
};
const payout = (w, on) =>
  asUser(w.referrer, 'select public.request_referral_payout($1)', [WALLET], on);
const moneyTrace = w =>
  value(
    `select jsonb_build_object(
       'requests', (select jsonb_agg(r order by r::text) from (
          select q.kind, q.amount_usd, q.status from public.referral_requests as q where q.user_id = $1) as r),
       'earned', (select coalesce(sum(a.amount_usd), 0) from public.referral_accruals as a
                   where a.referrer_id = $1 and a.voided_at is null),
       'available', private.referral_available($1),
       'balance', private.billing_bonus_balance($1))::text as v`,
    [w.referrer]
  );

const partner = async (limit = 30) => {
  const user = await person();
  await rows('insert into private.referral_partners (user_id, student_limit) values ($1, $2)', [
    user,
    limit
  ]);
  return user;
};
const newCodes = (school, count, on) =>
  asUser(school, 'select public.create_referral_student_codes($1)', [count], on);
const codeCount = w =>
  value('select count(*)::text as v from public.promo_codes where referrer_id = $1', [w.school]);

const holder = async cells => {
  const user = await person();
  await rows('insert into private.ai_credit_grants (user_id, daily_grant) values ($1, 0)', [user]);
  await rows(`select private.ai_grant_bonus_cells($1, $2, 'race')`, [user, cells]);
  return user;
};
const debit = (w, on) =>
  rows(
    `select public.service_ai_credit_debit($1, $2, 'launch_assistant', 80,
            (select price_version from private.ai_settings), null, 0.001)`,
    [w.user, randomUUID()],
    on
  );

/** Two acts and what stands before them. */
const PAIRS = {
  'two payout requests at once': {
    before: earned,
    acts: [payout, payout],
    trace: moneyTrace
  },
  'a payout request and the refund of the money behind it': {
    before: earned,
    acts: [payout, (w, on) => event('refunded', w.first, on)],
    trace: moneyTrace
  },
  'one student code on two accounts': {
    before: async () => {
      const school = await partner();
      const users = [await person(), await person()];
      const made = `RACE${randomUUID().replaceAll('-', '').slice(0, 12).toUpperCase()}`;
      await rows(
        `insert into public.promo_codes (code, plan_code, days, max_redemptions, referrer_id, created_by)
         values ($1, 'start', 60, 1, $2, $2)`,
        [made, school]
      );
      return { school, users, code: made };
    },
    acts: [0, 1].map(
      index => (w, on) =>
        asUser(w.users[index], 'select public.redeem_promo_code($1)', [w.code], on)
    ),
    trace: w =>
      value(
        `select jsonb_build_object(
           'used', (select count(*) from public.promo_redemptions as r
                      join public.promo_codes as c on c.id = r.code_id where c.code = $1),
           'plans', (select count(*) from public.space_tariffs where owner_id = any($2::uuid[])),
           'students', (select count(*) from public.referral_attributions where referred_id = any($2::uuid[])))::text as v`,
        [w.code, w.users]
      )
  },
  '«Створити код» twice at 29 of 30': {
    before: async () => {
      const school = await partner();
      await rows(
        `insert into public.promo_codes (code, plan_code, days, max_redemptions, referrer_id, created_by)
         select 'L' || upper(substr(md5(gen_random_uuid()::text), 1, 16)), 'start', 60, 1, $1, $1
           from generate_series(1, 29)`,
        [school]
      );
      return { school };
    },
    acts: [0, 1].map(() => (w, on) => newCodes(w.school, 1, on)),
    trace: codeCount
  },
  // One batch of the two fits into 30: the other makes none, so 20 stay.
  'two batches of 20 codes at once': {
    before: async () => ({ school: await partner() }),
    acts: [0, 1].map(() => (w, on) => newCodes(w.school, 20, on)),
    trace: codeCount
  },
  // Each partner writes it in their own letters: the second «О» is Cyrillic.
  'one public code taken by two partners': {
    before: async () => {
      const name = `RACE${randomUUID().replaceAll('-', '').slice(0, 12).toUpperCase()}`;
      return { schools: [await partner(), await partner()], names: [`${name}O`, `${name}О`] };
    },
    acts: [0, 1].map(
      index => (w, on) =>
        asUser(w.schools[index], 'select public.set_referral_public_code($1)', [w.names[index]], on)
    ),
    trace: w =>
      value(
        `select jsonb_build_object(
           'names', (select count(*) from private.code_names where look = private.code_look($1)),
           'first', (select count(*) from private.referral_public_codes where user_id = $2),
           'second', (select count(*) from private.referral_public_codes where user_id = $3))::text as v`,
        [w.names[0], ...w.schools]
      )
  },
  // One place is left of the twenty: one of the two new codes takes it.
  'two new public codes at 19 of 20': {
    before: async () => {
      const school = await partner();
      const word = () => `N${randomUUID().replaceAll('-', '').slice(0, 14).toUpperCase()}`;
      await rows(
        `insert into private.referral_public_codes (code, user_id)
         select 'N' || upper(substr(md5(gen_random_uuid()::text), 1, 14)), $1 from generate_series(1, 19)`,
        [school]
      );
      return { school, names: [word(), word()] };
    },
    acts: [0, 1].map(
      index => (w, on) =>
        asUser(w.school, 'select public.set_referral_public_code($1)', [w.names[index]], on)
    ),
    trace: w =>
      value('select count(*)::text as v from private.referral_public_codes where user_id = $1', [
        w.school
      ])
  },
  'the same cells spent twice': {
    before: async () => ({ user: await holder(100) }),
    acts: [debit, debit],
    trace: w =>
      value(
        `select jsonb_build_object(
           'balance', private.ai_bonus_balance($1),
           'taken', (select coalesce(sum(amount), 0) from private.ai_credit_bonus_uses where user_id = $1),
           'charges', (select count(*) from private.ai_credit_ledger where user_id = $1 and kind = 'debit'))::text as v`,
        [w.user]
      )
  },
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
         on conflict (payment_id, part) do update set referrer_id = excluded.referrer_id, amount_usd = 25,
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
  // The money is in the purchase or it is taken back: never both.
  'a payment by hand taken back while a purchase takes it over': {
    before: async () => {
      const who = await buyer();
      const admin = await person();
      await rows('insert into public.admin_users (user_id) values ($1)', [admin]);
      const tariff = await value(
        `insert into public.space_tariffs (owner_email, owner_id, team_id, plan_code, ends_on)
         select u.email, u.id, $2, 'solo', private.kyiv_today() + 30
           from auth.users as u where u.id = $1 returning id as v`,
        [who.user, who.team]
      );
      const payment = await value(
        `select private.record_tariff_payment($1, 20, private.kyiv_today(), null, $2, null, null,
                  private.kyiv_today(), private.kyiv_today() + 30) -> 'payment' ->> 'id' as v`,
        [tariff, admin]
      );
      return { ...who, admin, payment, one: await order({ ...who, plan: 'lead' }) };
    },
    acts: [
      (w, on) => event('paid', w.one, on),
      (w, on) => asUser(w.admin, 'select public.admin_void_tariff_payment($1)', [w.payment], on)
    ],
    trace: async w =>
      `${await trace(w.user)} ${await value(
        `select jsonb_build_object('stands', p.voided_at is null, 'credits', (
                  select count(*) from private.billing_credits as c
                   where c.from_payment = p.id and c.closed_at is null))::text as v
           from public.tariff_payments as p where p.id = $1`,
        [w.payment]
      )}`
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

const leftBy = (pair, who) => (pair.trace ? pair.trace(who) : trace(who.user));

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
  return leftBy(pair, who);
}
const done = async (on, refused) => refused ?? (await on.query('commit'), null);

for (const client of clients) await client.connect();
try {
  await rows(`update private.billing_providers set enabled = true where sandbox`);
  await rows(`update private.billing_settings set enabled = true`);
  await rows(`select private.set_bonus_programs(true)`);
  await rows(`update public.referral_settings set cash_open = true`);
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
        tell(first ? 'second held' : 'first held', await leftBy(pair, who));
      }
      for (let race = 0; race < RACES; race += 1) {
        const who = await pair.before();
        await Promise.all(
          [left, right].map((on, index) => act(on, pair.acts[index], who).then(no => done(on, no)))
        );
        tell(`race ${race + 1}`, await leftBy(pair, who));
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
