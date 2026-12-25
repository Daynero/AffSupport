import { readFileSync } from 'node:fs';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { createTeamTestDb, type TeamTestDb } from './support/team-db';

/**
 * 20270402100000: who answers a person who writes to the support bot, and when. Every rule takes the
 * moment as an argument, so nothing here sleeps. The migration needs no other migration, so the
 * database has only the platform's stubs and it.
 */
let db: TeamTestDb;
let update = 0;

type Json = Record<string, unknown>;
const call = async <T = Json>(sql: string, params: unknown[] = []): Promise<T> =>
  (await db.root<{ r: T }>(`select ${sql} as r`, params))[0]!.r;

const CHAT = 700;
const GROUP = -100500;
const THREAD = 55;
/** Kyiv is UTC+2 in January and UTC+3 in July. */
const winter = (time: string, day = '2027-01-12') => `${day}T${time}+02:00`;
const summer = (time: string, day = '2027-07-13') => `${day}T${time}+03:00`;
const plus = (at: string, seconds: number) =>
  new Date(Date.parse(at) + seconds * 1000).toISOString();

const WORDS = JSON.stringify({
  uk: {
    greeting: 'ВІТАННЯ',
    ack: 'ОТРИМАЛИ',
    flood: 'ЗАБАГАТО',
    limit: 'ЛІМІТ',
    limit_later: 'ЛІМІТ ДО {opens}',
    wait_later: 'ЧЕКАЙТЕ ДО {opens}'
  },
  en: {
    greeting: 'HELLO',
    ack: 'GOT IT',
    flood: 'TOO MANY',
    limit: 'LIMIT',
    limit_later: 'L',
    wait_later: 'W'
  }
});
const receive = (
  at: string,
  text = 'Як стиснути відео?',
  over: {
    chat?: number;
    kind?: string;
    sensitive?: string | null;
    updateId?: number;
    lang?: string | null;
  } = {}
) => {
  update += 1;
  return call<{ outcome: string; conversation: string; due_at: string }>(
    `private.support_receive($1,$2,$3,'Оля',$8,$4,$5,null,$6,'${WORDS}',$7)`,
    [
      over.updateId ?? update,
      over.chat ?? CHAT,
      update,
      over.kind ?? 'text',
      text,
      over.sensitive ?? null,
      at,
      over.lang === undefined ? 'uk' : over.lang
    ]
  );
};
interface Claim {
  conversation: string;
  claim: string;
  opens: string | null;
  tries: number;
  messages: { author: string; body: string; fresh: boolean }[];
}
const claim = (at: string) => call<Claim | null>('private.support_claim(null, $1)', [at]);
const answer = (taken: Claim, at: string, handover: string | null = null, text = 'ВІДПОВІДЬ') =>
  call<string>("private.support_answer($1,$2,$3,'answer',$4,$5)", [
    taken.conversation,
    taken.claim,
    text,
    handover,
    at
  ]);
const humanReply = (at: string, updateId = (update += 1)) =>
  call<string>("private.support_human_reply($1,$2,$3,$4,'Роман','Вітаю!',$5)", [
    updateId,
    GROUP,
    THREAD,
    updateId,
    at
  ]);
const desk = (conversation: string, action: string, at: string) =>
  call<string>("private.support_desk_action($1,$2,$3,$4,'Роман','ДОПОМОГЛИ?','HELPED?',$5)", [
    (update += 1),
    conversation,
    THREAD,
    action,
    at
  ]);
const press = (action: string, at: string) =>
  call<string>("private.support_person_action($1,$2,$3,'ПОКЛИКАВ','ВЖЕ','ДОБРЕ',$4)", [
    (update += 1),
    CHAT,
    action,
    at
  ]);
interface Item {
  id: number;
  target: 'user' | 'group';
  kind: string;
  body: string;
  thread_id: number | null;
  tries: number;
}
const nextItem = (at: string) => call<Item | null>('private.support_outbox_claim(null, $1)', [at]);
const done = (id: number, outcome: string, at: string, retryAfter = 0) =>
  call('private.support_outbox_done($1,$2,900,null,$3,$4)', [id, outcome, retryAfter, at]);
/** Send all that is queued, the way the function does, and give back what went where. */
async function sendAll(at: string): Promise<Item[]> {
  const sent: Item[] = [];
  for (;;) {
    const item = await nextItem(at);
    if (!item) return sent;
    if (item.target === 'group' && item.thread_id === null)
      await call(
        'private.support_topic_made((select conversation_id from private.support_outbox where id = $1), $2)',
        [item.id, THREAD]
      );
    await done(item.id, 'sent', at);
    sent.push(item);
  }
}
/** The copy for support goes first; this is the first item for the person. */
async function nextToPerson(at: string): Promise<Item | null> {
  const item = await nextItem(at);
  if (item?.target !== 'group') return item;
  await done(item.id, 'sent', at);
  return nextToPerson(at);
}
const toPerson = (items: Item[]) =>
  items
    .filter(item => item.target === 'user')
    .map(item => (item.kind === 'copy' ? 'КОПІЯ' : item.body));
const conversation = async () =>
  (
    await db.root<Json>('select * from private.support_conversations where chat_id = $1', [CHAT])
  )[0]!;
const timers = (at: string) => call('private.support_timers($1)', [at]);

beforeAll(async () => {
  db = await createTeamTestDb({ throughMigration: '0' });
  await db.db.exec('create schema if not exists private');
  await db.db.exec(readFileSync('supabase/migrations/20270402100000_support_bot.sql', 'utf8'));
}, 60_000);
afterAll(async () => db?.close());
beforeEach(async () => {
  await db.db.exec(`delete from private.support_conversations; delete from private.support_updates;
    delete from private.support_usage; delete from private.support_counters;
    delete from private.support_settings;
    insert into private.support_settings (id, enabled) values (true, true);`);
});

