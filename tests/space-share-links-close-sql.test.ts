import { randomBytes, randomUUID } from 'node:crypto';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { createTeamTestDb, createUser, type TeamTestDb } from './support/team-db';

/**
 * Closing public links (20270310100000) on the real migration chain: one file, a folder at any
 * depth, a mixed selection; who may close; portions and a repeated call; a new address after a
 * closed one; and what catalogs and launches have to do with these links — nothing by themselves,
 * and never silently when a person pasted one in.
 */

const user = (n: number) => `27031010-0000-4000-8000-00000000000${n}`;
const [OWNER, EDITOR, VIEWER, OTHER_VIEWER, STRANGER] = [1, 2, 3, 4, 5].map(user) as [
  string,
  string,
  string,
  string,
  string
];

interface Counts {
  closable: number;
  inAds: number;
  notYours: number;
}
interface Closed {
  closed: number;
  closedNow: number;
  remaining: number;
  inAds: number;
  notYours: number;
}

let db: TeamTestDb;
let team: string;
let otherTeam: string;
let root: string;
const hex = (bytes: number) => randomBytes(bytes).toString('hex');

/** Rows that other parts of the product write under their own checks; here they are only scenery. */
async function scenery<T>(run: () => Promise<T>): Promise<T> {
  await db.root('set session_replication_role = replica');
  try {
    return await run();
  } finally {
    await db.root('set session_replication_role = origin');
  }
}

const folder = async (parent: string) => {
  const id = randomUUID();
  await db.root(
    "insert into public.team_materials(id,team_id,parent_folder_id,name,kind) values($1,$2,$3,$4,'folder')",
    [id, team, parent, `Folder ${id}`]
  );
  return id;
};
const file = async (parent: string) => {
  const [id, object, content] = [randomUUID(), randomUUID(), hex(32)];
  await db.root(
    `insert into public.space_objects(id,team_id,content_id,byte_size,content_type,r2_key,state)
     values($1,$2,$3,1000,'video/mp4',$4,'committed')`,
    [object, team, content, `t/${team}/o/${content}`]
  );
  await db.root(
    `insert into public.team_materials(id,team_id,parent_folder_id,name,kind,category,mime_type,space_object_id)
     values($1,$2,$3,$4,'file','video','video/mp4',$5)`,
    [id, team, parent, `Clip ${id}.mp4`, object]
  );
  return id;
};
/** An issued link, as space_share_link_get_or_create leaves it. */
const issue = async (material: string, by: string = EDITOR) => {
  const token = randomBytes(32).toString('base64url');
  await db.root(
    'insert into public.space_share_links(team_id,material_id,token,created_by) values($1,$2,$3,$4)',
    [team, material, token, by]
  );
  return token;
};
const linked = async (parent: string, by?: string) => {
  const id = await file(parent);
  return { id, token: await issue(id, by) };
};
const opens = async (token: string) =>
  (await db.root('select * from public.service_space_share_resolve($1)', [token])).length === 1;

const count = async (who: string | null, ids: string[], on = team) =>
  (
    await db.asUser<{ result: Counts }>(
      who,
      'select public.space_share_links_count($1::uuid,$2::uuid[]) as result',
      [on, ids]
    )
  )[0]!.result;
const close = async (
  who: string | null,
  ids: string[],
  { request = randomUUID(), ads = false, on = team } = {}
) =>
  (
    await db.asUser<{ result: Closed }>(
      who,
      'select public.space_share_links_close($1::uuid,$2::uuid[],$3::uuid,$4::boolean) as result',
      [on, ids, request, ads]
    )
  )[0]!.result;
const marks = (who: string, ids: string[]) =>
  db.asUser<{ material_id: string; open_count: number; closable_count: number }>(
    who,
    'select * from public.space_share_links_open($1::uuid,$2::uuid[])',
    [team, ids]
  );

const catalog = async (
  parent: string,
  sourceLink: string,
  snapshot: object = {},
  space: string = team
) => {
  const [video, id] = [await file(parent), randomUUID()];
  await db.root(
    `insert into public.team_materials(id,team_id,parent_folder_id,name,kind,category,companion_of,companion_kind)
     values($1,$2,$3,$4,'file','other',$5,'product_catalog')`,
    [id, space, parent, `Catalog ${id}`, video]
  );
  await db.root(
    `insert into public.team_product_catalogs(material_id,team_id,video_material_id,created_by,source_link,product_count,sheet_url,video_link,settings_snapshot)
     values($1,$2,$3,$4,$5,1,$6,'https://videos.test/v/x.mp4',$7)`,
    [id, space, video, OWNER, sourceLink, `https://videos.test/feeds/${hex(16)}.csv`, snapshot]
  );
  return { id, video };
};

