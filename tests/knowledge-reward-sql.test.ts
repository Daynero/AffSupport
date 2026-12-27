import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createTeamTestDb, createUser, type TeamTestDb } from './support/team-db';

/**
 * 094: чарунки for a video watched from start to end. The server alone decides: what was played,
 * whether the person is shown чарунки at all, and that a video pays once.
 */

interface Played {
  left: number;
  wait: number;
  watched: boolean;
  counted: boolean;
  reward: null | { cells: number; given: number; paid: number[]; credits: null | Balance };
  state: unknown;
}
interface Balance {
  daily: number;
  bonus: number;
  available: number;
}
interface Atlas {
  videos: { id: number; version: number; watched: boolean }[];
  left: Record<string, number>;
  counted: number[];
  reward: Played['reward'];
}

let harness: TeamTestDb;
let seq = 0;
const LONG = 100;

async function person(): Promise<string> {
  seq += 1;
  return createUser(harness, {
    id: `94000000-0000-4000-8000-${String(seq).padStart(12, '0')}`,
    email: `watcher-${seq}@reward.test`
  });
}

async function tariff(owner: string, team: string | null, days = 30): Promise<void> {
  await harness.root(
    `insert into public.space_tariffs (owner_email, owner_id, team_id, plan_code, ends_on)
     select email, id, $2, 'solo', private.kyiv_today() + $3::integer from auth.users where id = $1`,
    [owner, team, days]
  );
}

async function space(owner: string): Promise<string> {
  return (
    await harness.root<{ id: string }>(
      `with created as (insert into public.teams (name, owner_id) values ('Atlas', $1) returning id),
            member as (insert into public.team_members (team_id, user_id, base_role)
                       select id, $1, 'admin' from created)
       select id from created`,
      [owner]
    )
  )[0]!.id;
}

async function paidPerson(): Promise<string> {
  const id = await person();
  await tariff(id, await space(id));
  return id;
}

async function video(place = 'launches', youtube?: string, seconds = LONG) {
  seq += 1;
  return (
    await harness.root<{ id: number; version: number; youtube_id: string }>(
      `select id, version, youtube_id from private.save_knowledge_video(null, $1, $2, $3, 'Ролик', 'Video')`,
      [place, youtube ?? `clip${String(seq).padStart(7, '0')}`, seconds]
    )
  )[0]!;
}

async function play(
  user: string,
  clip: { id: number; version: number },
  spans: number[],
  ended = false
): Promise<Played | null> {
  return (
    await harness.asUser<{ r: Played | null }>(
      user,
      'select public.knowledge_video_played($1, $2, $3::integer[], $4) as r',
      [clip.id, clip.version, spans, ended]
    )
  )[0]!.r;
}

async function open(user: string): Promise<Atlas> {
  return (await harness.asUser<{ r: Atlas }>(user, 'select public.knowledge_atlas_open() as r'))[0]!
    .r;
}

/** The person has been at it long enough. */
const later = (user: string, seconds = LONG) =>
  harness.root(
    `update private.knowledge_video_views set started_at = started_at - make_interval(secs => $2)
     where user_id = $1`,
    [user, seconds]
  );

async function watch(user: string, clip: { id: number; version: number }) {
  await play(user, clip, [0, 50]);
  await later(user);
  return play(user, clip, [50, LONG], true);
}

const bonus = async (user: string) =>
  (await harness.root<{ n: number }>('select private.ai_bonus_balance($1) as n', [user]))[0]!.n;

beforeAll(async () => {
  harness = await createTeamTestDb();
  await harness.root('select private.set_bonus_programs(true)');
}, 120_000);
afterAll(async () => {
  await harness.close();
});