describe('working hours', () => {
  it.each([
    ['09:59:59', 'soon', 8],
    ['10:00:00', 'counting', 300],
    ['19:59:59', 'counting', 300],
    ['20:00:00', 'soon', 8],
    ['03:00:00', 'soon', 8]
  ])('a question at %s is «%s»: answered after %i s', async (time, outcome, seconds) => {
    for (const at of [winter(time), summer(time)]) {
      const got = await receive(at, 'Питання', { chat: Date.parse(at) / 1000 });
      expect(got.outcome).toBe(outcome);
      expect(Date.parse(got.due_at) - Date.parse(at)).toBe(seconds * 1000);
    }
  });

  it('follow the clock of Kyiv on the days it changes', async () => {
    const working = (at: string) => call<boolean>('private.support_working($1)', [at]);
    // 28.03.2027 clocks go forward, 31.10.2027 back; 10:00 is 07:00Z after the first, 08:00Z after the second.
    expect(await working('2027-03-27T07:59:59Z')).toBe(false);
    expect(await working('2027-03-28T06:59:59Z')).toBe(false);
    expect(await working('2027-03-28T07:00:00Z')).toBe(true);
    expect(await working('2027-10-30T07:00:00Z')).toBe(true);
    expect(await working('2027-10-31T07:59:59Z')).toBe(false);
    expect(await working('2027-10-31T08:00:00Z')).toBe(true);
    expect(await working('2027-10-31T18:00:00Z')).toBe(false);
  });

  it('are a setting, like the five minutes', async () => {
    await db.root(
      "update private.support_settings set work_from = '12:00', answer_after_seconds = 60"
    );
    expect((await receive(winter('11:00:00'))).outcome).toBe('soon');
    const got = await receive(winter('12:00:00'), 'Питання', { chat: 701 });
    expect(Date.parse(got.due_at) - Date.parse(winter('12:00:00'))).toBe(60_000);
  });

  it('count working minutes over a night and over a change of clocks', async () => {
    const deadline = async (at: string, minutes: number) =>
      new Date(
        await call<string>('private.support_work_deadline($1, $2)', [at, minutes])
      ).toISOString();
    expect(await deadline(winter('19:30:00'), 120)).toBe(plus(winter('11:30:00', '2027-01-13'), 0));
    expect(await deadline(winter('23:00:00'), 0)).toBe(plus(winter('10:00:00', '2027-01-13'), 0));
    // Saturday evening to Sunday after the clocks went forward: 10:30 is 07:30Z.
    expect(await deadline('2027-03-27T17:30:00Z', 60)).toBe('2027-03-28T07:30:00.000Z');
  });
});

