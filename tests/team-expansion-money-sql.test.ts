import { describe, expect, it } from 'vitest';
import {
  GB,
  accept,
  admit,
  capacity,
  failure,
  freshHex,
  full,
  harness,
  invite,
  knock,
  member,
  month,
  one,
  onItsWay,
  paid,
  pay,
  payDue,
  person,
  rooted,
  settings,
  sized,
  store,
  team,
  useExpansionDb,
  view,
  type Person,
  type Team
} from './support/team-expansion';

/**
 * 099, team auto-expansion, money — the owner hears that somebody waits once a day and only while
 * it is true, a renewal can leave out what nobody uses and nothing else, and the analytics role
 * sees what was decided without seeing who.
 */

useExpansionDb();

const RICH = 100_000;
const letters = (t: Team) =>
  harness.root<{ state: string }>(
    `select n.state from public.space_tariff_notices as n join public.space_tariffs as t on t.id = n.tariff_id
      where t.team_id = $1 and n.kind = 'expansion' order by n.period_end`,
    [t.id]
  );
/** The worker takes every letter that is due; returns whose expansion it would write about. */
const claimed = async () =>
  (
    await one<{ kind: string; teamId: string }[]>(
      'select public.service_claim_tariff_notices(100) as r'
    )
  )
    .filter(letter => letter.kind === 'expansion')
    .map(letter => letter.teamId);

describe('team auto-expansion: the letter to the owner', () => {
  it('is written once a day, whatever number waits', async () => {
    const t = await full();
    await settings(t, RICH);
    const first = await invite(t);
    // An invitation nobody answered yet is not a reason to write.
    expect(await letters(t)).toEqual([]);
    await knock(first);
    await knock(await invite(t));
    await knock(first);
    expect(await letters(t)).toEqual([{ state: 'pending' }]);
    expect(await claimed()).toContain(t.id);
  });

  it('is not written about what the owner asked for themselves', async () => {
    const t = await sized(150);
    await store(t, t.owner, 100);
    await store(t, t.owner, 45);
    const buyer = await member(t, 'buyer');
    await settings(t, RICH);
    await admit(t, t.owner, 20, freshHex());
    expect(await letters(t)).toEqual([]);
    await admit(t, buyer, 20, freshHex());
    expect(await letters(t)).toEqual([{ state: 'pending' }]);
  });

  it('is not written again the next day about the same need, only about a new one', async () => {
    const t = await full();
    await settings(t, RICH);
    await knock(await invite(t));
    const yesterday = () =>
      harness.root(
        `update public.space_tariff_notices set period_end = period_end - 1
          where kind = 'expansion' and tariff_id in (select id from public.space_tariffs where team_id = $1)`,
        [t.id]
      );
    // Came the same day, after the letter: in tomorrow's.
    await knock(await invite(t));
    expect(await letters(t)).toHaveLength(1);
    await yesterday();
    await harness.root('select private.expansion_sweep()');
    expect(await letters(t)).toHaveLength(2);
    await yesterday();
    await harness.root('select private.expansion_sweep()');
    expect(await letters(t)).toHaveLength(2);
  });

  it('is written by the sweep when the plan was being changed as somebody asked', async () => {
    const t = await full();
    await settings(t, RICH);
    await knock(await invite(t));
    await harness.root(
      `delete from public.space_tariff_notices
        where kind = 'expansion' and tariff_id in (select id from public.space_tariffs where team_id = $1)`,
      [t.id]
    );
    await harness.root(
      'update private.billing_expansion_needs set told = false where team_id = $1',
      [t.id]
    );
    await harness.root('select private.expansion_sweep()');
    expect(await letters(t)).toEqual([{ state: 'pending' }]);
  });

  it('goes the same day after one that was dropped, and the next day after one the mail refused', async () => {
    const t = await full();
    await settings(t, RICH);
    await knock(await invite(t));
    await payDue(t);
    // Paid before the worker came: nothing to say.
    expect(await claimed()).not.toContain(t.id);
    expect(await letters(t)).toEqual([{ state: 'superseded' }]);
    await knock(await invite(t));
    expect(await letters(t)).toEqual([{ state: 'pending' }]);
    expect(await claimed()).toContain(t.id);

    const mine = `kind = 'expansion' and tariff_id in (select id from public.space_tariffs where team_id = $1)`;
    await harness.root(
      `update public.space_tariff_notices set state = 'failed', attempts = 3 where ${mine}`,
      [t.id]
    );
    await harness.root('select private.expansion_sweep()');
    expect(await letters(t)).toEqual([{ state: 'failed' }]);
    await harness.root(
      `update public.space_tariff_notices set period_end = period_end - 1 where ${mine}`,
      [t.id]
    );
    await harness.root('select private.expansion_sweep()');
    expect(await letters(t)).toEqual([{ state: 'failed' }, { state: 'pending' }]);
  });

  it('is not sent once it is paid, turned off, or a day old', async () => {
    const waiting = async () => {
      const t = await full();
      await settings(t, RICH);
      await knock(await invite(t));
      expect(await letters(t)).toEqual([{ state: 'pending' }]);
      return t;
    };
    const bought = await waiting();
    await payDue(bought);
    const off = await waiting();
    await settings(off, RICH, { on: false });
    const old = await waiting();
    await harness.root(
      `update public.space_tariff_notices set period_end = period_end - 2
        where kind = 'expansion' and tariff_id = (select id from public.space_tariffs where team_id = $1)`,
      [old.id]
    );
    const sent = await claimed();
    for (const t of [bought, off, old]) {
      expect(sent).not.toContain(t.id);
      expect(await letters(t)).toEqual([{ state: 'superseded' }]);
    }
  });
});

