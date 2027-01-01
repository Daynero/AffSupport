import { GB, pool, type Team } from './team-pool';
import type { TeamTestDb } from './team-db';

/**
 * 20270503100000: spaces with folders, files, catalogues and payers drawn from a seed, and the life
 * that goes on in them. Every step names the ids it makes, so two copies of one database can be led
 * through the same life and asked whether they still stand alike.
 */

export type Call = [sql: string, params: unknown[]];
export interface Step {
  told: string;
  calls: Call[];
}
interface Content {
  hash: string;
  object: string;
  bytes: number;
  /** Given to the space by more than one person: whose room it takes may change. */
  contested: boolean;
}
interface Place extends Team {
  people: string[];
  contents: Content[];
}
interface Row {
  id: string;
  kind: string;
  lifecycle: string;
  folder_trash_root: string | null;
  companion_kind: string | null;
  space_object_id: string | null;
}

/** mulberry32: the same numbers for the same seed, on every machine. */
export function dice(seed: number) {
  let state = seed >>> 0;
  const next = () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = state;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
  const below = (n: number) => Math.floor(next() * n);
  const hex = (n: number) => Array.from({ length: n }, () => below(16).toString(16)).join('');
  return {
    next,
    below,
    hex,
    chance: (share: number) => next() < share,
    pick: <T>(from: readonly T[]): T => from[below(from.length)]!,
    some: <T>(from: readonly T[], most: number): T[] => {
      const left = [...from];
      const taken: T[] = [];
      for (let n = 1 + below(most); n > 0 && left.length; n -= 1)
        taken.push(left.splice(below(left.length), 1)[0]!);
      return taken;
    },
    id: () => `${hex(8)}-${hex(4)}-4${hex(3)}-8${hex(3)}-${hex(12)}`
  };
}
type Dice = ReturnType<typeof dice>;

const MUTATE = 'select public.service_mutate_space_materials($1, $2, $3::jsonb) as r';