beforeAll(async () => {
  db = await createTeamTestDb();
  for (const [index, id] of [OWNER, EDITOR, VIEWER, OTHER_VIEWER, STRANGER].entries())
    await createUser(db, { id, email: `links-${index}@close.test` });
  await db.root('insert into public.admin_users(user_id) values($1)', [OWNER]);
  const make = async (name: string) =>
    (await db.asUser<{ id: string }>(OWNER, 'select id from public.create_team($1)', [name]))[0]!
      .id;
  team = await make('Links');
  otherTeam = await make('Links elsewhere');
  await db.root(
    `insert into public.team_members(team_id,user_id,base_role)
     values($1,$2,'editor'),($1,$3,'viewer'),($1,$4,'viewer')`,
    [team, EDITOR, VIEWER, OTHER_VIEWER]
  );
  root = randomUUID();
  await scenery(async () => {
    await db.root(
      "update public.teams set storage_backend='r2',storage_pilot=false where id=any($1::uuid[])",
      [[team, otherTeam]]
    );
    await db.root(
      "insert into public.team_materials(id,team_id,name,kind) values($1,$2,'Root','folder')",
      [root, team]
    );
    await db.root('update public.teams set storage_root_material_id=$1 where id=$2', [root, team]);
  });
}, 300_000);
afterAll(async () => {
  await db?.close();
});

describe('one file', () => {
  it('kills the address for good, and the next link is another address', async () => {
    const { id, token } = await linked(root);
    expect(await opens(token)).toBe(true);
    expect(await marks(EDITOR, [id])).toEqual([
      { material_id: id, open_count: 1, closable_count: 1 }
    ]);
    expect(await close(EDITOR, [id])).toEqual({
      closed: 1,
      closedNow: 1,
      remaining: 0,
      inAds: 0,
      notYours: 0
    });
    expect(await opens(token)).toBe(false);
    expect(await marks(EDITOR, [id])).toEqual([]);

    const next = await issue(id);
    expect(next).not.toBe(token);
    expect(await opens(next)).toBe(true);
    expect(await opens(token)).toBe(false);
  });

  it('leaves the closed row behind, with who closed it', async () => {
    const { id, token } = await linked(root);
    const request = randomUUID();
    await close(EDITOR, [id], { request });
    const [row] = await db.root<{ revoked_at: unknown; revoked_by: string; close_request: string }>(
      'select revoked_at,revoked_by,close_request from public.space_share_links where token=$1',
      [token]
    );
    expect(row).toMatchObject({ revoked_by: EDITOR, close_request: request });
    expect(row!.revoked_at).not.toBeNull();
  });
});

describe('a folder', () => {
  it('takes every depth, and nothing beside it', async () => {
    const top = await folder(root);
    const deep = await folder(await folder(await folder(top)));
    const inside = [await linked(top), await linked(deep), await linked(deep)];
    await file(deep);
    const beside = await linked(root);
    expect(await count(EDITOR, [top])).toEqual({ closable: 3, inAds: 0, notYours: 0 });
    expect(await marks(EDITOR, [top])).toEqual([
      { material_id: top, open_count: 3, closable_count: 3 }
    ]);
    expect(await close(EDITOR, [top])).toMatchObject({ closed: 3, remaining: 0 });
    for (const { token } of inside) expect(await opens(token)).toBe(false);
    expect(await opens(beside.token)).toBe(true);
    await close(EDITOR, [beside.id]);
  });

  it('counts a file once when the selection holds it twice over', async () => {
    const top = await folder(root);
    const inner = await folder(top);
    const one = await linked(inner);
    const alone = await linked(root);
    const chosen = [top, inner, one.id, alone.id];
    expect(await count(EDITOR, chosen)).toEqual({ closable: 2, inAds: 0, notYours: 0 });
    expect(await close(EDITOR, chosen)).toMatchObject({ closed: 2, remaining: 0 });
  });

  it('says so when there is nothing to close', async () => {
    const empty = await folder(root);
    await file(empty);
    expect(await count(EDITOR, [empty])).toEqual({ closable: 0, inAds: 0, notYours: 0 });
    expect(await close(EDITOR, [empty])).toMatchObject({ closed: 0, remaining: 0 });
  });

  it('survives a damaged chain of parents', async () => {
    const [a, b] = [await folder(root), await folder(root)];
    await scenery(async () => {
      await db.root('update public.team_materials set parent_folder_id=$2 where id=$1', [a, b]);
      await db.root('update public.team_materials set parent_folder_id=$2 where id=$1', [b, a]);
    });
    await linked(a);
    expect(await close(EDITOR, [b])).toMatchObject({ closed: 1, remaining: 0 });
  });

  it('closes a trashed file with it, so a restored one does not come back open', async () => {
    const top = await folder(root);
    const kept = await linked(top);
    const thrown = await linked(top);
    await scenery(() =>
      db.root("update public.team_materials set lifecycle='trashed',trashed_at=now() where id=$1", [
        thrown.id
      ])
    );
    expect(await count(EDITOR, [top])).toMatchObject({ closable: 1 });
    expect(await close(EDITOR, [top])).toMatchObject({ closed: 1, remaining: 0 });
    await scenery(() =>
      db.root("update public.team_materials set lifecycle='active',trashed_at=null where id=$1", [
        thrown.id
      ])
    );
    expect(await opens(thrown.token)).toBe(false);
    expect(await opens(kept.token)).toBe(false);
  });
});