describe('a video watched from start to end', () => {
  it('marks it and pays in one answer, once', async () => {
    const user = await paidPerson();
    const clip = await video();
    const before = await open(user);
    expect(before.reward).toMatchObject({ cells: 20, given: 0, credits: null });
    expect(before.reward!.paid).not.toContain(clip.id);

    expect(await play(user, clip, [0, 40])).toMatchObject({ left: 50, watched: false });
    expect((await open(user)).left[clip.id]).toBe(50);
    await later(user);
    const done = await play(user, clip, [40, LONG], true);
    expect(done).toMatchObject({ left: 0, wait: 0, watched: true });
    expect(done!.reward).toMatchObject({ cells: 20, given: 20, credits: { bonus: 20 } });
    expect(done!.reward!.paid).toContain(clip.id);
    expect(done!.state).toBeTruthy();

    // The request that got no answer, another tab, another day.
    expect((await play(user, clip, [40, LONG], true))!.reward!.given).toBe(0);
    expect((await watch(user, clip))!.reward!.given).toBe(0);
    expect((await open(user)).reward!.given).toBe(0);
    expect(await bonus(user)).toBe(20);
  });

  it('does not count what was jumped over, and adds up what was not', async () => {
    const user = await paidPerson();
    const clip = await video();
    await play(user, clip, [0, 10]);
    await later(user);
    expect(await play(user, clip, [95, LONG], true)).toMatchObject({ left: 75, watched: false });
    // The same seconds again, and a span outside the video, add nothing.
    expect(await play(user, clip, [0, 10, -5, 5, 99, 4000])).toMatchObject({ left: 75 });
    expect(await play(user, clip, [10, 84])).toMatchObject({ left: 1, watched: false });
    expect(await play(user, clip, [84, 85])).toMatchObject({ left: 0, watched: true });
    expect(await bonus(user)).toBe(20);
  });

  it('is not over until its end was reached', async () => {
    const user = await paidPerson();
    const clip = await video();
    await play(user, clip, []);
    await later(user);
    expect(await play(user, clip, [0, 95])).toMatchObject({ left: 0, wait: 0, watched: false });
    expect(await play(user, clip, [], true)).toMatchObject({ watched: true });
  });

  it('cannot be watched faster than at twice the speed', async () => {
    const user = await paidPerson();
    const clip = await video();
    const early = await play(user, clip, [0, LONG], true);
    expect(early).toMatchObject({ left: 0, watched: false, reward: { given: 0 } });
    expect(early!.wait).toBeGreaterThan(45);
    expect(early!.wait).toBeLessThanOrEqual(50);
    await later(user, 50);
    expect(await play(user, clip, [])).toMatchObject({ watched: true, reward: { given: 20 } });
  });

  it('finishes at the next opening what was played in full before its time was up', async () => {
    const user = await paidPerson();
    const clip = await video();
    expect(await play(user, clip, [0, LONG], true)).toMatchObject({ counted: false });
    expect(await open(user)).toMatchObject({ reward: { given: 0 } });
    // The page was closed before it could ask again.
    await later(user, 50);
    const atlas = await open(user);
    expect(atlas.reward).toMatchObject({ given: 20 });
    expect(atlas.counted).toContain(clip.id);
    expect(atlas.videos.find(row => row.id === clip.id)?.watched).toBe(true);
    expect((await open(user)).reward!.given).toBe(0);
    expect(await bonus(user)).toBe(20);
  });

  it('says that a video ticked before it counted is not counted yet', async () => {
    const user = await person();
    const clip = await video();
    await harness.root('select private.knowledge_watch($1, $2, $3)', [user, clip.id, clip.version]);
    const atlas = await open(user);
    expect(atlas.videos.find(row => row.id === clip.id)?.watched).toBe(true);
    expect(atlas.counted).not.toContain(clip.id);
    expect(await watch(user, clip)).toMatchObject({ counted: true });
    expect((await open(user)).counted).toContain(clip.id);
  });

  it('pays once for one clip in two places, and for one video with a new file', async () => {
    const user = await paidPerson();
    const clip = await video('launches');
    const same = await video('members', clip.youtube_id);
    await watch(user, clip);
    expect((await open(user)).reward!.paid).toEqual(expect.arrayContaining([clip.id, same.id]));
    expect(await play(user, same, [0, 1], true)).toMatchObject({
      watched: true,
      reward: { given: 0 }
    });

    const renewed = (
      await harness.root<{ id: number; version: number }>(
        `select id, version from private.save_knowledge_video($1, 'launches', 'newfile0001', $2, null, null)`,
        [clip.id, LONG]
      )
    )[0]!;
    expect(await play(user, clip, [0, 5])).toBeNull();
    expect(await play(user, renewed, [])).toMatchObject({ left: 90, watched: false });
    await later(user);
    expect(await play(user, renewed, [0, LONG], true)).toMatchObject({
      watched: true,
      reward: { given: 0 }
    });
    // Removed and added again: a new row of the atlas, the same clip.
    await harness.root('delete from public.knowledge_videos where id = $1', [same.id]);
    const again = await video('members', clip.youtube_id);
    expect((await play(user, again, [], true))!.reward!.given).toBe(0);
    expect(await bonus(user)).toBe(20);
  });

  it('refuses what is not a video of the atlas now, and what is not a list of spans', async () => {
    const user = await paidPerson();
    const empty = await video();
    await harness.root(
      `select private.save_knowledge_video($1, 'launches', null, null, null, null)`,
      [empty.id]
    );
    expect(await play(user, empty, [0, 10], true)).toBeNull();
    const clip = await video();
    await expect(play(user, clip, [1])).rejects.toThrow('INVALID_INPUT');
    await expect(play(user, clip, [5, null as unknown as number])).rejects.toThrow('INVALID_INPUT');
    expect(await play(user, clip, [50, 20])).toMatchObject({ left: 90 });
    await expect(harness.asUser(null, 'select public.knowledge_atlas_open()')).rejects.toThrow(
      'Authentication required'
    );
  });
});