describe('team auto-expansion: money on its way', () => {
  it('is said to the owner until it is here, and pays for what it was sent for', async () => {
    const t = await full();
    await settings(t, RICH);
    const i = await invite(t);
    await knock(i);
    const due = (await view(t)).due!;
    const invoice = await pay(t.owner.id, t.id, 'adjust', due, due.amountCents);
    expect((await view(t)).paying).toBe(false);
    await onItsWay(invoice);
    // The seat still waits, so the order is there; the screen has no button for it now.
    expect(await view(t)).toMatchObject({ paying: true, due: { addBuyers: 1 } });
    expect(await paid(invoice, due.amountCents)).toBe('paid');
    expect(await view(t)).toMatchObject({ paying: false, due: null });
    await accept(i);
  });

  it('is said while a person looks at it, unless it can no longer give the plan', async () => {
    const t = await full();
    await settings(t, RICH);
    await knock(await invite(t));
    const due = (await view(t)).due!;
    const first = await pay(t.owner.id, t.id, 'adjust', due, due.amountCents);
    await paid(first, due.amountCents - 100);
    const status = (invoice: string) =>
      one(
        `select status || ':' || coalesce(attention, '') as r from private.billing_invoices where id = $1`,
        [invoice]
      );
    expect(await status(first)).toBe('review:UNDERPAID');
    expect(await view(t)).toMatchObject({ paying: true, due: { addBuyers: 1 } });

    const other = await full();
    await settings(other, RICH);
    await knock(await invite(other));
    const order = (await view(other)).due!;
    const late = await pay(other.owner.id, other.id, 'adjust', order, order.amountCents);
    await payDue(other);
    await paid(late, order.amountCents);
    expect(await status(late)).toBe('review:TERMS_CHANGED');
    await knock(await invite(other));
    expect(await view(other)).toMatchObject({ paying: false, due: { addBuyers: 1 } });
  });
});

interface Renewal {
  buyers: number;
  helpers: number;
  storageGb: number;
  fewerBuyers: number;
  fewerHelpers: number;
  fewerStorageGb: number;
  monthCents: number;
  beforeCents: number;
}
const renewal = async (t: Team, as = t.owner.id) =>
  (
    await harness.asUser<{ r: Renewal | null }>(
      as,
      'select public.team_expansion_renewal($1) as r',
      [t.id]
    )
  )[0]!.r;
/** What 099 says to buying the offered terms: null when it would sell them. */
const refusal = (t: Team, r: Renewal) =>
  one<string | null>(
    `select reason as r from private.billing_terms($1, $2, 'plan', 'lead', $3, $4, $5, 'month', null)`,
    [t.owner.id, t.id, r.buyers, r.helpers, r.storageGb]
  );
const leave = (t: Team, who: Person) =>
  harness.root(
    `update public.team_members set status = 'removed', removed_at = now() where team_id = $1 and user_id = $2`,
    [t.id, who.id]
  );
const remove = (material: string) =>
  harness.root('delete from public.team_materials where id = $1', [material]);
const perSeat = () =>
  one<number>(`select storage_gb_per_seat as r from public.tariff_plans where code = 'lead'`);

