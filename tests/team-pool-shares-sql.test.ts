import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createTeamTestDb, type TeamTestDb } from './support/team-db';
import { GB, pool, type Team } from './support/team-pool';

/** 20270331100000: how the pool of a team is divided, whose a file is, and where a share stops one. */
let db: TeamTestDb;
let p: ReturnType<typeof pool>;

beforeAll(async () => {
  db = await createTeamTestDb();
  p = pool(db);
  await p.openPaying();
  await db.root(
    "update private.catalog_video_r2_config set enabled = true, public_origin = 'https://videos.test', policy_confirmed_at = clock_timestamp()"
  );
}, 240_000);
afterAll(async () => {
  await db?.close();
});

const failure = (work: Promise<unknown>) =>
  work.then(
    () => 'no error',
    (error: Error) => error.message
  );
/** What people hold and what is nobody's is all of what the space holds. */
async function adds(t: Team, nobodys = 0) {
  const people = (await p.counted(t)).reduce((sum, row) => sum + row.bytes, 0);
  expect(people + nobodys).toBe(await p.used(t));
}

describe('how it is divided', () => {
  async function fit(weights: number[], floors: number[], total: number, cap: boolean) {
    const parts = await p.one<(number | string)[]>(
      'select private.pool_fit($1::bigint[], $2::bigint[], $3, $4) as r',
      [weights, floors, total, cap]
    );
    return parts.map(Number);
  }

  it('divides evenly, and a share is never below what its people hold', async () => {
    expect(await fit([1, 1], [0, 0], 60, false)).toEqual([30, 30]);
    expect(await fit([1, 1, 1], [50, 0, 0], 90, false)).toEqual([50, 20, 20]);
    expect(await fit([1, 1], [80, 10], 60, false)).toEqual([80, 10]);
  });

  it('keeps the shares given by hand, and shrinks them together when less is paid for', async () => {
    expect(await fit([20, 10], [0, 0], 60, true)).toEqual([20, 10]);
    expect(await fit([40, 20], [0, 0], 30, true)).toEqual([20, 10]);
    expect(await fit([40, 20], [35, 0], 45, true)).toEqual([35, 10]);
  });

  // A helper's seat brings gigabytes to the pool too: 93 for three buyers and a helper.
  it('gives every buyer an even part and a helper none of their own', async () => {
    const t = await p.team(3, 1);
    const buyer = await p.member(t, 'buyer');
    const helper = await p.member(t, 'helper', buyer);
    expect(await p.shares(t)).toEqual({
      [t.owner]: { used: 0, gb: 46, seatsUsed: 0, seats: 0 },
      [buyer]: { used: 0, gb: 46, seatsUsed: 1, seats: 1 }
    });
    expect(await p.room(t, helper)).toBe(46);
  });

  it('is only for a paid team plan while paying is open', async () => {
    const alone = await p.solo();
    expect(await p.shares(alone)).toEqual({});
    expect(await p.room(alone, alone.owner)).toBeNull();
    const t = await p.team(2);
    await db.root('update private.billing_settings set enabled = false');
    try {
      expect(await p.room(t, t.owner)).toBeNull();
    } finally {
      await p.openPaying();
    }
    expect(await p.room(t, t.owner)).toBe(60);
  });
});

