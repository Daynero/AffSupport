import { execFile } from 'node:child_process';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { assertDisposablePostgresContainer } from './support/disposable-postgres.js';

/**
 * 20270402100000: a person of support and the bot never both answer one question, even when they do
 * it in the same second. Every decision is taken under the lock of the conversation's row, and that
 * can only be shown with two sessions, which PGlite's single backend cannot give: here each
 * statement is its own psql in the disposable database. One session holds its transaction open
 * while the other one arrives.
 */
const container = process.env.SOTY_PROCESS_POSTGRES_CONTAINER;
const FIRST_CHAT = 910_000_000;
let chat = FIRST_CHAT;
let update = 910_000_000;

async function sql(statement: string, timeout = 30_000): Promise<string> {
  assertDisposablePostgresContainer(container);
  return new Promise((resolve, reject) => {
    const child = execFile(
      'docker',
      [
        'exec',
        '-i',
        container,
        'psql',
        '-X',
        '-qAt',
        '-v',
        'ON_ERROR_STOP=1',
        '-U',
        'supabase_admin',
        '-d',
        'postgres'
      ],
      { timeout, maxBuffer: 1024 * 1024 },
      (error, stdout, stderr) =>
        error ? reject(new Error(stderr.slice(-1500))) : resolve(stdout.trim())
    );
    child.stdin!.end(statement);
  });
}
/** What the statement gave; pg_sleep and a null give an empty line. */
const said = (output: string) => output.split('\n').find(line => line !== '') ?? '';
/** Do it and keep the transaction open: the other session meets the lock. */
const held = (statement: string, seconds = 2) =>
  sql(`begin; ${statement} select pg_sleep(${seconds}); commit;`).then(said);
const late = (statement: string, seconds = 0.7) =>
  sql(`select pg_sleep(${seconds}); ${statement}`).then(said);

const receive = (chatId: number, updateId: number) =>
  `select private.support_receive(${updateId}, ${chatId}, 1, 'Olia', 'uk', 'text', 'How?', null, null,
     '{"uk":{"greeting":"GREETING","ack":"ACK"},"en":{}}');`;
const humanReply = (chatId: number) =>
  `select private.support_human_reply(${(update += 1)}, -100500, ${chatId}, 7, 'Roman', 'Hello');`;
const take = (id: string, chatId: number) =>
  `select private.support_desk_action(${(update += 1)}, '${id}', ${chatId}, 'take', 'Roman', 'H', 'H');`;
const next = (id: string) => `select private.support_outbox_claim('${id}');`;
const sendAll = (id: string) =>
  sql(`do $$ declare item jsonb; begin
    loop
      item := private.support_outbox_claim('${id}');
      exit when item is null;
      perform private.support_outbox_done((item->>'id')::bigint, 'sent', 1);
    end loop;
  end $$;`);
const answerState = (id: string) =>
  sql(
    `select coalesce(string_agg(state, ','), 'none') from private.support_outbox where conversation_id = '${id}' and is_answer;`
  );

/** A question whose countdown is over, with everything said so far already sent. */
async function question(): Promise<{ id: string; chatId: number }> {
  const chatId = (chat += 1);
  const got = JSON.parse(said(await sql(receive(chatId, (update += 1))))) as {
    conversation: string;
  };
  await sql(`select private.support_topic_made('${got.conversation}', ${chatId});`);
  await sendAll(got.conversation);
  return { id: got.conversation, chatId };
}
const claimOf = async (id: string) =>
  (JSON.parse(said(await sql(`select private.support_claim('${id}');`))) as { claim: string })
    .claim;
const answer = (id: string, claim: string) =>
  `select private.support_answer('${id}', '${claim}', 'ANSWER', 'answer', null);`;
/** The bot's answer is written and waits to be sent. */
async function answered() {
  const open = await question();
  expect(said(await sql(answer(open.id, await claimOf(open.id))))).toBe('queued');
  return open;
}

