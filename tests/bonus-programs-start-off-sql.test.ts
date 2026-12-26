import { readFileSync } from 'node:fs';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  applyMigrationsAfter,
  createTeamTestDb,
  createUser,
  type TeamTestDb
} from './support/team-db';

/**
 * 20270405100000: the friend programme and the cells for a watched video start switched off, and
 * one statement turns them on. Off pays nobody and says nothing; what was written before stays.
 */

const BEFORE = '20270405099999';
let harness: TeamTestDb;
let seq = 0;

const value = async <T>(sql: string, params: unknown[] = []) =>
  (await harness.root<{ v: T }>(`select ${sql} as v`, params))[0]!.v;
const programs = (on: boolean) => value('private.set_bonus_programs($1)', [on]);
const switches = async () =>
  (
    await harness.root<Record<string, boolean>>(
      `select s.accruals_enabled as accruals, s.payouts_enabled as payouts,
              a.knowledge_reward_enabled as reward
         from public.referral_settings as s, private.ai_settings as a`
    )
  )[0];

async function person(): Promise<string> {
  seq += 1;
  return createUser(harness, {
    id: `95000000-0000-4000-8000-${String(seq).padStart(12, '0')}`,
    email: `bonus-${seq}@programs.test`
  });
}

/** A person whom `referrer` brought, with a tariff that is paid for today. */
async function broughtAndPaid(referrer: string): Promise<string> {
  const user = await person();
  await harness.root(
    `insert into public.referral_attributions (referred_id, referrer_id, code) values ($1, $2, 'friend')`,
    [user, referrer]
  );
  await harness.root(
    `with tariff as (insert into public.space_tariffs (owner_email, owner_id, plan_code, ends_on)
                     select email, id, 'solo', private.kyiv_today() + 30 from auth.users where id = $1
                     returning id)
     select private.record_tariff_payment(id, 20, private.kyiv_today(), null, null, null) from tariff`,
    [user]
  );
  return user;
}

const accruals = (referrer: string) =>
  value<number>('(select count(*)::int from public.referral_accruals where referrer_id = $1)', [
    referrer
  ]);
const boosts = (user: string) =>
  value<number>('(select count(*)::int from private.ai_credit_boosts where user_id = $1)', [user]);
const atlas = async (user: string) =>
  (
    await harness.asUser<{ r: { reward: null | { cells: number; given: number } } }>(
      user,
      'select public.knowledge_atlas_open() as r'
    )
  )[0]!.r.reward;

let earlier: { referrer: string; user: string };

beforeAll(async () => {
  harness = await createTeamTestDb({ throughMigration: BEFORE });
  const referrer = await person();
  earlier = { referrer, user: await broughtAndPaid(referrer) };
  const applied = await applyMigrationsAfter(harness, BEFORE, '20270405100001');
  expect(applied.map(step => step.file)).toEqual(['20270405100000_bonus_programs_start_off.sql']);
}, 180_000);
afterAll(() => harness.close());