describe('the countdown', () => {
  it('is over after five minutes and not a second earlier; the bot answers once', async () => {
    const at = winter('12:00:00');
    await receive(at);
    expect(toPerson(await sendAll(at))).toEqual(['ВІТАННЯ', 'ОТРИМАЛИ']);
    expect(await claim(plus(at, 299))).toBeNull();
    const taken = await claim(plus(at, 300));
    expect(taken?.messages).toMatchObject([{ author: 'user', fresh: true }]);
    // Another worker, or the same one restarted at once, finds nothing to do.
    expect(await claim(plus(at, 301))).toBeNull();
    expect(await answer(taken!, plus(at, 302))).toBe('queued');
    expect(await answer(taken!, plus(at, 303))).toBe('taken');
    expect(toPerson(await sendAll(plus(at, 304)))).toEqual(['ВІДПОВІДЬ']);
    expect(await claim(plus(at, 3600))).toBeNull();
    expect(await sendAll(plus(at, 3600))).toEqual([]);
  });

  it('that began in working hours ends after them', async () => {
    const at = winter('19:59:30');
    await receive(at);
    await sendAll(at);
    expect(await claim(plus(at, 299))).toBeNull();
    expect(await claim(plus(at, 300))).not.toBeNull();
  });

  it('is one for messages sent in a row, with one answer to all of them', async () => {
    const at = winter('12:00:00');
    const first = await receive(at, 'Не працює');
    const second = await receive(plus(at, 20), 'стискання');
    const third = await receive(plus(at, 280), 'допоможіть');
    expect([second.outcome, third.outcome]).toEqual(['joined', 'joined']);
    expect(third.due_at).toBe(first.due_at);
    expect(toPerson(await sendAll(plus(at, 281)))).toEqual(['ВІТАННЯ', 'ОТРИМАЛИ']);
    const taken = await claim(plus(at, 300));
    expect(taken?.messages.map(message => message.body)).toEqual([
      'Не працює',
      'стискання',
      'допоможіть'
    ]);
    await answer(taken!, plus(at, 301));
    expect(toPerson(await sendAll(plus(at, 301)))).toEqual(['ВІДПОВІДЬ']);
  });

  it('at night waits for the rest of the thought, half a minute at most', async () => {
    const at = winter('23:00:00');
    await receive(at);
    await receive(plus(at, 6), 'ще');
    expect(await claim(plus(at, 13))).toBeNull();
    for (const s of [12, 18, 24]) await receive(plus(at, s), 'ще');
    expect(await claim(plus(at, 29))).toBeNull();
    expect(await claim(plus(at, 30))).not.toBeNull();
  });

  it('starts anew for the next question', async () => {
    const at = winter('12:00:00');
    await receive(at);
    await answer((await claim(plus(at, 300)))!, plus(at, 301));
    await sendAll(plus(at, 301));
    const next = await receive(plus(at, 600), 'А як скачати?');
    expect(next.outcome).toBe('counting');
    expect(Date.parse(next.due_at)).toBe(Date.parse(at) + 900_000);
    const taken = await claim(plus(at, 900));
    expect(taken?.messages.filter(message => message.fresh).map(message => message.body)).toEqual([
      'А як скачати?'
    ]);
  });

  it('outlives a bot that died while answering, and answers once', async () => {
    const at = winter('12:00:00');
    await receive(at);
    await sendAll(at);
    const dead = await claim(plus(at, 300));
    expect(await claim(plus(at, 449))).toBeNull();
    const alive = await claim(plus(at, 450));
    expect(alive?.tries).toBe(2);
    expect(await answer(dead!, plus(at, 451))).toBe('taken');
    expect(await answer(alive!, plus(at, 452))).toBe('queued');
    expect(toPerson(await sendAll(plus(at, 453)))).toEqual(['ВІДПОВІДЬ']);
  });

  it('that kills the function every time ends with a person, and the next one is answered', async () => {
    const at = winter('22:00:00');
    await receive(at, 'Отруйне питання');
    await receive(plus(at, 1), 'Звичайне питання', { chat: 701 });
    let then = plus(at, 60);
    const seen: string[] = [];
    for (let n = 0; n < 12; n += 1) {
      const taken = await claim(then);
      const text = taken?.messages.at(-1)?.body;
      if (text) seen.push(text);
      if (taken && text === 'Звичайне питання') await answer(taken, then);
      then = plus(then, 151);
    }
    expect(seen.filter(text => text === 'Отруйне питання')).toHaveLength(5);
    expect(seen).toContain('Звичайне питання');
    expect(await conversation()).toMatchObject({ needs_human: 'failed', due_at: null });
    // It does not go round again.
    await db.root('update private.support_conversations set thread_id = $1 where chat_id = $2', [
      THREAD,
      CHAT
    ]);
    expect(await desk((await conversation()).id as string, 'close', then)).toBe('closed');
    const told = await db.root<{ body: string }>(
      "select body from private.support_outbox where target = 'group' and body like 'Потрібна людина%'"
    );
    expect(told.map(item => item.body)).toEqual([
      'Потрібна людина: бот не зміг відповісти. Людині про це не сказано.'
    ]);
  });

  it('is not started by thanks; support sees them and nobody has to answer', async () => {
    const at = winter('12:00:00');
    const { conversation: id } = await receive(at);
    await answer((await claim(plus(at, 300)))!, plus(at, 301));
    await sendAll(plus(at, 301));
    const thanks = (then: string) => receive(then, 'Дякую!', { kind: 'thanks' });
    expect((await thanks(plus(at, 400))).outcome).toBe('thanks');
    expect((await sendAll(plus(at, 400))).map(item => [item.target, item.kind])).toEqual([
      ['group', 'copy']
    ]);
    expect(await claim(plus(at, 9000))).toBeNull();
    // Led by a person: no reminder either.
    await humanReply(plus(at, 500));
    await thanks(plus(at, 520));
    expect(await conversation()).toMatchObject({ waiting_since: null, question_from: null });
    // Closed stays closed.
    expect(await desk(id, 'close', plus(at, 600))).toBe('closed');
    expect((await thanks(plus(at, 700))).outcome).toBe('thanks');
    expect((await conversation()).closed_at).not.toBeNull();
  });

  it('that counts down goes on when thanks come after the question', async () => {
    const at = winter('12:00:00');
    await receive(at);
    expect((await receive(plus(at, 10), 'дякую', { kind: 'thanks' })).outcome).toBe('joined');
    expect((await claim(plus(at, 301)))?.messages).toHaveLength(2);
  });

  it('about money stays about money, also when only the model saw it', async () => {
    const at = winter('22:00:00');
    await receive(at, 'Щось дивне');
    await answer((await claim(plus(at, 9)))!, plus(at, 10), 'money', 'ПЕРЕДАВ');
    await receive(plus(at, 60), 'а скільки чекати?');
    const next = (await claim(plus(at, 70)))!;
    expect(next).toMatchObject({ about: 'money' });
    await answer(next, plus(at, 71), 'money', 'ПЕРЕДАВ');
    // «Закрити» does not change what the next words are about.
    await sendAll(plus(at, 72));
    expect(await desk(next.conversation, 'close', plus(at, 80))).toBe('closed');
    await receive(plus(at, 600), 'а коли прийдуть?');
    expect(await claim(plus(at, 610))).toMatchObject({ about: 'money' });
  });

  it('answered with the hand-over text is not told to support twice', async () => {
    const at = winter('12:00:00');
    await receive(at, 'Поверніть гроші', { sensitive: 'money' });
    const taken = (await claim(plus(at, 300)))!;
    await call("private.support_answer($1,$2,'ПЕРЕДАВ','','money',$3)", [
      taken.conversation,
      taken.claim,
      plus(at, 301)
    ]);
    const bodies = (await sendAll(plus(at, 301))).map(item => item.body);
    expect(bodies.filter(body => body.startsWith('Бот відповів'))).toEqual([]);
    expect(bodies).toContain('Потрібна людина: гроші (акаунт не підтверджено).');
  });

  it('is read again when the person wrote more while the model was thinking', async () => {
    const at = winter('23:00:00');
    await receive(at);
    const first = await claim(plus(at, 10));
    await receive(plus(at, 11), 'Мова про MOV');
    expect(await answer(first!, plus(at, 12))).toBe('stale');
    const second = await claim(plus(at, 25));
    expect(second?.messages).toHaveLength(2);
    expect(await answer(second!, plus(at, 26))).toBe('queued');
    expect(toPerson(await sendAll(plus(at, 27)))).toEqual(['ВІТАННЯ', 'ВІДПОВІДЬ']);
  });

  it('survives somebody who never stops writing: the third round is sent, the rest is a new question', async () => {
    const at = winter('23:00:00');
    await receive(at);
    let taken = await claim(plus(at, 40));
    for (const round of [1, 2]) {
      await receive(plus(at, 40 + round * 5), `ще ${round}`);
      expect(await answer(taken!, plus(at, 41 + round * 5))).toBe('stale');
      taken = await claim(plus(at, 42 + round * 5));
    }
    await receive(plus(at, 55), 'останнє');
    expect(await answer(taken!, plus(at, 56))).toBe('queued');
    const rest = await claim(plus(at, 70));
    expect(rest?.messages.filter(message => message.fresh).map(message => message.body)).toEqual([
      'останнє'
    ]);
  });
});

describe('Telegram sends an update again', () => {
  it('and nothing happens twice', async () => {
    const at = winter('12:00:00');
    await receive(at, 'Питання', { updateId: 9001 });
    expect(await receive(plus(at, 5), 'Питання', { updateId: 9001 })).toEqual({
      outcome: 'repeat'
    });
    const items = await sendAll(plus(at, 6));
    expect(items.map(item => [item.target, item.kind])).toEqual([
      ['group', 'copy'],
      ['user', 'text'],
      ['user', 'text'],
      ['group', 'text']
    ]);
    expect(await humanReply(plus(at, 60), 9002)).toBe('queued');
    expect(await humanReply(plus(at, 61), 9002)).toBe('repeat');
    expect(toPerson(await sendAll(plus(at, 62)))).toEqual(['КОПІЯ']);
  });
});