describe('an upload', () => {
  it('stops at the share, and says it is the share and how much is free', async () => {
    const t = await p.team(2);
    const buyer = await p.member(t, 'buyer');
    await p.store(t, buyer, 25);
    expect(await p.admit(t, buyer, 6)).toEqual({
      kind: 'quota',
      needBytes: String(6 * GB),
      freeBytes: String(5 * GB),
      share: true
    });
    expect((await p.admit(t, buyer, 5)).kind).toBe('session');
    // On its way, it is taken already.
    expect(await p.room(t, buyer)).toBe(0);
    expect((await p.admit(t, t.owner, 30)).kind).toBe('session');
  });

  it("puts a helper's file in the share of their buyer", async () => {
    const t = await p.team(2, 1);
    const buyer = await p.member(t, 'buyer');
    const helper = await p.member(t, 'helper', buyer);
    await p.store(t, helper, 20);
    expect((await p.shares(t))[buyer]!.used).toBe(20);
    expect(await p.admit(t, buyer, 12)).toMatchObject({ kind: 'quota', share: true });
    expect((await p.admit(t, t.owner, 12)).kind).toBe('session');
  });

  it('says it is the space when the space itself is full', async () => {
    const t = await p.team(2);
    const buyer = await p.member(t, 'buyer');
    await p.store(t, buyer, 30);
    const gone = await p.store(t, t.owner, 20);
    expect(gone).toBeTruthy();
    // The space's own files take the rest: nobody pays for them.
    await db.root('update public.space_objects set charged_to = null where team_id = $1', [t.id]);
    await adds(t, 50 * GB);
    const answer = await p.admit(t, t.owner, 11);
    expect(answer).toMatchObject({ kind: 'quota' });
    expect(Number(answer.freeBytes)).toBeLessThanOrEqual(10 * GB);
  });

  it('counts content nobody holds any more as new when it comes back', async () => {
    const t = await p.team(2);
    const buyer = await p.member(t, 'buyer');
    const content = p.hex();
    const first = await p.store(t, t.owner, 20, content);
    await p.trash(t, first);
    await p.empty(t, first);
    expect(await p.used(t)).toBe(0);
    await p.store(t, buyer, 15);
    // Its bytes wait for their deletion: brought back, they would be 35 of 30.
    expect(await p.admit(t, buyer, 20, content)).toEqual({
      kind: 'quota',
      needBytes: String(20 * GB),
      freeBytes: String(15 * GB),
      share: true
    });
    expect(
      await p.one(
        'select state as r from public.space_objects where team_id = $1 and content_id = $2',
        [t.id, content]
      )
    ).toBe('purge_pending');
    expect((await p.admit(t, t.owner, 20, content)).kind).toBe('exists');
    expect((await p.shares(t))[t.owner]!.used).toBe(20);
    await adds(t);
  });

  it('takes content the space already holds without asking the share', async () => {
    const t = await p.team(2);
    const buyer = await p.member(t, 'buyer');
    const content = p.hex();
    await p.store(t, t.owner, 10, content);
    await p.store(t, buyer, 30);
    expect((await p.admit(t, buyer, 10, content)).kind).toBe('exists');
    expect((await p.shares(t))[t.owner]!.used).toBe(10);
    await adds(t);
  });

  it('an overwrite gives its bytes back to the share that held them', async () => {
    const t = await p.team(2);
    const buyer = await p.member(t, 'buyer');
    const content = p.hex();
    const mine = await p.store(t, buyer, 28, content);
    const refusal = (payer: string, gb: number) =>
      p.one<{ freeBytes: string; share?: boolean } | null>(
        'select private.space_upload_refusal($1, $2, $3, $4, $5) as r',
        [t.id, payer, gb * GB, mine, content]
      );
    expect(await refusal(buyer, 29)).toBeNull();
    expect(await refusal(buyer, 31)).toMatchObject({ freeBytes: String(30 * GB), share: true });
    // Somebody else's file over the buyer's: nothing comes back to them.
    await p.store(t, t.owner, 25);
    expect(await refusal(t.owner, 6)).toMatchObject({ freeBytes: String(5 * GB), share: true });
  });
});

