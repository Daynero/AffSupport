import { expect } from 'vitest';
import { createUser, type TeamTestDb } from './team-db';

/** The people, spaces and purchases of the «Team» plan without money (specs/101-team-tariff-trial). */

export interface Made {
  ok: boolean;
  code?: string;
  provider?: string;
  invoice?: { id: string; status: string; dueCents: number; trial?: boolean };
}

export interface Choice {
  team: string | null;
  kind?: string;
  plan?: string | null;
  buyers?: number;
  helpers?: number;
  storage?: number;
  period?: string;
  cells?: number;
  bonus?: boolean;
  referral?: string;
}

export function trialWorld(db: () => TeamTestDb, first = 0) {
  let seq = first;
  const uuid = (n: number) => `10100000-0000-4000-8000-${String(n).padStart(12, '0')}`;
  let soty: Promise<string> | undefined;
  const staff = () => (soty ??= person(true));

  async function person(admin = false): Promise<string> {
    seq += 1;
    const id = uuid(1000 + seq);
    await createUser(db(), { id, email: `head-${seq}@trial.test` });
    if (admin) await db().root('insert into public.admin_users (user_id) values ($1)', [id]);
    return id;
  }
  async function space(owner: string): Promise<string> {
    const [made] = await db().root<{ id: string }>(
      `with created as (insert into public.teams (name, owner_id, storage_backend)
                        values ('Trial', $1, 'r2') returning id),
            member as (insert into public.team_members (team_id, user_id, base_role)
                       select id, $1, 'admin' from created)
       select id from created`,
      [owner]
    );
    return made!.id;
  }
  const own = (team: string, owner: string, plan: string, endsIn: number) =>
    db().root(
      `insert into public.space_tariffs (owner_email, owner_id, team_id, plan_code, ends_on, source, claimed_at, bound_at)
       select u.email, u.id, $1, $3, private.kyiv_today() + $4::integer, 'manual', now(), now()
       from auth.users as u where u.id = $2`,
      [team, owner, plan, endsIn]
    );

  /** The plan that is there is the one «paid» for on the trial, with none before it. */
  const bought = (user: string, team: string) =>
    db().root(
      `update private.billing_trials as t set tariff_id = plan.id, started_on = private.kyiv_today()
         from public.space_tariffs as plan
        where t.user_id = $1 and plan.team_id = $2 and plan.revoked_at is null`,
      [user, team]
    );

  async function create(user: string, c: Choice): Promise<Made> {
    seq += 1;
    const args = [
      c.team,
      c.kind ?? 'plan',
      c.plan ?? ((c.kind ?? 'plan') === 'plan' ? 'lead' : null),
      c.buyers ?? null,
      c.helpers ?? null,
      c.storage ?? null,
      c.period ?? 'month',
      c.cells ?? null
    ];
    const [quoted] = await db().root<{ amount_cents: number | null }>(
      'select amount_cents from private.billing_terms($1, $2, $3, $4, $5, $6, $7, $8, $9)',
      [user, ...args]
    );
    const [made] = await db().root<{ r: Made }>(
      `select public.service_billing_create($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, 'card', null, null, $13) as r`,
      [
        user,
        uuid(500000 + seq),
        quoted?.amount_cents ?? 100,
        ...args,
        c.bonus ?? false,
        c.referral ?? null
      ]
    );
    return made!.r;
  }
  async function event(kind: string, invoice: string, cents?: number, provider = 'sandbox') {
    seq += 1;
    const [told] = await db().root<{ r: { outcome: string } }>(
      `select public.service_billing_apply_event($1, $2, $3, $4, $5, $6, 'USD', now(), null) as r`,
      [provider, `event-${seq}`, kind, invoice, `pay-${invoice}`, cents ?? null]
    );
    return told!.r.outcome;
  }
  async function pay(user: string, choice: Choice): Promise<string> {
    const made = await create(user, choice);
    expect(made, JSON.stringify(made)).toMatchObject({ ok: true, invoice: { trial: true } });
    if (made.invoice!.dueCents > 0)
      expect(await event('paid', made.invoice!.id, made.invoice!.dueCents)).toBe('paid');
    return made.invoice!.id;
  }
  const refusal = (work: Promise<unknown>) =>
    work.then(
      () => 'no error',
      (error: Error) => error.message
    );
  const tariff = async (team: string) =>
    (
      await db().root(
        `select plan_code, extra_seats, helper_seats, extra_storage_gb, source,
                ends_on - private.kyiv_today() as days, revoked_at is null as live
           from public.space_tariffs where team_id = $1 order by created_at desc limit 1`,
        [team]
      )
    )[0];
  const count = async (from: string, params: unknown[] = []) =>
    (await db().root<{ n: number }>(`select count(*)::int as n from ${from}`, params))[0]!.n;
  const value = async <T>(sql: string, params: unknown[] = []) =>
    (await db().root<{ v: T }>(`select ${sql} as v`, params))[0]!.v;
  const asPerson = async <T>(user: string | null, call: string, params: unknown[] = []) =>
    (await db().asUser<{ v: T }>(user, `select ${call} as v`, params))[0]!.v;

  const put = async (user: string, on = true) =>
    asPerson(await staff(), 'public.admin_set_billing_trial_person($1, $2)', [user, on]);
  const turn = async (on: boolean) =>
    asPerson(await staff(), 'public.admin_set_billing_trial($1)', [on]);
  async function head(admin = false) {
    const user = await person(admin);
    const team = await space(user);
    await put(user);
    return { user, team };
  }

  return {
    uuid,
    staff,
    person,
    space,
    own,
    bought,
    create,
    event,
    pay,
    refusal,
    tariff,
    count,
    value,
    asPerson,
    put,
    turn,
    head
  };
}