describe('who is paid', () => {
  it('says nothing of чарунки to a person without a tariff, and pays when they have one', async () => {
    const user = await person();
    const clip = await video();
    const second = await video('members');
    const done = await watch(user, clip);
    await watch(user, second);
    expect(done).toMatchObject({ watched: true, reward: null });
    expect(JSON.stringify(done)).not.toMatch(/cells|credits/);
    expect((await open(user)).reward).toBeNull();
    expect(await bonus(user)).toBe(0);

    await tariff(user, await space(user));
    const first = await open(user);
    expect(first.reward).toMatchObject({ given: 40, credits: { bonus: 40 } });
    expect((await open(user)).reward).toMatchObject({ given: 0, credits: null });
    expect(await bonus(user)).toBe(40);
  });

  it('counts the people the web shows чарунки to', async () => {
    const cells = async (user: string) => (await open(user)).reward?.cells ?? null;
    const member = await person();
    const owner = await paidPerson();
    const [{ id: team }] = (await harness.root<{ id: string }>(
      'select id from public.teams where owner_id = $1',
      [owner]
    )) as [{ id: string }];
    expect(await cells(member)).toBeNull();
    await harness.root(
      `insert into public.team_members (team_id, user_id, base_role) values ($1, $2, 'viewer')`,
      [team, member]
    );
    expect(await cells(member)).toBe(20);
    await harness.root(
      `update public.space_tariffs set revoked_at = now() - interval '1 minute' where team_id = $1`,
      [team]
    );
    expect(await cells(member)).toBeNull();
    expect(await cells(owner)).toBeNull();

    const waiting = await person();
    await tariff(waiting, null);
    expect(await cells(waiting)).toBe(20);
    const late = await person();
    await tariff(late, await space(late), -3);
    expect(await cells(late)).toBe(20);
    const ended = await person();
    await tariff(ended, await space(ended), -4);
    expect(await cells(ended)).toBeNull();
    const admin = await person();
    await harness.root('insert into public.admin_users (user_id) values ($1)', [admin]);
    expect(await cells(admin)).toBe(20);
  });

  it('spends the day before the bonus, and the bonus outlives the day', async () => {
    const user = await paidPerson();
    await watch(user, await video());
    const balance = async () =>
      (
        await harness.root<{ c: Balance }>('select private.ai_credits_snapshot($1) as c', [user])
      )[0]!.c;
    const { daily } = await balance();
    expect(daily).toBeGreaterThan(0);
    await harness.root(
      `insert into private.ai_budget_months (month, limit_usd)
       values (private.ai_month_of(private.kyiv_today()), 100)
       on conflict (month) do update set limit_usd = 100`
    );
    const spend = (key: string, amount: number) =>
      harness.root(
        `select public.service_ai_credit_debit($1, $2, 'launch_assistant', $3,
           (select price_version from private.ai_settings where id), null, 0.001)`,
        [user, key, amount]
      );
    await spend('launch_assistant:day-0001', daily);
    expect(await balance()).toMatchObject({ daily: 0, bonus: 20 });
    await spend('launch_assistant:bonus-0001', 5);
    expect(await balance()).toMatchObject({ daily: 0, bonus: 15 });
    await harness.root(
      'update private.ai_credit_ledger set kyiv_day = kyiv_day - 1 where user_id = $1',
      [user]
    );
    expect(await balance()).toMatchObject({ daily, bonus: 15 });
  });

  it('promises and pays nothing while the reward is off; what was watched is paid after', async () => {
    const user = await paidPerson();
    const clip = await video();
    await harness.root('update private.ai_settings set knowledge_reward_enabled = false');
    try {
      expect(await watch(user, clip)).toMatchObject({ watched: true, reward: null });
      expect((await open(user)).reward).toBeNull();
      expect(await bonus(user)).toBe(0);
    } finally {
      await harness.root(
        'update private.ai_settings set knowledge_reward_enabled = true, knowledge_reward_cells = 7'
      );
    }
    expect((await open(user)).reward).toMatchObject({ cells: 7, given: 7 });
    await harness.root('update private.ai_settings set knowledge_reward_cells = 20');
    expect((await open(user)).reward).toMatchObject({ cells: 20, given: 0 });
  });

  it('keeps the views and the rewards out of reach', async () => {
    const [{ open: reachable }] = (await harness.root<{ open: boolean }>(
      `select bool_or(has_table_privilege(r, t, 'select, insert, update, delete')) as open
       from unnest(array['anon', 'authenticated']) r,
            unnest(array['private.knowledge_video_views', 'private.knowledge_video_rewards']) t`
    )) as [{ open: boolean }];
    expect(reachable).toBe(false);
  });
});
