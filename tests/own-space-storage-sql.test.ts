import { describe, expect, it } from 'vitest';
import {
  GB,
  freshHex,
  harness,
  member,
  person,
  settings,
  sized,
  store,
  useExpansionDb,
  type Person,
  type Team
} from './support/team-expansion';

/**
 * «Пам'ять простору» for a buyer among buyers: their own files, how far above the others' average
 * they are, and whether something is about to stop them. The answer itself, not the screen, is
 * where nobody else's bytes, sums or names may be.
 */

useExpansionDb();

interface View {
  scope: 'own' | 'space';
  usedBytes: string;
  capacityBytes?: string;
  people?: boolean;
  segments: { category: string; bytes: string; objects: number }[];
  overPercent?: number | null;
  limit?: string | null;
  limitRoomBytes?: string | null;
  teamRoom?: string | null;
}
interface Items {
  items: { id: string; name: string; bytes: string; category: string }[];
  total: number;
  nextCursor: string | null;
}

const open = async (t: Team, who: Person) =>
  (
    await harness.asUser<{ r: View }>(who.id, 'select public.get_space_storage_view($1) as r', [
      t.id
    ])
  )[0]!.r;
const files = async (t: Team, who: Person, category: string | null = null, sort = 'size') =>
  (
    await harness.asUser<{ r: Items }>(
      who.id,
      'select public.list_own_space_storage_items($1, $2, $3) as r',
      [t.id, category, sort]
    )
  )[0]!.r;
const limit = (t: Team, buyer: Person, gb: number | null) =>
  harness.asUser(t.owner.id, 'select public.set_expansion_limit($1, $2, $3)', [t.id, buyer.id, gb]);
const group = (t: Team, helper: Person, buyer: Person) =>
  harness.asUser(t.owner.id, 'select public.set_expansion_group($1, $2, $3)', [
    t.id,
    helper.id,
    buyer.id
  ]);

/** A space of 200 GB with the owner and two buyers. */
async function trio(gb = 200) {
  const t = await sized(gb);
  const [anna, bohdan] = [await member(t, 'buyer'), await member(t, 'buyer')];
  return { t, anna, bohdan };
}

describe('a buyer among buyers', () => {
  it('is answered with their own bytes and nobody else’s', async () => {
    const { t, anna, bohdan } = await trio();
    const own = [await store(t, anna, 23), await store(t, anna, 24)];
    const others = [
      await store(t, bohdan, 31),
      await store(t, t.owner, 17),
      await store(t, bohdan, 2)
    ];
    const mine = await open(t, anna);
    expect(Object.keys(mine).sort()).toEqual([
      'limit',
      'limitRoomBytes',
      'overPercent',
      'scope',
      'segments',
      'teamId',
      'teamRoom',
      'usedBytes'
    ]);
    expect(mine).toMatchObject({ scope: 'own', usedBytes: String(47 * GB), limit: null });
    expect(mine.segments.map(row => [row.category, Number(row.bytes)])).toEqual([
      ['materials', 47 * GB],
      ['catalogs', 0],
      ['process', 0],
      ['attachments', 0],
      ['versions', 0],
      ['trash', 0]
    ]);

    const list = await files(t, anna);
    expect(list.items.map(row => row.id)).toEqual([own[1], own[0]]);
    expect(list.total).toBe(2);

    // Nothing in either answer is, or adds up to, what the others take, the average or the space.
    const said = JSON.stringify([mine, list]);
    for (const id of [bohdan.id, t.owner.id, ...others]) expect(said).not.toContain(id);
    for (const gb of [31, 17, 2, 33, 25, 50, 97, 200, 103])
      expect(said).not.toContain(`"${gb * GB}"`);
  });

  it('keeps the owner’s whole view from them, and the helpers’ and strangers’ away', async () => {
    const { t, anna, bohdan } = await trio();
    await store(t, bohdan, 5);
    const whole = await open(t, t.owner);
    expect(whole).toMatchObject({
      scope: 'space',
      people: true,
      usedBytes: String(5 * GB),
      capacityBytes: String(200 * GB)
    });
    expect((await open(t, anna)).capacityBytes).toBeUndefined();
    const stranger = await person();
    await expect(open(t, stranger)).rejects.toThrow();
    await expect(files(t, stranger)).rejects.toThrow();
    await expect(
      harness.asUser(anna.id, 'select * from private.space_authored_files($1)', [t.id])
    ).rejects.toThrow(/permission denied/u);
  });

  it('hears how far above the others they are, in tens, from 20 %', async () => {
    const { t, anna, bohdan } = await trio(400);
    await store(t, bohdan, 20);
    await store(t, t.owner, 20);
    await store(t, anna, 23);
    expect((await open(t, anna)).overPercent).toBeNull();
    await store(t, anna, 1);
    expect((await open(t, anna)).overPercent).toBe(20);
    // 29.8 of 20 is 49 % above: never the exact share, from which another's bytes could be read.
    await store(t, anna, 5.8);
    expect((await open(t, anna)).overPercent).toBe(40);
    await store(t, anna, 10.2);
    expect((await open(t, anna)).overPercent).toBe(100);
    await store(t, anna, 90);
    expect((await open(t, anna)).overPercent).toBe(300);
    // Whoever takes less is not told so.
    expect((await open(t, bohdan)).overPercent).toBeNull();
  });

  it('is compared with buyers who have files, not with an empty seat or a shared file', async () => {
    const { t, anna, bohdan } = await trio();
    await store(t, anna, 0.9);
    await store(t, bohdan, 0.1);
    // Under a gigabyte, or nobody to compare with: nothing to say.
    expect((await open(t, anna)).overPercent).toBeNull();
    await store(t, anna, 9.1);
    expect((await open(t, anna)).overPercent).toBeNull();
    // A file two people brought is nobody's: it moves neither side.
    const both = freshHex();
    await store(t, anna, 30, both);
    await store(t, bohdan, 30, both);
    expect(await open(t, anna)).toMatchObject({ usedBytes: String(10 * GB), overPercent: null });
    await store(t, t.owner, 8);
    expect((await open(t, anna)).overPercent).toBe(20);
  });

  it('counts the helpers in, as the owner’s list does', async () => {
    const { t, anna, bohdan } = await trio();
    const helper = await member(t, 'helper');
    await store(t, bohdan, 10);
    await store(t, anna, 6);
    const theirs = await store(t, helper, 9);
    expect((await open(t, anna)).usedBytes).toBe(String(6 * GB));
    await group(t, helper, anna);
    expect(await open(t, anna)).toMatchObject({ usedBytes: String(15 * GB), overPercent: 50 });
    expect((await files(t, anna)).items[0]!.id).toBe(theirs);
    // The helper sees what they brought, and is compared with nobody.
    expect(await open(t, helper)).toMatchObject({
      scope: 'own',
      usedBytes: String(9 * GB),
      overPercent: null
    });
    expect((await files(t, helper)).total).toBe(1);
  });
});