describe('many files', () => {
  let top: string;
  const LINKS = 1_203;
  beforeEach(async () => {
    top = await folder(root);
    const inner = await folder(top);
    await scenery(async () => {
      await db.root(
        `with made as (
           select gen_random_uuid() id, gen_random_uuid() object,
             md5(random()::text) || md5(random()::text) content, n
           from generate_series(1,$3::integer) n
         ), objects as (
           insert into public.space_objects(id,team_id,content_id,byte_size,content_type,r2_key,state)
           select object,$1::uuid,content,1000,'video/mp4','t/' || $1::text || '/o/' || content,'committed' from made
         ), materials as (
           insert into public.team_materials(id,team_id,parent_folder_id,name,kind,category,mime_type,space_object_id)
           select id,$1::uuid,$2::text,'Bulk ' || id,'file','video','video/mp4',object from made
         )
         insert into public.space_share_links(team_id,material_id,token,created_by)
         select $1::uuid,id,left(content,43),$4::uuid from made`,
        [team, inner, LINKS, EDITOR]
      );
    });
  });

  it('go in portions; a repeated call after a lost answer keeps the total true', async () => {
    const request = randomUUID();
    expect(await count(EDITOR, [top])).toEqual({ closable: LINKS, inAds: 0, notYours: 0 });
    expect(await close(EDITOR, [top], { request })).toMatchObject({ closed: 500, remaining: 703 });
    // The connection breaks here; the same press goes on.
    expect(await close(EDITOR, [top], { request })).toMatchObject({ closed: 1000, remaining: 203 });
    expect(await close(EDITOR, [top], { request })).toMatchObject({ closed: LINKS, remaining: 0 });
    expect(await close(EDITOR, [top], { request })).toMatchObject({
      closed: LINKS,
      closedNow: 0,
      remaining: 0
    });
  }, 30_000);

  it('in the trash are told by the portion, so the caller knows to go on', async () => {
    const kept = await linked(top);
    await scenery(() =>
      db.root(
        `update public.team_materials set lifecycle='trashed',trashed_at=now()
         where team_id=$1 and name like 'Bulk %' and lifecycle='active'
           and id in (select material_id from public.space_share_links where revoked_at is null)`,
        [team]
      )
    );
    const request = randomUUID();
    const portions = [];
    for (;;) {
      const portion = await close(EDITOR, [top], { request });
      portions.push(portion.closedNow);
      if (portion.remaining === 0) {
        expect(portion.closed).toBe(1);
        break;
      }
    }
    expect(portions).toEqual([500, 500, LINKS + 1 - 1000]);
    expect(await opens(kept.token)).toBe(false);
  }, 30_000);

  it('that change on the way are told as they are', async () => {
    const request = randomUUID();
    await close(EDITOR, [top], { request });
    const added = await linked(top);
    const [moved] = await db.root<{ material_id: string; token: string }>(
      `select link.material_id,link.token from public.space_share_links link
       join public.team_materials m on m.id=link.material_id
       where link.revoked_at is null and m.name like 'Bulk %' and link.team_id=$1 limit 1`,
      [team]
    );
    await scenery(() =>
      db.root('update public.team_materials set parent_folder_id=$2 where id=$1', [
        moved!.material_id,
        root
      ])
    );
    let last = await close(EDITOR, [top], { request });
    while (last.remaining > 0) last = await close(EDITOR, [top], { request });
    // One came in and is closed, one went out and stays open.
    expect(last).toMatchObject({ closed: LINKS, remaining: 0 });
    expect(await opens(added.token)).toBe(false);
    expect(await opens(moved!.token)).toBe(true);
    await close(EDITOR, [moved!.material_id]);
  }, 30_000);
});

