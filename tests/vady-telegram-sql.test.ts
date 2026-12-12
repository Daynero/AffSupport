import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { createTeamTestDb, createUser, type TeamTestDb } from './support/team-db';

/**
 * Vady, the owner's channel (20261231996920 and 996930): the notification a listener hears when a
 * finding becomes approved, what the «Звіт» button reads, and the card that follows the status.
 */
let db: TeamTestDb;
let counter = 0;

const ADMIN = '99690000-0000-4000-8000-000000000001';
const SPACE_A = '99691000-0000-4000-8000-00000000000a';
const SPACE_B = '99691000-0000-4000-8000-00000000000b';
const CHAT = 424242;

type Json = Record<string, unknown>;
const call = async <T = Json>(sql: string, params: unknown[] = []): Promise<T> =>
  (await db.root<{ r: T }>(`select ${sql} as r`, params))[0]!.r;

async function finding(
  opts: { status?: string; message?: number | null; shown?: string | null } = {}
): Promise<string> {
  counter += 1;
  const rows = await db.root<{ id: string }>(
    `insert into public.vady_findings (fingerprint, class, cause_key, status, first_seen_at, last_seen_at,
       open_subjects, peak_subjects, teams, evidence_hash, report_hash, owner_line, tg_message_id,
       tg_card_status, status_at, notified_at, notified_subjects)
     values ($1, 'catalog.r2_reconciliation_stuck', $2, $3, now() - interval '1 hour', now(), 3, 3, 2,
       'h', 'h', $4, $5, $6, now(), now(), 3) returning id`,
    [
      `tg-${counter}`,
      `cause_${counter}`,
      opts.status ?? 'new',
      `Рядок ${counter}`,
      opts.message ?? null,
      opts.shown === undefined ? null : opts.shown
    ]
  );
  return rows[0]!.id;
}
const statusOf = async (id: string) =>
  (
    await db.root<{ s: string }>('select status as s from public.vady_findings where id = $1', [id])
  )[0]!.s;
const move = (id: string, to: string, actor = 'owner:admin') =>
  call('private.vady_set_status($1, $2, $3)', [id, to, actor]);

/**
 * Every notification of the channel from now on. `flush()` sends a marker of its own and waits for
 * it: notifications arrive in order, so what was sent before it has arrived, and nothing sleeps.
 */
async function listening(): Promise<{
  heard: string[];
  flush: () => Promise<void>;
  stop: () => Promise<void>;
}> {
  const heard: string[] = [];
  let flushed = 0;
  const stop = await db.db.listen('vady_approved', payload => {
    if (payload !== 'flush') heard.push(payload);
    else flushed += 1;
  });
  const flush = async () => {
    const wanted = flushed + 1;
    await db.db.query("select pg_notify('vady_approved', 'flush')");
    await vi.waitFor(() => expect(flushed).toBeGreaterThanOrEqual(wanted));
  };
  return { heard, flush, stop };
}

beforeAll(async () => {
  db = await createTeamTestDb();
  await createUser(db, { id: ADMIN, email: 'admin@example.test' });
  await db.root('insert into public.admin_users(user_id) values ($1)', [ADMIN]);
  await db.root('set session_replication_role = replica');
  try {
    await db.root(
      `insert into public.teams(id, name, owner_id, storage_backend) values
         ($1, 'Alpha space', $3, 'r2'), ($2, 'Beta space', $3, 'r2')`,
      [SPACE_A, SPACE_B, ADMIN]
    );
  } finally {
    await db.root('set session_replication_role = origin');
  }
}, 300_000);
afterAll(async () => {
  await db?.close();
});
beforeEach(async () => {
  await db.db.exec(`
    delete from private.vady_events where kind <> 'installed';
    delete from public.vady_findings;
    -- Today's summaries are done already: they are tests/vady-digest-sql.test.ts's.
    delete from private.vady_digests;
    insert into private.vady_digests (kind, period, opened_at, done_at, outcome)
      select kind, case kind when 'daily' then local::date else date_trunc('week', local)::date end,
             now(), now(), 'sent'
      from unnest(array['daily', 'weekly']) as kind,
           (select now() at time zone 'Europe/Kyiv' as local) as clock;
    update private.vady_settings set tg_chat_id = null, agent_token_sha256 = null,
      test_requested_at = null, test_claimed_at = null, budget_claimed_at = null;`);
});