describe('a person of support', () => {
  it('who answers at 4:59 is the only one who answers', async () => {
    const at = winter('12:00:00');
    await receive(at);
    await sendAll(at);
    expect(await humanReply(plus(at, 299))).toBe('queued');
    expect(await claim(plus(at, 300))).toBeNull();
    expect(toPerson(await sendAll(plus(at, 300)))).toEqual(['КОПІЯ']);
    expect(await claim(plus(at, 7200))).toBeNull();
  });

  it('who answers while the model is thinking wins', async () => {
    const at = winter('12:00:00');
    await receive(at);
    await sendAll(at);
    const taken = await claim(plus(at, 300));
    await humanReply(plus(at, 303));
    expect(await answer(taken!, plus(at, 304))).toBe('taken');
    expect(toPerson(await sendAll(plus(at, 305)))).toEqual(['КОПІЯ']);
  });

  it('who answers when the bot’s answer is queued and not sent wins too', async () => {
    const at = winter('12:00:00');
    await receive(at);
    await sendAll(at);
    expect(await answer((await claim(plus(at, 300)))!, plus(at, 301))).toBe('queued');
    await humanReply(plus(at, 302));
    expect(toPerson(await sendAll(plus(at, 303)))).toEqual(['КОПІЯ']);
  });

  it('who presses «Беру» silences the bot until «Закрити»', async () => {
    const at = winter('12:00:00');
    const { conversation: id } = await receive(at);
    await sendAll(at);
    expect(await desk(id, 'take', plus(at, 100))).toBe('taken');
    expect(await claim(plus(at, 300))).toBeNull();
    expect((await receive(plus(at, 400), 'Ще питання')).outcome).toBe('human');
    expect(await claim(plus(at, 3000))).toBeNull();
    expect(toPerson(await sendAll(plus(at, 400)))).toEqual([]);
    await humanReply(plus(at, 3050));
    expect(toPerson(await sendAll(plus(at, 3050)))).toEqual(['КОПІЯ']);
    expect(await desk(id, 'close', plus(at, 3100))).toBe('closed');
    expect(await desk(id, 'close', plus(at, 3101))).toBe('already');
    expect(toPerson(await sendAll(plus(at, 3102)))).toEqual(['ДОПОМОГЛИ?']);
    expect((await receive(plus(at, 3200), 'Нове питання')).outcome).toBe('counting');
    expect(await claim(plus(at, 3500))).not.toBeNull();
  });

  it('is called again by «Ні» after closing, even within the hour', async () => {
    const at = winter('12:00:00');
    const { conversation: id } = await receive(at);
    await sendAll(at);
    expect(await press('asked', plus(at, 60))).toBe('called');
    expect(await press('asked', plus(at, 200))).toBe('already');
    await humanReply(plus(at, 300));
    await desk(id, 'close', plus(at, 600));
    await sendAll(plus(at, 600));
    expect(await press('not_helped', plus(at, 700))).toBe('called');
    expect(await conversation()).toMatchObject({ needs_human: 'not_helped', closed_at: null });
    expect(toPerson(await sendAll(plus(at, 700)))).toEqual(['ПОКЛИКАВ']);
  });

  it('cannot be impersonated by a button of another topic', async () => {
    const { conversation: id } = await receive(winter('12:00:00'));
    await sendAll(winter('12:00:00'));
    await db.root('update private.support_conversations set thread_id = 77 where id = $1', [id]);
    expect(await desk(id, 'take', winter('12:01:00'))).toBe('foreign');
  });

  it('who took it and left: a reminder in half an hour of work, the bot again in two', async () => {
    const at = winter('19:00:00');
    const { conversation: id } = await receive(at);
    await sendAll(at);
    await desk(id, 'take', plus(at, 60));
    await sendAll(plus(at, 60));
    await timers(plus(at, 60 + 29 * 60));
    expect(await sendAll(plus(at, 60 + 29 * 60))).toEqual([]);
    await timers(plus(at, 61 + 30 * 60));
    expect((await sendAll(plus(at, 61 + 30 * 60))).map(item => item.body)).toEqual([
      'Людина чекає відповіді з 12.01 19:01.'
    ]);
    // 59 working minutes tonight, 61 tomorrow from ten.
    await timers(winter('11:00:59', '2027-01-13'));
    expect(await claim(winter('11:00:59', '2027-01-13'))).toBeNull();
    await timers(winter('11:01:01', '2027-01-13'));
    const back = await claim(winter('11:01:01', '2027-01-13'));
    expect(back?.messages.filter(message => message.fresh)).toHaveLength(1);
  });

  it('who has answered is not reminded and does not lose the conversation', async () => {
    const at = winter('12:00:00');
    await receive(at);
    await sendAll(at);
    await humanReply(plus(at, 60));
    await sendAll(plus(at, 60));
    await timers(plus(at, 7 * 3600));
    expect(await sendAll(plus(at, 7 * 3600))).toEqual([]);
    expect(await conversation()).toMatchObject({ mode: 'human' });
  });

  it('answered once and closed over a new question: the bot answers the new one', async () => {
    const at = winter('12:00:00');
    const { conversation: id } = await receive(at);
    await sendAll(at);
    expect(await humanReply(plus(at, 60))).toBe('queued');
    await receive(plus(at, 600), 'А як додати людину?');
    await sendAll(plus(at, 600));
    expect(await desk(id, 'close', plus(at, 660))).toBe('to_bot');
    await answer((await claim(plus(at, 661)))!, plus(at, 662));
    expect(toPerson(await sendAll(plus(at, 662)))).toEqual(['ВІДПОВІДЬ']);
    expect(await desk(id, 'close', plus(at, 700))).toBe('closed');
  });

  it('who answered and forgot «Закрити»: a day later the bot answers again', async () => {
    const at = winter('12:00:00');
    await receive(at);
    await sendAll(at);
    expect(await humanReply(plus(at, 60))).toBe('queued');
    await sendAll(plus(at, 60));
    await timers(plus(at, 86400));
    expect(await conversation()).toMatchObject({ mode: 'human', closed_at: null });
    await timers(plus(at, 86400 + 120));
    expect(await conversation()).toMatchObject({ mode: 'bot', taken_by: null });
    expect(toPerson(await sendAll(plus(at, 86400 + 120)))).toEqual([]);
    expect((await receive(plus(at, 86400 + 600), 'Як стиснути?')).outcome).toBe('counting');
  });

  it('who spoke of money is not handed back to the bot by a quiet day', async () => {
    const at = winter('12:00:00');
    await receive(at, 'Поверніть гроші', { sensitive: 'money' });
    await sendAll(at);
    expect(await humanReply(plus(at, 60))).toBe('queued');
    await sendAll(plus(at, 60));
    await timers(plus(at, 6 * 86400));
    expect(await conversation()).toMatchObject({ mode: 'human', closed_at: null });
    await timers(plus(at, 7 * 86400 + 120));
    expect(await conversation()).toMatchObject({ mode: 'bot' });
  });

  it('who pressed «Беру» or «Закрити» while the answer failed to go learns of it', async () => {
    for (const action of ['take', 'close']) {
      const at = winter('12:00:00', action === 'take' ? '2027-01-12' : '2027-01-14');
      const { conversation: id } = await receive(at);
      await sendAll(at);
      await answer((await claim(plus(at, 300)))!, plus(at, 301));
      const item = (await nextToPerson(plus(at, 301)))!;
      await desk(id, action, plus(at, 302));
      await done(item.id, 'retry', plus(at, 303));
      const told = await sendAll(plus(at, 400));
      expect(toPerson(told)).not.toContain('ВІДПОВІДЬ');
      expect(told.map(entry => entry.body)).toContain(
        'Відповідь бота не дійшла до людини. Потрібна людина.'
      );
      expect(await conversation()).toMatchObject({ closed_at: null, needs_human: 'failed' });
      await db.db.exec('delete from private.support_conversations');
    }
  });

  it('whose reply may not have arrived is reminded, and nothing closes', async () => {
    const at = winter('12:00:00');
    await receive(at);
    await sendAll(at);
    await humanReply(plus(at, 60));
    await done((await nextItem(plus(at, 60)))!.id, 'unknown', plus(at, 76));
    expect(await conversation()).toMatchObject({ mode: 'human' });
    expect((await conversation()).waiting_since).not.toBeNull();
    // The second one came through.
    await humanReply(plus(at, 90));
    await sendAll(plus(at, 90));
    expect(await conversation()).toMatchObject({ waiting_since: null, release_at: null });
  });

  it.each(['take', 'close'])(
    'who presses «%s» over an unsent answer keeps the question open',
    async action => {
      const at = winter('12:00:00');
      const { conversation: id } = await receive(at);
      await sendAll(at);
      await answer((await claim(plus(at, 300)))!, plus(at, 301));
      expect(await desk(id, action, plus(at, 302))).toBe(action === 'take' ? 'taken' : 'to_bot');
      expect((await conversation()).question_from).not.toBeNull();
      if (action === 'close') {
        expect((await claim(plus(at, 303)))?.messages.filter(item => item.fresh)).toHaveLength(1);
      } else expect((await conversation()).waiting_since).not.toBeNull();
    }
  );

  it('who has a question open is not taken for somebody who forgot', async () => {
    const at = winter('12:00:00');
    await db.root('update private.support_settings set release_after_minutes = null');
    const { conversation: id } = await receive(at);
    await sendAll(at);
    await desk(id, 'take', plus(at, 60));
    await timers(plus(at, 2 * 86400));
    expect(await conversation()).toMatchObject({ mode: 'human', closed_at: null });
  });

  it('who takes an old conversation without a question has a day for it', async () => {
    const at = winter('12:00:00');
    const { conversation: id } = await receive(at);
    await answer((await claim(plus(at, 300)))!, plus(at, 301));
    await sendAll(plus(at, 301));
    await desk(id, 'take', plus(at, 2 * 86400));
    await timers(plus(at, 2 * 86400 + 60));
    expect(await conversation()).toMatchObject({ mode: 'human', closed_at: null });
  });

  it('is not taken from the conversation when the return is switched off', async () => {
    await db.root('update private.support_settings set release_after_minutes = null');
    const at = winter('12:00:00');
    const { conversation: id } = await receive(at);
    await sendAll(at);
    expect(await desk(id, 'take', plus(at, 10))).toBe('taken');
    await timers(winter('19:00:00', '2027-01-20'));
    expect(await conversation()).toMatchObject({ mode: 'human' });
  });
});

