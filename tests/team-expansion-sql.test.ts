import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { createTeamTestDb, createUser, type TeamTestDb } from './support/team-db';

/**
 * 099, team auto-expansion — nothing is bought by itself: what a team asks for beyond its plan is
 * held inside the owner's budget, one payment of the owner gives it, and an unpaid seat lets
 * nobody in. The provider is the stand-in.
 */

let harness: TeamTestDb;
let seq = 0;
const uuid = (n: number) => `96000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const failure = (work: Promise<unknown>) =>
  work.then(
    () => 'no error',
    (error: Error) => error.message
  );
const one = async <T>(sql: string, params: unknown[] = []) =>
  (await harness.root<{ r: T }>(sql, params))[0]?.r as T;

interface Person {
  id: string;
  email: string;
}
async function person(): Promise<Person> {
  seq += 1;
  const id = uuid(1000 + seq);
  const email = `p${seq}@expansion.test`;
  await createUser(harness, { id, email, displayName: `P${seq}` });
  return { id, email };
}

interface Order {
  buyers: number;
  helpers: number;
  storageGb: number;
  addBuyers: number;
  addHelpers: number;
  addStorageGb: number;
  monthCents: number;
  amountCents: number;
  reason: string | null;
}
interface View {
  available: boolean;
  enabled: boolean;
  budgetCents: number;
  revision: number;
  monthCents: number;
  heldMonthCents: number;
  next: { buyerCents: number; helperCents: number; storageCents: number };
  buyers: { total: number; used: number; held: number };
  helpers: { total: number; used: number; held: number };
  due: Order | null;
  asked: Order | null;
  needs: { id: string; resource: string; state: string; reason: string | null; due: boolean }[];
  log: { kind: string; outcome: string }[];
}

const month = (buyers: number, helpers: number, gb = 0) =>
  one<number>(
    `select private.billing_month_cents('lead', $1::int - p.base_seats + $2::int, $2::int, $3::int) as r
       from public.tariff_plans p where p.code = 'lead'`,
    [buyers, helpers, gb]
  );

async function pay(
  owner: string,
  team: string,
  kind: 'plan' | 'adjust',
  order: { buyers: number; helpers: number; storageGb: number },
  cents: number
) {
  seq += 1;
  const made = await one<{ ok: boolean; code?: string; invoice?: { id: string } }>(
    `select public.service_billing_create($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, null, false, 'card', null, null) as r`,
    [
      owner,
      uuid(500000 + seq),
      cents,
      team,
      kind,
      kind === 'plan' ? 'lead' : null,
      order.buyers,
      order.helpers,
      order.storageGb,
      kind === 'plan' ? 'month' : null
    ]
  );
  expect(made.ok, JSON.stringify(made)).toBe(true);
  return made.invoice!.id;
}
const paid = async (invoice: string, cents: number) =>
  (
    await one<{ outcome: string }>(
      `select public.service_billing_apply_event('sandbox', $1, 'paid', $2, $3, $4, 'USD', now(), null) as r`,
      [`evt-${(seq += 1)}`, invoice, `pay-${invoice}`, cents]
    )
  ).outcome;

/** A team on the lead's plan, bought the ordinary way. */
async function team(buyers = 2, helpers = 0, gb = 0) {
  const owner = await person();
  const id = await one<string>(
    `with created as (insert into public.teams (name, owner_id, storage_backend) values ('Expansion', $1, 'r2') returning id),
          member as (insert into public.team_members (team_id, user_id, base_role) select id, $1, 'admin' from created)
     select id as r from created`,
    [owner.id]
  );
  const cents = await month(buyers, helpers, gb);
  const invoice = await pay(owner.id, id, 'plan', { buyers, helpers, storageGb: gb }, cents);
  expect(await paid(invoice, cents)).toBe('paid');
  return { id, owner };
}

/** The smallest plan there is, with every buyer's seat taken. */
async function full(helpers = 0) {
  const t = await team(2, helpers);
  await harness.root(
    `insert into public.team_members (team_id, user_id, base_role) values ($1, $2, 'editor')`,
    [t.id, (await person()).id]
  );
  return t;
}

const view = async (t: { id: string; owner: Person }, as = t.owner.id) =>
  (await harness.asUser<{ r: View }>(as, 'select public.team_expansion($1) as r', [t.id]))[0]!.r;
async function settings(
  t: { id: string; owner: Person },
  budget: number,
  o: { on?: boolean; seats?: boolean; storage?: boolean; revision?: number; as?: string } = {}
) {
  const revision = o.revision ?? (await view(t)).revision;
  return (
    await harness.asUser<{ r: View }>(
      o.as ?? t.owner.id,
      'select public.set_team_expansion($1, $2, $3, $4, $5, $6, false) as r',
      [t.id, revision, o.on ?? true, budget, o.seats ?? true, o.storage ?? true]
    )
  )[0]!.r;
}
const token = (n: number) => n.toString(16).padStart(64, '0');
async function invite(
  t: { id: string; owner: Person },
  kind: 'buyer' | 'helper' | null = 'buyer',
  who?: Person
) {
  const target = who ?? (await person());
  const hash = `\\x${token((seq += 1))}`;
  const rows = kind
    ? await harness.asUser<{ id: string }>(
        t.owner.id,
        `select id from public.create_seat_invitation($1, $2, 'editor', $3::text::bytea, $4)`,
        [t.id, target.email, hash, kind]
      )
    : await harness.asUser<{ id: string }>(
        t.owner.id,
        `select id from public.create_invitation($1, $2, 'editor', $3::text::bytea)`,
        [t.id, target.email, hash]
      );
  return { id: rows[0]!.id, who: target };
}
const accept = (i: { id: string; who: Person }) =>
  harness.asUser(i.who.id, 'select * from public.accept_invitation($1)', [i.id]);
const knock = async (i: { id: string; who: Person }) =>
  (
    await harness.asUser<{ r: string }>(i.who.id, 'select public.knock_team_seat($1) as r', [i.id])
  )[0]!.r;
const seatOf = (t: { id: string }, who: Person) =>
  one<string>(
    `select seat_kind as r from public.team_members where team_id = $1 and user_id = $2 and status = 'active'`,
    [t.id, who.id]
  );
const invoices = (t: { owner: Person }) =>
  one<number>('select count(*)::int as r from private.billing_invoices where user_id = $1', [
    t.owner.id
  ]);

beforeAll(async () => {
  harness = await createTeamTestDb();
  // Taking an invitation back stores a real digest, and the table wants its 32 bytes; the harness
  // stand-in gives 16.
  await harness.db.exec(`
    create or replace function extensions.digest(text, text) returns bytea language sql immutable
    as $$ select sha256(convert_to($1, 'UTF8')) $$;
    create or replace function extensions.digest(bytea, text) returns bytea language sql immutable
    as $$ select sha256($1) $$;
  `);
  await harness.root(`update private.billing_providers set enabled = true where sandbox`);
  await harness.root(
    `update private.billing_settings set enabled = true, expansion_enabled = true`
  );
}, 240_000);
afterAll(() => harness?.close());
beforeEach(async () => {
  await harness.root(
    `update private.billing_settings set enabled = true, expansion_enabled = true`
  );
});

describe('team auto-expansion: seats', () => {
  it('changes nothing for a team that did not turn it on, nor while the server switch is off', async () => {
    const t = await team(2, 1);
    expect((await view(t)).enabled).toBe(false);
    const first = await invite(t, null);
    const second = await invite(t, null);
    // As before: the second one takes the helper's seat for want of a buyer's.
    expect(
      await harness.root(
        'select id, seat_kind from public.team_invitations where team_id = $1 order by created_at',
        [t.id]
      )
    ).toEqual([
      { id: first.id, seat_kind: 'buyer' },
      { id: second.id, seat_kind: 'helper' }
    ]);
    expect(await failure(invite(t, null))).toContain('SEATS_FULL');

    await settings(t, 1_000_000);
    await harness.root(`update private.billing_settings set expansion_enabled = false`);
    expect(await view(t)).toEqual({ available: false });
    expect(await failure(invite(t, null))).toContain('SEATS_FULL');
    expect(await failure(invite(t, 'buyer'))).toContain('SEATS_FULL');
    expect(
      await one<number>(
        'select count(*)::int as r from private.billing_expansion_needs where team_id = $1',
        [t.id]
      )
    ).toBe(0);
  });

  it('holds a seat for an invitation, takes the money when the person comes and gives the seat once', async () => {
    const t = await full();
    const before = await month(2, 0);
    const after = await month(3, 0);
    await settings(t, after);
    const i = await invite(t);
    let v = await view(t);
    expect([v.monthCents, v.heldMonthCents, v.due, v.asked]).toEqual([before, after, null, null]);
    expect(v.buyers).toEqual({ total: 2, used: 2, held: 1 });
    expect(await invoices(t)).toBe(1);
    // An unpaid invitation does not stand in the way of a renewal.
    expect(await one<number>('select private.team_seats_used($1) as r', [t.id])).toBe(2);

    expect(await failure(accept(i))).toContain('SEAT_AWAITS_PAYMENT');
    expect(await knock(i)).toBe('waiting');
    expect(await knock(i)).toBe('waiting');
    v = await view(t);
    expect(v.due).toMatchObject({
      buyers: 3,
      helpers: 0,
      addBuyers: 1,
      monthCents: after,
      reason: null
    });
    expect(v.log.filter(l => l.kind === 'due')).toHaveLength(1);

    const invoice = await pay(t.owner.id, t.id, 'adjust', v.due!, v.due!.amountCents);
    expect(await failure(accept(i))).toContain('SEAT_AWAITS_PAYMENT');
    expect(await paid(invoice, v.due!.amountCents)).toBe('paid');
    await paid(invoice, v.due!.amountCents);
    v = await view(t);
    expect(v).toMatchObject({
      due: null,
      needs: [],
      monthCents: after,
      buyers: { total: 3, used: 3, held: 0 }
    });
    await accept(i);
    expect(await seatOf(t, i.who)).toBe('buyer');
    expect(await failure(accept(i))).toContain('ALREADY_MEMBER');
    expect(await invoices(t)).toBe(2);
  });

  it('lets through a price equal to the budget and refuses one cent more', async () => {
    const t = await full();
    const two = await month(3, 0);
    const three = await month(4, 0);
    await settings(t, two);
    await invite(t);
    // The first reservation counts against the second one.
    expect(await failure(invite(t))).toContain('SEATS_BUDGET');
    await settings(t, three - 1);
    expect(await failure(invite(t))).toContain('SEATS_BUDGET');
    expect(
      (
        await harness.asUser<{ r: string }>(
          t.owner.id,
          `select public.ask_team_seat($1, 'buyer') as r`,
          [t.id]
        )
      )[0]!.r
    ).toBe('over_budget');
    let v = await view(t);
    expect(v.heldMonthCents).toBe(two);
    expect(v.due).toBeNull();
    expect(v.asked).toMatchObject({ addBuyers: 1, reason: null });
    expect(v.needs.map(n => [n.state, n.reason])).toContainEqual(['refused', 'over_budget']);
    v = await settings(t, three);
    expect(v.needs.map(n => n.state)).toEqual(['waiting']);
    await invite(t);
    expect((await view(t)).heldMonthCents).toBe(three);
  });

  it('names one price in both places: a month in the settings, the rest of the term in the shop', async () => {
    const t = await team(8, 5, 50);
    await harness.root(`update public.space_tariffs set ends_on = ends_on - 9 where team_id = $1`, [
      t.id
    ]);
    await settings(t, (await month(8, 5, 50)) + 100_000);
    const days = await one<number>(
      `select ends_on - (now() at time zone 'utc')::date as r from public.space_tariffs where team_id = $1`,
      [t.id]
    );
    const { next } = await view(t);
    const shop = async (buyers: number, helpers: number, gb: number) =>
      (
        await harness.asUser<{ r: { amountCents: number } }>(
          t.owner.id,
          `select public.billing_quote($1, 'adjust', null, $2, $3, $4) as r`,
          [t.id, buyers, helpers, gb]
        )
      )[0]!.r.amountCents;
    const rest = (cents: number) => Math.max(100, Math.ceil((cents * days) / 30));
    const now = await month(8, 5, 50);
    const steps: [number, [number, number, number]][] = [
      [next.buyerCents, [9, 5, 50]],
      [next.helperCents, [8, 6, 50]],
      [next.storageCents, [8, 5, 60]]
    ];
    for (const [monthly, order] of steps) {
      expect(monthly).toBeGreaterThan(0);
      expect(monthly).toBe((await month(...order)) - now);
      expect(await shop(...order)).toBe(rest(monthly));
    }
  });

  it('costs nothing when an invitation is taken back or runs out', async () => {
    const t = await full();
    await settings(t, await month(3, 0));
    const i = await invite(t);
    await harness.asUser(t.owner.id, 'select public.revoke_invitation($1)', [i.id]);
    const v = await view(t);
    expect([v.heldMonthCents, v.due, v.needs]).toEqual([v.monthCents, null, []]);
    const again = await invite(t);
    await harness.root(
      `update public.team_invitations set created_at = now() - interval '2 days', expires_at = now() - interval '1 minute' where id = $1`,
      [again.id]
    );
    expect((await view(t)).needs).toEqual([]);
    await invite(t);
    expect(await invoices(t)).toBe(1);
  });

  it('asks the budget again when a lapsed invitation is sent anew', async () => {
    const t = await full();
    await settings(t, await month(4, 0));
    const lapsed = await invite(t);
    const other = await invite(t);
    await harness.root(
      `update public.team_invitations set created_at = now() - interval '2 days', expires_at = now() - interval '1 minute' where id = $1`,
      [lapsed.id]
    );
    // Room for one seat now, and the other invitation holds it.
    await settings(t, await month(3, 0));
    const resend = () =>
      harness.asUser(t.owner.id, 'select * from public.resend_invitation($1, $2::text::bytea)', [
        lapsed.id,
        `\\x${token((seq += 1))}`
      ]);
    expect(await failure(resend())).toContain('SEATS_BUDGET');
    await harness.asUser(t.owner.id, 'select public.revoke_invitation($1)', [other.id]);
    await resend();
    await resend();
    expect((await view(t)).buyers.held).toBe(1);
  });

  it('never makes a buyer a helper, and turns a helper into a buyer once that is paid', async () => {
    const t = await full(1);
    await settings(t, await month(4, 1));
    const helper = await invite(t, 'helper');
    await accept(helper);
    expect(await seatOf(t, helper.who)).toBe('helper');
    const buyer = await invite(t, 'buyer');
    expect(
      await one<string>('select seat_kind as r from public.team_invitations where id = $1', [
        buyer.id
      ])
    ).toBe('buyer');
    await harness.asUser(t.owner.id, 'select public.revoke_invitation($1)', [buyer.id]);

    const turn = () =>
      harness.asUser(t.owner.id, `select public.set_team_seat($1, 'buyer', $2) as r`, [
        t.id,
        helper.who.id
      ]);
    await turn();
    await turn();
    expect(await seatOf(t, helper.who)).toBe('helper');
    const v = await view(t);
    expect(v.due).toMatchObject({ addBuyers: 1, addHelpers: 0 });
    const invoice = await pay(t.owner.id, t.id, 'adjust', v.due!, v.due!.amountCents);
    expect(await paid(invoice, v.due!.amountCents)).toBe('paid');
    expect(await seatOf(t, helper.who)).toBe('buyer');
    // The seat they left is free: the next helper costs nothing.
    await accept(await invite(t, 'helper'));
    expect((await view(t)).due).toBeNull();
  });

  it('gives a seat that got free to whoever has waited longest', async () => {
    const t = await team(2, 0);
    await settings(t, await month(4, 0));
    const inside = await invite(t);
    await accept(inside);
    const first = await invite(t);
    const second = await invite(t);
    await harness.root(
      `update public.team_members set status = 'removed', removed_at = now() where team_id = $1 and user_id = $2`,
      [t.id, inside.who.id]
    );
    expect(await failure(accept(second))).toContain('SEAT_AWAITS_PAYMENT');
    await accept(first);
    expect((await view(t)).buyers).toMatchObject({ total: 2, used: 2, held: 1 });
  });

  it('does not sell twice: money for a sum counted before another purchase goes back', async () => {
    const t = await full();
    await settings(t, await month(4, 0));
    const i = await invite(t);
    await knock(i);
    const old = (await view(t)).due!;
    const late = await pay(t.owner.id, t.id, 'adjust', old, old.amountCents);
    const j = await invite(t);
    await knock(j);
    const both = (await view(t)).due!;
    expect(both.addBuyers).toBe(2);
    const now = await pay(t.owner.id, t.id, 'adjust', both, both.amountCents);
    expect(await paid(now, both.amountCents)).toBe('paid');
    await paid(late, old.amountCents);
    expect((await view(t)).buyers.total).toBe(4);
    expect(
      await one<string>('select attention as r from private.billing_invoices where id = $1', [late])
    ).toBe('TERMS_CHANGED');
  });

  it('is the owner’s alone, and a stale screen changes nothing', async () => {
    const t = await team(2, 0);
    const stranger = await person();
    expect(await failure(view(t, stranger.id))).toContain('PERMISSION_DENIED');
    expect(await failure(settings(t, 1, { as: stranger.id }))).toContain('PERMISSION_DENIED');
    const admin = await invite(t);
    await accept(admin);
    await harness.root(`update public.team_members set base_role = 'admin' where user_id = $1`, [
      admin.who.id
    ]);
    expect(await failure(settings(t, 1, { as: admin.who.id }))).toContain('PERMISSION_DENIED');
    await settings(t, 100, { revision: 0 });
    expect(await failure(settings(t, 200, { revision: 0 }))).toContain('EDIT_CONFLICT');
    expect((await view(t)).budgetCents).toBe(100);
  });

  it('stops asking when it is turned off and keeps what is paid', async () => {
    const t = await full();
    await settings(t, await month(4, 0));
    const i = await invite(t);
    const v = await settings(t, await month(4, 0), { on: false });
    expect(v.enabled).toBe(false);
    expect(await failure(invite(t))).toContain('SEATS_FULL');
    expect(await failure(accept(i))).toMatch(/SEAT_AWAITS_PAYMENT|SEATS_FULL/);
    expect((await view(t)).buyers.total).toBe(2);
  });

  it('counts the room of a plan exactly as the space does', async () => {
    const t = await team(2, 1, 20);
    expect(
      await one<boolean>(
        `select private.expansion_capacity(t, 2, 1, 20) = private.space_capacity_bytes(t.team_id)
                and private.space_capacity_bytes(t.team_id) > 0 as r
           from public.space_tariffs t where t.team_id = $1`,
        [t.id]
      )
    ).toBe(true);
  });
});
