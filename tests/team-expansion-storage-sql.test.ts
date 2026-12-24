import { beforeEach, describe, expect, it } from 'vitest';
import {
  GB,
  admit,
  capacity,
  finish,
  freshHex,
  harness,
  invoices,
  member,
  month,
  one,
  paid,
  pay,
  payDue,
  refunded,
  person,
  settings,
  sized,
  store,
  useExpansionDb,
  uuid,
  view,
  type Person,
  type Team
} from './support/team-expansion';

/**
 * 099, team auto-expansion, gigabytes — an upload with no room waits for one payment of the owner,
 * is never bought twice, keeps its room for whoever asked, and a buyer's limit holds for the buyer
 * together with their helpers.
 */

useExpansionDb();

interface People {
  days: number;
  sharedBytes: string;
  groups: {
    id: string;
    member: boolean;
    buyer: boolean;
    bytes: string;
    ownBytes: string;
    changeBytes: string;
    limitGb: number | null;
    helpers: { id: string; member: boolean; bytes: string }[];
  }[];
}

const used = (t: Team) =>
  one<string>('select private.space_used_bytes($1)::text as r', [t.id]).then(Number);

const remove = (material: string) =>
  harness.root('delete from public.team_materials where id = $1', [material]);

const needs = (t: Team) =>
  harness.root<{ state: string; reason: string | null; bytes: string; held: boolean }>(
    `select state, reason, bytes::text, held from private.billing_expansion_needs
      where team_id = $1 and resource = 'storage' order by created_at, id`,
    [t.id]
  );
const notes = (t: Team) =>
  harness
    .root<{
      note: string;
    }>(
      `select kind || ':' || outcome as note from private.billing_expansion_log where team_id = $1 and resource = 'storage' order by created_at, id`,
      [t.id]
    )
    .then(rows => rows.map(row => row.note));
const people = async (t: Team) =>
  (
    await harness.asUser<{ r: People }>(
      t.owner.id,
      'select public.team_expansion_people($1) as r',
      [t.id]
    )
  )[0]!.r;
const limit = (t: Team, buyer: Person, gb: number | null) =>
  harness.asUser(t.owner.id, 'select public.set_expansion_limit($1, $2, $3)', [t.id, buyer.id, gb]);
const group = (t: Team, helper: Person, buyer: Person | null) =>
  harness.asUser(t.owner.id, 'select public.set_expansion_group($1, $2, $3)', [
    t.id,
    helper.id,
    buyer?.id ?? null
  ]);
const RICH = 100_000;

