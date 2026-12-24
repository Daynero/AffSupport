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
  rebuy,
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

  it('lets a file in whose room comes with a paid seat, after its limit went down', async () => {
    const t = await sized(150);
    await settings(t, RICH);
    await store(t, t.owner, 100);
    await store(t, t.owner, 45);
    const buyer = await member(t, 'buyer');
    await member(t, 'buyer');
    await limit(t, buyer, 100);
    const content = freshHex();
    expect(await admit(t, buyer, 20, content)).toMatchObject({ expansion: 'waiting' });
    await harness.root(
      `insert into private.billing_expansion_needs (team_id, resource, seat_kind, operation_key)
       values ($1, 'seat', 'buyer', $2)`,
      [t.id, `test:${uuid(2)}`]
    );
    const due = (await view(t)).due!;
    expect(due).toMatchObject({ addBuyers: 1, addStorageGb: 0 });
    const invoice = await pay(t.owner.id, t.id, 'adjust', due, due.amountCents);
    await limit(t, buyer, 10);
    expect(await needs(t)).toMatchObject([{ state: 'canceled' }]);
    await paid(invoice, due.amountCents);
    expect(await needs(t)).toMatchObject([{ state: 'ready', held: true }]);
    expect((await admit(t, buyer, 20, content)).kind).toBe('session');
  });

  it('returns a folder of five hundred paid files within the payment', async () => {
    const t = await sized(150);
    await settings(t, RICH);
    await store(t, t.owner, 100);
    await store(t, t.owner, 45);
    const buyer = await member(t, 'buyer');
    await limit(t, buyer, 100);
    // Asked for one by one, each file writes to the owner by itself; here they come at once.
    const letters = (on: boolean) =>
      harness.root(
        `alter table private.billing_expansion_needs ${on ? 'enable' : 'disable'} trigger billing_expansion_needs_told`
      );
    await letters(false);
    await harness.root(
      `with files as (
         insert into private.billing_expansion_needs (team_id, resource, actor_id, operation_key, bytes, content_id, expires_at)
         select $1, 'storage', $2::uuid, 'file:' || c || ':' || $2::uuid, 100000000, c, now() + interval '14 days'
         from (select lpad(to_hex(n + 2000000), 64, 'd') as c from generate_series(1, 500) as n) as files
         returning *)
       select private.expansion_note($1, 'reserved', 'budget', files) from files`,
      [t.id, buyer.id]
    );
    await letters(true);
    const due = (await view(t)).due!;
    const invoice = await pay(t.owner.id, t.id, 'adjust', due, due.amountCents);
    const lowered = performance.now();
    await limit(t, buyer, 0);
    const stopped = performance.now() - lowered;
    expect((await needs(t)).every(n => n.state === 'canceled')).toBe(true);
    const started = performance.now();
    await paid(invoice, due.amountCents);
    const took = performance.now() - started;
    console.info(`500 files: stopped in ${Math.round(stopped)} ms, back in ${Math.round(took)} ms`);
    // Each file on its own used to write to the owner: half a minute inside a payment.
    expect(took).toBeLessThan(15_000);
    expect((await needs(t)).every(n => n.state === 'ready' && n.held)).toBe(true);
  }, 120_000);

  it('lets five hundred stopped files wait at once when their limit is raised, in one letter', async () => {
    const t = await sized(150);
    await settings(t, RICH);
    await store(t, t.owner, 100);
    await store(t, t.owner, 45);
    const buyer = await member(t, 'buyer');
    await limit(t, buyer, 100);
    // The last one is small: the budget has room for it after the big ones are refused.
    await harness.root(
      `insert into private.billing_expansion_needs
         (team_id, resource, actor_id, operation_key, bytes, content_id, state, reason, created_at, expires_at)
       select $1, 'storage', $2::uuid, 'file:' || c || ':' || $2::uuid,
              case when n = 500 then 20000000000 else 150000000000 end + n * 1000,
              c, 'refused', 'group_limit', now() + n * interval '1 millisecond', now() + interval '14 days'
       from (select n, lpad(to_hex(n + 3000000), 64, 'e') as c from generate_series(1, 500) as n) as files`,
      [t.id, buyer.id]
    );
    const started = performance.now();
    await limit(t, buyer, 2_000_000);
    console.info(`500 files: a limit raised in ${Math.round(performance.now() - started)} ms`);
    const all = (await needs(t)).map(n => n.state);
    const waiting = all.filter(state => state === 'waiting').length;
    expect(all).toHaveLength(500);
    expect(waiting).toBeGreaterThan(50);
    expect(all.filter(state => state === 'refused')).toHaveLength(500 - waiting);
    // In the order they came, up to the budget, and then the small one.
    expect(all.slice(0, waiting - 1).every(state => state === 'waiting')).toBe(true);
    expect(all.at(-1)).toBe('waiting');
    expect(
      await one(`select count(*)::integer as r from public.space_tariff_notices as x
                 where x.kind = 'expansion' and x.tariff_id = (private.expansion_tariff('${t.id}')).id`)
    ).toBe(1);
  }, 120_000);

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

    // Raised so that the one who waits longest fits: there is room, and the other asks again.
    await limit(t, buyer, 60);
    expect(await needs(t)).toMatchObject([{ state: 'ready', held: false }, { state: 'canceled' }]);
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
    // Whether the team may grow is another matter.
    await settings(t, RICH, { on: false });
    expect(await call(t.owner, setLimit, [t.id, buyer.id])).toBe('ok');
    await harness.root('update private.billing_settings set expansion_enabled = false');
    expect(await call(t.owner, setLimit, [t.id, buyer.id])).toMatch('WRONG_STATE');
  });

  it('holds a limit and shows who takes how much for a team that never grew', async () => {
    const small = await sized(150);
    const who = await member(small, 'buyer');
    await store(small, who, 20);
    expect((await people(small)).groups[0]).toMatchObject({ id: who.id, limitGb: null });
    await limit(small, who, 30);
    // Nothing else changed: the settings were never saved.
    expect(await view(small)).toMatchObject({ enabled: false, revision: 0, budgetCents: 0 });
    expect(await admit(small, who, 15, freshHex())).toMatchObject({ expansion: 'group_limit' });
    expect((await view(small)).lifts).toMatchObject([{ id: who.id, room: true, order: null }]);
    // Turned on and off, the growing says nothing about the limit.
    await settings(small, RICH);
    await settings(small, RICH, { on: false });
    expect((await view(small)).lifts).toHaveLength(1);
    expect((await people(small)).groups[0]).toMatchObject({ limitGb: 30 });
    // No room and nothing may be asked for: raised, it leaves no request behind.
    await store(small, small.owner, 100);
    await store(small, small.owner, 25);
    await limit(small, who, null);
    expect((await needs(small)).every(n => n.state === 'canceled')).toBe(true);
    // Everybody without a limit goes on as before.
    expect((await admit(small, small.owner, 4, freshHex())).kind).toBe('session');
  });

  it("does not take the former owner's limits and budget over", async () => {
    await limit(t, buyer, 30);
    // The space came from somebody else: what was saved here is theirs.
    await harness.root(
      'update private.billing_expansion_spaces set owner_id = $2 where team_id = $1',
      [t.id, (await person()).id]
    );
    expect((await people(t)).groups.every(g => g.limitGb === null)).toBe(true);
    expect((await admit(t, buyer, 40, freshHex())).kind).toBe('session');
    await limit(t, t.owner, 90);
    expect((await people(t)).groups.map(g => g.limitGb).filter(Boolean)).toEqual([90]);
    expect(await view(t)).toMatchObject({ enabled: false, budgetCents: 0 });
  });

  it('stops every new file with a limit of nothing', async () => {
    await store(t, buyer, 20);
    await limit(t, buyer, 0);
    expect(await admit(t, buyer, 1, freshHex())).toMatchObject({
      kind: 'quota',
      expansion: 'group_limit',
      freeBytes: '0'
    });
    expect((await people(t)).groups.find(g => g.id === buyer.id)).toMatchObject({ limitGb: 0 });
    expect((await admit(t, t.owner, 1, freshHex())).kind).toBe('session');
  });

  it('takes back what waits and no longer fits a new limit, the newest first', async () => {
    await store(t, t.owner, 100);
    await store(t, t.owner, 40);
    const first = freshHex();
    expect(await admit(t, buyer, 20, first)).toMatchObject({ expansion: 'waiting' });
    expect(await admit(t, helper, 15, freshHex())).toMatchObject({ expansion: 'waiting' });
    expect(await admit(t, buyer, 12, freshHex())).toMatchObject({ expansion: 'waiting' });
    await limit(t, buyer, 25);
    expect((await needs(t)).map(n => n.state)).toEqual(['waiting', 'waiting', 'canceled']);
    expect((await view(t)).due).toMatchObject({ addStorageGb: 30 });
    // Their helper joins, and there is no place for the helper's file.
    await group(t, helper, buyer);
    expect((await needs(t)).map(n => n.state)).toEqual(['waiting', 'canceled', 'canceled']);
    expect((await notes(t)).filter(n => n === 'canceled:limit')).toHaveLength(2);
    await payDue(t);
    expect((await admit(t, buyer, 20, first)).kind).toBe('session');
  });

  /** 20 GB of a buyer in an open invoice. */
  const billed = async () => {
    await store(t, t.owner, 100);
    await store(t, t.owner, 45);
    await limit(t, buyer, 100);
    const content = freshHex();
    expect(await admit(t, buyer, 20, content)).toMatchObject({ expansion: 'waiting' });
    const due = (await view(t)).due!;
    const cents = due.amountCents;
    return { content, cents, invoice: await pay(t.owner.id, t.id, 'adjust', due, cents) };
  };

  it('lets the file in when its invoice is paid after the limit went down', async () => {
    const { content, cents, invoice } = await billed();
    await limit(t, buyer, 10);
    // At once off the owner's screen, and out of the next invoice.
    expect((await view(t)).due).toBeNull();
    expect(await needs(t)).toMatchObject([{ state: 'canceled' }]);
    await paid(invoice, cents);
    expect(await needs(t)).toMatchObject([{ state: 'ready', held: true }]);
    expect((await admit(t, buyer, 20, content)).kind).toBe('session');
    // The limit is the same for everything else.
    expect(await admit(t, buyer, 11, freshHex())).toMatchObject({ expansion: 'group_limit' });
  });

  it('lets it in also when it was tried again in between, and nothing beside it', async () => {
    const { content, cents, invoice } = await billed();
    await limit(t, buyer, 10);
    expect(await admit(t, buyer, 20, content)).toMatchObject({ expansion: 'group_limit' });
    expect(await admit(t, buyer, 12, freshHex())).toMatchObject({ expansion: 'group_limit' });
    await paid(invoice, cents);
    expect((await needs(t)).map(n => `${n.state} ${n.held}`).sort()).toEqual([
      'canceled false',
      'ready true',
      'refused false'
    ]);
    expect((await admit(t, buyer, 20, content)).kind).toBe('session');
  });

  it('does not return a file the paid invoice was not made for', async () => {
    const { invoice: first } = await billed();
    await limit(t, buyer, 10);
    // Somebody else's file of the same size, in an invoice of its own: the first one closes.
    const theirs = freshHex();
    expect(await admit(t, t.owner, 20, theirs)).toMatchObject({ expansion: 'waiting' });
    const due = (await view(t)).due!;
    const second = await pay(t.owner.id, t.id, 'adjust', due, due.amountCents);
    expect(second).not.toBe(first);
    await paid(second, due.amountCents);
    expect(await needs(t)).toMatchObject([{ state: 'canceled' }, { state: 'ready', held: true }]);
    expect((await admit(t, t.owner, 20, theirs)).kind).toBe('session');
    expect(
      await harness.root(
        `select invoice_id from private.billing_expansion_log where team_id = $1 and kind = 'plan' and outcome = 'grown' order by id desc limit 1`,
        [t.id]
      )
    ).toEqual([{ invoice_id: second }]);
  });

  it('lets the file in for whom the money came, not somebody who asked later', async () => {
    const { content, cents, invoice } = await billed();
    await limit(t, buyer, 10);
    const theirs = freshHex();
    expect(await admit(t, t.owner, 20, theirs)).toMatchObject({ expansion: 'waiting' });
    // The limit is up again, and the file is asked for as if for the first time.
    await limit(t, buyer, 100);
    expect(await admit(t, buyer, 20, content)).toMatchObject({ expansion: 'waiting' });
    await paid(invoice, cents);
    expect((await admit(t, buyer, 20, content)).kind).toBe('session');
    expect(await admit(t, t.owner, 20, theirs)).toMatchObject({ expansion: 'waiting' });
  });

  it('lets nothing in for an invoice nobody paid when a plan with as much is bought', async () => {
    await billed();
    await limit(t, buyer, 10);
    const theirs = freshHex();
    expect(await admit(t, t.owner, 20, theirs)).toMatchObject({ expansion: 'waiting' });
    const extra = await one<number>(
      'select extra_storage_gb as r from public.space_tariffs where team_id = $1',
      [t.id]
    );
    await rebuy(t, 3, 0, extra + 20);
    expect(await needs(t)).toMatchObject([{ state: 'canceled' }, { state: 'ready', held: true }]);
    expect((await admit(t, t.owner, 20, theirs)).kind).toBe('session');
  });

  it('asks no money for a file past the limit when the money for it went back', async () => {
    const { cents, invoice } = await billed();
    await limit(t, buyer, 10);
    await paid(invoice, cents);
    expect(await needs(t)).toMatchObject([{ state: 'ready', held: true }]);
    await refunded(invoice, cents);
    expect(await needs(t)).toMatchObject([{ state: 'canceled', held: false }]);
    expect((await view(t)).due).toBeNull();
  });

  it('does not break an upload off for another computer that would have no room either', async () => {
    const { content, cents, invoice } = await billed();
    await paid(invoice, cents);
    const first = await admit(t, buyer, 20, content);
    expect(first.kind).toBe('session');
    // The money goes back while it runs: the space is past what it holds.
    await refunded(invoice, cents);
    expect((await admit(t, buyer, 20, content)).kind).toBe('quota');
    expect(
      await one('select state as r from public.space_uploads where id = $1', [first.uploadId])
    ).toBe('open');
  });

  it('says what a raised limit costs, and lets the file ask for exactly that', async () => {
    await store(t, t.owner, 100);
    await store(t, buyer, 40);
    await limit(t, buyer, 45);
    expect(await admit(t, helper, 14, freshHex())).toMatchObject({ expansion: 'waiting' });
    const alone = (await view(t)).due!;
    const content = freshHex();
    expect(await admit(t, buyer, 58, content)).toMatchObject({ expansion: 'group_limit' });
    const { lifts, due } = await view(t);
    expect(due).toEqual(alone);
    expect(lifts).toEqual([
      expect.objectContaining({
        id: buyer.id,
        limitGb: 45,
        bytes: String(58 * GB),
        files: 1,
        toGb: 100,
        room: false
      })
    ]);
    // Both together, in one payment.
    expect(lifts[0]!.order).toMatchObject({ addStorageGb: 70, over: null, reason: null });
    expect(lifts[0]!.order!.amountCents).toBeGreaterThan(alone.amountCents);
    await limit(t, buyer, lifts[0]!.toGb);
    const after = await view(t);
    expect(after.lifts).toEqual([]);
    expect(after.due).toEqual(lifts[0]!.order);
    await payDue(t);
    expect((await admit(t, buyer, 58, content)).kind).toBe('session');
  });

  it('names the budget a raised limit needs, and asks for nothing past it', async () => {
    await store(t, t.owner, 100);
    await store(t, buyer, 40);
    await limit(t, buyer, 45);
    const now = await view(t);
    await settings(t, now.monthCents + 100);
    await admit(t, buyer, 58, freshHex());
    const lift = (await view(t)).lifts[0]!;
    expect(lift.order).toMatchObject({ over: 'over_budget' });
    await limit(t, buyer, lift.toGb);
    expect(await needs(t)).toMatchObject([{ state: 'refused', reason: 'over_budget' }]);
    await settings(t, lift.order!.budgetCents);
    expect(await needs(t)).toMatchObject([{ state: 'waiting' }]);
    expect((await view(t)).due).toMatchObject({ amountCents: lift.order!.amountCents, over: null });
  });

  it('lets in the file that was paid for, past a smaller one that came meanwhile', async () => {
    await store(t, t.owner, 60);
    await store(t, buyer, 85);
    await limit(t, buyer, 100);
    const content = freshHex();
    expect(await admit(t, buyer, 14, content)).toMatchObject({ expansion: 'waiting' });
    await store(t, buyer, 5);
    await payDue(t);
    expect((await admit(t, buyer, 14, content)).kind).toBe('session');
    // Only that file, and no larger one in its name.
    expect(await admit(t, buyer, 2, freshHex())).toMatchObject({ expansion: 'group_limit' });
  });

  it('takes a paid file up from another computer, and keeps its room a day past the upload', async () => {
    await store(t, t.owner, 100);
    await store(t, t.owner, 45);
    const content = freshHex();
    await admit(t, buyer, 14, content);
    await payDue(t);
    const left = await admit(t, buyer, 14, content);
    expect(left.kind).toBe('session');
    const taken = await one<string>('select private.expansion_taken($1)::text as r', [t.id]);
    const again = await admit(t, buyer, 14, content);
    expect(again.kind).toBe('session');
    expect(again.uploadId).not.toBe(left.uploadId);
    // The room is taken once, and nobody is asked to buy more.
    expect(await one<string>('select private.expansion_taken($1)::text as r', [t.id])).toBe(taken);
    expect(
      await one('select state as r from public.space_uploads where id = $1', [left.uploadId])
    ).toBe('aborted');
    expect((await view(t)).due).toBeNull();
    expect(
      await one(
        `select bool_and(n.expires_at > u.expires_at + interval '23 hours') as r
           from private.billing_expansion_needs n, public.space_uploads u
          where n.team_id = $1 and n.state = 'ready' and u.id = $2`,
        [t.id, again.uploadId]
      )
    ).toBe(true);
    await finish(t, buyer, again.uploadId!, content);
    expect(await needs(t)).toMatchObject([{ state: 'done' }]);
  });
});

