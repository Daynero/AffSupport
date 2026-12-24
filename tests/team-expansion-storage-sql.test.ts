import { beforeEach, describe, expect, it } from 'vitest';
import {
  freshHex,
  harness,
  invoices,
  month,
  one,
  paid,
  pay,
  person,
  seatOf,
  settings,
  team,
  useExpansionDb,
  uuid,
  view,
  type Person
} from './support/team-expansion';

/**
 * 099, team auto-expansion, gigabytes — an upload with no room waits for one payment of the owner,
 * is never bought twice, keeps its room for whoever asked, and a buyer's limit holds for the buyer
 * together with their helpers.
 */

useExpansionDb();

const GB = 1_000_000_000;
type Team = { id: string; owner: Person };
interface Answer {
  kind: 'session' | 'exists' | 'quota';
  uploadId?: string;
  materialId?: string;
  needBytes?: string;
  freeBytes?: string;
  expansion?: string;
}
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

const capacity = (t: Team) =>
  one<string>('select private.space_capacity_bytes($1)::text as r', [t.id]).then(Number);
const used = (t: Team) =>
  one<string>('select private.space_used_bytes($1)::text as r', [t.id]).then(Number);

/** A team whose space holds exactly `gb`. */
async function sized(gb: number) {
  const perSeat = await one<number>(
    `select storage_gb_per_seat as r from public.tariff_plans where code = 'lead'`
  );
  const buyers = 3;
  const t = await team(buyers, 0, gb - perSeat * buyers);
  const root = await one<string>(
    `insert into public.team_materials (team_id, name, kind) values ($1, 'Root', 'folder') returning id as r`,
    [t.id]
  );
  await harness.root('update public.teams set storage_root_material_id = $2 where id = $1', [
    t.id,
    root
  ]);
  expect(await capacity(t)).toBe(gb * GB);
  return t;
}
async function member(t: Team, kind: 'buyer' | 'helper') {
  const who = await person();
  await harness.root(
    `insert into public.team_members (team_id, user_id, base_role) values ($1, $2, 'editor')`,
    [t.id, who.id]
  );
  // The trigger gives a new member the free buyer's seat whatever the insert says.
  await harness.root(
    `update public.team_members set seat_kind = $3 where team_id = $1 and user_id = $2`,
    [t.id, who.id, kind]
  );
  expect(await seatOf(t, who)).toBe(kind);
  return who;
}

const admit = (t: Team, who: Person, gb: number, content: string, key = freshHex()) =>
  one<Answer>('select public.service_admit_space_upload($1, $2::jsonb) as r', [
    who.id,
    JSON.stringify({
      teamId: t.id,
      contentId: content,
      name: `${content.slice(-6)}.mp4`,
      contentType: 'video/mp4',
      bytes: String(Math.round(gb * GB)),
      ingress: 'explorer',
      idempotencyKey: key
    })
  ]);
async function finish(t: Team, who: Person, uploadId: string, content: string) {
  await one('select public.service_attach_space_upload($1, $2, $3) as r', [
    uploadId,
    who.id,
    `r2-${uploadId}`
  ]);
  await one('select public.service_mark_space_upload_completing($1, $2, $3, $4, $5) as r', [
    uploadId,
    t.id,
    who.id,
    content,
    `${'e'.repeat(32)}-1`
  ]);
  return (
    await one<{ id: string }>(
      'select public.service_complete_space_upload($1, $2, $3, $4::jsonb) as r',
      [
        uploadId,
        t.id,
        who.id,
        JSON.stringify({ category: 'video', classificationSource: 'mime', fileExtension: 'mp4' })
      ]
    )
  ).id;
}
/** A file stored for real; returns its material. */
async function store(t: Team, who: Person, gb: number, content = freshHex()) {
  const answer = await admit(t, who, gb, content);
  expect(answer.kind, JSON.stringify(answer)).toBe('session');
  return finish(t, who, answer.uploadId!, content);
}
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
/** Pays for what the owner's screen offers now. */
async function payDue(t: Team) {
  const due = (await view(t)).due!;
  expect(due.reason).toBeNull();
  const invoice = await pay(t.owner.id, t.id, 'adjust', due, due.amountCents);
  expect(await paid(invoice, due.amountCents)).toBe('paid');
  return { due, invoice };
}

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
    expect(await needs(t)).toMatchObject([{ state: 'done' }]);
    expect((await view(t)).due).toBeNull();

    await remove(extra);
    expect(await used(t)).toBe(155 * GB);
    expect(await capacity(t)).toBe(190 * GB);
  });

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
      `update public.team_members set status = 'removed' where team_id = $1 and user_id = $2`,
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