/** `lead`: the database whose rows the next step is chosen from. */
export function bigFolderLife(lead: TeamTestDb, seed: number) {
  const d: Dice = dice(seed);
  const places: Place[] = [];
  const mutate = (t: Place, input: object): Call => [
    MUTATE,
    [t.owner, t.id, JSON.stringify(input)]
  ];
  const rows = (t: Place) =>
    lead.root<Row>(
      `select id, kind, lifecycle, folder_trash_root, companion_kind, space_object_id
         from public.team_materials where team_id = $1 and id <> $2 order by id`,
      [t.id, t.root]
    );
  const folderOf = (t: Place, all: Row[]) =>
    d.chance(0.25)
      ? t.root
      : d.pick([
          t.root,
          ...all.filter(r => r.kind === 'folder' && r.lifecycle === 'active').map(r => r.id)
        ]);

  const folder = (t: Place, parent: string): Step => ({
    told: 'folder',
    calls: [
      [
        `insert into public.team_materials (id, team_id, parent_folder_id, name, kind) values ($1, $2, $3, $4, 'folder')`,
        [d.id(), t.id, parent, `folder ${d.hex(6)}`]
      ]
    ]
  });
  /** A file as a finished upload leaves it, or one that came before uploads were written down. */
  function file(t: Place, parent: string): Step {
    const old = t.contents.length > 0 && d.chance(0.35);
    const content: Content = old
      ? d.pick(t.contents)
      : {
          hash: d.hex(64),
          object: d.id(),
          bytes: Math.round((0.1 + d.next() * 11) * GB),
          contested: d.chance(0.3)
        };
    if (!old) t.contents.push(content);
    const material = d.id();
    const who = content.contested
      ? d.pick(t.people)
      : t.people[Number.parseInt(content.hash.slice(0, 6), 16) % t.people.length]!;
    const [upload, reservation] = [d.id(), d.id()];
    const calls: Call[] = [
      [
        `insert into public.space_objects (id, team_id, content_id, byte_size, content_type, r2_key)
         values ($1, $2::uuid, $3::text, $4, 'video/mp4', 't/' || $2::text || '/o/' || $3::text)
         on conflict (id) do nothing`,
        [content.object, t.id, content.hash, content.bytes]
      ],
      [
        `insert into public.team_materials (id, team_id, parent_folder_id, name, kind, category, mime_type, space_object_id)
         select $1::uuid, $2::uuid, $3, $4, 'file', 'video', 'video/mp4', o.id from public.space_objects o
          where o.id = $5 and o.state = 'committed'`,
        [material, t.id, parent, `file ${d.hex(6)}.mp4`, content.object]
      ]
    ];
    // Nobody is charged for the file of a space older than its uploads.
    if (!content.contested || d.chance(0.9))
      calls.push(
        [
          `insert into public.space_storage_reservations (id, team_id, operation_id, bytes, purpose, state, expires_at, settled_at, created_by, charged_to)
           values ($1, $2, $3, $4, 'upload', 'committed', now(), now(), $5, $6)`,
          [reservation, t.id, upload, content.bytes, who, d.chance(0.5) ? who : null]
        ],
        [
          `insert into public.space_uploads (id, team_id, reservation_id, declared_content_id, declared_bytes, part_bytes, part_count,
             name, content_type, parent_material_id, staging_key, ingress, actor_id, idempotency_key, state, result_material_id, object_id, expires_at)
           select $1::uuid, $2::uuid, $3::uuid, $4, $5, 16777216, 1, 'file.mp4', 'video/mp4', $6, 't/' || $2::text || '/u/' || $1::uuid::text,
                  'explorer', $7, $8, 'committed', m.id, $10, now()
             from public.team_materials m where m.id = $9`,
          [
            ...[upload, t.id, reservation, content.hash, content.bytes, parent, who],
            ...[`key-${upload}`, material, content.object]
          ]
        ]
      );
    return { told: old ? 'the same file again' : 'file', calls };
  }
  function catalog(t: Place, all: Row[]): Step | null {
    const videos = all.filter(
      r => r.kind === 'file' && r.lifecycle === 'active' && !r.companion_kind
    );
    if (!videos.length) return null;
    const [id, video] = [d.id(), d.pick(videos).id];
    // The original video and the one it goes with now may be two.
    const now = d.chance(0.3) ? d.pick(videos).id : video;
    const calls: Call[] = [
      [
        `insert into public.team_materials (id, team_id, parent_folder_id, name, kind, mime_type, category, companion_kind, companion_of, placement_state)
         values ($1, $2, $3, $4, 'file', 'text/csv', 'other', 'product_catalog', $5, 'ready')`,
        [id, t.id, folderOf(t, all), `catalog ${d.hex(6)}`, now]
      ],
      [
        `insert into public.team_product_catalogs (material_id, team_id, video_material_id, source_link,
           product_count, sheet_url, video_link, settings_snapshot, created_by, variant)
         values ($1, $2, $3, 'https://example.test/source', 3, 'https://example.test/sheet',
           'https://videos.test/v/x.mp4', '{}', $4, 1)`,
        [id, t.id, video, d.pick(t.people)]
      ]
    ];
    // Some have no settings any more: the journal alone still follows them.
    if (d.chance(0.3))
      calls.push([
        'delete from public.team_catalog_update_profiles where catalog_material_id = $1',
        [id]
      ]);
    if (d.chance(0.5)) calls.push(feed(id));
    return { told: 'catalogue', calls };
  }
  const feed = (id: string): Call => [
    `select public.service_record_catalog_feed($1, $2, $3,
       (select feed_revision from public.team_product_catalogs where material_id = $1)) as r`,
    [id, id.replaceAll('-', ''), 1000 + d.below(5_000_000)]
  ];

  /** Spaces with even shares, with shares given by hand and with no pool, and something in them. */
  async function begin(): Promise<void> {
    const p = pool(lead, seed * 1000);
    await p.openPaying();
    await lead.root(
      "update private.catalog_video_r2_config set enabled = true, public_origin = 'https://videos.test', policy_confirmed_at = now()"
    );
    const even = await p.team(3, 1);
    const first = await p.member(even, 'buyer');
    places.push({
      ...even,
      contents: [],
      people: [
        ...[even.owner, first, await p.member(even, 'buyer'), await p.member(even, 'helper', first)]
      ]
    });
    const hand = await p.team(2);
    const other = await p.member(hand, 'buyer');
    await p.give(hand, { [hand.owner]: 15, [other]: 45 });
    places.push({ ...hand, contents: [], people: [hand.owner, other] });
    const solo = await p.solo();
    places.push({ ...solo, contents: [], people: [solo.owner] });
    const put = async (step: Step | null) => {
      const answer = await live(lead, step!);
      if (answer.startsWith('refused')) throw new Error(`${step!.told}: ${answer}`);
    };
    for (const t of places) {
      for (let n = 0; n < 5; n += 1) await put(folder(t, folderOf(t, await rows(t))));
      for (let n = 0; n < 14; n += 1) await put(file(t, folderOf(t, await rows(t))));
      for (let n = 0; n < 3; n += 1) await put(catalog(t, await rows(t)));
      const all = await rows(t);
      const files = all.filter(r => r.space_object_id);
      // A public copy of a catalogue's video, a file Soty varied, and one a person was never charged for.
      const copied = await p.copy(t, all.find(r => r.companion_kind)!.id);
      await lead.root(
        `update private.catalog_video_r2_copies set state = 'ready', ready_at = now(), size_bytes = 700000000 where id = $1`,
        [copied]
      );
      await lead.root('update public.space_objects set charged_to = null where id = $1', [
        files.at(-1)!.space_object_id
      ]);
    }
  }

  /** The next thing that happens, or null when there is nothing to do it with. */
  async function next(): Promise<Step | null> {
    const t = d.pick(places);
    const all = await rows(t);
    const live = all.filter(r => r.lifecycle === 'active');
    const gone = all.filter(r => r.lifecycle === 'trashed');
    const files = live.filter(r => r.space_object_id);
    const ids = (from: Row[], most: number) => d.some(from, most).map(r => r.id);
    const at = d.below(100);
    if (at < 12) return file(t, folderOf(t, all));
    if (at < 16) return folder(t, folderOf(t, all));
    if (at < 21) return catalog(t, all);
    if (at < 45) {
      const folders = live.filter(r => r.kind === 'folder');
      const from = folders.length && d.chance(0.7) ? folders : live;
      if (!from.length) return null;
      return { told: 'trash', calls: [mutate(t, { action: 'trash', materialIds: ids(from, 3) })] };
    }
    if (at < 68) {
      // Mostly what a person sees in the trash; sometimes what lies hidden under a folder.
      const seen = gone.filter(r => !r.folder_trash_root);
      const from = seen.length && d.chance(0.85) ? seen : gone;
      if (!from.length) return null;
      return {
        told: 'restore',
        calls: [mutate(t, { action: 'restore', materialIds: ids(from, 3) })]
      };
    }
    if (at < 75) {
      if (!live.length) return null;
      const input = { action: 'move', materialIds: ids(live, 3), targetFolderId: folderOf(t, all) };
      return { told: 'move', calls: [mutate(t, input)] };
    }
    if (at < 78) {
      if (!live.length) return null;
      const input = { action: 'rename', materialIds: ids(live, 1), name: `new ${d.hex(6)}` };
      return { told: 'rename', calls: [mutate(t, input)] };
    }
    if (at < 83) {
      if (!gone.length) return null;
      const chosen = d.chance(0.3) ? null : ids(gone, 3);
      // Told about the catalogues that leave with a video, or not told and refused.
      return {
        told: 'empty the trash',
        calls: [
          [
            `select public.service_empty_space_trash($1, $2, $3::uuid[], case when $4 then
               array(select private.space_trash_catalogs_along($2, $3::uuid[])) end) as r`,
            [t.owner, t.id, chosen, d.chance(0.6)]
          ]
        ]
      };
    }
    if (at < 86) {
      if (!live.length) return null;
      const input = { action: 'trash', materialIds: ids(live, 2), withCatalogs: [] };
      return {
        told: 'delete for good',
        calls: [
          [
            'select public.service_delete_space_materials_for_good($1, $2, $3::jsonb) as r',
            [t.owner, t.id, JSON.stringify(input)]
          ]
        ]
      };
    }
    if (at < 87) {
      if (!gone.length) return null;
      return {
        told: 'the trash keeps its days',
        calls: [
          [
            // Their last day is over: a millisecond after the day the trash began to keep to its days.
            `update public.team_materials set trashed_at = trashed_at - (private.space_trash_until(trashed_at)
                - private.space_trash_repaired_at()) + interval '1 millisecond'
              where id = any($1)`,
            [ids(gone, 3)]
          ],
          ['select public.service_expire_space_trash(50) as r', []]
        ]
      };
    }
    if (at < 89) {
      const sheets = all.filter(r => r.companion_kind === 'product_catalog');
      if (!sheets.length) return null;
      return { told: 'feed', calls: [feed(d.pick(sheets).id)] };
    }
    if (at < 93) {
      if (!files.length) return null;
      // What a task holds is counted even with every file of it in the trash.
      return {
        told: 'task holds a file',
        calls: [
          [
            `insert into public.space_object_refs (object_id, owner_kind, owner_id, team_id, category, counted)
             values ($1, 'task_attachment', $2, $3, 'attachments', true)`,
            [d.pick(files).space_object_id, d.id(), t.id]
          ]
        ]
      };
    }
    if (at < 95)
      return {
        told: 'task lets go',
        calls: [
          [
            `delete from public.space_object_refs where owner_kind = 'task_attachment' and owner_id in (
               select owner_id from public.space_object_refs where team_id = $1 and owner_kind = 'task_attachment' order by owner_id limit 1)`,
            [t.id]
          ]
        ]
      };
    if (at < 98) {
      if (files.length < 2) return null;
      const [made, source] = d.some(files, 1).concat(d.pick(files));
      if (made!.id === source!.id) return null;
      return {
        told: 'made from another file',
        calls: [
          [
            `insert into public.team_material_links (id, team_id, source_material_id, derivative_material_id, relation, source_name_snapshot, created_by)
             values ($1, $2, $3, $4, 'processed_from', 'file', $5) on conflict do nothing`,
            [d.id(), t.id, source!.id, made!.id, t.owner]
          ],
          ['select private.space_material_ref_sync($1)', [made!.id]]
        ]
      };
    }
    const who = t.people.at(-1)!;
    if (who === t.owner) return null;
    const leaves = d.chance(0.5);
    return {
      told: leaves ? 'a person leaves' : 'a person comes back',
      calls: [
        [
          `update public.team_members set status = $3, removed_at = case when $3 = 'removed' then now() end
            where team_id = $1 and user_id = $2 and status <> $3`,
          [t.id, who, leaves ? 'removed' : 'active']
        ]
      ]
    };
  }

  return { begin, next };
}