describe('nobody is left without a word', () => {
  it('taken after the hand-over and forgotten: it waits for a person again, and says for what', async () => {
    const at = winter('12:00:00');
    const { conversation: id } = await receive(at, 'Поверніть гроші', { sensitive: 'money' });
    await answer((await claim(plus(at, 300)))!, plus(at, 301), 'money', 'ПЕРЕДАВ');
    await sendAll(plus(at, 301));
    await desk(id, 'take', plus(at, 360));
    await sendAll(plus(at, 360));
    const released = plus(at, 361 + 7200);
    await timers(released);
    expect((await sendAll(released)).map(item => item.body)).toContain(
      'Довго нема відповіді людині. Бот її не дасть. Потрібна людина: гроші (акаунт не підтверджено).'
    );
    const row = await conversation();
    expect(row).toMatchObject({ mode: 'bot', needs_human: 'money', due_at: null });
    expect(row.waiting_since).not.toBeNull();
    await timers(plus(released, 1801));
    expect((await sendAll(plus(released, 1801))).map(item => item.body)).toEqual([
      expect.stringMatching(/^Людина чекає відповіді з 12\.01 12:06/u)
    ]);
  });

  it('is reminded of every morning, and support learns when the month is over', async () => {
    const at = winter('12:00:00');
    await receive(at, 'Поверніть гроші', { sensitive: 'money' });
    await answer((await claim(plus(at, 300)))!, plus(at, 301), 'money', 'ПЕРЕДАВ');
    await sendAll(plus(at, 301));
    const reminders: string[] = [];
    for (let day = 0; day < 32; day += 1)
      for (const hour of [1, 9, 22]) {
        const then = plus(at, day * 86400 + (hour + 2) * 3600);
        await timers(then);
        reminders.push(...(await sendAll(then)).map(item => item.body));
      }
    const waits = reminders.filter(body => body.startsWith('Людина чекає'));
    expect(waits.length).toBeGreaterThanOrEqual(29);
    expect(waits.length).toBeLessThanOrEqual(31);
    expect(reminders.at(-1)).toBe('Місяць без руху, закрито. Людина відповіді не отримала.');
  });

  it('an older «works now» does not close a question that waits for support', async () => {
    const at = winter('22:00:00');
    await receive(at, 'Як встановити?');
    await answer((await claim(plus(at, 9)))!, plus(at, 10));
    await receive(plus(at, 600), 'Поверніть гроші', { sensitive: 'money' });
    await answer((await claim(plus(at, 609)))!, plus(at, 610), 'money', 'ПЕРЕДАВ');
    await sendAll(plus(at, 610));
    expect(await press('worked', plus(at, 1200))).toBe('noted');
    expect((await sendAll(plus(at, 1200))).map(item => item.body)).toEqual([
      expect.stringContaining('запрацювало')
    ]);
    expect(await conversation()).toMatchObject({ closed_at: null, needs_human: 'money' });
    await timers(winter('10:00:00', '2027-01-13'));
    expect(await sendAll(winter('10:00:00', '2027-01-13'))).toHaveLength(1);
  });

  it('in the evening hears once that support answers in the morning', async () => {
    const at = winter('12:00:00');
    await receive(at);
    await humanReply(plus(at, 60));
    await sendAll(plus(at, 60));
    // Support has just been talking: the bot does not step in.
    await humanReply(winter('19:58:00'));
    await sendAll(winter('19:58:00'));
    expect((await receive(winter('20:05:00'), 'ще')).outcome).toBe('human');
    expect(toPerson(await sendAll(winter('20:05:00')))).toEqual([]);
    await humanReply(winter('20:06:00'));
    await sendAll(winter('20:06:00'));
    expect((await receive(winter('23:00:00'), 'нове питання')).outcome).toBe('human');
    expect((await receive(winter('23:01:00'), 'і ще')).outcome).toBe('human');
    expect(toPerson(await sendAll(winter('23:01:00')))).toEqual(['ЧЕКАЙТЕ ДО 10:00']);
  });

  it('hears of the morning even when an earlier question waits, and again the next evening', async () => {
    const at = winter('12:00:00');
    await receive(at);
    await sendAll(at);
    expect(await humanReply(plus(at, 60))).toBe('queued');
    await receive(winter('19:50:00'), 'без відповіді');
    await sendAll(winter('19:50:00'));
    await receive(winter('21:00:00'), 'нове');
    expect(toPerson(await sendAll(winter('21:00:00')))).toEqual(['ЧЕКАЙТЕ ДО 10:00']);
    // Still the same evening.
    await receive(winter('03:00:00', '2027-01-13'), 'і вночі');
    expect(toPerson(await sendAll(winter('03:00:00', '2027-01-13')))).toEqual([]);
    await receive(winter('20:00:00', '2027-01-13'), 'наступного вечора');
    expect(toPerson(await sendAll(winter('20:00:00', '2027-01-13')))).toEqual(['ЧЕКАЙТЕ ДО 10:00']);
  });

  it('taken and closed without a word, the question goes to the bot too', async () => {
    const at = winter('12:00:00');
    const { conversation: id } = await receive(at);
    await sendAll(at);
    await desk(id, 'take', plus(at, 60));
    expect(await desk(id, 'close', plus(at, 90))).toBe('to_bot');
    await answer((await claim(plus(at, 91)))!, plus(at, 92));
    expect(toPerson(await sendAll(plus(at, 92)))).toEqual(['ВІДПОВІДЬ']);
  });

  it('promised a person and closed without one: is asked, support is told, «Ні» calls again', async () => {
    const at = winter('12:00:00');
    const { conversation: id } = await receive(at, 'Поверніть гроші', { sensitive: 'money' });
    await answer((await claim(plus(at, 300)))!, plus(at, 301), 'money', 'ПЕРЕДАВ');
    await sendAll(plus(at, 301));
    expect(await desk(id, 'close', plus(at, 400))).toBe('closed');
    const items = await sendAll(plus(at, 400));
    expect(toPerson(items)).toEqual(['ДОПОМОГЛИ?']);
    expect(items.filter(item => item.target === 'group').map(item => item.body)).toEqual([
      expect.stringContaining('хоча людина чекала')
    ]);
    expect(await press('not_helped', plus(at, 500))).toBe('called');
  });

  it('closed before anybody answered, the question goes to the bot', async () => {
    const at = winter('12:00:00');
    const { conversation: id } = await receive(at);
    await sendAll(at);
    expect(await desk(id, 'close', plus(at, 60))).toBe('to_bot');
    await answer((await claim(plus(at, 61)))!, plus(at, 62));
    expect(toPerson(await sendAll(plus(at, 62)))).toEqual(['ВІДПОВІДЬ']);
    expect(await desk(id, 'close', plus(at, 90))).toBe('closed');
  });

  it('an answer that may not have arrived keeps support reminded', async () => {
    const at = winter('12:00:00');
    await receive(at);
    await sendAll(at);
    await answer((await claim(plus(at, 300)))!, plus(at, 301));
    await done((await nextItem(plus(at, 301)))!.id, 'unknown', plus(at, 316));
    await sendAll(plus(at, 316));
    expect(await conversation()).toMatchObject({ needs_human: 'failed' });
    await timers(plus(at, 316 + 1801));
    expect((await sendAll(plus(at, 316 + 1801))).map(item => item.body)).toEqual([
      expect.stringMatching(/^Людина чекає/u)
    ]);
  });

  it('what the group could not take waits for days, not for an hour', async () => {
    const at = winter('12:00:00');
    await receive(at);
    let then = at;
    for (let n = 0; n < 30; n += 1) {
      const item = await nextItem(then);
      if (item?.target === 'group') await done(item.id, 'retry', then);
      else if (item) await done(item.id, 'sent', then);
      then = plus(then, 3601);
    }
    expect((await sendAll(then)).filter(item => item.kind === 'copy')).toHaveLength(1);
  });

  it('support that wrote without «Reply» is told that nobody saw it, once', async () => {
    const at = winter('12:00:00');
    const note = (when: string) =>
      call<string>('private.support_desk_note($1, $2)', [THREAD, when]);
    expect(await note(at)).toBe('foreign');
    await receive(at);
    await sendAll(at);
    expect(await note(plus(at, 10))).toBe('told');
    expect(await note(plus(at, 20))).toBe('quiet');
    expect((await sendAll(plus(at, 20))).map(item => item.body)).toEqual([
      expect.stringContaining('Це бачите лише ви')
    ]);
    await answer((await claim(plus(at, 300)))!, plus(at, 301));
    await sendAll(plus(at, 301));
    // The bot has answered: support may be correcting it, so an hour later it is told again.
    expect(await note(plus(at, 3000))).toBe('quiet');
    expect(await note(plus(at, 7200))).toBe('told');
    const { id } = await conversation();
    await desk(id as string, 'close', plus(at, 7300));
    expect(await note(plus(at, 14400))).toBe('quiet');
  });
});

