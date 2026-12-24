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
  const answer = await rows(sql, args, on);
  await on.query('reset role');
  return answer;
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

/* A team whose owner lets it grow (team auto-expansion). */

const GB = 1_000_000_000;
const hex = () => randomUUID().replaceAll('-', '').repeat(2);
/** A person's own call before a race: a transaction of its own. */
async function call(user, sql, args) {
  await rows('begin');
  try {
    const answer = await asUser(user, sql, args, control);
    await rows('commit');
    return answer[0];
  } catch (error) {
    await rows('rollback');
    throw error;
  }
}
const seated = async (team, kind) => {
  const user = await person();
  await rows(
    `insert into public.team_members (team_id, user_id, base_role) values ($1, $2, 'editor')`,
    [team, user]
  );
  await rows(`update public.team_members set seat_kind = $3 where team_id = $1 and user_id = $2`, [
    team,
    user,
    kind
  ]);
  return user;
};
const upload = (w, user, gb, on = control, content = hex()) =>
  value(
    'select public.service_admit_space_upload($1, $2::jsonb) as v',
    [
      user,
      JSON.stringify({
        teamId: w.team,
        contentId: content,
        name: `${content.slice(-6)}.mp4`,
        contentType: 'video/mp4',
        bytes: String(gb * GB),
        ingress: 'explorer',
        idempotencyKey: hex()
      })
    ],
    on
  );
/* A file that was paid for, sent whole and not yet written down as the space's. */
const sent = async () => {
  const w = await growing();
  const content = hex();
  await rows('delete from private.billing_expansion_needs where team_id <> $1', [w.team]);
  await upload(w, w.user, 99);
  await upload(w, w.user, 99);
  await upload(w, w.user, 20, control, content);
  await event('paid', await dueOrder(w), control);
  const { uploadId } = await upload(w, w.user, 20, control, content);
  await rows('select public.service_attach_space_upload($1, $2, $3)', [
    uploadId,
    w.user,
    `r2-${uploadId}`
  ]);
  await rows('select public.service_mark_space_upload_completing($1, $2, $3, $4, $5)', [
    uploadId,
    w.team,
    w.user,
    content,
    `${'e'.repeat(32)}-1`
  ]);
  return { ...w, uploadId };
};
const complete = (w, on) =>
  value(
    `select public.service_complete_space_upload($1, $2, $3, '{"category":"video","classificationSource":"mime","fileExtension":"mp4"}') as v`,
    [w.uploadId, w.team, w.user],
    on
  );
const SETTINGS = 'select public.set_team_expansion($1, $2, $3, $4, true, true, false) as v';
const settings = (w, on, enabled, budget) =>
  asUser(w.user, SETTINGS, [w.team, w.revision, enabled, budget], on);
/** `gb` of room in all, three buyers' seats of which two are taken, and the month's limit over it. */
const growing = async ({ gb = 200, over = 100_000, on = true } = {}) => {
  const user = await person();
  const team = await space(user);
  const perSeat = await value(
    `select storage_gb_per_seat as v from public.tariff_plans where code = 'lead'`
  );
  const w = { user, team, on };
  const first = await paid({
    ...w,
    plan: 'lead',
    buyers: 3,
    helpers: 0,
    storage: gb - 3 * perSeat
  });
  await rows(
    `with root as (insert into public.team_materials (team_id, name, kind) values ($1, 'Root', 'folder') returning id)
     update public.teams set storage_root_material_id = (select id from root) where id = $1`,
    [team]
  );
  const mate = await seated(team, 'buyer');
  if (on) await call(user, SETTINGS, [team, 0, true, first.cents + over]);
  const revision = on
    ? await value('select revision as v from private.billing_expansion_spaces where team_id = $1', [
        team
      ])
    : 0;
  return { ...w, first, mate, revision, month: first.cents };
};
const invited = async (w, kind = 'buyer') => {
  const who = await person();
  const email = await value('select email as v from auth.users where id = $1', [who]);
  const made = w.on
    ? await call(
        w.user,
        `select id as v from public.create_seat_invitation($1, $2, 'editor', $3::text::bytea, $4)`,
        [w.team, email, `\\x${hex()}`, kind]
      )
    : await call(
        w.user,
        `select id as v from public.create_invitation($1, $2, 'editor', $3::text::bytea)`,
        [w.team, email, `\\x${hex()}`]
      );
  return { id: made.v, who };
};
const invite = async (w, on, email) =>
  asUser(
    w.user,
    `select id from public.create_seat_invitation($1, $2, 'editor', $3::text::bytea, 'buyer')`,
    [w.team, email, `\\x${hex()}`],
    on
  );