const MOMENT = /\d{4}-\d\d-\d\d[T ]\d\d:\d\d:\d\d(\.\d+)?(Z|[+-]\d\d(:\d\d)?)?/g;

/** One step with its own COMMIT, and what it answered: the rows, or the refusal. */
export async function live(db: TeamTestDb, step: Step): Promise<string> {
  const answers: unknown[] = [];
  await db.db.exec('begin');
  try {
    for (const [sql, params] of step.calls) answers.push(await db.root(sql, params));
    await db.db.exec('commit');
  } catch (error) {
    await db.db.exec('rollback');
    return `refused: ${(error as Error).message}`;
  }
  return JSON.stringify(answers).replace(MOMENT, 'then');
}

/**
 * Everything trashing, restoring and emptying write. Left out: moments, ids of events, and how many
 * times a row of the space's numbers was written (`revision`), which is what the migration changes.
 * A category with nothing in it and one that was never written down say the same.
 */
const STANDS: Record<string, string> = {
  materials: `select m.id, m.lifecycle, m.parent_folder_id, m.name, m.folder_trash_root, m.companion_of,
      m.companion_kind, m.space_object_id, m.placement_state, m.material_revision,
      m.trashed_at is null as undated, m.missing_at is null as here, m.trashed_at = root.trashed_at as with_root
    from public.team_materials m left join public.team_materials root on root.id = m.folder_trash_root`,
  refs: `select object_id, owner_kind, owner_id, category, counted from public.space_object_refs`,
  objects: `select id, state, usage_category, usage_shared, charged_to from public.space_objects`,
  usage: `select team_id, category, bytes::text, objects::text, shared_bytes::text from public.space_storage_usage
    where (bytes, objects, shared_bytes) <> (0, 0, 0)`,
  people: `select team_id, user_id, category, bytes::text, objects::text from private.space_author_usage
    where (bytes, objects) <> (0, 0)`,
  pools: `select to_jsonb(p) - 'updated_at' as pool from private.space_pools p`,
  shares: `select to_jsonb(s) - 'updated_at' as share from private.space_pool_shares s`,
  rooms: `select t.id, n.* from public.teams t cross join lateral private.pool_now(t.id) n`,
  purges: `select object_id, reason, state from public.space_object_purges`,
  uncounted: `select catalog_id from private.space_catalog_uncounted`,
  copies: `select id, state, space_counted, charged_to from private.catalog_video_r2_copies`,
  events: `select material_id, event_kind, count(*)::int as times from public.team_catalog_events group by 1, 2`,
  along: `select m.id, a.id as catalog from public.team_materials m
      cross join lateral private.space_trash_catalogs_along(m.team_id, array[m.id]) a(id) where m.lifecycle = 'trashed'`,
  weighs: `select m.id, w.payer, w.bytes::text from public.team_materials m
      cross join lateral private.space_restore_weighs(m.team_id, array[m.id]) w where m.lifecycle = 'trashed'`,
  signals: `select team_id, kind, folder_id, revision::text, count(*)::int as times
    from public.team_space_storage_signals group by 1, 2, 3, 4`,
  revisions: `select id, content_revision::text from public.teams`,
  heads: `select catalog_material_id, revision::text from private.catalog_settings_journal_heads`,
  journal: `select catalog_material_id, row_number() over (partition by catalog_material_id order by observed_at, event_id)::int as n,
      source, baseline_kind, actor_id, profile_version::text, before_state, after_state, changed_fields
    from private.catalog_settings_journal`
};