describe('who may close', () => {
  it('a member closes the links they issued; the rest are named, not closed', async () => {
    const top = await folder(root);
    const mine = await linked(top, VIEWER);
    const theirs = await linked(top, EDITOR);
    expect(await count(VIEWER, [top])).toEqual({ closable: 1, inAds: 0, notYours: 1 });
    expect(await marks(VIEWER, [theirs.id])).toEqual([
      { material_id: theirs.id, open_count: 1, closable_count: 0 }
    ]);
    expect(await close(VIEWER, [top])).toMatchObject({ closed: 1, remaining: 0, notYours: 1 });
    expect(await opens(mine.token)).toBe(false);
    expect(await opens(theirs.token)).toBe(true);
    expect(await close(OTHER_VIEWER, [theirs.id])).toMatchObject({ closed: 0, notYours: 1 });
    // Whoever manages the files closes anybody's.
    expect(await close(OWNER, [top])).toMatchObject({ closed: 1, notYours: 0 });
  });

  it('nobody outside the space, and no file of another one', async () => {
    const { id, token } = await linked(root);
    for (const who of [STRANGER, null]) {
      await expect(close(who, [id])).rejects.toThrow();
      await expect(count(who, [id])).rejects.toThrow();
    }
    expect(await close(OWNER, [id], { on: otherTeam })).toMatchObject({ closed: 0 });
    expect(await opens(token)).toBe(true);
    await expect(close(EDITOR, [])).rejects.toThrow(/INVALID_INPUT/u);
    await close(EDITOR, [id]);
  });

  it('gives no table and no inner function to a member', async () => {
    // `asUser` only names the caller; the grants show under the role PostgREST takes.
    await db.root('set role authenticated');
    try {
      await expect(db.root('select token from public.space_share_links limit 1')).rejects.toThrow(
        /permission denied/u
      );
      await expect(
        db.root('select * from private.space_share_tokens_in_ads($1)', [team])
      ).rejects.toThrow(/permission denied/u);
    } finally {
      await db.root('reset role');
    }
  });
});