const accept = (i, on) => asUser(i.who, 'select * from public.accept_invitation($1)', [i.id], on);
const knock = (i, on = control) =>
  on === control
    ? call(i.who, 'select public.knock_team_seat($1) as v', [i.id])
    : asUser(i.who, 'select public.knock_team_seat($1) as v', [i.id], on);
/** The invoice for what the owner's screen offers now. */
const dueOrder = async w => {
  const { v } = await call(w.user, 'select public.team_expansion($1) as v', [w.team]);
  if (!v.due || v.due.reason) throw new Error(`nothing is due: ${JSON.stringify(v)}`);
  const { buyers, helpers, storageGb } = v.due;
  return order({ user: w.user, team: w.team, kind: 'adjust', buyers, helpers, storage: storageGb });
};
/** Three buyers on three paid seats, one of them invited, and an invitation nobody paid a seat for. */
const crowded = async () => {
  const w = await growing();
  return { ...w, a: await invited(w), b: await invited(w) };
};
/** Fewer buyers and many helpers, dearer by the month: it starts today, and one buyer is too many. */
const otherTerms = w =>
  order({ user: w.user, team: w.team, plan: 'lead', buyers: 2, helpers: 30, storage: 0 });
const stranger = async () => {
  const id = await person();
  return value('select email as v from auth.users where id = $1', [id]);
};

/** What money left behind, and what the team has: places, room, and what waits for the owner. */
const teamTrace = async w => {
  const left = await value(
    `with t as (select t.* from public.space_tariffs as t where t.team_id = $1 and t.revoked_at is null
                 order by t.ends_on desc limit 1),
          s as (select c.* from t, private.expansion_seats(t) as c)
     select jsonb_build_object(
       'seats', (select to_jsonb(s) from s),
       -- With no plan there is nothing to be over.
       'broken', (select s.buyers_used > s.buyers or s.buyers_used + s.helpers_used > s.buyers + s.helpers
           or private.space_used_bytes($1) + private.space_reserved_bytes($1) > private.space_capacity_bytes($1) from s),
       'members', (select jsonb_agg(m order by m::text) from (
          select m.seat_kind, count(*) from public.team_members as m
           where m.team_id = $1 and m.status = 'active' group by 1) as m),
       'invitations', (select jsonb_agg(i order by i::text) from (
          select i.state, private.expansion_unpaid(i.id) as unpaid from public.team_invitations as i where i.team_id = $1) as i),
       'uploads', (select jsonb_agg(u order by u::text) from (
          select u.state, u.declared_bytes from public.space_uploads as u where u.team_id = $1) as u),
       'free', private.space_free_bytes($1),
       'needs', (select jsonb_agg(n order by n::text) from (
          select n.resource, n.state, n.reason, n.seat_kind, n.bytes, n.due, n.held
            from private.billing_expansion_needs as n where n.team_id = $1) as n),
       'due', (select to_jsonb(d) from t, private.expansion_target(t, 'due') as d),
       'asked', (select to_jsonb(a) from t, private.expansion_target(t, 'asked') as a),
       'auto', (select jsonb_build_array(e.enabled, e.budget_cents, e.auto_buyers, e.auto_helpers, e.auto_storage_gb)
                  from private.billing_expansion_spaces as e where e.team_id = $1))::text as v`,
    [w.team]
  );
  return `${left} ${await trace(w.user)}`;
};
const team = (before, ...acts) => ({ before, acts, trace: teamTrace });