it('an overwrite on its way has taken those bytes: a second one of the same file counts in full', async () => {
  const t = await p.team(2);
  const buyer = await p.member(t, 'buyer');
  const content = p.hex();
  const mine = await p.store(t, buyer, 20, content);
  const key = async () => {
    const operation = await p.one<string>(
      `insert into public.team_operations (team_id, actor_id, kind, state, source_material_id, idempotency_key, request_nonce)
       values ($1, $2, 'process', 'running', $3, $4, $4) returning id::text as r`,
      [t.id, buyer, mine, p.hex()]
    );
    await db.root(
      `insert into private.team_operation_intents (operation_id, team_id, expected_name, version_of_material_id, expected_source_version)
       values ($1, $2, 'Clip.mp4', $3, $4)`,
      [operation, t.id, mine, content]
    );
    return { ingress: 'agent_output', idempotencyKey: `process_output_${operation}` };
  };
  const [first, second] = [await key(), await key()];
  expect((await p.admit(t, buyer, 25, p.hex(), first)).kind).toBe('session');
  expect(await p.admit(t, buyer, 12, p.hex(), second)).toMatchObject({
    kind: 'quota',
    share: true
  });
});

describe('whose it is', () => {
  /** What the worker writes when a copy stands on its public address. */
  const publish = (copy: string) =>
    db.root(
      `update private.catalog_video_r2_copies set state = 'ready', ready_at = clock_timestamp() where id = $1`,
      [copy]
    );

  it('a file two people brought is the first one’s, then the next one’s', async () => {
    const t = await p.team(2);
    const buyer = await p.member(t, 'buyer');
    const content = p.hex();
    const first = await p.store(t, t.owner, 10, content);
    const folder = await p.one<string>(
      `insert into public.team_materials (team_id, parent_folder_id, name, kind, placement_state)
       values ($1, $2, 'Theirs', 'folder', 'ready') returning id as r`,
      [t.id, t.root]
    );
    expect((await p.admit(t, buyer, 10, content, { parentMaterialId: folder })).kind).toBe(
      'exists'
    );
    expect((await p.shares(t))[buyer]!.used).toBe(0);
    await p.trash(t, first);
    await p.empty(t, first);
    const now = await p.shares(t);
    expect([now[t.owner]!.used, now[buyer]!.used]).toEqual([0, 10]);
    await adds(t);
  });

  it('a file that becomes somebody else’s takes its gigabytes along', async () => {
    const t = await p.team(2);
    const buyer = await p.member(t, 'buyer');
    await p.give(t, { [t.owner]: 30, [buyer]: 30 });
    const content = p.hex();
    const first = await p.store(t, t.owner, 10, content);
    await p.store(t, buyer, 30);
    const folder = await p.one<string>(
      `insert into public.team_materials (team_id, parent_folder_id, name, kind, placement_state)
       values ($1, $2, 'Theirs', 'folder', 'ready') returning id as r`,
      [t.id, t.root]
    );
    expect((await p.admit(t, buyer, 10, content, { parentMaterialId: folder })).kind).toBe(
      'exists'
    );
    await p.trash(t, first);
    await p.empty(t, first);
    expect(await p.shares(t)).toMatchObject({
      [t.owner]: { used: 0, gb: 20 },
      [buyer]: { used: 40, gb: 40 }
    });
    await adds(t);
  });

  it('a file that becomes somebody else’s costs a third buyer nothing, also of an even division', async () => {
    const t = await p.team(3);
    const second = await p.member(t, 'buyer');
    const third = await p.member(t, 'buyer');
    const content = p.hex();
    const first = await p.store(t, t.owner, 25, content);
    const folder = await p.one<string>(
      `insert into public.team_materials (team_id, parent_folder_id, name, kind, placement_state)
       values ($1, $2, 'Theirs', 'folder', 'ready') returning id as r`,
      [t.id, t.root]
    );
    expect((await p.admit(t, second, 25, content, { parentMaterialId: folder })).kind).toBe(
      'exists'
    );
    await p.store(t, second, 25);
    await p.trash(t, first);
    await p.empty(t, first);
    expect(await p.shares(t)).toMatchObject({
      [t.owner]: { used: 0, gb: 5 },
      [second]: { used: 50, gb: 55 },
      [third]: { used: 0, gb: 30 }
    });
    await adds(t);
  });

  it('parts of a gigabyte that files brought are not given a second time', async () => {
    const t = await p.team(3);
    const buyer = await p.member(t, 'buyer');
    await p.give(t, { [t.owner]: 30, [buyer]: 30 });
    const free = async () =>
      Number(
        await p.one<string>('select max(free_gb)::text as r from private.pool_now($1)', [t.id])
      );
    const carry = () =>
      db.root('select private.pool_carry($1, $2, $3, 500000000)', [t.id, t.owner, buyer]);
    expect(await free()).toBe(30);
    await carry();
    // 29.5 and 30.5: 30 are free, not 31.
    expect(await free()).toBe(30);
    await carry();
    const now = await p.shares(t);
    expect([now[t.owner]!.gb, now[buyer]!.gb, await free()]).toEqual([29, 31, 30]);
  });

  it('what goes to the trash leaves the share at once, and emptying it takes nothing twice', async () => {
    const t = await p.team(2);
    const file = await p.store(t, t.owner, 12);
    expect((await p.shares(t))[t.owner]!.used).toBe(12);
    await p.trash(t, file);
    expect(await p.counted(t)).toEqual([]);
    expect((await p.shares(t))[t.owner]!.used).toBe(0);
    await p.empty(t, file);
    expect(await p.counted(t)).toEqual([]);
    expect((await p.shares(t))[t.owner]!.used).toBe(0);
  });

  it('what comes back from the trash needs room in the share of whoever pays for it', async () => {
    const t = await p.team(2);
    const buyer = await p.member(t, 'buyer');
    await p.give(t, { [t.owner]: 20, [buyer]: 40 });
    const file = await p.store(t, t.owner, 12);
    await p.trash(t, file);
    const later = await p.store(t, t.owner, 15);
    // The space has 45 free; the owner's share has 5.
    expect(await failure(p.restore(t, file))).toContain('STORAGE_QUOTA_EXCEEDED');
    expect((await p.shares(t))[t.owner]!.used).toBe(15);
    await adds(t);
    await p.trash(t, later);
    await p.restore(t, file);
    expect((await p.shares(t))[t.owner]!.used).toBe(12);
    await adds(t);
  });

  it('a file two people brought is paid for by the one whose is not in the trash', async () => {
    const t = await p.team(2);
    const buyer = await p.member(t, 'buyer');
    const content = p.hex();
    const first = await p.store(t, t.owner, 10, content);
    const folder = await p.one<string>(
      `insert into public.team_materials (team_id, parent_folder_id, name, kind, placement_state)
       values ($1, $2, 'Theirs', 'folder', 'ready') returning id as r`,
      [t.id, t.root]
    );
    expect((await p.admit(t, buyer, 10, content, { parentMaterialId: folder })).kind).toBe(
      'exists'
    );
    const used = async () => {
      const now = await p.shares(t);
      return [now[t.owner]!.used, now[buyer]!.used];
    };
    expect(await used()).toEqual([10, 0]);
    await p.trash(t, first);
    expect(await used()).toEqual([0, 10]);
    await adds(t);
    await p.restore(t, first);
    expect((await used()).reduce((sum, gb) => sum + gb, 0)).toBe(10);
    await adds(t);
    await p.trash(t, first);
    await p.empty(t, first);
    expect(await used()).toEqual([0, 10]);
    await adds(t);
  });

  it('a public copy of a catalog’s video is the catalog’s maker’s, and stops at their share', async () => {
    const t = await p.team(2);
    const maker = await p.member(t, 'buyer');
    const video = await p.store(t, t.owner, 2);
    const id = await p.catalog(t, maker, video);
    const copy = await p.copy(t, id);
    expect(copy).toBeTruthy();
    // Planned: on its way, in the maker's share already.
    expect(await p.shares(t)).toMatchObject({ [t.owner]: { used: 2 }, [maker]: { used: 2 } });
    expect(await p.counted(t)).toHaveLength(1);
    await publish(copy);
    expect((await p.counted(t)).find(row => row.user_id === maker)).toEqual({
      user_id: maker,
      category: 'catalogs',
      bytes: 2 * GB,
      objects: 1
    });
    expect((await p.shares(t))[maker]!.used).toBe(2);
    await adds(t);
    await p.store(t, maker, 27);
    const plan = (version: string) =>
      p.one(
        `select public.service_catalog_video_r2_resolve($1, $2, $3, $4, 'video/mp4', null) as r`,
        [id, video, version, 2 * GB]
      );
    expect(await plan('space-v1:other')).toMatchObject({ reason: 'STORAGE_QUOTA_EXCEEDED' });
    await db.root('delete from private.catalog_video_r2_copies where id = $1', [copy]);
    expect((await p.shares(t))[maker]!.used).toBe(27);
    await adds(t);
  });

  it('a copy made before its catalog goes to the maker with the bytes on their way', async () => {
    const t = await p.team(2);
    const maker = await p.member(t, 'buyer');
    const video = await p.store(t, t.owner, 2);
    const copy = await p.copy(t, await p.catalog(t, t.owner, video));
    expect((await p.shares(t))[t.owner]!.used).toBe(4);
    const ask = (catalog: string | null) =>
      db.root(
        'update private.catalog_video_r2_copies set requested_by_catalog = $2 where id = $1',
        [copy, catalog]
      );
    await ask(null);
    await ask(await p.catalog(t, maker, video));
    expect(await p.shares(t)).toMatchObject({ [t.owner]: { used: 2 }, [maker]: { used: 2 } });
    await publish(copy);
    expect(await p.shares(t)).toMatchObject({ [t.owner]: { used: 2 }, [maker]: { used: 2 } });
    await adds(t);
  });

  it('the picture of a launch is whoever asked for it, and stops at their share', async () => {
    const t = await p.team(2);
    const buyer = await p.member(t, 'buyer');
    const content = p.hex();
    const picture = await p.store(t, t.owner, 0.005, content);
    await db.root(`update public.team_materials set category = 'image' where id = $1`, [picture]);
    const reserve = (who: string) =>
      p.one<{ id: string; state: string }>(
        'select public.service_reserve_space_creative_image($1, $2, $3, $4, gen_random_uuid()) as r',
        [t.id, who, picture, content]
      );
    const filler = await p.store(t, buyer, 29.996);
    expect(await failure(reserve(buyer))).toContain('STORAGE_QUOTA_EXCEEDED');
    await p.trash(t, filler);
    await p.empty(t, filler);
    const made = await reserve(buyer);
    expect(made.state).toBe('reserved');
    await db.root(
      `update private.launch_creative_images set state = 'ready', size_bytes = 4000000, mime = 'image/jpeg',
         url = 'https://images.test/' || object_key where id = $1`,
      [made.id]
    );
    const hers = () => p.counted(t).then(rows => rows.filter(row => row.user_id === buyer));
    expect(await hers()).toEqual([
      { user_id: buyer, category: 'catalogs', bytes: 4_000_000, objects: 1 }
    ]);
    await adds(t);
    await db.root(`update private.launch_creative_images set state = 'purged' where id = $1`, [
      made.id
    ]);
    expect(await hers()).toEqual([]);
    await adds(t);
  });

  it('a feed is its catalog’s maker’s, and is written even when their share is full', async () => {
    const t = await p.team(2);
    const maker = await p.member(t, 'buyer');
    const id = await p.catalog(t, maker, await p.store(t, t.owner, 1));
    await p.store(t, maker, 30);
    await p.feed(id, 50_000_000, 0);
    await p.feed(id, 80_000_000, 1);
    const feeds = () => p.counted(t).then(rows => rows.filter(row => row.category === 'catalogs'));
    expect(await feeds()).toEqual([
      { user_id: maker, category: 'catalogs', bytes: 80_000_000, objects: 1 }
    ]);
    await adds(t);
    await db.root('delete from public.team_product_catalogs where material_id = $1', [id]);
    expect(await feeds()).toEqual([]);
    await adds(t);
  });
});