describe('the approved notification', () => {
  it('fires once, with the finding id, when a finding becomes approved — from anywhere', async () => {
    const id = await finding();
    const other = await finding({ status: 'later' });
    const { heard, flush, stop } = await listening();
    await move(id, 'approved');
    await move(other, 'approved', 'owner:tg');
    await flush();
    expect(heard.sort()).toEqual([id, other].sort());
    await stop();
  });

  it('fires again when the owner re-approves after another status', async () => {
    const id = await finding({ status: 'approved' });
    const { heard, flush, stop } = await listening();
    await move(id, 'later');
    await move(id, 'approved');
    await flush();
    expect(heard).toEqual([id]);
    await stop();
  });

  it('says nothing for any other transition, for the same status, or for a take', async () => {
    const id = await finding({ status: 'approved' });
    const { heard, flush, stop } = await listening();
    await move(id, 'approved'); // already approved: not even an update
    await move(id, 'in_progress', 'agent:test');
    await move(id, 'fixed');
    await move(id, 'ignored');
    await move(id, 'new');
    await move(id, 'later');
    await db.root(
      "update public.vady_findings set owner_line = 'x', last_seen_at = now() where id = $1",
      [id]
    );
    await db.root("update public.vady_findings set status = 'approved' where status = 'approved'");
    await flush();
    expect(heard).toEqual([]);
    await stop();
  });

  it('is rolled back with the transaction that changed the status', async () => {
    const id = await finding();
    const { heard, flush, stop } = await listening();
    await db.db.exec('begin');
    await db.db.query("update public.vady_findings set status = 'approved' where id = $1", [id]);
    await db.db.exec('rollback');
    await flush();
    expect(heard).toEqual([]);
    await stop();
  });

  it('is a trigger of the table whose function nobody may call', async () => {
    const [trigger] = await db.root<{ definition: string }>(
      `select pg_get_triggerdef(oid) as definition from pg_trigger
       where tgname = 'vady_findings_notify_approved'`
    );
    expect(trigger!.definition).toContain('AFTER UPDATE OF status ON public.vady_findings');
    expect(
      await call<boolean>(
        "has_function_privilege('authenticated', 'private.vady_notify_approved()', 'execute')"
      )
    ).toBe(false);
    const [fn] = await db.root<{ definer: boolean; config: string[] }>(
      `select prosecdef as definer, proconfig as config from pg_proc
       where oid = 'private.vady_notify_approved()'::regprocedure`
    );
    expect(fn!.definer).toBe(true);
    expect(fn!.config).toContain('search_path=""');
  });
});

describe('what «Звіт» reads', () => {
  const report = (chat: number, id: string) =>
    call<Json>('public.service_vady_report($1, $2)', [chat, id]);

  async function withSubjects(id: string) {
    await db.root(
      `insert into public.vady_finding_subjects (finding_id, subject_key, team_id, first_seen_at, last_seen_at, cleared_at)
       values ($1, 'catalog:1', $2, now(), now(), null), ($1, 'catalog:2', $2, now(), now(), null),
              ($1, 'catalog:3', $3, now(), now(), null), ($1, 'catalog:4', $3, now(), now(), now()),
              ($1, 'round:5', null, now(), now(), null)`,
      [id, SPACE_A, SPACE_B]
    );
  }

  it('answers the bound chat with facts, space names and the stored report; no email', async () => {
    const id = await finding({ status: 'approved' });
    await withSubjects(id);
    await db.root(
      `update public.vady_findings set report_json = '{"hypothesis":"h","next_steps":["a"]}', report_model = 'claude-haiku-5-5'
       where id = $1`,
      [id]
    );
    await db.root('update private.vady_settings set tg_chat_id = $1 where id', [CHAT]);
    const answer = await report(CHAT, id);
    expect(answer).toMatchObject({
      ok: true,
      finding_id: id,
      class: 'catalog.r2_reconciliation_stuck',
      status: 'approved',
      open_subjects: 3,
      teams: 2,
      report_model: 'claude-haiku-5-5',
      report_json: { hypothesis: 'h', next_steps: ['a'] },
      // Open catalogs only: the cleared one and the round are not counted.
      catalogs: 3,
      spaces_total: 2,
      spaces: [
        { name: 'Alpha space', count: 2 },
        { name: 'Beta space', count: 1 }
      ]
    });
    expect(JSON.stringify(answer)).not.toContain('@');
  });

  it('refuses a chat that is not the bound one, and an unknown finding', async () => {
    const id = await finding();
    expect(await report(CHAT, id)).toEqual({ ok: false, code: 'VADY_CHAT_FOREIGN' });
    await db.root('update private.vady_settings set tg_chat_id = $1 where id', [CHAT]);
    expect(await report(999, id)).toEqual({ ok: false, code: 'VADY_CHAT_FOREIGN' });
    expect(await report(CHAT, '00000000-0000-4000-8000-000000000001')).toEqual({
      ok: false,
      code: 'VADY_FINDING_NOT_FOUND'
    });
    // A read: the status is where it was.
    expect(await statusOf(id)).toBe('new');
  });

  it('is open to the service role alone', async () => {
    for (const fn of [
      'public.service_vady_report(bigint, uuid)',
      'public.service_vady_card(uuid)',
      'public.service_vady_cards_stale(integer)',
      'public.service_vady_card_done(uuid, text)'
    ]) {
      expect(
        await call<boolean>(`has_function_privilege('service_role', '${fn}', 'execute')`),
        fn
      ).toBe(true);
      for (const role of ['anon', 'authenticated'])
        expect(
          await call<boolean>(`has_function_privilege('${role}', '${fn}', 'execute')`),
          `${role} ${fn}`
        ).toBe(false);
    }
  });
});