describe.skipIf(!container)(
  '20270402100000 support and the bot in the same second [needs: disposable PostgreSQL]',
  () => {
    beforeAll(async () => {
      // Always working hours and no wait: these tests are about the lock, not about the clock.
      await sql(`update private.support_settings
        set enabled = true, work_from = '00:00', work_to = '24:00', answer_after_seconds = 0;`);
    }, 60_000);

    afterAll(async () => {
      await sql(`begin;
        update private.support_settings set enabled = false, work_from = '10:00', work_to = '20:00',
          answer_after_seconds = 300;
        delete from private.support_conversations where chat_id > ${FIRST_CHAT};
        delete from private.support_updates where update_id > ${FIRST_CHAT};
        delete from private.support_counters;
        commit;`);
    }, 60_000);

    it('support is answering: the bot finds the conversation taken and its answer is dropped', async () => {
      const { id, chatId } = await answered();
      const [reply, bot] = await Promise.all([held(humanReply(chatId)), late(next(id))]);
      expect(reply).toBe('queued');
      expect(bot).toBe('');
      expect(await answerState(id)).toBe('dropped');
      expect(JSON.parse(said(await sql(next(id))))).toMatchObject({ target: 'user', kind: 'copy' });
    }, 60_000);

    it('the bot is already sending: the reply of support waits its turn and goes second', async () => {
      const { id, chatId } = await answered();
      const [bot, reply] = await Promise.all([held(next(id)), late(humanReply(chatId))]);
      const sending = JSON.parse(bot) as { id: number; body: string };
      expect(sending.body).toBe('ANSWER');
      expect(reply).toBe('queued');
      expect(await answerState(id)).toBe('sending');
      expect(said(await sql(next(id)))).toBe('');
      await sql(`select private.support_outbox_done(${sending.id}, 'sent', 1);`);
      const after = said(
        await sql(`select string_agg(target || ':' || kind, ',' order by id)
          from private.support_outbox where conversation_id = '${id}' and state = 'queued';`)
      );
      expect(after).toBe('user:copy,group:text');
    }, 60_000);

    it('support takes the conversation while the model is thinking: the answer is thrown away', async () => {
      const { id, chatId } = await question();
      const claim = await claimOf(id);
      const [taken, bot] = await Promise.all([held(take(id, chatId)), late(answer(id, claim))]);
      expect(taken).toBe('taken');
      expect(bot).toBe('taken');
      expect(await answerState(id)).toBe('none');
    }, 60_000);

    it('with no pause between them, one of the two always wins whole', async () => {
      for (let round = 0; round < 8; round += 1) {
        const { id, chatId } = await answered();
        const [bot, reply] = (await Promise.all([sql(next(id)), sql(humanReply(chatId))])).map(
          said
        );
        expect(reply).toBe('queued');
        const sending = bot ? (JSON.parse(bot) as { body: string }) : null;
        expect(await answerState(id)).toBe(sending?.body === 'ANSWER' ? 'sending' : 'dropped');
      }
    }, 120_000);

    it('two ticks at once: one takes the question, and one takes the message to send', async () => {
      const { id } = await question();
      const claims = await Promise.all([
        held(`select private.support_claim('${id}');`),
        late(`select private.support_claim('${id}');`)
      ]);
      expect(claims.filter(Boolean)).toHaveLength(1);
      const sent = await answered();
      const items = await Promise.all([held(next(sent.id)), late(next(sent.id))]);
      expect(items.filter(Boolean)).toHaveLength(1);
      expect(said(await sql(next(sent.id)))).toBe('');
    }, 60_000);

    it('Telegram repeats an update before the first one is stored: it is kept once', async () => {
      const chatId = (chat += 1);
      const updateId = (update += 1);
      const [first, second] = await Promise.all([
        held(receive(chatId, updateId)),
        late(receive(chatId, updateId))
      ]);
      expect(JSON.parse(first)).toMatchObject({ outcome: 'counting' });
      expect(JSON.parse(second)).toEqual({ outcome: 'repeat' });
      expect(
        await sql(`select count(*) from private.support_messages as m
          join private.support_conversations as c on c.id = m.conversation_id where c.chat_id = ${chatId};`)
      ).toBe('1');
    }, 60_000);
  }
);