describe('team auto-expansion: no ceiling', () => {
  it('prices storage and buyers past what one plan was allowed, never dearer per unit', async () => {
    const at = (gb: number) => one<number>('select private.billing_storage_cents($1) as r', [gb]);
    expect(await at(6000)).toBe(34000);
    expect(await at(6010)).toBe(34045);
    expect(await at(50_000)).toBe(34000 + 44_000 * 4.5);
    expect(await month(900, 0)).toBeGreaterThan(1_000_000);
    const t = await sized(150);
    expect(await settings(t, 10_000_000)).toMatchObject({ budgetCents: 10_000_000 });
  });

  it('sells and gives a plan past the old ceilings', async () => {
    const t = await sized(150);
    const order = { buyers: 1200, helpers: 0, storageGb: 12_000 };
    const quote = (
      await harness.asUser<{ r: { amountCents: number; reason: string | null } }>(
        t.owner.id,
        `select public.billing_quote($1, 'adjust', null, $2, $3, $4, null) as r`,
        [t.id, order.buyers, order.helpers, order.storageGb]
      )
    )[0]!.r;
    const invoice = await pay(t.owner.id, t.id, 'adjust', order, quote.amountCents);
    expect(await paid(invoice, quote.amountCents)).toBe('paid');
    expect(await view(t)).toMatchObject({ buyers: { total: 1200 } });
  });
});
