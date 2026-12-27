import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createTeamTestDb, createUser, type TeamTestDb } from './support/team-db';

/**
 * Two ways into one wallet: чарунки for a watched video never burn, those of the referral program
 * do, three months after they were given. The day is really moved here, not the last day of a row.
 */

let harness: TeamTestDb;
const VIEWER = '94030000-0000-4000-8000-000000000001';
const LONG = 100;

const one = async <T>(expression: string, params: unknown[] = []): Promise<T> =>
  (await harness.root<{ v: T }>(`select ${expression} as v`, params))[0]!.v;
const balance = () => one<number>('private.ai_bonus_balance($1)', [VIEWER]);
const lasting = () => one<number>('private.ai_bonus_lasting($1)', [VIEWER]);
const referral = (cells: number) =>
  one(`private.ai_grant_bonus_cells($1, $2, 'a partner’s welcome', null, 'partner')`, [
    VIEWER,
    cells
  ]);

async function watch(youtube: string): Promise<number> {
  const [clip] = await harness.root<{ id: number; version: number }>(
    `select id, version from private.save_knowledge_video(null, 'launches', $1, $2, 'Ролик', 'Video')`,
    [youtube, LONG]
  );
  const play = (spans: number[], ended: boolean) =>
    harness.asUser<{ r: { reward: { given: number } } }>(
      VIEWER,
      'select public.knowledge_video_played($1, $2, $3::integer[], $4) as r',
      [clip!.id, clip!.version, spans, ended]
    );
  await play([0, 50], false);
  await harness.root(
    `update private.knowledge_video_views set started_at = started_at - interval '100 s'
      where user_id = $1`,
    [VIEWER]
  );
  return (await play([50, LONG], true))[0]!.r.reward.given;
}

/** Runs `body` as if `days` more had passed. */
async function inDays(days: number, body: () => Promise<void>) {
  const today = await one<string>(
    `pg_get_functiondef('private.kyiv_today(timestamptz)'::regprocedure)`
  );
  const later = today.replace(/\bp_at\b(?=\s+at time zone)/u, `(p_at + interval '${days} days')`);
  expect(later).not.toBe(today);
  await harness.root(later);
  try {
    await body();
  } finally {
    await harness.root(today);
  }
}

beforeAll(async () => {
  harness = await createTeamTestDb();
  await createUser(harness, { id: VIEWER, email: 'viewer@watched.test' });
  await harness.root(
    `insert into public.space_tariffs (owner_email, owner_id, plan_code, ends_on)
     select email, id, 'solo', private.kyiv_today() + 365 from auth.users where id = $1`,
    [VIEWER]
  );
  await harness.root('select private.set_bonus_programs(true)');
  await harness.root('update public.referral_settings set cash_open = true');
}, 120_000);
afterAll(() => harness.close());

describe('чарунки for a watched video beside those that burn', () => {
  it('stay after three months, when the referral ones are gone, spent before them or not', async () => {
    expect(await watch('stay0000001')).toBe(20);
    await referral(60);
    expect(await balance()).toBe(80);

    await inDays(80, async () => expect(await balance()).toBe(80));
    await inDays(100, async () => {
      expect(await balance()).toBe(20);
      expect(await lasting()).toBe(20);
      // A video that is watched while the program is open and the old ones have burnt adds up too.
      expect(await watch('stay0000002')).toBe(20);
      expect(await balance()).toBe(40);
    });

    // Spending takes what burns first: the watched ones are whole afterwards.
    await harness.root(
      `insert into private.ai_credit_grants (user_id, daily_grant) values ($1, 0)
       on conflict (user_id) do update set daily_grant = 0`,
      [VIEWER]
    );
    await harness.root(
      `select public.service_ai_credit_debit($1, 'launch_assistant:watched-000001', 'launch_assistant',
              50, (select price_version from private.ai_settings), null, 0.001)`,
      [VIEWER]
    );
    expect(await balance()).toBe(50);
    await inDays(100, async () => expect(await balance()).toBe(40));
    await inDays(4000, async () => expect(await balance()).toBe(40));
  });

  it('cannot be given a last day, by the atlas or by hand', async () => {
    const rows = await harness.root<{ expires_on: string | null }>(
      `select expires_on from private.ai_credit_bonuses where user_id = $1 and note like 'atlas video %'`,
      [VIEWER]
    );
    expect(rows).toEqual([{ expires_on: null }, { expires_on: null }]);
    await expect(
      harness.root(
        `update private.ai_credit_bonuses set expires_on = private.kyiv_today() + 90
          where user_id = $1 and note like 'atlas video %'`,
        [VIEWER]
      )
    ).rejects.toThrow(/ai_credit_bonuses_watched_stay_check/);
  });
});