export async function standing(db: TeamTestDb): Promise<Record<string, string[]>> {
  const seen: Record<string, string[]> = {};
  for (const [part, sql] of Object.entries(STANDS))
    seen[part] = (await db.root(sql))
      .map(row => JSON.stringify(row).replace(MOMENT, 'then'))
      .sort();
  return seen;
}

/** Lines one has and the other has not, by name; nothing means they stand alike. */
export function apart(one: Record<string, string[]>, other: Record<string, string[]>): string[] {
  return Object.keys(STANDS).flatMap(part => [
    ...one[part]!.filter(line => !other[part]!.includes(line)).map(line => `- ${part}: ${line}`),
    ...other[part]!.filter(line => !one[part]!.includes(line)).map(line => `+ ${part}: ${line}`)
  ]);
}

/** The numbers of a space, file by file from its refs: what both ways of counting have to come to. */
export const MISCOUNTED = `
  with due as (
    select o.id, o.team_id, o.byte_size, o.charged_to, o.kind, o.usage_category, o.usage_shared,
           (array_agg(r.category order by array_position(
              array['materials', 'catalogs', 'process', 'attachments', 'versions', 'trash'], r.category))
              filter (where r.counted))[1] as category,
           count(*) filter (where r.counted) > 1 as shared
      from public.space_objects o left join public.space_object_refs r on r.object_id = o.id
     group by o.id)
  select 'object ' || id as what from due
   where usage_category is distinct from category or usage_shared <> shared
  union all
  select 'space ' || coalesce(sums.team_id, u.team_id) || ' ' || coalesce(sums.category, u.category)
    from (select team_id, category, sum(byte_size) as bytes, count(*) as objects,
                 sum(byte_size) filter (where shared) as shared from due where category is not null group by 1, 2) sums
    full join (select * from public.space_storage_usage where category <> 'catalogs') u
      on u.team_id = sums.team_id and u.category = sums.category
   where coalesce(sums.category, u.category) <> 'catalogs'
     and (coalesce(sums.bytes, 0), coalesce(sums.objects, 0), coalesce(sums.shared, 0))
         is distinct from (coalesce(u.bytes, 0), coalesce(u.objects, 0), coalesce(u.shared_bytes, 0))
  union all
  select 'person ' || coalesce(sums.charged_to, a.user_id) || ' ' || coalesce(sums.category, a.category)
    from (select team_id, charged_to, category, sum(byte_size) as bytes, count(*) as objects
            from due where category is not null and charged_to is not null and kind = 'original' group by 1, 2, 3) sums
    full join (select * from private.space_author_usage where category <> 'catalogs') a
      on a.team_id = sums.team_id and a.user_id = sums.charged_to and a.category = sums.category
   where coalesce(sums.category, a.category) <> 'catalogs'
     and (coalesce(sums.bytes, 0), coalesce(sums.objects, 0)) is distinct from (coalesce(a.bytes, 0), coalesce(a.objects, 0))`;