describe('team auto-expansion: gigabytes', () => {
  it('answers as before the migration for a team that did not turn it on', async () => {
    const t = await sized(150);
    await store(t, t.owner, 100);
    const plain = { kind: 'quota', needBytes: String(60 * GB), freeBytes: String(50 * GB) };
    expect(await admit(t, t.owner, 60, freshHex())).toEqual(plain);
    // The owner asked for it, but the server switch is off.
    await settings(t, RICH);
    await harness.root('update private.billing_settings set expansion_enabled = false');
    expect(await admit(t, t.owner, 60, freshHex())).toEqual(plain);
    // The switch is on, and the owner lets it buy seats only.
    await harness.root('update private.billing_settings set expansion_enabled = true');
    await settings(t, RICH, { storage: false });
    expect(await admit(t, t.owner, 60, freshHex())).toEqual(plain);
    expect(await needs(t)).toEqual([]);
    expect((await admit(t, t.owner, 50, freshHex())).kind).toBe('session');
  });

  it('goes the way of the 180 GB example: nothing at 165, one step at 185, 190 GB paid once', async () => {
    const t = await sized(180);
    const second = await member(t, 'buyer');
    await settings(t, RICH);
    await store(t, t.owner, 95);
    const extra = await store(t, second, 30);
    expect(await used(t)).toBe(125 * GB);

    await store(t, t.owner, 40);
    expect(await used(t)).toBe(165 * GB);
    expect(await view(t)).toMatchObject({ due: null, needs: [] });

    const content = freshHex();
    expect(await admit(t, t.owner, 20, content)).toEqual({
      kind: 'quota',
      needBytes: String(20 * GB),
      freeBytes: String(15 * GB),
      expansion: 'waiting'
    });
    // Asked again and again: the same need, one line in the journal, no invoice by itself.
    const before = await invoices(t);
    for (let i = 0; i < 3; i += 1)
      expect((await admit(t, t.owner, 20, content)).expansion).toBe('waiting');
    expect(await needs(t)).toHaveLength(1);
    expect(await notes(t)).toEqual(['reserved:budget']);
    expect(await invoices(t)).toBe(before);
    expect(await capacity(t)).toBe(180 * GB);

    const { due, invoice } = await payDue(t);
    expect(due).toMatchObject({ addStorageGb: 10, addBuyers: 0, addHelpers: 0 });
    expect(await capacity(t)).toBe(190 * GB);
    expect(await needs(t)).toMatchObject([{ state: 'ready', held: true }]);
    // A late second event of the same payment adds nothing.
    expect(await paid(invoice, due.amountCents)).not.toBe('paid');
    expect(await capacity(t)).toBe(190 * GB);

    // The room is kept for whoever asked: a stranger's file does not take it.
    expect(await admit(t, second, 15, freshHex())).toMatchObject({
      kind: 'quota',
      freeBytes: String(5 * GB)
    });
    await harness.root(
      `delete from private.billing_expansion_needs where team_id = $1 and state = 'waiting'`,
      [t.id]
    );
    const again = await admit(t, t.owner, 20, content);
    expect(again.kind).toBe('session');
    await finish(t, t.owner, again.uploadId!, content);
    expect(await used(t)).toBe(185 * GB);
    await one('select private.expansion_sweep() as r');
    expect(await needs(t)).toMatchObject([{ state: 'done' }]);
    expect((await view(t)).due).toBeNull();

    await remove(extra);
    expect(await used(t)).toBe(155 * GB);
    expect(await capacity(t)).toBe(190 * GB);
  });

  it('keeps the room it paid for while the upload breaks and is tried again', async () => {
    const t = await sized(180);
    const other = await member(t, 'buyer');
    await store(t, t.owner, 100);
    await store(t, t.owner, 75);
    await settings(t, RICH);
    const content = freshHex();
    await admit(t, t.owner, 10, content);
    await payDue(t);
    for (let i = 0; i < 2; i += 1) {
      const broken = await admit(t, t.owner, 10, content);
      expect(broken.kind).toBe('session');
      // While it goes, its room is counted once.
      expect(await admit(t, other, 6, freshHex())).toMatchObject({
        kind: 'quota',
        freeBytes: String(5 * GB)
      });
      await one('select public.service_abort_space_upload($1, $2, $3) as r', [
        broken.uploadId,
        t.id,
        t.owner.id
      ]);
      expect(await admit(t, other, 6, freshHex())).toMatchObject({ freeBytes: String(5 * GB) });
      expect(await needs(t)).toContainEqual(
        expect.objectContaining({ state: 'ready', held: true })
      );
    }
    await harness.root(
      `delete from private.billing_expansion_needs where team_id = $1 and state = 'waiting'`,
      [t.id]
    );
    await store(t, t.owner, 10, content);
    await one('select private.expansion_sweep() as r');
    expect(await needs(t)).toMatchObject([{ state: 'done' }]);
    expect((await notes(t)).at(-1)).toBe('used:uploading');
    expect((await view(t)).due).toBeNull();
    expect((await admit(t, other, 5, freshHex())).kind).toBe('session');
  });

  it('buys nothing for a file that is being uploaded from somewhere else', async () => {
    const t = await sized(150);
    const other = await member(t, 'buyer');
    await settings(t, RICH);
    await store(t, t.owner, 100);
    const content = freshHex();
    expect((await admit(t, t.owner, 40, content)).kind).toBe('session');
    expect(await admit(t, other, 40, content)).toEqual({
      kind: 'quota',
      needBytes: String(40 * GB),
      freeBytes: String(10 * GB)
    });
    expect(await needs(t)).toEqual([]);
  });

  it('counts a waiting file once when somebody else began to upload it', async () => {
    const t = await sized(150);
    const other = await member(t, 'buyer');
    await settings(t, RICH);
    await store(t, t.owner, 100);
    const spare = await store(t, t.owner, 30);
    await store(t, t.owner, 15);
    const content = freshHex();
    expect((await admit(t, t.owner, 20, content)).expansion).toBe('waiting');
    await remove(spare);
    expect((await admit(t, other, 20, content)).kind).toBe('session');
    // 115 GB are in, 20 more are on their way: there is nothing to buy.
    expect((await view(t)).due).toBeNull();
    await one('select private.expansion_sweep() as r');
    expect(await needs(t)).toMatchObject([{ state: 'ready', held: false }]);
  });

  it('lets go of the kept room when the money went back', async () => {
    const t = await sized(180);
    const other = await member(t, 'buyer');
    await store(t, t.owner, 100);
    await store(t, t.owner, 75);
    await settings(t, RICH);
    await admit(t, t.owner, 10, freshHex());
    const { due, invoice } = await payDue(t);
    expect(await needs(t)).toMatchObject([{ state: 'ready', held: true }]);
    await refunded(invoice, due.amountCents);
    expect(await capacity(t)).toBe(180 * GB);
    expect(await needs(t)).toMatchObject([{ state: 'waiting', held: false }]);
    expect((await admit(t, other, 3, freshHex())).kind).toBe('session');
  });

  it('asks no second payment while another file is being replaced', async () => {
    const t = await sized(180);
    await store(t, t.owner, 100);
    await store(t, t.owner, 75);
    await settings(t, RICH);
    const content = freshHex();
    await admit(t, t.owner, 10, content);
    await payDue(t);
    // A replacement is let in on the bytes it gives back, and until it is in both of them count.
    const replacing = await one<string>(
      `insert into public.space_storage_reservations (team_id, operation_id, purpose, bytes, created_by, expires_at)
       values ($1, gen_random_uuid(), 'upload', $2, $3, now() + interval '1 day') returning id as r`,
      [t.id, 9 * GB, t.owner.id]
    );
    await one('select private.expansion_sweep() as r');
    expect(await needs(t)).toMatchObject([{ state: 'ready', held: true }]);
    const answer = await admit(t, t.owner, 10, content);
    expect(answer.kind).toBe('quota');
    expect(answer.expansion).toBeUndefined();
    expect(await needs(t)).toMatchObject([{ state: 'ready', held: true }]);
    expect((await view(t)).due).toBeNull();
    await harness.root('delete from public.space_storage_reservations where id = $1', [replacing]);
    await store(t, t.owner, 10, content);
    expect(await needs(t)).toMatchObject([{ state: 'done' }]);
  });

  it('asks for nothing when the money went back after it was turned off', async () => {
    const t = await sized(180);
    await store(t, t.owner, 100);
    await store(t, t.owner, 75);
    await settings(t, RICH);
    await admit(t, t.owner, 10, freshHex());
    const { due, invoice } = await payDue(t);
    await settings(t, RICH, { on: false });
    expect(await needs(t)).toMatchObject([{ state: 'ready', held: true }]);
    await refunded(invoice, due.amountCents);
    expect(await needs(t)).toMatchObject([{ state: 'canceled', held: false }]);
    expect((await view(t)).due).toBeNull();
  });

  it('names the same gigabytes in the words and in the sum, with a seat asked for beside', async () => {
    const t = await sized(180);
    await member(t, 'buyer');
    await member(t, 'buyer');
    await store(t, t.owner, 100);
    await store(t, t.owner, 75);
    await settings(t, (await view(t)).monthCents);
    expect((await admit(t, t.owner, 10, freshHex())).expansion).toBe('over_budget');
    const file = (await view(t)).asked!;
    await harness.asUser(t.owner.id, `select public.ask_team_seat($1, 'buyer')`, [t.id]);
    // The seat is paid for when somebody comes for it, so its own gigabytes are not here yet.
    const asked = (await view(t)).asked!;
    expect(asked).toMatchObject({ addBuyers: 1, addStorageGb: 10, storageGb: file.storageGb });
    expect(asked.amountCents).toBe(file.amountCents);
    await settings(t, asked.budgetCents);
    expect(await view(t)).toMatchObject({
      asked: null,
      due: { addStorageGb: 10, amountCents: file.amountCents }
    });
  });

  it('gives a folder of five hundred files its room within the payment', async () => {
    const t = await sized(180);
    await store(t, t.owner, 100);
    await store(t, t.owner, 80);
    await settings(t, RICH);
    await harness.root(
      `insert into private.billing_expansion_needs (team_id, resource, actor_id, operation_key, bytes, content_id, expires_at)
       select $1, 'storage', $2::uuid, 'file:' || c || ':' || $2::uuid, 100000000, c, now() + interval '14 days'
       from (select lpad(to_hex(n + 1000000), 64, 'c') as c from generate_series(1, 500) as n) as files`,
      [t.id, t.owner.id]
    );
    expect((await view(t)).due).toMatchObject({ addStorageGb: 50 });
    const started = performance.now();
    await payDue(t);
    console.info(`500 files, paid in ${Math.round(performance.now() - started)} ms`);
    const all = await needs(t);
    expect(all).toHaveLength(500);
    expect(all.every(n => n.state === 'ready' && n.held)).toBe(true);
    expect((await view(t)).due).toBeNull();
  }, 60_000);

  it('without buying: the second batch is refused, and fits after 5 GB are freed', async () => {
    const t = await sized(180);
    await store(t, t.owner, 90);
    const spare = await store(t, t.owner, 5);
    await store(t, t.owner, 70);
    const before = await invoices(t);
    const content = freshHex();
    expect(await admit(t, t.owner, 20, content)).toEqual({
      kind: 'quota',
      needBytes: String(20 * GB),
      freeBytes: String(15 * GB)
    });
    expect(await used(t)).toBe(165 * GB);
    expect(await invoices(t)).toBe(before);
    await remove(spare);
    expect((await admit(t, t.owner, 20, content)).kind).toBe('session');
  });

  it('buys 30 GB at once for a shortage of 21, and nothing for being 95% full', async () => {
    const t = await sized(150);
    await settings(t, RICH);
    await store(t, t.owner, 100);
    await store(t, t.owner, 42.5);
    expect(await view(t)).toMatchObject({ due: null, needs: [] });
    await admit(t, t.owner, 28.5, freshHex());
    expect((await view(t)).due).toMatchObject({ addStorageGb: 30 });
  });

  it('counts the first file’s need when the second one asks', async () => {
    const t = await sized(150);
    await settings(t, RICH);
    await store(t, t.owner, 100);
    await store(t, t.owner, 45);
    await admit(t, t.owner, 12, freshHex());
    expect((await view(t)).due).toMatchObject({ addStorageGb: 10 });
    await admit(t, t.owner, 6, freshHex());
    expect((await view(t)).due).toMatchObject({ addStorageGb: 20 });
    // The same content asked for by another person is one file.
    const other = await member(t, 'buyer');
    const content = freshHex();
    await admit(t, t.owner, 9, content);
    await admit(t, other, 9, content);
    expect((await view(t)).due).toMatchObject({ addStorageGb: 30 });
  });

  it('stops at the budget: exactly it is allowed, a cent less is refused', async () => {
    const t = await sized(150);
    const perSeat = await one<number>(
      `select storage_gb_per_seat as r from public.tariff_plans where code = 'lead'`
    );
    const after = await month(3, 0, 150 - perSeat * 3 + 10);
    await store(t, t.owner, 100);
    await store(t, t.owner, 45);
    await settings(t, after - 1);
    const content = freshHex();
    expect((await admit(t, t.owner, 10, content)).expansion).toBe('over_budget');
    expect((await admit(t, t.owner, 10, content)).expansion).toBe('over_budget');
    expect(await notes(t)).toEqual(['refused:over_budget']);
    expect(await view(t)).toMatchObject({ due: null, asked: { addStorageGb: 10 } });
    // The owner raises the budget by a cent: the same file is allowed, and still not paid for.
    await settings(t, after);
    expect(await needs(t)).toMatchObject([{ state: 'waiting', reason: null }]);
    expect((await admit(t, t.owner, 10, content)).expansion).toBe('waiting');
    expect(await capacity(t)).toBe(150 * GB);
  });

  it('closes a refused file that came another way, or whose person left', async () => {
    const t = await sized(150);
    const other = await member(t, 'buyer');
    await store(t, t.owner, 100);
    const spare = await store(t, t.owner, 45);
    await settings(t, 100);
    const [same, theirs] = [freshHex(), freshHex()];
    await admit(t, t.owner, 10, same);
    await admit(t, other, 90, theirs);
    expect((await needs(t)).map(n => n.state)).toEqual(['refused', 'refused']);
    await harness.root(
      `update public.team_members set status = 'removed', removed_at = now() where team_id = $1 and user_id = $2`,
      [t.id, other.id]
    );
    await remove(spare);
    // The same file from the owner's other computer is in before anybody asked again.
    await harness.root('alter table private.billing_expansion_needs disable trigger user');
    await harness.root(
      `update private.billing_expansion_needs set operation_key = 'test:' || id::text where team_id = $1`,
      [t.id]
    );
    await harness.root('alter table private.billing_expansion_needs enable trigger user');
    await store(t, t.owner, 10, same);
    await one('select private.expansion_sweep() as r');
    expect(await needs(t)).toMatchObject([
      { state: 'canceled', reason: null },
      { state: 'canceled', reason: null }
    ]);
    // And the space goes on asking and answering.
    await settings(t, RICH);
    expect((await admit(t, t.owner, 90, freshHex())).expansion).toBe('waiting');
  });

  it('keeps a file an open invoice was made for, until the invoice runs out', async () => {
    const t = await sized(150);
    await store(t, t.owner, 100);
    await store(t, t.owner, 45);
    await settings(t, RICH);
    await admit(t, t.owner, 20, freshHex());
    const due = (await view(t)).due!;
    const invoice = await pay(t.owner.id, t.id, 'adjust', due, due.amountCents);
    await settings(t, 100);
    expect(await needs(t)).toMatchObject([{ state: 'waiting', reason: null }]);
    await harness.root(
      `update private.billing_invoices set expires_at = now() - interval '1 minute' where id = $1`,
      [invoice]
    );
    await one('select private.expansion_sweep() as r');
    expect(await needs(t)).toMatchObject([{ state: 'refused', reason: 'over_budget' }]);
  });

  it('hands the newest file to the owner when the budget no longer holds everything', async () => {
    const t = await sized(150);
    const other = await member(t, 'buyer');
    const extra =
      150 -
      3 *
        (await one<number>(
          `select storage_gb_per_seat as r from public.tariff_plans where code = 'lead'`
        ));
    await store(t, t.owner, 100);
    await settings(t, await month(3, 0, extra + 60));
    const [first, second] = [freshHex(), freshHex()];
    // 50 GB are free, and neither fits: together they are 57 GB short.
    await admit(t, t.owner, 55, first);
    await admit(t, other, 52, second);
    expect((await view(t)).due).toMatchObject({ addStorageGb: 60, over: null });
    // Somebody else's file fits, and takes the room they counted on.
    await store(t, other, 10);
    await one('select private.expansion_sweep() as r');
    expect(await needs(t)).toMatchObject([
      { state: 'waiting', reason: null },
      { state: 'refused', reason: 'over_budget' }
    ]);
    expect(await view(t)).toMatchObject({
      due: { addStorageGb: 20, over: null },
      asked: { addStorageGb: 70 }
    });
    // A lower budget lets nothing through; it takes nothing that is paid.
    await settings(t, 100);
    expect((await needs(t)).map(n => n.state)).toEqual(['refused', 'refused']);
    expect((await view(t)).due).toBeNull();
    expect(await capacity(t)).toBe(150 * GB);
    await settings(t, RICH);
    expect((await needs(t)).map(n => n.state)).toEqual(['waiting', 'waiting']);
  });

  it('counts the gigabytes a paid seat brings before buying storage', async () => {
    const t = await sized(150);
    await settings(t, RICH);
    await store(t, t.owner, 100);
    await store(t, t.owner, 45);
    await admit(t, t.owner, 20, freshHex());
    expect((await view(t)).due).toMatchObject({ addBuyers: 0, addStorageGb: 20 });
    // Three buyers' seats are taken, and a fourth buyer is waiting to be paid for now.
    await member(t, 'buyer');
    await member(t, 'buyer');
    await harness.root(
      `insert into private.billing_expansion_needs (team_id, resource, seat_kind, operation_key)
       values ($1, 'seat', 'buyer', $2)`,
      [t.id, `test:${uuid(1)}`]
    );
    expect((await view(t)).due).toMatchObject({ addBuyers: 1, addStorageGb: 0 });
  });

  it('gives freed room to a waiting file without a purchase, and forgets an old request', async () => {
    const t = await sized(150);
    await settings(t, RICH);
    await store(t, t.owner, 100);
    const spare = await store(t, t.owner, 45);
    const content = freshHex();
    await admit(t, t.owner, 20, content);
    await remove(spare);
    await one('select private.expansion_sweep() as r');
    expect(await needs(t)).toMatchObject([{ state: 'ready', held: false }]);
    expect((await view(t)).due).toBeNull();
    expect((await admit(t, t.owner, 20, content)).kind).toBe('session');

    await admit(t, t.owner, 90, freshHex());
    await harness.root(
      `update private.billing_expansion_needs set expires_at = now() - interval '1 minute'
        where team_id = $1 and state = 'waiting'`,
      [t.id]
    );
    await one('select private.expansion_sweep() as r');
    expect((await needs(t)).map(n => n.state)).toEqual(['done', 'canceled']);
    expect((await view(t)).due).toBeNull();
  });
});