describe('team auto-expansion: a smaller renewal', () => {
  it('leaves out the gigabytes it added once nobody uses them, and every empty seat', async () => {
    const t = await sized(150);
    const extra = 150 - 3 * (await perSeat());
    await settings(t, RICH, { shrink: true });
    await store(t, t.owner, 100);
    await store(t, t.owner, 45);
    const content = freshHex();
    await admit(t, t.owner, 20, content);
    await payDue(t);
    expect(await capacity(t)).toBe(170 * GB);
    // Paid for and kept for the file that asked: in use.
    expect(await renewal(t)).toBeNull();
    const big = await store(t, t.owner, 20, content);
    expect(await renewal(t)).toBeNull();

    await remove(big);
    const terms = (await renewal(t))!;
    // 145 GB are in use: an empty seat's gigabytes are, so the seat stays while the packs it would
    // take instead were not added by the growing.
    expect(terms).toEqual({
      buyers: 3,
      helpers: 0,
      storageGb: extra,
      fewerBuyers: 0,
      fewerHelpers: 0,
      fewerStorageGb: 20,
      monthCents: await month(3, 0, extra),
      beforeCents: await month(3, 0, extra + 20)
    });
    expect(await refusal(t, terms)).toBeNull();
    // Nothing changed by itself.
    expect(await capacity(t)).toBe(170 * GB);
    expect(await failure(renewal(t, (await person()).id))).toContain('PERMISSION_DENIED');

    // It is only offered: the old switch says nothing.
    await settings(t, RICH, { shrink: false });
    expect(await renewal(t)).toEqual(terms);
  });

  it('keeps a part of the gigabytes when a part is in use', async () => {
    const t = await sized(150);
    await settings(t, RICH, { shrink: true });
    await store(t, t.owner, 100);
    await store(t, t.owner, 45);
    const small = freshHex();
    const large = freshHex();
    await admit(t, t.owner, 8, small);
    await admit(t, t.owner, 25, large);
    await payDue(t);
    expect(await capacity(t)).toBe(180 * GB);
    await store(t, t.owner, 8, small);
    await remove(await store(t, t.owner, 25, large));
    // 153 GB are stored: one of the three packs stays.
    expect(await renewal(t)).toMatchObject({ fewerBuyers: 0, fewerStorageGb: 20 });
  });

  it('keeps a seat while its gigabytes are in use, and lets it go after', async () => {
    const seat = await perSeat();
    const t = await sized(3 * seat);
    await member(t, 'buyer');
    await member(t, 'buyer');
    await settings(t, RICH, { shrink: true });
    const fourth = await invite(t);
    await knock(fourth);
    await payDue(t);
    await accept(fourth);
    expect(await view(t)).toMatchObject({ buyers: { total: 4, used: 4 } });
    expect(await renewal(t)).toBeNull();

    let left = 3 * seat + 5;
    const files: string[] = [];
    while (left > 0) {
      files.push(await store(t, t.owner, Math.min(left, 50)));
      left -= 50;
    }
    await leave(t, fourth.who);
    // Nobody sits there, but three seats have no room for the files.
    expect(await renewal(t)).toBeNull();
    await remove(files[0]!);
    const terms = (await renewal(t))!;
    expect(terms).toMatchObject({ buyers: 3, fewerBuyers: 1, fewerStorageGb: 0 });
    expect(await refusal(t, terms)).toBeNull();
    // Somebody was invited to that seat meanwhile: it is taken.
    await invite(t);
    expect(await renewal(t)).toBeNull();
  });

  it('offers the empty seats that were bought by hand, also to a team that never grew', async () => {
    const t = await team(6, 3);
    await rooted(t);
    await member(t, 'buyer');
    await member(t, 'helper');
    const terms = (await renewal(t))!;
    expect(terms).toMatchObject({ buyers: 2, helpers: 1, fewerBuyers: 4, fewerHelpers: 2 });
    expect(terms.monthCents).toBe(await month(2, 1));
    expect(await refusal(t, terms)).toBeNull();
  });
});

describe('team auto-expansion: what analytics sees', () => {
  it('tells the story of a need without a person, a space or a file', async () => {
    const t = await sized(150);
    await store(t, t.owner, 100);
    await store(t, t.owner, 45);
    await settings(t, RICH);
    await admit(t, t.owner, 20, freshHex());
    const { invoice } = await payDue(t);
    const need = await one<string>(
      `select id as r from private.billing_expansion_needs where team_id = $1`,
      [t.id]
    );
    const story = await harness.root<Record<string, unknown>>(
      'select * from public.analytics_billing_expansion where need_id = $1 order by id',
      [need]
    );
    expect(story.map(row => `${String(row.kind)}:${String(row.outcome)}`)).toEqual([
      'reserved:budget',
      'granted:paid'
    ]);
    expect(
      await harness.root(
        'select kind, outcome from public.analytics_billing_expansion where invoice_id = $1',
        [invoice]
      )
    ).toEqual([{ kind: 'plan', outcome: 'grown' }]);
    const now = await harness.root<Record<string, unknown>>(
      'select * from public.analytics_billing_expansion_now'
    );
    expect(now.length).toBeGreaterThan(0);
    for (const row of [...story, ...now]) {
      expect(
        Object.keys(row).filter(key => /team|actor|user|email|content|name/.test(key))
      ).toEqual([]);
      expect(JSON.stringify(row)).not.toContain(t.id);
      expect(JSON.stringify(row)).not.toContain(t.owner.id);
    }
  });
});
