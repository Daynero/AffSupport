import { expect } from 'vitest';
import { createUser, type TeamTestDb } from './team-db';

/** 20270331100000: teams on the lead's plan, bought through the stand-in provider, and their files. */

export const GB = 1_000_000_000;
export type Kind = 'buyer' | 'helper';
export interface Team {
  id: string;
  owner: string;
  root: string;
}
export interface Answer {
  kind: 'session' | 'exists' | 'quota';
  uploadId?: string;
  materialId?: string;
  needBytes?: string;
  freeBytes?: string;
  share?: boolean;
}
/** Gigabytes and seats of one buyer, as `private.pool_now` gives them. */
export interface Share {
  used: number;
  gb: number;
  seatsUsed: number;
  seats: number;
}

/** `from`: where its numbers start, for a second connection to the same database. */
export function pool(db: TeamTestDb, from = 0) {
  let seq = from;
  const uuid = (n: number) => `97000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
  /** 64 hex digits nobody had: the content of a file, or a key. */
  const hex = () => (seq += 1).toString(16).padStart(64, '0');
  const one = async <T>(sql: string, params: unknown[] = []) =>
    (await db.root<{ r: T }>(sql, params))[0]?.r as T;

  const openPaying = async () => {
    await db.root('update private.billing_providers set enabled = true where sandbox');
    await db.root('update private.billing_settings set enabled = true');
  };

  async function person() {
    seq += 1;
    return createUser(db, { id: uuid(seq), email: `p${seq}@pool.test`, displayName: `P${seq}` });
  }

  async function space(owner: string): Promise<Team> {
    const id = await one<string>(
      `with created as (insert into public.teams (name, owner_id, storage_backend) values ('Pool', $1, 'r2') returning id),
            member as (insert into public.team_members (team_id, user_id, base_role) select id, $1, 'admin' from created)
       select id as r from created`,
      [owner]
    );
    const root = await one<string>(
      `insert into public.team_materials (team_id, name, kind) values ($1, 'Root', 'folder') returning id as r`,
      [id]
    );
    await db.root('update public.teams set storage_root_material_id = $2 where id = $1', [
      id,
      root
    ]);
    return { id, owner, root };
  }

  /** A team on the lead's plan: 30 GB for each buyer, and `gb` more. */
  async function team(buyers = 2, helpers = 0, gb = 0): Promise<Team> {
    const t = await space(await person());
    const cents = await one<number>(
      `select private.billing_month_cents('lead', $1::int - p.base_seats + $2::int, $2::int, $3::int) as r
         from public.tariff_plans p where p.code = 'lead'`,
      [buyers, helpers, gb]
    );
    await buy(t, 'lead', cents, buyers, helpers, gb);
    return t;
  }
  /** A space of one person on their own plan: it has no pool. */
  async function solo(): Promise<Team> {
    const t = await space(await person());
    await buy(t, 'solo', 2000);
    return t;
  }
  async function buy(t: Team, plan: string, cents: number, buyers = 1, helpers = 0, gb = 0) {
    seq += 1;
    const made = await one<{ ok: boolean; invoice?: { id: string } }>(
      `select public.service_billing_create($1, $2, $3, $4, 'plan', $8, $5, $6, $7, 'month', null, false, 'card', null, null) as r`,
      [t.owner, uuid(500_000 + seq), cents, t.id, buyers, helpers, gb, plan]
    );
    expect(made.ok, JSON.stringify(made)).toBe(true);
    const event = await one<{ outcome: string }>(
      `select public.service_billing_apply_event('sandbox', $1, 'paid', $2, $3, $4, 'USD', now(), null) as r`,
      [`evt-${seq}`, made.invoice!.id, `pay-${seq}`, cents]
    );
    expect(event.outcome).toBe('paid');
  }

  /** Someone in the space, sitting in a seat of this kind; a helper may be somebody's. */
  async function member(t: Team, kind: Kind, of?: string) {
    const who = await person();
    await db.root(
      `insert into public.team_members (team_id, user_id, base_role) values ($1, $2, 'editor')`,
      [t.id, who]
    );
    // A new member takes the free buyer's seat whatever the insert says.
    await db.root(
      'update public.team_members set seat_kind = $3 where team_id = $1 and user_id = $2',
      [t.id, who, kind]
    );
    if (of)
      await db.root(
        `insert into private.space_pool_helpers (team_id, user_id, buyer_id) values ($1, $2, $3)
         on conflict (team_id, user_id) do update set buyer_id = excluded.buyer_id`,
        [t.id, who, of]
      );
    return who;
  }
  const leave = (t: Team, who: string) =>
    db.root(
      `update public.team_members set status = 'removed', removed_at = now() where team_id = $1 and user_id = $2`,
      [t.id, who]
    );

  const back = (t: Team, who: string) =>
    db.root(
      `update public.team_members set status = 'active', removed_at = null where team_id = $1 and user_id = $2`,
      [t.id, who]
    );

  /** Shares given by hand, as the slider will write them. */
  async function give(t: Team, gb: Record<string, number>) {
    await db.root(
      `insert into private.space_pools (team_id, storage_by_hand) values ($1, true)
       on conflict (team_id) do update set storage_by_hand = true`,
      [t.id]
    );
    for (const [who, amount] of Object.entries(gb))
      await db.root(
        `insert into private.space_pool_shares (team_id, buyer_id, gb) values ($1, $2, $3)
         on conflict (team_id, buyer_id) do update set gb = excluded.gb, was_gb = null, carry_bytes = 0`,
        [t.id, who, amount]
      );
  }

  async function shares(t: Team): Promise<Record<string, Share>> {
    const rows = await db.root<Record<string, string>>(
      'select * from private.pool_now($1) order by buyer',
      [t.id]
    );
    return Object.fromEntries(
      rows.map(row => [
        row.buyer!,
        {
          used: Number(row.used) / GB,
          gb: Number(row.share_gb),
          seatsUsed: Number(row.seats_used),
          seats: Number(row.seats)
        }
      ])
    );
  }
  /** Gigabytes a person may still add; null: no share holds them. */
  const room = async (t: Team, who: string) => {
    const bytes = await one<string | null>('select private.pool_room($1, $2)::text as r', [
      t.id,
      who
    ]);
    return bytes === null ? null : Number(bytes) / GB;
  };

  const admit = (
    t: Team,
    who: string,
    gb: number,
    content = hex(),
    more: Record<string, unknown> = {}
  ) =>
    one<Answer>('select public.service_admit_space_upload($1, $2::jsonb) as r', [
      who,
      JSON.stringify({
        teamId: t.id,
        contentId: content,
        name: `${content.slice(-6)}.mp4`,
        contentType: 'video/mp4',
        bytes: String(Math.round(gb * GB)),
        ingress: 'explorer',
        idempotencyKey: hex(),
        ...more
      })
    ]);
  async function finish(t: Team, who: string, uploadId: string, content: string) {
    await one('select public.service_attach_space_upload($1, $2, $3) as r', [
      uploadId,
      who,
      `r2-${uploadId}`
    ]);
    await one('select public.service_mark_space_upload_completing($1, $2, $3, $4, $5) as r', [
      uploadId,
      t.id,
      who,
      content,
      `${'e'.repeat(32)}-1`
    ]);
    const file = await one<{ id: string }>(
      'select public.service_complete_space_upload($1, $2, $3, $4::jsonb) as r',
      [
        uploadId,
        t.id,
        who,
        JSON.stringify({ category: 'video', classificationSource: 'mime', fileExtension: 'mp4' })
      ]
    );
    return file.id;
  }
  /** A file stored for real; returns its material. */
  async function store(t: Team, who: string, gb: number, content = hex()) {
    const answer = await admit(t, who, gb, content);
    expect(answer.kind, JSON.stringify(answer)).toBe('session');
    return finish(t, who, answer.uploadId!, content);
  }
  const trash = (t: Team, material: string) =>
    one('select public.service_mutate_space_materials($1, $2, $3::jsonb) as r', [
      t.owner,
      t.id,
      JSON.stringify({ action: 'trash', materialIds: [material] })
    ]);
  const restore = (t: Team, material: string) =>
    one('select public.service_mutate_space_materials($1, $2, $3::jsonb) as r', [
      t.owner,
      t.id,
      JSON.stringify({ action: 'restore', materialIds: [material] })
    ]);
  const empty = (t: Team, material: string) =>
    one('select public.service_empty_space_trash($1, $2, $3::uuid[]) as r', [
      t.owner,
      t.id,
      [material]
    ]);

  /** A catalog of a video, made by a person. */
  async function catalog(t: Team, maker: string, video: string) {
    const id = await one<string>(
      `insert into public.team_materials (team_id, parent_folder_id, name, kind, mime_type,
         companion_kind, companion_of, placement_state)
       values ($1, $2, $3, 'file', 'text/csv', 'product_catalog', $4, 'ready') returning id as r`,
      [t.id, t.root, `catalog-${hex().slice(-6)}`, video]
    );
    await db.root(
      `insert into public.team_product_catalogs (material_id, team_id, video_material_id, source_link,
         product_count, sheet_url, video_link, settings_snapshot, created_by, variant)
       values ($1, $2, $3, 'https://example.test/source', 3, 'https://example.test/sheet',
         'https://videos.test/v/x.mp4', '{}', $4, 1)`,
      [id, t.id, video, maker]
    );
    return id;
  }
  /** The catalog asks for a public copy of its video; returns the copy. */
  async function copy(t: Team, id: string) {
    await one('select public.service_catalog_video_r2_set_preference($1, $2, true) as r', [
      t.owner,
      id
    ]);
    return one<string>(
      'select id as r from private.catalog_video_r2_copies where requested_by_catalog = $1',
      [id]
    );
  }
  const feed = async (id: string, bytes: number, revision: number) =>
    one('select public.service_record_catalog_feed($1, $2, $3, $4) as r', [
      id,
      id.replaceAll('-', ''),
      bytes,
      revision
    ]);

  /** The bytes counted for people, and the ledger they are a part of. */
  const counted = (t: Team) =>
    db
      .root<{ user_id: string; category: string; bytes: string; objects: string }>(
        `select user_id, category, bytes::text, objects::text from private.space_author_usage
          where team_id = $1 and objects > 0 order by user_id, category`,
        [t.id]
      )
      .then(rows =>
        rows.map(row => ({ ...row, bytes: Number(row.bytes), objects: Number(row.objects) }))
      );
  const used = (t: Team) =>
    one<string>('select private.space_used_bytes($1)::text as r', [t.id]).then(Number);

  return {
    one,
    hex,
    openPaying,
    person,
    team,
    solo,
    member,
    leave,
    back,
    give,
    shares,
    room,
    admit,
    finish,
    store,
    trash,
    restore,
    empty,
    catalog,
    copy,
    feed,
    counted,
    used
  };
}