describe('ads', () => {
  const address = (token: string) => `https://files.test/s/${token}`;

  it('do not use these links by themselves: no function but those of the links knows them', async () => {
    const users = await db.root<{ proname: string }>(
      "select distinct proname from pg_proc where prosrc like '%space_share_link%' order by 1"
    );
    // A catalog or launch function here would mean ads that die with a closed link.
    expect(users.map(row => row.proname)).toEqual([
      // 20270309100000: the window that deletes a space says how many links close; it only counts.
      'get_space_removal_preview',
      // 20270411210000: when a catalog is erased, a copy (or its transcript) that a person shared by an
      // open link stays. They only read the link to keep the file; no ad is given its address.
      'release_restitch_copy',
      'restitch_copy_kept_by_person',
      // What a link gives (20270314100000): its clean copy, and when that copy may go.
      'service_claim_space_object_purges',
      'service_claim_space_share_file',
      'service_space_share_open',
      'service_space_share_resolve',
      'space_share_content_changed',
      'space_share_file_restored',
      'space_share_held',
      'space_share_link_get_or_create',
      'space_share_links_close',
      'space_share_links_closed',
      'space_share_links_count',
      'space_share_links_held',
      'space_share_links_open',
      'space_share_settled',
      'space_share_tick'
    ]);
  });

  it('stay as they were when the links of their video are closed', async () => {
    const top = await folder(root);
    const { id, video } = await catalog(top, 'https://offer.test/?s=1');
    const token = await issue(video);
    const read = () =>
      db.root('select * from public.team_product_catalogs where material_id=$1', [id]);
    const before = await read();
    expect(await count(EDITOR, [top])).toEqual({ closable: 1, inAds: 0, notYours: 0 });
    expect(await close(EDITOR, [top])).toMatchObject({ closed: 1 });
    expect(await opens(token)).toBe(false);
    expect(await read()).toEqual(before);
  });

  const launched = (space: string, url: string) =>
    scenery(async () => {
      const [launch, revision] = [randomUUID(), randomUUID()];
      await db.root(
        'insert into public.team_launches(id,team_id,created_by,active_revision_id) values($1,$2,$3,$4)',
        [launch, space, EDITOR, revision]
      );
      await db.root(
        `insert into public.team_launch_revisions(id,team_id,launch_id,revision_no,result_kind,config,sources,original_url,generated_url,sub_values,created_by)
         values($1,$2,$3,1,'generated','{}','{}',$4,$4,'{}',$5)`,
        [revision, space, launch, url, EDITOR]
      );
    });
  const pasted: [string, (parent: string, token: string) => Promise<unknown>][] = [
    ['the product link', (parent, token) => catalog(parent, address(token))],
    [
      'the product link, inside another address',
      (parent, token) =>
        catalog(parent, `https://offer.test/?to=${encodeURIComponent(address(token))}&x=1`)
    ],
    [
      'the product link, inside an address inside another',
      (parent, token) => {
        const twice = encodeURIComponent(encodeURIComponent(address(token)));
        return catalog(parent, `https://offer.test/?to=${twice}`);
      }
    ],
    [
      'the picture of the catalog settings',
      (parent, token) => catalog(parent, 'https://offer.test/', { imageLink: address(token) })
    ],
    [
      'a catalog of another space',
      (parent, token) => scenery(() => catalog(parent, address(token), { note: 'x' }, otherTeam))
    ],
    ['the address of a launch in another space', (_, token) => launched(otherTeam, address(token))],
    [
      'the link of a second creative',
      (parent, token) =>
        catalog(parent, 'https://offer.test/', {
          _catalogCreatives: [{ sourceLink: 'https://a.test/' }, { sourceLink: address(token) }]
        })
    ],
    [
      'a cell of the sheet',
      async (parent, token) => {
        const { id } = await catalog(parent, 'https://offer.test/');
        await scenery(() =>
          db.root(
            `insert into private.catalog_sheet_edits(edit_id,team_id,catalog_material_id,actor_id,state,product_count,writes,before,counts)
             values(gen_random_uuid(),$1,$2,$3,'saved',1,$4,'[]','{}')`,
            [team, id, EDITOR, JSON.stringify([{ column: 'image_link', value: address(token) }])]
          )
        );
      }
    ],
    [
      'a draft of a launch',
      (_, token) =>
        scenery(() =>
          db.root(
            'insert into public.team_launches(team_id,created_by,draft_config) values($1,$2,$3)',
            [team, EDITOR, JSON.stringify({ url: address(token) })]
          )
        )
    ],
    ['the address of a launch', (_, token) => launched(team, address(token))]
  ];

  it.each(pasted)('ask apart when a person pasted one: %s', async (_, paste) => {
    const top = await folder(root);
    const used = await linked(top);
    const free = await linked(top);
    await paste(root, used.token);
    expect(await count(EDITOR, [top])).toEqual({ closable: 1, inAds: 1, notYours: 0 });
    expect(await close(EDITOR, [top])).toMatchObject({ closed: 1, remaining: 0, inAds: 1 });
    expect(await opens(used.token)).toBe(true);
    expect(await opens(free.token)).toBe(false);
    expect(await close(EDITOR, [top], { ads: true })).toMatchObject({ closed: 1, inAds: 0 });
    expect(await opens(used.token)).toBe(false);
  });

  it('forget a catalog in the trash and an archived launch', async () => {
    const top = await folder(root);
    const [first, second] = [await linked(top), await linked(top)];
    const { id } = await catalog(root, address(first.token));
    await scenery(async () => {
      await db.root(
        "update public.team_materials set lifecycle='trashed',trashed_at=now() where id=$1",
        [id]
      );
      await db.root(
        'insert into public.team_launches(team_id,created_by,draft_config,archived_at) values($1,$2,$3,now())',
        [team, EDITOR, JSON.stringify({ url: address(second.token) })]
      );
    });
    expect(await count(EDITOR, [top])).toEqual({ closable: 2, inAds: 0, notYours: 0 });
  });
});
