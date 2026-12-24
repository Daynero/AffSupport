import { describe, expect, it } from 'vitest';
import {
  GB,
  accept,
  admit,
  capacity,
  failure,
  full,
  harness,
  invite,
  invoices,
  knock,
  member,
  month,
  one,
  paid,
  pay,
  payDue,
  person,
  rebuy,
  refunded,
  rooted,
  seatOf,
  settings,
  store,
  team,
  view,
  freshHex,
  useExpansionDb,
  type Team
} from './support/team-expansion';

/**
 * 099, team auto-expansion — nothing is bought by itself: what a team asks for beyond its plan is
 * held inside the owner's budget, one payment of the owner gives it, and an unpaid seat lets
 * nobody in. The provider is the stand-in.
 */

useExpansionDb();

const RICH = 100_000;

/** What the shop asks today for the plan grown to this order. */
const shop = async (t: Team, buyers: number, helpers: number, gb: number) =>
  (
    await harness.asUser<{ r: { amountCents: number } }>(
      t.owner.id,
      `select public.billing_quote($1, 'adjust', null, $2, $3, $4) as r`,
      [t.id, buyers, helpers, gb]
    )
  )[0]!.r.amountCents;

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
    // The budget has to hold the invitation as well, though nobody pays for it yet.
    expect(v.asked).toMatchObject({
      addBuyers: 1,
      reason: null,
      monthCents: two,
      over: 'over_budget',
      budgetCents: three,
      // Nobody was invited to it yet: the budget is raised, and nothing is paid.
      buyers: 2,
      amountCents: 0
    });
    expect(v.needs.map(n => [n.state, n.reason])).toContainEqual(['refused', 'over_budget']);
    v = await settings(t, three);
    expect(v.needs.map(n => n.state)).toEqual(['waiting']);
    await invite(t);
    expect((await view(t)).heldMonthCents).toBe(three);
  });

  it('pays for who came, and only lets through a seat asked for ahead', async () => {
    const t = await full();
    await settings(t, await month(3, 0));
    const came = await invite(t);
    await knock(came);
    const alone = (await view(t)).due!;
    await harness.asUser(t.owner.id, `select public.ask_team_seat($1, 'buyer')`, [t.id]);
    const { asked } = await view(t);
    expect(asked).toMatchObject({ addBuyers: 2, buyers: 3, amountCents: alone.amountCents });
    const v = await settings(t, asked!.budgetCents);
    expect(v.due).toMatchObject({ buyers: 3, amountCents: alone.amountCents });
    // The seat goes to whoever came, not to an invitation nobody answered.
    await invite(t);
    await payDue(t);
    await accept(came);
    expect(await seatOf(t, came.who)).toBe('buyer');
  });

  it('names one price in both places: a month in the settings, the rest of the term in the shop', async () => {
    const t = await team(8, 5, 50);
    await harness.root(`update public.space_tariffs set ends_on = ends_on - 9 where team_id = $1`, [
      t.id
    ]);
    await settings(t, (await month(8, 5, 50)) + 100_000);
    const days = await one<number>(
      `select ends_on - private.kyiv_today() as r from public.space_tariffs where team_id = $1`,
      [t.id]
    );
    const { next } = await view(t);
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
      expect(await shop(t, ...order)).toBe(rest(monthly));
    }
  });

  it('asks to the cent what the shop asks for the same order, in the middle of a term', async () => {
    const t = await team(8, 5, 50);
    await rooted(t);
    for (let i = 0; i < 7; i += 1) await member(t, 'buyer');
    await harness.root(
      `update public.space_tariffs set ends_on = private.kyiv_today() + 21 where team_id = $1`,
      [t.id]
    );
    for (let left = (await capacity(t)) / GB; left > 0; left -= 50)
      await store(t, t.owner, Math.min(left, 50));
    await settings(t, RICH);
    // The ninth buyer is $18 a month and 20 GB more are $2; 21 days of 30 are left.
    await knock(await invite(t));
    expect((await view(t)).due).toMatchObject({ buyers: 9, storageGb: 50, amountCents: 1260 });
    expect(await shop(t, 9, 5, 50)).toBe(1260);
    expect(await shop(t, 8, 5, 70)).toBe(140);
    // The new seat brings its own gigabytes; the file needs 15 more than that.
    const perSeat = await one<number>(
      `select storage_gb_per_seat as r from public.tariff_plans where code = 'lead'`
    );
    await admit(t, t.owner, perSeat + 15, freshHex());
    expect((await view(t)).due).toMatchObject({
      buyers: 9,
      helpers: 5,
      storageGb: 70,
      amountCents: 1400,
      reason: null
    });
    expect(await shop(t, 9, 5, 70)).toBe(1400);
    // Less than a dollar is never charged, so 10 GB alone cost more than their share.
    expect(await shop(t, 8, 5, 60)).toBe(100);
    expect((await payDue(t)).due.amountCents).toBe(1400);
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
        `\\x${freshHex()}`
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

const seatNeeds = (t: { id: string }) =>
  harness.root<{ state: string; reason: string | null }>(
    `select state, reason from private.billing_expansion_needs
      where team_id = $1 and resource = 'seat' order by created_at, id`,
    [t.id]
  );
const kindOf = (invitation: string) =>
  one<string>('select seat_kind as r from public.team_invitations where id = $1', [invitation]);
const sweep = () => harness.root('select private.expansion_sweep()');

describe('team auto-expansion: when money and people cross', () => {
  it('forgets a refused request that ran out, and nothing after it stops', async () => {
    const t = await full();
    await settings(t, await month(2, 0));
    const ask = () =>
      harness.asUser(t.owner.id, `select public.ask_team_seat($1, 'buyer') as r`, [t.id]);
    await ask();
    expect(await seatNeeds(t)).toEqual([{ state: 'refused', reason: 'over_budget' }]);
    await harness.root(
      `update private.billing_expansion_needs set expires_at = now() - interval '1 minute' where team_id = $1`,
      [t.id]
    );
    await settings(t, RICH);
    expect(await seatNeeds(t)).toEqual([{ state: 'canceled', reason: null }]);
    const next = await invite(t);
    await knock(next);
    await payDue(t);
    await accept(next);
    expect(await seatOf(t, next.who)).toBe('buyer');
  });

  it('makes helpers of those who came last when other terms are bought, never of an unpaid invitation', async () => {
    const t = await team(4, 2);
    const people = [await invite(t), await invite(t), await invite(t)];
    for (const each of people) await accept(each);
    await settings(t, await month(5, 2));
    const waits = await invite(t);
    expect(await rebuy(t, 3, 12)).toBe('now');
    expect((await view(t)).buyers).toMatchObject({ total: 3, used: 3 });
    expect(await Promise.all(people.map(each => seatOf(t, each.who)))).toEqual([
      'buyer',
      'buyer',
      'helper'
    ]);
    // It asked for a buyer's seat, and there is still none for it.
    expect(await kindOf(waits.id)).toBe('buyer');
    expect(await failure(accept(waits))).toContain('SEAT_AWAITS_PAYMENT');
  });

  it('moves a paid invitation to a helper’s seat whatever the budget says', async () => {
    const t = await team(5, 2);
    const people = [await invite(t), await invite(t), await invite(t)];
    for (const each of people) await accept(each);
    const held = await invite(t);
    await settings(t, 100);
    expect(await rebuy(t, 3, 20)).toBe('now');
    expect((await view(t)).buyers).toMatchObject({ total: 3, used: 3 });
    expect(await kindOf(held.id)).toBe('helper');
    expect(await seatNeeds(t)).toEqual([]);
    await accept(held);
    expect(await seatOf(t, held.who)).toBe('helper');
  });

  it('takes a refunded seat back', async () => {
    const t = await full(1);
    await settings(t, RICH);
    const extra = await invite(t);
    await knock(extra);
    const { due, invoice } = await payDue(t);
    await accept(extra);
    expect(await seatOf(t, extra.who)).toBe('buyer');
    expect(await refunded(invoice, due.amountCents)).toBe('refunded');
    expect((await view(t)).buyers).toMatchObject({ total: 2, used: 2 });
    expect(await seatOf(t, extra.who)).toBe('helper');
  });

  // The second: it did not work out in time. That one is not among `others` in the database.
  it.each(['P0001', '57014'])(
    'hands out later what a payment could not hand out at once, and to the same person (%s)',
    async code => {
      const t = await full();
      await settings(t, RICH);
      const idle = await invite(t);
      const here = await invite(t);
      await knock(here);
      await harness.db.exec(`
      create function private.test_broken() returns trigger language plpgsql as $$ begin raise exception 'BROKEN' using errcode = '${code}'; end $$;
      create trigger test_broken before update on private.billing_expansion_needs
        for each row execute function private.test_broken();
    `);
      try {
        await payDue(t);
      } finally {
        await harness.db.exec('drop function private.test_broken() cascade');
      }
      // The plan is given, counted and written down; only the seat has nobody on it yet.
      expect((await view(t)).buyers.total).toBe(3);
      expect((await view(t)).log).toContainEqual(
        expect.objectContaining({ kind: 'plan', outcome: 'grown' })
      );
      expect(
        await one<number>(
          'select auto_buyers as r from private.billing_expansion_spaces where team_id = $1',
          [t.id]
        )
      ).toBe(1);
      expect((await seatNeeds(t)).map(n => n.state)).toEqual(['waiting', 'waiting']);
      await sweep();
      expect((await seatNeeds(t)).map(n => n.state)).toEqual(['waiting', 'done']);
      expect(await failure(accept(idle))).toContain('SEAT_AWAITS_PAYMENT');
      await accept(here);
      expect(await seatOf(t, here.who)).toBe('buyer');
    }
  );

  it('gives a paid seat to whoever came first, not to whoever was invited first', async () => {
    const t = await full();
    await settings(t, RICH);
    const early = await invite(t);
    const late = await invite(t);
    await knock(late);
    const due = (await view(t)).due!;
    const invoice = await pay(t.owner.id, t.id, 'adjust', due, due.amountCents);
    await knock(early);
    expect(await paid(invoice, due.amountCents)).toBe('paid');
    await accept(late);
    expect(await failure(accept(early))).toContain('SEAT_AWAITS_PAYMENT');
  });

  it('lets a manager take back a helper’s turn into a buyer', async () => {
    const t = await full(1);
    await settings(t, RICH);
    const helper = await invite(t, 'helper');
    await accept(helper);
    const turn = (kind: string) =>
      harness.asUser(t.owner.id, 'select public.set_team_seat($1, $2, $3) as r', [
        t.id,
        kind,
        helper.who.id
      ]);
    await turn('buyer');
    expect((await view(t)).due).toMatchObject({ addBuyers: 1 });
    await turn('helper');
    expect((await view(t)).due).toBeNull();
    // The first is the seat they came in on.
    expect((await seatNeeds(t)).map(n => n.state)).toEqual(['done', 'canceled']);
  });

  it('asks for the seat’s money also from somebody whose address changed since', async () => {
    const t = await full();
    await settings(t, RICH);
    const i = await invite(t);
    await harness.root(`update public.team_invitations set target_user_id = $2 where id = $1`, [
      i.id,
      i.who.id
    ]);
    await harness.root(`update auth.users set email = $2 where id = $1`, [
      i.who.id,
      `new-${i.who.email}`
    ]);
    expect(await failure(accept(i))).toContain('SEAT_AWAITS_PAYMENT');
  });

  it.each([
    ['older', true],
    ['newer', true],
    ['older', false],
    ['newer', false]
  ])(
    'never lets an unpaid invitation in on the paid seat of the same person’s %s one (still on: %s)',
    async (which, on) => {
      const t = await full();
      await settings(t, RICH);
      const older = await invite(t);
      const email = `new-${older.who.email}`;
      await harness.root(`update public.team_invitations set target_user_id = $2 where id = $1`, [
        older.id,
        older.who.id
      ]);
      await harness.root(`update auth.users set email = $2 where id = $1`, [older.who.id, email]);
      const newer = await invite(t, 'buyer', { ...older.who, email });
      const [bought, unpaid] = which === 'older' ? [older, newer] : [newer, older];
      expect(await knock(bought)).toBe('waiting');
      await payDue(t);
      if (!on) await settings(t, RICH, { on });
      expect(await failure(accept(unpaid))).toContain('SEAT_AWAITS_PAYMENT');
      expect(await knock(unpaid)).toBe('waiting');
      expect((await view(t)).due).toMatchObject({ addBuyers: 1 });
      await accept(bought);
      expect(await seatOf(t, older.who)).toBe('buyer');
      // Whoever is in needs no second seat: the owner is not asked to pay for one.
      expect(
        await one('select state as r from public.team_invitations where id = $1', [unpaid.id])
      ).toBe('revoked');
      expect(await view(t)).toMatchObject({ due: null, buyers: { total: 3, used: 3, held: 0 } });
    }
  );

  it('gives no more seats than a smaller plan bought ahead will hold', async () => {
    const t = await team(5, 0);
    const inside = [await invite(t), await invite(t), await invite(t), await invite(t)];
    for (const each of inside) await accept(each);
    await settings(t, RICH);
    const waits = await invite(t);
    const gone = inside.slice(0, 2).map(each => each.who.id);
    await harness.root(
      `update public.team_members set status = 'removed', removed_at = now()
        where team_id = $1 and user_id = any($2::uuid[])`,
      [t.id, gone]
    );
    // Three people on five seats, and three seats from next month: the two that are free now are
    // not given to somebody who would be over the plan then.
    expect(await rebuy(t, 3, 0)).toBe('later');
    await sweep();
    expect((await seatNeeds(t)).map(n => n.state)).toEqual(['waiting']);
    // The plan does not grow while other terms are bought ahead: there is nothing to wait for.
    expect(await failure(accept(waits))).toContain('SEATS_FULL');
    expect(await seatOf(t, waits.who)).toBeUndefined();
  });

  it('does not send anybody to wait for a payment the owner cannot make', async () => {
    // Both buyers' seats are taken and a helper's is free: the space itself is not full.
    const t = await full(1);
    await settings(t, RICH);
    const i = await invite(t);
    expect(await failure(accept(i))).toContain('SEAT_AWAITS_PAYMENT');
    await harness.root('update private.billing_settings set expansion_enabled = false');
    expect(await failure(accept(i))).toContain('SEATS_FULL');
    expect(await seatOf(t, i.who)).toBeUndefined();
  });
});