describe('what is about to stop them', () => {
  it('names the limit the owner set, and what is left of it', async () => {
    const { t, anna } = await trio();
    await settings(t, 100_000);
    await store(t, anna, 40);
    await limit(t, anna, 50);
    expect(await open(t, anna)).toMatchObject({ limit: null, limitRoomBytes: String(10 * GB) });
    await store(t, anna, 7);
    expect(await open(t, anna)).toMatchObject({ limit: 'near', limitRoomBytes: String(3 * GB) });
    await limit(t, anna, 40);
    expect(await open(t, anna)).toMatchObject({ limit: 'reached', limitRoomBytes: '0' });
    const helper = await member(t, 'helper');
    await group(t, helper, anna);
    expect(await open(t, helper)).toMatchObject({ limit: 'reached', limitRoomBytes: null });
  });

  it('says in a word that the team is running out, without a number', async () => {
    const { t, anna, bohdan } = await trio(100);
    await store(t, bohdan, 90);
    expect((await open(t, anna)).teamRoom).toBeNull();
    await store(t, bohdan, 6);
    expect((await open(t, anna)).teamRoom).toBe('low');
    await store(t, bohdan, 4);
    expect((await open(t, anna)).teamRoom).toBe('full');
    // A team that grows by itself is always nearly full, and nobody has to hold back for that.
    await settings(t, 100_000);
    expect((await open(t, anna)).teamRoom).toBeNull();
  });
});

describe('a space with one buyer', () => {
  it('is shown whole, as before', async () => {
    const t = await sized(100);
    const helper = await member(t, 'helper');
    await store(t, t.owner, 12);
    for (const who of [t.owner, helper])
      expect(await open(t, who)).toMatchObject({
        scope: 'space',
        people: false,
        usedBytes: String(12 * GB),
        capacityBytes: String(100 * GB)
      });
  });
});

describe('the list of one’s own files', () => {
  it('goes a page at a time, by kind, and refuses an order by author', async () => {
    const { t, anna, bohdan } = await trio();
    for (const gb of [1, 3, 2]) await store(t, anna, gb);
    await store(t, bohdan, 9);
    const page = async (cursor: string | null) =>
      (
        await harness.asUser<{ r: Items }>(
          anna.id,
          'select public.list_own_space_storage_items($1, null, $2, null, $3, 2) as r',
          [t.id, 'size', cursor]
        )
      )[0]!.r;
    const first = await page(null);
    expect(first.items.map(row => Number(row.bytes) / GB)).toEqual([3, 2]);
    expect(first).toMatchObject({ total: 3, nextCursor: '2' });
    const rest = await page(first.nextCursor);
    expect(rest.items.map(row => Number(row.bytes) / GB)).toEqual([1]);
    expect(rest.nextCursor).toBeNull();
    expect((await files(t, anna, 'materials')).total).toBe(3);
    expect((await files(t, anna, 'trash')).total).toBe(0);
    await expect(files(t, anna, null, 'author')).rejects.toThrow('INVALID_INPUT');
  });
});