/* A file of a buyer with a limit, in the invoice the owner is about to pay. */
const limited = async limit => {
  const w = await growing();
  const content = hex();
  await call(w.user, 'select public.set_expansion_limit($1, $2, $3)', [w.team, w.mate, limit]);
  await upload(w, w.user, 99);
  await upload(w, w.user, 99);
  await upload(w, w.mate, 20, control, content);
  const before = await value(
    'select extra_storage_gb as v from public.space_tariffs where team_id = $1 and revoked_at is null',
    [w.team]
  );
  return { ...w, content, before, bill: await dueOrder(w) };
};
const setLimit = gb => (w, on) =>
  asUser(w.user, 'select public.set_expansion_limit($1, $2, $3)', [w.team, w.mate, gb], on);
/** Money taken: the plan holds what the invoice was for and the file starts. Else neither. */
const paidFileStarts = async w => {
  const told = await teamTrace(w);
  const [money] = await rows(
    `select i.status = 'paid' as taken, t.extra_storage_gb as has, i.storage_gb as added
       from private.billing_invoices as i join public.space_tariffs as t on t.id = i.tariff_id
      where i.id = $1`,
    [w.bill.id]
  );
  const file = await upload(w, w.mate, 20, control, w.content);
  const broken = !money.taken || money.has !== w.before + money.added || file.kind !== 'session';
  return `${told} ${JSON.stringify({ file: [file.kind, file.expansion ?? null] })}${
    broken ? ` "broken": true ${JSON.stringify(money)}` : ''
  }`;
};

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
  },

  'two uploads take the last gigabytes, no expansion': team(
    () => growing({ on: false }),
    (w, on) => upload(w, w.user, 104, on),
    (w, on) => upload(w, w.mate, 105, on)
  ),
  'two uploads take the last gigabytes': team(
    async () => {
      const w = await growing();
      await upload(w, w.user, 100);
      return w;
    },
    (w, on) => upload(w, w.user, 60, on),
    (w, on) => upload(w, w.mate, 70, on)
  ),
  'two uploads ask, the limit holds one': team(
    async () => {
      const w = await growing({ over: 500 });
      await upload(w, w.user, 99);
      await upload(w, w.mate, 99);
      return w;
    },
    (w, on) => upload(w, w.user, 40, on),
    (w, on) => upload(w, w.mate, 41, on)
  ),
  'one file from two people': team(
    async () => {
      const w = await growing();
      await upload(w, w.user, 99);
      await upload(w, w.mate, 99);
      return { ...w, content: hex() };
    },
    (w, on) => upload(w, w.user, 40, on, w.content),
    (w, on) => upload(w, w.mate, 40, on, w.content)
  ),
  'two people take the last seat, no expansion': team(
    async () => {
      const w = await growing({ on: false });
      const a = await invited(w);
      return { ...w, a, email: await stranger() };
    },
    (w, on) => accept(w.a, on),
    (w, on) =>
      asUser(
        w.user,
        `select id from public.create_invitation($1, $2, 'editor', $3::text::bytea)`,
        [w.team, w.email, `\\x${hex()}`],
        on
      )
  ),
  'two invitations take the last seat': team(
    async () => ({ ...(await growing()), one: await stranger(), two: await stranger() }),
    (w, on) => invite(w, on, w.one),
    (w, on) => invite(w, on, w.two)
  ),
  'two people come, one seat is paid': team(
    async () => {
      const w = await growing();
      return { ...w, a: await invited(w), b: await invited(w) };
    },
    (w, on) => accept(w.a, on),
    (w, on) => accept(w.b, on)
  ),
  'the unpaid one knocks while the other takes their invitation back': team(
    async () => {
      const w = await growing();
      return { ...w, a: await invited(w), b: await invited(w) };
    },
    (w, on) => knock(w.b, on),
    (w, on) => asUser(w.user, 'select public.revoke_invitation($1)', [w.a.id], on)
  ),
  'the owner pays while one more file asks': team(
    async () => {
      const w = await growing();
      await upload(w, w.user, 99);
      await upload(w, w.user, 99);
      await upload(w, w.user, 20);
      return { ...w, bill: await dueOrder(w) };
    },
    (w, on) => event('paid', w.bill, on),
    (w, on) => upload(w, w.mate, 15, on)
  ),
  'the owner pays while one more person is invited': team(
    async () => {
      const w = await growing();
      const [, b] = [await invited(w), await invited(w)];
      await knock(b);
      return { ...w, b, bill: await dueOrder(w), email: await stranger() };
    },
    (w, on) => event('paid', w.bill, on),
    (w, on) => invite(w, on, w.email)
  ),
  'the owner pays while the person comes in': team(
    async () => {
      const w = await growing();
      const [, b] = [await invited(w), await invited(w)];
      await knock(b);
      return { ...w, b, bill: await dueOrder(w) };
    },
    (w, on) => event('paid', w.bill, on),
    (w, on) => accept(w.b, on)
  ),
  'the owner pays while the invitation is taken back': team(
    async () => {
      const w = await growing();
      const [, b] = [await invited(w), await invited(w)];
      await knock(b);
      return { ...w, b, bill: await dueOrder(w) };
    },
    (w, on) => event('paid', w.bill, on),
    (w, on) => asUser(w.user, 'select public.revoke_invitation($1)', [w.b.id], on)
  ),
  'one payment for needs is told twice': team(
    async () => {
      const w = await growing();
      await upload(w, w.user, 99);
      await upload(w, w.user, 99);
      await upload(w, w.user, 20);
      return { ...w, bill: await dueOrder(w), event: randomUUID() };
    },
    (w, on) => event('paid', w.bill, on, w.event),
    (w, on) => event('paid', w.bill, on, w.event)
  ),
  'the payment comes while expansion is switched off': team(
    async () => {
      const w = await growing();
      await upload(w, w.user, 99);
      await upload(w, w.user, 99);
      await upload(w, w.user, 20);
      return { ...w, bill: await dueOrder(w) };
    },
    (w, on) => event('paid', w.bill, on),
    (w, on) => settings(w, on, false, 0)
  ),
  'the limit goes down while a file asks': team(
    async () => {
      const w = await growing();
      await upload(w, w.user, 99);
      await upload(w, w.user, 99);
      return w;
    },
    (w, on) => settings(w, on, true, w.month),
    (w, on) => upload(w, w.mate, 20, on)
  ),
  'two tabs save the limit': team(
    growing,
    (w, on) => settings(w, on, true, w.month + 1000),
    (w, on) => settings(w, on, true, w.month + 2000)
  ),
  "a buyer's limit is set while their helper uploads": team(
    async () => {
      const w = await growing();
      const helper = await seated(w.team, 'helper');
      await call(w.user, 'select public.set_expansion_group($1, $2, $3)', [w.team, helper, w.mate]);
      return { ...w, helper };
    },
    (w, on) =>
      asUser(w.user, 'select public.set_expansion_limit($1, $2, 30)', [w.team, w.mate], on),
    (w, on) => upload(w, w.helper, 40, on)
  ),
  'the plan is returned while a file asks': team(
    async () => {
      const w = await growing();
      await upload(w, w.user, 99);
      await upload(w, w.user, 99);
      return w;
    },
    (w, on) => event('refunded', w.first, on),
    (w, on) => upload(w, w.mate, 20, on)
  ),
  'other terms are bought while the unpaid one comes': team(
    async () => {
      const w = await crowded();
      return { ...w, bill: await otherTerms(w) };
    },
    (w, on) => event('paid', w.bill, on),
    (w, on) => knock(w.b, on)
  ),
  'other terms are bought while the limit goes down': team(
    async () => {
      const w = await crowded();
      return { ...w, bill: await otherTerms(w) };
    },
    (w, on) => event('paid', w.bill, on),
    (w, on) => settings(w, on, true, 100)
  ),
  'the sweep while the owner pays': team(
    async () => {
      const w = await growing();
      await rows('delete from private.billing_expansion_needs where team_id <> $1', [w.team]);
      await upload(w, w.user, 99);
      await upload(w, w.user, 99);
      await upload(w, w.user, 20);
      return { ...w, bill: await dueOrder(w) };
    },
    (w, on) => event('paid', w.bill, on),
    job('expansion_sweep')
  ),
  'a paid file comes in while the owner pays for the next one': team(
    async () => {
      const w = await sent();
      await upload(w, w.mate, 20);
      return { ...w, bill: await dueOrder(w) };
    },
    complete,
    (w, on) => event('paid', w.bill, on)
  ),
  'the limit goes up while the owner pays': {
    before: async () => {
      // The second file does not fit beside the first until the limit is raised.
      const w = await limited(30);
      await upload(w, w.mate, 15);
      return w;
    },
    acts: [(w, on) => event('paid', w.bill, on), setLimit(100)],
    trace: paidFileStarts
  },
  'the limit goes down while the owner pays': {
    before: () => limited(100),
    acts: [(w, on) => event('paid', w.bill, on), setLimit(10)],
    trace: paidFileStarts
  },
  'one paid file is started from two computers': {
    before: async () => {
      const w = await growing();
      const content = hex();
      await upload(w, w.user, 99);
      await upload(w, w.user, 99);
      await upload(w, w.user, 20, control, content);
      await event('paid', await dueOrder(w), control);
      return { ...w, content, answers: [] };
    },
    acts: [0, 1].map(() => async (w, on) => {
      const { kind } = await upload(w, w.user, 20, on, w.content);
      w.answers.push(kind);
    }),
    trace: async w => {
      const told = await teamTrace(w);
      const places = await value(
        `select count(*)::integer as v from public.space_storage_reservations as r
           join public.space_uploads as u on u.reservation_id = r.id
          where r.team_id = $1 and r.state in ('reserved', 'uncertain') and u.state = 'open'
            and u.declared_content_id = $2`,
        [w.team, w.content]
      );
      const answers = w.answers.toSorted();
      const honest = answers.length === 2 && answers.every(a => a === 'session' || a === 'quota');
      const broken = places !== 1 || !honest || !answers.includes('session');
      return `${told} ${JSON.stringify({ places, answers })}${broken ? ' "broken": true' : ''}`;
    }
  },
  'a paid file comes in during the sweep': team(
    async () => {
      const w = await sent();
      await upload(w, w.mate, 20);
      return w;
    },
    complete,
    job('expansion_sweep')
  )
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
  return leaves(pair, who);
}
const leaves = (pair, who) => (pair.trace ? pair.trace(who) : trace(who.user));
const done = async (on, refused) => refused ?? (await on.query('commit'), null);

for (const client of clients) await client.connect();
try {
  await rows(`update private.billing_providers set enabled = true where sandbox`);
  await rows(`update private.billing_settings set enabled = true, expansion_enabled = true`);
  for (const [name, pair] of Object.entries(PAIRS)) {
    try {
      const fair = new Set([await apart(pair, [0, 1]), await apart(pair, [1, 0])]);
      const tell = (how, result) => {
        if (fair.has(result) && !result.includes('"broken": true')) return;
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
        tell(first ? 'second held' : 'first held', await leaves(pair, who));
      }
      for (let race = 0; race < RACES; race += 1) {
        const who = await pair.before();
        await Promise.all(
          [left, right].map((on, index) => act(on, pair.acts[index], who).then(no => done(on, no)))
        );
        tell(`race ${race + 1}`, await leaves(pair, who));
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