describe('team auto-expansion: a buyer with their helpers', () => {
  let t: Team;
  let buyer: Person;
  let helper: Person;
  beforeEach(async () => {
    t = await sized(150);
    buyer = await member(t, 'buyer');
    helper = await member(t, 'helper');
    await settings(t, RICH);
  });

  it('counts a file once and by who uploaded it, and shows how it changes', async () => {
    const mine = await store(t, helper, 10);
    const content = freshHex();
    await store(t, buyer, 20, content);
    await group(t, helper, buyer);
    const find = async (who: Person) => (await people(t)).groups.find(g => g.id === who.id);
    expect(await find(buyer)).toMatchObject({
      buyer: true,
      bytes: String(30 * GB),
      ownBytes: String(20 * GB),
      changeBytes: String(30 * GB),
      helpers: [{ id: helper.id, bytes: String(10 * GB) }]
    });
    expect((await people(t)).sharedBytes).toBe('0');

    // The owner puts the same file too: nobody's any more, and still counted once.
    expect((await admit(t, t.owner, 20, content)).kind).toBe('exists');
    expect(await find(buyer)).toMatchObject({ bytes: String(10 * GB) });
    expect((await people(t)).sharedBytes).toBe(String(20 * GB));
    expect(await used(t)).toBe(30 * GB);

    await harness.root(
      `update public.space_objects set created_at = now() - interval '8 days' where team_id = $1`,
      [t.id]
    );
    expect(await find(buyer)).toMatchObject({ bytes: String(10 * GB), changeBytes: '0' });
    await remove(mine);
    expect(await find(buyer)).toMatchObject({ bytes: '0', changeBytes: String(-10 * GB) });

    // A helper who left still counts for the buyer.
    await store(t, helper, 7);
    await harness.root(
      `update public.team_members set status = 'removed', removed_at = now() where team_id = $1 and user_id = $2`,
      [t.id, helper.id]
    );
    expect(await find(buyer)).toMatchObject({ helpers: [{ id: helper.id, member: false }] });
  });

  it('refuses a file over the limit while the space has room, and buying does not go around it', async () => {
    await store(t, buyer, 20);
    await group(t, helper, buyer);
    await limit(t, buyer, 40);
    const content = freshHex();
    expect(await admit(t, helper, 25, content)).toEqual({
      kind: 'quota',
      needBytes: String(25 * GB),
      freeBytes: String(20 * GB),
      expansion: 'group_limit'
    });
    expect(await view(t)).toMatchObject({ due: null, asked: null });
    // Uploads still going count too.
    expect((await admit(t, helper, 15, freshHex())).kind).toBe('session');
    expect((await admit(t, buyer, 6, freshHex())).expansion).toBe('group_limit');
    // The owner's own files are not that buyer's.
    expect((await admit(t, t.owner, 50, freshHex())).kind).toBe('session');

    await limit(t, buyer, 60);
    expect((await needs(t)).every(n => n.state === 'canceled')).toBe(true);
    expect((await admit(t, helper, 25, content)).kind).toBe('session');
  });

  it('buys no more for a group than its limit lets in', async () => {
    await store(t, t.owner, 100);
    await store(t, buyer, 20);
    await group(t, helper, buyer);
    await limit(t, buyer, 60);
    const content = freshHex();
    expect((await admit(t, buyer, 35, content)).expansion).toBe('waiting');
    // 40 GB of the limit are left, and 35 of them are being asked for.
    expect(await admit(t, helper, 33, freshHex())).toMatchObject({
      expansion: 'group_limit',
      freeBytes: String(5 * GB)
    });
    expect((await view(t)).due).toMatchObject({ addStorageGb: 10 });
    await payDue(t);
    // Paid for: a helper's file does not take it out of the limit.
    expect(await admit(t, helper, 10, freshHex())).toMatchObject({
      kind: 'quota',
      expansion: 'group_limit'
    });
    expect((await admit(t, buyer, 35, content)).kind).toBe('session');
  });

  it('lets only the owner set limits and groups, and only of the people of the space', async () => {
    const call = (who: Person, sql: string, params: unknown[]) =>
      harness.asUser(who.id, sql, params).then(
        () => 'ok',
        (error: Error) => error.message
      );
    const setLimit = 'select public.set_expansion_limit($1, $2, 5)';
    const setGroup = 'select public.set_expansion_group($1, $2, $3)';
    expect(await call(buyer, setLimit, [t.id, buyer.id])).toMatch('PERMISSION_DENIED');
    expect(await call(buyer, 'select public.team_expansion_people($1)', [t.id])).toMatch(
      'PERMISSION_DENIED'
    );
    expect(await call(helper, setGroup, [t.id, helper.id, buyer.id])).toMatch('PERMISSION_DENIED');
    const stranger = await person();
    expect(await call(t.owner, setLimit, [t.id, stranger.id])).toMatch('INVALID_INPUT');
    expect(await call(t.owner, setGroup, [t.id, stranger.id, buyer.id])).toMatch('INVALID_INPUT');
    expect(await call(t.owner, setGroup, [t.id, buyer.id, t.owner.id])).toMatch('INVALID_INPUT');
    expect(await call(t.owner, setGroup, [t.id, helper.id, helper.id])).toMatch('INVALID_INPUT');
    await settings(t, RICH, { on: false });
    expect(await call(t.owner, setLimit, [t.id, buyer.id])).toMatch('WRONG_STATE');
  });
});