describe('the language of the conversation', () => {
  it('is not changed by a word in Latin letters', async () => {
    const at = winter('12:00:00');
    await receive(at, 'Не стискає');
    await receive(plus(at, 5), 'mkv', { lang: 'en' });
    expect(await conversation()).toMatchObject({ lang: 'uk' });
    await receive(at, 'How to compress?', { lang: 'en', chat: 701 });
    await receive(plus(at, 5), '123', { lang: null, chat: 701 });
    const lang = () =>
      db.root('select lang from private.support_conversations where chat_id = 701');
    expect(await lang()).toEqual([{ lang: 'en' }]);
    await receive(plus(at, 6), 'А українською можна?', { chat: 701 });
    expect(await lang()).toEqual([{ lang: 'uk' }]);
  });

  it('chooses the words the database says', async () => {
    const at = winter('12:00:00');
    await receive(at, 'How to compress?', { lang: 'en' });
    expect(toPerson(await sendAll(at))).toEqual(['HELLO', 'GOT IT']);
  });
});

describe('money, access and lost files', () => {
  it('call a person at once and are answered by the countdown with the hand-over text', async () => {
    const at = winter('12:00:00');
    await receive(at, 'Поверніть гроші', { sensitive: 'money' });
    const card = (await sendAll(at)).find(item => item.body.includes('Потрібна людина'));
    expect(card?.body).toBe(
      'Потрібна людина: гроші (акаунт не підтверджено). О 12:05 відповість бот.'
    );
    const taken = await claim(plus(at, 300));
    // Nobody waits yet, so the bot says it passes the question on, not that it adds to one.
    expect(taken).toMatchObject({ needs_human: null });
    await answer(taken!, plus(at, 301), 'money', 'ПЕРЕДАВ');
    expect(toPerson(await sendAll(plus(at, 301)))).toEqual(['ПЕРЕДАВ']);
    expect(await conversation()).toMatchObject({ mode: 'bot', needs_human: 'money' });
  });

  it('at night are answered at once, and support is reminded when it opens', async () => {
    const at = winter('23:00:00');
    await receive(at, 'Пропала папка', { sensitive: 'files' });
    const taken = await claim(plus(at, 9));
    expect(taken?.opens).toBe('10:00');
    await answer(taken!, plus(at, 10), 'files', 'ЗРАНКУ');
    await sendAll(plus(at, 10));
    await timers(winter('09:59:00', '2027-01-13'));
    expect(await sendAll(winter('09:59:00', '2027-01-13'))).toEqual([]);
    await timers(winter('10:00:00', '2027-01-13'));
    expect((await sendAll(winter('10:00:00', '2027-01-13'))).map(item => item.body)).toEqual([
      'Людина чекає відповіді з 12.01 23:00.'
    ]);
  });
});