/**
 * Whose room a file takes is decided file by file when more than one person brought it, and the next
 * decision starts from the last one. The old cascade took the files as the plan gave them; the new
 * one leaves such files for the end, by id. This gives the old cascade that same order and nothing
 * else: every file is still written down by the old code, one at a time.
 */
export async function inNamedOrder(old: TeamTestDb): Promise<void> {
  await old.root(`
    create function private.goes_last(p_material uuid) returns boolean language sql stable as $$
      select exists (
        select 1 from public.team_materials m
          join public.space_objects o on o.id = m.space_object_id
          join public.space_uploads u on u.object_id = o.id and u.state = 'committed' and u.actor_id is not null
          left join public.space_storage_reservations r on r.id = u.reservation_id
         where m.id = p_material
           and coalesce(r.charged_to, private.space_upload_payer(u.team_id, u.actor_id, u.ingress, u.idempotency_key))
             is distinct from o.charged_to)
    $$`);
  const change = async (name: string, rewrite: (text: string) => string) => {
    const [{ text }] = await old.root<{ text: string }>(
      `select pg_get_functiondef(('private.' || $1)::regproc) as text`,
      [name]
    );
    const now = rewrite(text);
    if (now === text || text.includes('space_ledger_step'))
      throw new Error(`${name} is not the old one`);
    await old.root(now);
  };
  await change('space_material_refs_changed', text =>
    text.replace(
      'if new.connection_id is null then',
      `if new.connection_id is null and coalesce(current_setting('test.later', true), '') <> 'on' then`
    )
  );
  const under = (into: string) =>
    `select coalesce(array_agg(id), '{}') into ${into} from public.team_materials
      where team_id = new.team_id and folder_trash_root = new.id;`;
  for (const name of ['cascade_space_folder_trash', 'cascade_team_folder_trash'])
    await change(name, text => {
      const guard = text.indexOf('end if;') + 'end if;'.length;
      const end = text.lastIndexOf('return new;');
      return `${text.slice(0, guard)}
        declare v_had uuid[]; v_has uuid[]; v_file uuid; begin
        ${under('v_had')}
        perform set_config('test.later', 'on', true);
        ${text.slice(guard, end)}
        perform set_config('test.later', '', true);
        ${under('v_has')}
        foreach v_file in array array(
          select id from unnest(v_had || v_has) id group by id order by private.goes_last(id), id)
        loop
          perform private.space_material_ref_sync(v_file);
        end loop;
        end;
        ${text.slice(end)}`;
    });
}