describe('a way in that knows nothing of shares', () => {
  const reserve = (t: Team, who: string | null, gb: number, purpose = 'upload') =>
    db.root(
      `insert into public.space_storage_reservations (team_id, operation_id, bytes, purpose, expires_at, created_by)
       values ($1, gen_random_uuid(), $2, $4, now() + interval '1 hour', $3)`,
      [t.id, gb * GB, who, purpose]
    );

  it('is held at the share by the reservation itself', async () => {
    const t = await p.team(2);
    const buyer = await p.member(t, 'buyer');
    expect(await failure(reserve(t, buyer, 31))).toContain('STORAGE_QUOTA_EXCEEDED');
    await reserve(t, buyer, 30);
    expect(await p.room(t, buyer)).toBe(0);
    expect(await failure(reserve(t, t.owner, 30))).toBe('no error');
  });

  it('is not held where there is no pool', async () => {
    const alone = await p.solo();
    expect(await failure(reserve(alone, alone.owner, 100))).toBe('no error');
  });
});

describe('people come and go', () => {
  it('a new buyer gets an even part, and the next one makes it smaller for all', async () => {
    const t = await p.team(3);
    expect((await p.shares(t))[t.owner]!.gb).toBe(90);
    await p.member(t, 'buyer');
    expect((await p.shares(t))[t.owner]!.gb).toBe(45);
    const third = await p.member(t, 'buyer');
    expect((await p.shares(t))[third]!.gb).toBe(30);
  });

  it('a new buyer of a pool divided by hand takes what is free, and nothing from the others', async () => {
    const t = await p.team(3);
    const buyer = await p.member(t, 'buyer');
    await p.give(t, { [t.owner]: 50, [buyer]: 30 });
    const late = await p.member(t, 'buyer');
    const now = await p.shares(t);
    expect([now[t.owner]!.gb, now[buyer]!.gb, now[late]!.gb]).toEqual([50, 30, 10]);
    expect(
      await p.one(
        'select gb as r from private.space_pool_shares where team_id = $1 and buyer_id = $2',
        [t.id, late]
      )
    ).toBe(10);
  });

  it('who leaves frees their share; their files are the space’s own until they are back', async () => {
    const t = await p.team(3);
    const buyer = await p.member(t, 'buyer');
    await p.give(t, { [t.owner]: 40, [buyer]: 50 });
    await p.store(t, buyer, 20);
    await p.leave(t, buyer);
    expect(await p.shares(t)).toEqual({
      [t.owner]: { used: 0, gb: 40, seatsUsed: 0, seats: 0 }
    });
    // 90 paid for, 20 of them the space's own.
    await p.give(t, { [t.owner]: 90 });
    expect((await p.shares(t))[t.owner]!.gb).toBe(70);
    await p.give(t, { [t.owner]: 40 });
    await p.back(t, buyer);
    const back = (await p.shares(t))[buyer]!;
    expect(back.used).toBe(20);
    expect(back.gb).toBeGreaterThanOrEqual(20);
  });

  it.each([
    ['by hand', [31, 31, 30]],
    ['evenly', [30, 30, 30]]
  ])(
    'a helper who leaves takes their files out of the share of their buyer alone, divided %s',
    async (how, given) => {
      const t = await p.team(3, 1);
      const second = await p.member(t, 'buyer');
      const third = await p.member(t, 'buyer');
      const helper = await p.member(t, 'helper', second);
      if (how === 'by hand') await p.give(t, { [t.owner]: 31, [second]: 31, [third]: 30 });
      const gb = async () => {
        const now = await p.shares(t);
        return [t.owner, second, third].map(who => now[who]!.gb);
      };
      expect(await gb()).toEqual(given);
      await p.store(t, helper, 20);
      await p.leave(t, helper);
      expect(await gb()).toEqual([given[0], given[1]! - 20, given[2]]);
      await adds(t);
    }
  );

  it('a helper who leaves while the plan has run out takes the same out of the same share', async () => {
    const t = await p.team(3, 1);
    const second = await p.member(t, 'buyer');
    const third = await p.member(t, 'buyer');
    const helper = await p.member(t, 'helper', second);
    await p.give(t, { [t.owner]: 30, [second]: 30, [third]: 30 });
    await p.store(t, helper, 10);
    const plan = (at: string | null) =>
      db.root('update public.space_tariffs set revoked_at = $2::timestamptz where team_id = $1', [
        t.id,
        at
      ]);
    await plan('2020-01-01');
    expect(await p.shares(t)).toEqual({});
    await p.leave(t, helper);
    await plan(null);
    const now = await p.shares(t);
    expect([t.owner, second, third].map(who => now[who]!.gb)).toEqual([30, 20, 30]);
  });

  it('a helper whose buyer left brings the owner the gigabytes of their files', async () => {
    const t = await p.team(3, 1);
    const buyer = await p.member(t, 'buyer');
    const helper = await p.member(t, 'helper', buyer);
    await p.give(t, { [t.owner]: 30, [buyer]: 40 });
    await p.store(t, t.owner, 30);
    await p.store(t, helper, 7);
    await p.leave(t, buyer);
    expect((await p.shares(t))[t.owner]).toMatchObject({ used: 37, gb: 37 });
  });

  it('a helper whose buyer left is the owner’s', async () => {
    const t = await p.team(3, 1);
    const buyer = await p.member(t, 'buyer');
    const helper = await p.member(t, 'helper', buyer);
    await p.store(t, helper, 7);
    await p.leave(t, buyer);
    expect((await p.shares(t))[t.owner]).toMatchObject({ used: 7, seatsUsed: 1 });
  });

  it('a buyer who becomes a helper takes their gigabytes to the share they join', async () => {
    const t = await p.team(3, 1);
    const buyer = await p.member(t, 'buyer');
    await p.give(t, { [t.owner]: 30, [buyer]: 40 });
    await p.store(t, buyer, 12);
    // An upload on its way comes too.
    expect((await p.admit(t, buyer, 5)).kind).toBe('session');
    await db.root(
      `update public.team_members set seat_kind = 'helper' where team_id = $1 and user_id = $2`,
      [t.id, buyer]
    );
    expect(await p.shares(t)).toMatchObject({ [t.owner]: { gb: 47 } });
    expect(Object.keys(await p.shares(t))).toHaveLength(1);
  });
});

it('shows nobody in a browser whose the bytes are', async () => {
  const seen = await db.root<{ name: string }>(
    `select r.role || ' ' || c.col as name
       from (values ('anon'), ('authenticated')) as r(role),
            (values ('public.space_objects', 'charged_to'), ('public.space_storage_reservations', 'charged_to'),
                    ('public.team_invitations', 'helper_of')) as c(tab, col)
      where has_column_privilege(r.role, c.tab, c.col, 'select')
     union all
     select r.role || ' ' || t.tab from (values ('anon'), ('authenticated'), ('service_role')) as r(role),
            (values ('space_pools'), ('space_pool_shares'), ('space_pool_helpers'), ('space_author_usage')) as t(tab)
      where has_table_privilege(r.role, 'private.' || t.tab, 'select')`
  );
  expect(seen).toEqual([]);
});

it('leaves the cleanup coverage of the database whole', async () => {
  expect(await p.one('select private.task_cleanup_coverage_verified() as r')).toBe(true);
});