describe('sending', () => {
  it('never repeats to the person what may have arrived; tells support instead', async () => {
    const at = winter('23:00:00');
    await receive(at);
    await sendAll(at);
    await answer((await claim(plus(at, 9)))!, plus(at, 9));
    const item = await nextItem(plus(at, 10));
    expect(item?.body).toBe('ВІДПОВІДЬ');
    await done(item!.id, 'unknown', plus(at, 25));
    const after = await sendAll(plus(at, 3600));
    expect(toPerson(after)).toEqual([]);
    expect(after.map(entry => entry.body)).toEqual([
      'Telegram не підтвердив останнє повідомлення людині. Можливо, воно не дійшло.'
    ]);
  });

  it('treats a sender that died the same way, and lets the group have it twice', async () => {
    const at = winter('12:00:00');
    await receive(at);
    const copy = await nextItem(at);
    const greeting = await nextItem(at);
    expect([copy?.target, greeting?.target]).toEqual(['group', 'user']);
    // The first pass only settles what was interrupted; the next one goes on.
    const later = [...(await sendAll(plus(at, 61))), ...(await sendAll(plus(at, 61)))];
    // The greeting is not sent again; the copy for support is, after a pause.
    expect(toPerson(later)).toEqual(['ОТРИМАЛИ']);
    expect((await sendAll(plus(at, 120))).map(item => item.kind)).toContain('copy');
  });

  it('waits as long as Telegram asks, and keeps the order', async () => {
    const at = winter('12:00:00');
    await receive(at);
    const greeting = await nextToPerson(at);
    await done(greeting!.id, 'retry', at, 40);
    expect(toPerson(await sendAll(plus(at, 39)))).toEqual([]);
    expect(toPerson(await sendAll(plus(at, 40)))).toEqual(['ВІТАННЯ', 'ОТРИМАЛИ']);
  });

  it('opens a new topic when somebody deleted the old one', async () => {
    const at = winter('12:00:00');
    await receive(at);
    await sendAll(at);
    await receive(plus(at, 10), 'ще');
    const item = await nextItem(plus(at, 10));
    expect(item?.tries).toBe(1);
    await done(item!.id, 'thread_gone', plus(at, 10));
    const again = await nextItem(plus(at, 10));
    expect(again).toMatchObject({ id: item!.id, thread_id: null, tries: 2 });
    // A group that says so every time is asked with pauses, not seventy times in a row.
    await done(item!.id, 'thread_gone', plus(at, 10));
    expect(await nextItem(plus(at, 24))).toBeNull();
    expect((await nextItem(plus(at, 25)))?.tries).toBe(3);
  });

  it('ends the conversation with somebody who stopped the bot', async () => {
    const at = winter('12:00:00');
    await receive(at);
    const greeting = await nextToPerson(at);
    await done(greeting!.id, 'blocked', at);
    expect(await claim(plus(at, 300))).toBeNull();
    expect((await conversation()).closed_at).not.toBeNull();
  });
});