describe('the card', () => {
  const connect = () =>
    db.root('update private.vady_settings set tg_chat_id = $1 where id', [CHAT]);
  const stale = () =>
    call<{ chat_id: number | null; cards: Array<Json & { finding_id: string }> }>(
      'public.service_vady_cards_stale(10)'
    );

  it('is stale when the status moved after the message was sent, and fresh once written down', async () => {
    await connect();
    const id = await finding({ status: 'approved', message: 31, shown: 'approved' });
    expect((await stale()).cards).toEqual([]);
    await move(id, 'in_progress', 'agent:test');
    const { chat_id, cards } = await stale();
    expect(Number(chat_id)).toBe(CHAT);
    expect(cards).toHaveLength(1);
    expect(cards[0]).toMatchObject({
      finding_id: id,
      status: 'in_progress',
      card_status: 'approved',
      message_id: 31
    });
    await db.root('select public.service_vady_card_done($1, $2)', [id, 'in_progress']);
    expect((await stale()).cards).toEqual([]);
  });

  it('knows nothing of a finding that was never sent, and nothing without a chat', async () => {
    const id = await finding({ status: 'approved' });
    expect(await call('public.service_vady_card($1)', [id])).toMatchObject({
      ok: false,
      code: 'VADY_NO_CARD'
    });
    const sent = await finding({ status: 'approved', message: 5, shown: 'new' });
    expect(await call('public.service_vady_card($1)', [sent])).toMatchObject({ ok: false });
    expect((await stale()).chat_id).toBeNull();
    await connect();
    expect(await call('public.service_vady_card($1)', [sent])).toMatchObject({
      ok: true,
      message_id: 5,
      card_status: 'new',
      status: 'approved',
      finding_id: sent
    });
    expect((await stale()).cards.map(card => card.finding_id)).toEqual([sent]);
  });

  it('lets a card two days old go, and refuses a status that is not one', async () => {
    await connect();
    const id = await finding({ status: 'fixed', message: 9, shown: 'approved' });
    await db.root(
      "update public.vady_findings set status_at = now() - interval '3 days' where id = $1",
      [id]
    );
    expect((await stale()).cards).toEqual([]);
    await expect(
      db.root('select public.service_vady_card_done($1, $2)', [id, 'bogus'])
    ).rejects.toThrow();
  });

  it('a stale card is owed work: the function is woken for it', async () => {
    await connect();
    const due = () => call<boolean>('private.vady_delivery_due()');
    expect(await due()).toBe(false);
    const id = await finding({ status: 'approved', message: 9, shown: 'approved' });
    expect(await due()).toBe(false);
    await move(id, 'fixed', 'owner:admin');
    expect(await due()).toBe(true);
    await db.root('select public.service_vady_card_done($1, $2)', [id, 'fixed']);
    expect(await due()).toBe(false);
  });

  it('the admin page moves the status as before, and still logs it', async () => {
    const id = await finding({ status: 'approved', message: 9, shown: 'approved' });
    const answer = (
      await db.asUser<{ r: Json }>(ADMIN, 'select public.admin_vady_set_status($1, $2) as r', [
        id,
        'ignored'
      ])
    )[0]!.r;
    expect(answer).toMatchObject({ ok: true, changed: true, status: 'ignored', from: 'approved' });
    const events = await db.root<{ detail: Json }>(
      "select detail from private.vady_events where finding_id = $1 and kind = 'status'",
      [id]
    );
    expect(events.map(event => event.detail)).toEqual([
      expect.objectContaining({ from: 'approved', to: 'ignored', actor: 'owner:admin' })
    ]);
  });
});
