import { afterAll, beforeAll, beforeEach, expect } from 'vitest';
import { createTeamTestDb, createUser, type TeamTestDb } from './team-db';

/**
 * 099, team auto-expansion: a team on the lead's plan bought through the stand-in provider, and
 * what its owner and people do. One database for a test file.
 */

export let harness: TeamTestDb;
let seq = 0;
export const uuid = (n: number) => `96000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
export const failure = (work: Promise<unknown>) =>
  work.then(
    () => 'no error',
    (error: Error) => error.message
  );
export const one = async <T>(sql: string, params: unknown[] = []) =>
  (await harness.root<{ r: T }>(sql, params))[0]?.r as T;

export interface Person {
  id: string;
  email: string;
}
export async function person(): Promise<Person> {
  seq += 1;
  const id = uuid(1000 + seq);
  const email = `p${seq}@expansion.test`;
  await createUser(harness, { id, email, displayName: `P${seq}` });
  return { id, email };
}

export interface Order {
  buyers: number;
  helpers: number;
  storageGb: number;
  addBuyers: number;
  addHelpers: number;
  addStorageGb: number;
  monthCents: number;
  amountCents: number;
  budgetCents: number;
  reason: string | null;
  over: string | null;
}
export interface View {
  available: boolean;
  enabled: boolean;
  budgetCents: number;
  revision: number;
  monthCents: number;
  heldMonthCents: number;
  next: { buyerCents: number; helperCents: number; storageCents: number };
  buyers: { total: number; used: number; held: number };
  helpers: { total: number; used: number; held: number };
  paying: boolean;
  due: Order | null;
  asked: Order | null;
  yearly: boolean;
  lifts: {
    id: string;
    name: string | null;
    limitGb: number;
    bytes: string;
    files: number;
    toGb: number;
    room: boolean;
    order: Order | null;
  }[];
  needs: { id: string; resource: string; state: string; reason: string | null; due: boolean }[];
  log: { kind: string; outcome: string }[];
}

export const month = (buyers: number, helpers: number, gb = 0) =>
  one<number>(
    `select private.billing_month_cents('lead', $1::int - p.base_seats + $2::int, $2::int, $3::int) as r
       from public.tariff_plans p where p.code = 'lead'`,
    [buyers, helpers, gb]
  );

export async function pay(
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
export const paid = async (invoice: string, cents: number) =>
  (
    await one<{ outcome: string }>(
      `select public.service_billing_apply_event('sandbox', $1, 'paid', $2, $3, $4, 'USD', now(), null) as r`,
      [`evt-${(seq += 1)}`, invoice, `pay-${invoice}`, cents]
    )
  ).outcome;

/** The person has paid; the provider waits for the money itself, as with a coin. */
export const onItsWay = (invoice: string) =>
  one(
    `select public.service_billing_apply_event('sandbox', $1, 'pending', $2, null, null, null, now(), null) as r`,
    [`evt-${(seq += 1)}`, invoice]
  );
/** All of the money of an invoice went back. */
export const refunded = async (invoice: string, cents: number) =>
  (
    await one<{ outcome: string }>(
      `select public.service_billing_apply_event('sandbox', $1, 'refunded', $2, $3, $4, 'USD', now(), null) as r`,
      [`evt-${(seq += 1)}`, invoice, `pay-${invoice}`, cents]
    )
  ).outcome;
/** The owner buys other terms of the plan from the plans' page, past everything offered here. */
export async function rebuy(
  t: { id: string; owner: Person },
  buyers: number,
  helpers: number,
  storageGb = 0
) {
  const quote = (
    await harness.asUser<{ r: { amountCents: number; starts: string } }>(
      t.owner.id,
      `select public.billing_quote($1, 'plan', 'lead', $2, $3, $4, 'month') as r`,
      [t.id, buyers, helpers, storageGb]
    )
  )[0]!.r;
  const order = { buyers, helpers, storageGb };
  const invoice = await pay(t.owner.id, t.id, 'plan', order, quote.amountCents);
  expect(await paid(invoice, quote.amountCents)).toBe('paid');
  return quote.starts;
}

/** A team on the lead's plan, bought the ordinary way. */
export async function team(buyers = 2, helpers = 0, gb = 0) {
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
export async function full(helpers = 0) {
  const t = await team(2, helpers);
  await harness.root(
    `insert into public.team_members (team_id, user_id, base_role) values ($1, $2, 'editor')`,
    [t.id, (await person()).id]
  );
  return t;
}

export const view = async (t: { id: string; owner: Person }, as = t.owner.id) =>
  (await harness.asUser<{ r: View }>(as, 'select public.team_expansion($1) as r', [t.id]))[0]!.r;
export async function settings(
  t: { id: string; owner: Person },
  budget: number,
  o: {
    on?: boolean;
    seats?: boolean;
    storage?: boolean;
    shrink?: boolean;
    revision?: number;
    as?: string;
  } = {}
) {
  const revision = o.revision ?? (await view(t)).revision;
  return (
    await harness.asUser<{ r: View }>(
      o.as ?? t.owner.id,
      'select public.set_team_expansion($1, $2, $3, $4, $5, $6, $7) as r',
      [t.id, revision, o.on ?? true, budget, o.seats ?? true, o.storage ?? true, o.shrink ?? false]
    )
  )[0]!.r;
}
/** A new 64-digit hex: a token's hash, or a file's content. */
export const freshHex = () => (seq += 1).toString(16).padStart(64, '0');
export async function invite(
  t: { id: string; owner: Person },
  kind: 'buyer' | 'helper' | null = 'buyer',
  who?: Person
) {
  const target = who ?? (await person());
  const hash = `\\x${freshHex()}`;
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
export const accept = (i: { id: string; who: Person }) =>
  harness.asUser(i.who.id, 'select * from public.accept_invitation($1)', [i.id]);
export const knock = async (i: { id: string; who: Person }) =>
  (
    await harness.asUser<{ r: string }>(i.who.id, 'select public.knock_team_seat($1) as r', [i.id])
  )[0]!.r;
export const seatOf = (t: { id: string }, who: Person) =>
  one<string>(
    `select seat_kind as r from public.team_members where team_id = $1 and user_id = $2 and status = 'active'`,
    [t.id, who.id]
  );
export const invoices = (t: { owner: Person }) =>
  one<number>('select count(*)::int as r from private.billing_invoices where user_id = $1', [
    t.owner.id
  ]);

/* Gigabytes. */

export const GB = 1_000_000_000;
export type Team = { id: string; owner: Person };
export interface Answer {
  kind: 'session' | 'exists' | 'quota';
  uploadId?: string;
  materialId?: string;
  needBytes?: string;
  freeBytes?: string;
  expansion?: string;
}

export const capacity = (t: Team) =>
  one<string>('select private.space_capacity_bytes($1)::text as r', [t.id]).then(Number);

/** A team whose space holds exactly `gb`. */
export async function sized(gb: number) {
  const perSeat = await one<number>(
    `select storage_gb_per_seat as r from public.tariff_plans where code = 'lead'`
  );
  const buyers = 3;
  const t = await team(buyers, 0, gb - perSeat * buyers);
  await rooted(t);
  expect(await capacity(t)).toBe(gb * GB);
  return t;
}
/** Gives the space the folder its files go to. */
export async function rooted(t: Team) {
  const root = await one<string>(
    `insert into public.team_materials (team_id, name, kind) values ($1, 'Root', 'folder') returning id as r`,
    [t.id]
  );
  await harness.root('update public.teams set storage_root_material_id = $2 where id = $1', [
    t.id,
    root
  ]);
}
export async function member(t: Team, kind: 'buyer' | 'helper') {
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

export const admit = (t: Team, who: Person, gb: number, content: string, key = freshHex()) =>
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
export async function finish(t: Team, who: Person, uploadId: string, content: string) {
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
export async function store(t: Team, who: Person, gb: number, content = freshHex()) {
  const answer = await admit(t, who, gb, content);
  expect(answer.kind, JSON.stringify(answer)).toBe('session');
  return finish(t, who, answer.uploadId!, content);
}

/** Pays for what the owner's screen offers now. */
export async function payDue(t: Team) {
  const due = (await view(t)).due!;
  expect(due.reason).toBeNull();
  const invoice = await pay(t.owner.id, t.id, 'adjust', due, due.amountCents);
  expect(await paid(invoice, due.amountCents)).toBe('paid');
  return { due, invoice };
}

/** The database of a test file, with paying and expansion open before every test. */
export function useExpansionDb() {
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
}