describe('limits, the switch and what is kept', () => {
  /** Ten questions, each answered. */
  const spendTheDay = async (at: string) => {
    for (let n = 0; n < 10; n += 1) {
      const then = plus(at, n * 400);
      expect((await receive(then, `питання ${n}`)).outcome).toBe('counting');
      await sendAll(then);
      await answer((await claim(plus(then, 300)))!, plus(then, 301));
      await sendAll(plus(then, 301));
    }
    return plus(at, 4000);
  };

  it('ten questions a day with the bot; the next ones go to support and none is lost', async () => {
    const later = await spendTheDay(winter('12:00:00'));
    expect((await receive(later, 'одинадцяте')).outcome).toBe('limited');
    const first = await sendAll(later);
    expect(first.map(item => [item.target, item.kind, item.body])).toEqual([
      ['group', 'copy', ''],
      ['user', 'text', 'ЛІМІТ'],
      ['group', 'text', 'Потрібна людина: денний ліміт бота вичерпано.']
    ]);
    // The person is told once; support gets every word.
    expect((await receive(plus(later, 5), 'і ще')).outcome).toBe('limited');
    expect((await sendAll(plus(later, 5))).map(item => item.kind)).toEqual(['copy']);
    expect(await claim(plus(later, 3000))).toBeNull();
    expect(await conversation()).toMatchObject({ needs_human: 'limit' });
    expect((await receive(winter('00:00:01', '2027-01-13'))).outcome).toBe('soon');
  });

  it('money past the limit is called money', async () => {
    const later = await spendTheDay(winter('12:00:00'));
    await receive(later, 'Поверніть гроші', { sensitive: 'money' });
    expect((await sendAll(later)).map(item => item.body)).toContain(
      'Потрібна людина: гроші (акаунт не підтверджено).'
    );
    expect(await conversation()).toMatchObject({ needs_human: 'money' });
  });

  it('counts a question once, however many pieces it came in', async () => {
    const at = winter('12:00:00');
    await receive(at, 'рядок');
    for (let n = 1; n < 15; n += 1)
      expect((await receive(plus(at, n), `рядок ${n}`)).outcome).toBe('joined');
    const copies = (await sendAll(plus(at, 20))).filter(item => item.kind === 'copy');
    expect(copies).toHaveLength(15);
  });

  it('after support has closed it the limit still leaves nobody unheard', async () => {
    const later = await spendTheDay(winter('12:00:00'));
    const { conversation: id } = await receive(later, 'одинадцяте');
    await humanReply(plus(later, 10));
    await desk(id, 'close', plus(later, 20));
    await sendAll(plus(later, 20));
    expect((await receive(plus(later, 30), 'Ні, ось нова помилка')).outcome).toBe('limited');
    const items = await sendAll(plus(later, 30));
    expect(items.filter(item => item.target === 'group')).toHaveLength(2);
    expect(toPerson(items)).toEqual(['ЛІМІТ']);
    expect(await conversation()).toMatchObject({ closed_at: null, needs_human: 'limit' });
  });

  it('cuts only a flood, and tells support and the person where it cut', async () => {
    const at = winter('12:00:00');
    for (let n = 0; n < 100; n += 1) await receive(plus(at, n / 10), `п${n}`);
    expect((await receive(plus(at, 11), 'зайве')).outcome).toBe('flood');
    const items = await sendAll(plus(at, 12));
    expect(items.filter(item => item.kind === 'copy')).toHaveLength(100);
    expect(items.filter(item => item.body.includes('Решту сьогодні не показую'))).toHaveLength(1);
    expect(toPerson(items).filter(body => body === 'ЗАБАГАТО')).toHaveLength(1);
  });

  it('keeps no word longer than a month, even for somebody who never stops coming back', async () => {
    const at = winter('12:00:00');
    await receive(at, 'січневе');
    await sendAll(at);
    await receive(plus(at, 25 * 86400), 'лютневе');
    await sendAll(plus(at, 25 * 86400));
    await timers(plus(at, 31 * 86400));
    const left = await db.root<{ body: string }>('select body from private.support_messages');
    expect(left.map(row => row.body)).toEqual(['лютневе']);
  });

  it('switched off, it keeps nothing, sends nothing and answers nothing', async () => {
    const at = winter('12:00:00');
    await receive(at);
    await db.root('update private.support_settings set enabled = false');
    expect(await receive(plus(at, 1))).toEqual({ outcome: 'off' });
    expect(await nextItem(plus(at, 1))).toBeNull();
    expect(await claim(plus(at, 400))).toBeNull();
    expect(await humanReply(plus(at, 2))).toBe('off');
    expect(await call('private.support_has_work($1)', [plus(at, 400)])).toBe(false);
  });

  it('is switched off by the migration itself', async () => {
    const source = readFileSync('supabase/migrations/20270402100000_support_bot.sql', 'utf8');
    expect(source).toMatch(/enabled boolean not null default false/u);
    expect(source).toMatch(/insert into private\.support_settings \(id\) values \(true\);/u);
  });

  it('erases the words and the topic a month after the end, and keeps the figures', async () => {
    const at = winter('12:00:00');
    const { conversation: id } = await receive(at);
    await sendAll(at);
    await humanReply(plus(at, 10));
    await desk(id, 'close', plus(at, 20));
    await sendAll(plus(at, 20));
    await timers(plus(at, 29 * 86400));
    expect(await sendAll(plus(at, 29 * 86400))).toEqual([]);
    await timers(plus(at, 31 * 86400));
    expect(await call('(select count(*)::int from private.support_messages)')).toBe(0);
    expect((await sendAll(plus(at, 31 * 86400))).map(item => item.kind)).toEqual(['drop_topic']);
    expect(await call('(select count(*)::int from private.support_conversations)')).toBe(0);
    const days = await db.root<{ name: string }>('select name from public.analytics_support_days');
    expect(days.map(day => day.name)).toEqual(
      expect.arrayContaining(['closed', 'conversations', 'human_replies'])
    );
  });

  it('keeps the topic of somebody who comes back before it is removed', async () => {
    const at = winter('12:00:00');
    const { conversation: id } = await receive(at);
    await sendAll(at);
    await desk(id, 'close', plus(at, 20));
    await sendAll(plus(at, 20));
    await timers(plus(at, 31 * 86400));
    await receive(plus(at, 31 * 86400 + 5));
    expect((await sendAll(plus(at, 31 * 86400 + 5))).map(item => item.kind)).not.toContain(
      'drop_topic'
    );
    expect(await conversation()).toMatchObject({ closed_at: null, thread_id: THREAD });
  });

  it('counts the month’s money from its first day', async () => {
    await receive(winter('12:00:00'));
    const spend = (at: string, usd: number) =>
      call(
        "private.support_record_usage((select id from private.support_conversations), 'm', 'completed', $1, 1, 1, 1, $2)",
        [usd, at]
      );
    await spend('2026-12-31T23:00:00Z', 5);
    await spend('2027-01-02T00:00:00Z', 1.25);
    const taken = await call<{ spent_usd: number }>('private.support_claim(null, $1)', [
      winter('12:05:00')
    ]);
    expect(Number(taken.spent_usd)).toBe(1.25);
  });

  it('is closed to everybody but the service key', async () => {
    const open = await db.root<{ name: string }>(
      `select p.oid::regprocedure::text as name
         from pg_proc p join pg_namespace n on n.oid = p.pronamespace
        where p.proname ~ '^(service_)?support_'
          and (has_function_privilege('anon', p.oid, 'execute')
            or has_function_privilege('authenticated', p.oid, 'execute')
            or (n.nspname = 'private' and has_function_privilege('service_role', p.oid, 'execute')))`
    );
    expect(open).toEqual([]);
    const readable = await db.root(
      `select c.relname from pg_class c join pg_namespace n on n.oid = c.relnamespace
        where c.relname ~ '^(analytics_)?support_' and c.relkind in ('r','v')
          and (has_table_privilege('anon', c.oid, 'select')
            or has_table_privilege('authenticated', c.oid, 'select')
            or has_table_privilege('service_role', c.oid, 'select'))`
    );
    expect(readable).toEqual([]);
  });

  it('shows the CLI no name, chat, topic or word', async () => {
    const columns = await db.root<{ name: string }>(
      `select column_name as name from information_schema.columns
        where table_schema = 'public' and table_name like 'analytics_support_%'`
    );
    expect(columns.length).toBeGreaterThan(10);
    for (const { name } of columns)
      expect(name).not.toMatch(/user|title|chat|thread|body|text|file/u);
  });
});