describe('the bonus programmes', () => {
  it('start off, and leave what was written before as it was', async () => {
    expect(await switches()).toEqual({ accruals: false, payouts: false, reward: false });
    expect(await accruals(earlier.referrer)).toBe(1);
    expect(await boosts(earlier.user)).toBe(1);
    const defaults = await harness.root<{ d: string }>(
      `select pg_get_expr(d.adbin, d.adrelid) as d from pg_attrdef d
         join pg_attribute a on a.attrelid = d.adrelid and a.attnum = d.adnum
        where a.attname in ('accruals_enabled', 'payouts_enabled', 'knowledge_reward_enabled')`
    );
    expect(defaults.map(row => row.d)).toEqual(['false', 'false', 'false']);
  });

  it('a payment brings neither a share nor a welcome while they are off, and both once on', async () => {
    const referrer = await person();
    const quiet = await broughtAndPaid(referrer);
    expect([await accruals(referrer), await boosts(quiet)]).toEqual([0, 0]);

    expect(await programs(true)).toEqual({ referral: true, payouts: true, atlasReward: true });
    try {
      expect(await switches()).toEqual({ accruals: true, payouts: true, reward: true });
      const paid = await broughtAndPaid(referrer);
      expect([await accruals(referrer), await boosts(paid)]).toEqual([1, 1]);
    } finally {
      await programs(false);
    }
    // Off again: what was earned stays.
    expect(await accruals(referrer)).toBe(1);
  });

  it('a payout is refused while they are off, though money out is open', async () => {
    await harness.root('update public.referral_settings set cash_open = true');
    try {
      const ask = () =>
        harness.asUser(earlier.referrer, "select public.request_referral_payout('nowhere', 3)");
      await expect(ask()).rejects.toThrow('PAYOUT_DISABLED');
      await programs(true);
      await expect(ask()).rejects.not.toThrow('PAYOUT_DISABLED');
    } finally {
      await programs(false);
      await harness.root('update public.referral_settings set cash_open = false');
    }
  });

  it('a friend’s code is not taken and a spend is refused while they are off', async () => {
    const buyer = await person();
    const code = (
      await harness.asUser<{ c: string }>(earlier.referrer, 'select public.my_referral_code() as c')
    )[0]!.c;
    const check = async () =>
      (
        await harness.asUser<{ r: { ok: boolean; code: string } }>(
          buyer,
          'select public.referral_code_check($1) as r',
          [code]
        )
      )[0]!.r;
    const spend = () =>
      harness.asUser(earlier.referrer, "select public.request_referral_spend(90000, 'plan', null)");
    await harness.root('update public.referral_settings set cash_open = true');
    try {
      expect(await check()).toEqual({ ok: false, code: 'REFERRAL_OFF' });
      await expect(spend()).rejects.toThrow('PAYOUT_DISABLED');
      await programs(true);
      expect(await check()).toMatchObject({ ok: true, code });
      await expect(spend()).rejects.toThrow('REFERRAL_BALANCE_LOW');
    } finally {
      await programs(false);
      await harness.root('update public.referral_settings set cash_open = false');
    }
  });

  it('a watched video promises nothing while they are off and is paid once on', async () => {
    const viewer = earlier.user;
    const clip = await value<number>(
      `(select id from private.save_knowledge_video(null, 'launches', 'bonusclip01', 60, 'Ролик', 'Video'))`
    );
    await harness.root(
      `insert into private.knowledge_video_views (user_id, youtube_id, reached_end, finished_at)
       values ($1, 'bonusclip01', true, now())`,
      [viewer]
    );
    expect(await atlas(viewer)).toBeNull();
    expect(await value('private.ai_bonus_balance($1)', [viewer])).toBe(0);
    await programs(true);
    try {
      expect(await atlas(viewer)).toMatchObject({ cells: 20, given: 20, paid: [clip] });
    } finally {
      await programs(false);
    }
    expect(await atlas(viewer)).toBeNull();
    expect(await value('private.ai_bonus_balance($1)', [viewer])).toBe(20);
  });

  it('tells the web about the friend programme only with paying open', async () => {
    const told = async () => {
      const reply = await value<{ enabled: boolean; referral?: boolean }>('public.billing_open()');
      return [reply.enabled, reply.referral];
    };
    expect(await told()).toEqual([false, undefined]);
    await harness.root('update private.billing_providers set enabled = true where sandbox');
    await harness.root('update private.billing_settings set enabled = true');
    expect(await told()).toEqual([true, false]);
    await programs(true);
    expect(await told()).toEqual([true, true]);
    await programs(false);
  });

  it('is nobody’s to turn from outside', async () => {
    expect(
      await value(
        `(select bool_or(has_function_privilege(r, 'private.set_bonus_programs(boolean)', 'execute'))
            from unnest(array['anon', 'authenticated', 'service_role']) as r)`
      )
    ).toBe(false);
    await expect(value('private.set_bonus_programs(null)')).rejects.toThrow('INVALID_INPUT');
  });

  it('undone, keeps the switches where they are', async () => {
    await harness.root(`create schema if not exists supabase_migrations;`);
    await harness.root(
      'create table if not exists supabase_migrations.schema_migrations (version text, name text)'
    );
    await harness.db.exec(
      readFileSync('supabase/rollback/20270405_bonus_programs_start_off.sql', 'utf8')
    );
    expect(await switches()).toEqual({ accruals: false, payouts: false, reward: false });
    expect(await value(`to_regprocedure('private.set_bonus_programs(boolean)')`)).toBeNull();
    await applyMigrationsAfter(harness, BEFORE, '20270405100001');
    expect(await switches()).toEqual({ accruals: false, payouts: false, reward: false });
  });
});
