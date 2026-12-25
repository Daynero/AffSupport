/**
 * The support bot's routes and its two loops: answer what is due, send what is queued.
 *
 *   /telegram  Telegram, by the webhook's secret header;
 *   /tick      the database, once a minute when there is work;
 *   /setup     the database, by hand: checks the group, makes the topic «Виплати», sets the webhook.
 *
 * Every decision about who answers and when is the database's (20270402100000_support_bot.sql):
 * this file may die at any line, and the next tick goes on from what the database has.
 */
import { requireNamedWorkerSecret } from '../_shared/auth.ts';
import type { ClaudeClient, UsageRecord } from '../_shared/claude.ts';
import {
  errorResponse,
  jsonResponse,
  mapUnknownError,
  successResponse
} from '../_shared/errors.ts';
import { answer, type Claim } from './assistant.ts';
import {
  calledText,
  DESK_HINT,
  keyboard,
  langOf,
  langOfCode,
  NOT_COPIED,
  isThanks,
  sensitiveOf,
  TEXTS,
  WORDS,
  type ButtonSet,
  type Lang,
  type Sensitive
} from './texts.ts';
import {
  deliveryOf,
  TelegramError,
  type Delivery,
  type TelegramMessage,
  type TelegramTransport,
  type TelegramUpdate
} from './telegram.ts';

export interface OutboxItem {
  id: number;
  conversation: string;
  target: 'user' | 'group';
  kind: 'text' | 'copy' | 'drop_topic';
  chat_id: number;
  thread_id: number | null;
  title: string;
  lang: Lang;
  body: string;
  buttons: ButtonSet;
  from_chat_id: number | null;
  from_message_id: number | null;
  silent: boolean;
  /** This one included. */
  tries: number;
}

export interface SupportRpc {
  receive(input: {
    updateId: number;
    chatId: number;
    messageId: number;
    name: string;
    lang: Lang | null;
    kind: 'start' | 'text' | 'thanks' | 'photo' | 'media';
    text: string;
    fileId: string | null;
    sensitive: Sensitive | null;
    words: typeof WORDS;
  }): Promise<{ outcome: string; conversation?: string; due_at?: string }>;
  claim(conversation: string | null): Promise<Claim | null>;
  recordUsage(conversation: string, entry: UsageRecord): Promise<void>;
  tryLater(conversation: string, claim: string): Promise<void>;
  answer(input: {
    conversation: string;
    claim: string;
    text: string;
    buttons: ButtonSet;
    handover: string | null;
  }): Promise<'queued' | 'stale' | 'taken'>;
  humanReply(input: {
    updateId: number;
    groupId: number;
    threadId: number;
    messageId: number;
    by: string;
    text: string;
  }): Promise<string>;
  deskNote(threadId: number): Promise<string>;
  deskAction(input: {
    updateId: number;
    conversation: string;
    /** Null: Telegram no longer says where an old button is. */
    threadId: number | null;
    action: 'take' | 'close';
    by: string;
    helped: { uk: string; en: string };
  }): Promise<string>;
  personAction(input: {
    updateId: number;
    chatId: number;
    action: 'worked' | 'not_helped' | 'asked';
    called: string;
    already: string;
    solved: string;
  }): Promise<string>;
  outboxClaim(conversation: string | null): Promise<OutboxItem | null>;
  topicMade(conversation: string, threadId: number): Promise<void>;
  outboxDone(input: {
    id: number;
    outcome: Delivery;
    messageId: number | null;
    error: string | null;
    retryAfter: number;
  }): Promise<void>;
  opens(): Promise<string | null>;
  payoutsTopic(threadId: number | null): Promise<number | null>;
}

export interface SupportDeps {
  /** CATALOG_SYNC_SECRET, which the database's cron already holds. */
  secret: string | undefined;
  rpc: SupportRpc;
  /** Null: no bot token or no group, so nothing is sent and the webhook accepts nobody. */
  telegram: {
    transport: TelegramTransport;
    webhookSecret: string;
    botId: number;
    groupId: number;
  } | null;
  client: ClaudeClient | null;
  /** `<project>/functions/v1`, where Telegram is told to call. */
  functionsUrl: string;
  /** Goes on after the response. */
  background(work: Promise<unknown>): void;
  sleep(ms: number): Promise<void>;
  now(): number;
  log(message: string, detail: Record<string, string | number | boolean | null>): void;
}

type Telegram = NonNullable<SupportDeps['telegram']>;

const MAX_BODY = 256 * 1024;
const MAX_PHOTO_BYTES = 4 * 1024 * 1024;
const TOPIC_NAME = 100;
/** After this many refusals the message itself is suspected, not the group. */
const SUSPECT_TRIES = 4;
/** The database waits 150 s for a tick; stop taking new work well before that. */
const TICK_MS = 80_000;
const TICK_WORKERS = 4;
const LONGEST_GATHER_MS = 40_000;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/iu;

const nameOf = (error: unknown): string => (error instanceof Error ? error.message : 'unknown');

// Sending ---------------------------------------------------------------------------------------

async function sendOne(
  item: OutboxItem,
  telegram: Telegram,
  deps: SupportDeps
): Promise<number | null> {
  const { transport, groupId } = telegram;
  if (item.kind === 'drop_topic') {
    if (item.thread_id !== null)
      await transport.deleteTopic({ chatId: groupId, threadId: item.thread_id });
    return null;
  }
  let place = { chatId: item.chat_id, threadId: null as number | null, silent: item.silent };
  if (item.target === 'group') {
    let threadId = item.thread_id;
    if (threadId === null) {
      threadId = await transport.createTopic({
        chatId: groupId,
        name: ((item.tries < SUSPECT_TRIES && item.title.trim()) || 'Без імені').slice(
          0,
          TOPIC_NAME
        )
      });
      await deps.rpc.topicMade(item.conversation, threadId);
      // Only a hint: the conversation goes on without it.
      await transport
        .send({ chatId: groupId, threadId, silent: true, text: DESK_HINT })
        .catch(() => undefined);
    }
    place = { chatId: groupId, threadId, silent: item.silent };
  }
  if (item.kind === 'text')
    return transport.send({
      ...place,
      text: item.body,
      buttons: keyboard(item.buttons, item.lang, item.conversation)
    });
  try {
    return await (item.target === 'group' ? transport.forward : transport.copy)({
      ...place,
      fromChatId: item.from_chat_id as number,
      messageId: item.from_message_id as number
    });
  } catch (error) {
    // Support must learn that something was written, even when Telegram will not copy it. If this line
    // does not go either, the fault is the group's and everything waits for it.
    const outcome = deliveryOf(error, item.target);
    const suspect =
      outcome === 'retry' &&
      error instanceof TelegramError &&
      error.status === 400 &&
      item.tries >= SUSPECT_TRIES;
    if (item.target === 'group' && (outcome === 'refused' || suspect))
      return transport.send({ ...place, text: NOT_COPIED });
    throw error;
  }
}

/** Send what is queued, of one conversation or of all. */
export async function drain(
  deps: SupportDeps,
  conversation: string | null = null,
  until = deps.now() + TICK_MS
): Promise<number> {
  if (!deps.telegram) return 0;
  let sent = 0;
  while (deps.now() < until) {
    const item = await deps.rpc.outboxClaim(conversation);
    if (!item) break;
    let outcome: Delivery = 'sent';
    let messageId: number | null = null;
    let error: string | null = null;
    let retryAfter = 0;
    try {
      messageId = await sendOne(item, deps.telegram, deps);
      sent += 1;
    } catch (thrown) {
      outcome = deliveryOf(thrown, item.target);
      error = nameOf(thrown);
      if (thrown instanceof TelegramError) retryAfter = thrown.retryAfter;
      // A topic already gone is what the removal wanted.
      if (item.kind === 'drop_topic' && outcome === 'thread_gone') outcome = 'sent';
      deps.log('SUPPORT_SEND_FAILED', { target: item.target, kind: item.kind, outcome, error });
    }
    await deps.rpc.outboxDone({ id: item.id, outcome, messageId, error, retryAfter });
  }
  return sent;
}

// Answering -------------------------------------------------------------------------------------

const base64 = (bytes: Uint8Array): string => {
  let binary = '';
  for (let at = 0; at < bytes.length; at += 0x8000)
    binary += String.fromCharCode(...bytes.subarray(at, at + 0x8000));
  return btoa(binary);
};

/** Answer one conversation that is due; false when there is none. */
export async function answerDue(
  deps: SupportDeps,
  conversation: string | null = null
): Promise<boolean> {
  const claim = await deps.rpc.claim(conversation);
  if (!claim) return false;
  const said = await answer(claim, {
    client: deps.client,
    photo: async fileId => {
      const bytes = await deps.telegram?.transport
        .photo({ fileId, maxBytes: MAX_PHOTO_BYTES })
        .catch(() => null);
      return bytes ? base64(bytes) : null;
    },
    record: entry => deps.rpc.recordUsage(claim.conversation, entry)
  });
  if (said === 'later') {
    await deps.rpc.tryLater(claim.conversation, claim.claim);
    return true;
  }
  const outcome = await deps.rpc.answer({
    conversation: claim.conversation,
    claim: claim.claim,
    text: said.text,
    buttons: said.buttons,
    handover: said.handover
  });
  // The person wrote more while the model was thinking: read it all and answer once.
  if (outcome === 'stale') return answerDue(deps, claim.conversation);
  await drain(deps, claim.conversation);
  return true;
}

export async function runTick(deps: SupportDeps): Promise<{ answered: number; sent: number }> {
  if (!deps.telegram) return { answered: 0, sent: 0 };
  const until = deps.now() + TICK_MS;
  const result = { answered: 0, sent: await drain(deps, null, until) };
  const worker = async () => {
    while (deps.now() < until && (await answerDue(deps))) result.answered += 1;
  };
  const done = await Promise.allSettled(Array.from({ length: TICK_WORKERS }, worker));
  for (const one of done)
    if (one.status === 'rejected') deps.log('SUPPORT_ANSWER_FAILED', { error: nameOf(one.reason) });
  result.sent += await drain(deps, null, until);
  return result;
}

// Telegram --------------------------------------------------------------------------------------

/** After the response: send what the message caused, and outside working hours answer it. */
function goOn(deps: SupportDeps, conversation: string, dueAt: string | null): void {
  const work = async () => {
    await drain(deps, conversation);
    if (!dueAt) return;
    const wait = Date.parse(dueAt) - deps.now();
    if (wait > LONGEST_GATHER_MS) return;
    await deps.sleep(Math.max(0, wait) + 250);
    await answerDue(deps, conversation);
  };
  // Whatever fails here is still in the database, and the next tick takes it.
  deps.background(
    work().catch(error => deps.log('SUPPORT_BACKGROUND_FAILED', { error: nameOf(error) }))
  );
}

const fullName = (message: TelegramMessage): string =>
  [message.from?.first_name, message.from?.last_name].filter(Boolean).join(' ');

/** Telegram's own notices (a topic made, a title changed): nobody wrote them. */
const CONTENT = [
  'video',
  'voice',
  'video_note',
  'audio',
  'document',
  'animation',
  'sticker',
  'contact',
  'location',
  'poll'
];

async function fromPerson(
  updateId: number,
  message: TelegramMessage,
  deps: SupportDeps
): Promise<void> {
  const text = message.text ?? message.caption ?? '';
  const photo = message.photo?.filter(size => (size.file_size ?? 0) <= MAX_PHOTO_BYTES).at(-1);
  const kind = message.photo
    ? 'photo'
    : message.text !== undefined
      ? /^\/start(\s|$)/u.test(text)
        ? 'start'
        : isThanks(text)
          ? 'thanks'
          : 'text'
      : CONTENT.some(part => part in message)
        ? 'media'
        : null;
  // A sticker asks nothing.
  if (!kind || message.sticker) return;
  // A word or two in Latin letters from somebody whose Telegram is in Ukrainian is «mkv» or «ok». The
  // database also keeps the language of whoever has written Cyrillic before.
  const code = langOfCode(message.from?.language_code);
  const spoken = kind === 'start' ? code : langOf(text);
  const got = await deps.rpc.receive({
    updateId,
    chatId: message.chat.id,
    messageId: message.message_id,
    name: fullName(message),
    lang: spoken === 'en' && code === 'uk' && !/(\p{L}+\P{L}+){2}\p{L}/u.test(text) ? null : spoken,
    kind,
    text,
    fileId: photo?.file_id ?? null,
    sensitive: kind === 'start' ? null : sensitiveOf(text),
    words: WORDS
  });
  if (got.conversation)
    goOn(
      deps,
      got.conversation,
      ['soon', 'joined'].includes(got.outcome) ? (got.due_at ?? null) : null
    );
}

async function fromSupport(
  updateId: number,
  message: TelegramMessage,
  telegram: Telegram,
  deps: SupportDeps
): Promise<void> {
  const to = message.reply_to_message;
  // An anonymous administrator writes as a bot too, so only this bot's own messages are passed over.
  if (!message.message_thread_id || message.from?.id === telegram.botId) return;
  const send = () =>
    deps.background(
      drain(deps).catch(error => deps.log('SUPPORT_BACKGROUND_FAILED', { error: nameOf(error) }))
    );
  // Only an explicit reply to a message of the bot's goes to the person. In a topic every plain
  // message «replies» to the notice that made the topic, and that is not an answer.
  if (!to || to.forum_topic_created !== undefined || to.from?.id !== telegram.botId) {
    const wrote = message.text !== undefined || CONTENT.some(part => part in message);
    if ((wrote || message.photo) && (await deps.rpc.deskNote(message.message_thread_id)) === 'told')
      send();
    return;
  }
  await deps.rpc.humanReply({
    updateId,
    groupId: telegram.groupId,
    threadId: message.message_thread_id,
    messageId: message.message_id,
    by: message.from?.first_name ?? 'Підтримка',
    text: message.text ?? message.caption ?? ''
  });
  send();
}

const DESK_NOTES: Record<string, string> = {
  taken: 'Розмова ваша. Бот мовчить.',
  closed: 'Закрито.',
  to_bot: 'Зараз відповість бот.',
  already: 'Уже так.',
  off: 'Бота вимкнено.',
  foreign: 'Цієї розмови вже нема.'
};

async function fromButton(
  update: TelegramUpdate,
  telegram: Telegram,
  deps: SupportDeps
): Promise<void> {
  const press = update.callback_query;
  if (!press) return;
  const { message } = press;
  const [side, action, conversation] = (press.data ?? '').split(':');
  let note = '';
  if (
    side === 'd' &&
    message?.chat.id === telegram.groupId &&
    (action === 'take' || action === 'close') &&
    conversation &&
    UUID.test(conversation)
  ) {
    const outcome = await deps.rpc.deskAction({
      updateId: update.update_id,
      conversation,
      threadId: message.message_thread_id ?? null,
      action,
      by: press.from.first_name ?? 'Підтримка',
      helped: { uk: TEXTS.uk.helped, en: TEXTS.en.helped }
    });
    note = DESK_NOTES[outcome] ?? '';
  } else if (
    side === 'p' &&
    message?.chat.type === 'private' &&
    (action === 'worked' || action === 'not_helped' || action === 'asked')
  ) {
    // The words under the button tell the language the conversation is in.
    const lang = langOf(message.text ?? '') ?? langOfCode(press.from.language_code);
    await deps.rpc.personAction({
      updateId: update.update_id,
      chatId: message.chat.id,
      action,
      called: calledText(lang, action === 'worked' ? null : await deps.rpc.opens()),
      already: TEXTS[lang].already,
      solved: TEXTS[lang].solved
    });
    note = TEXTS[lang].pressed;
  }
  deps.background(
    Promise.all([
      telegram.transport
        .answerCallback({ callbackId: press.id, text: note })
        .catch(() => undefined),
      drain(deps).catch(error => deps.log('SUPPORT_BACKGROUND_FAILED', { error: nameOf(error) }))
    ])
  );
}

async function sameSecret(given: string, expected: string): Promise<boolean> {
  const digest = async (value: string) =>
    new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(value)));
  const [a, b] = await Promise.all([digest(given), digest(expected)]);
  return a.every((byte, at) => byte === b[at]);
}

async function telegramRoute(request: Request, deps: SupportDeps): Promise<Response> {
  const { telegram } = deps;
  const given = request.headers.get('x-telegram-bot-api-secret-token') ?? '';
  if (!telegram || !(await sameSecret(given, telegram.webhookSecret)))
    return jsonResponse(401, { ok: false });
  const raw = await request.text();
  let update: TelegramUpdate | null = null;
  try {
    update = raw.length <= MAX_BODY ? (JSON.parse(raw) as TelegramUpdate) : null;
  } catch {
    // Not an update; sending it again would not make it one.
  }
  if (!update || !Number.isSafeInteger(update.update_id)) return jsonResponse(200, { ok: true });
  // A database that did not answer throws from here: 500, and Telegram sends the update again.
  const { message } = update;
  if (update.callback_query) await fromButton(update, telegram, deps);
  else if (message?.chat.type === 'private' && message.from?.is_bot !== true)
    await fromPerson(update.update_id, message, deps);
  else if (message?.chat.id === telegram.groupId)
    await fromSupport(update.update_id, message, telegram, deps);
  return jsonResponse(200, { ok: true });
}

/** Says what is wrong with the group instead of half working. Safe to run again. */
export async function setup(deps: SupportDeps): Promise<Record<string, string | number | boolean>> {
  const { telegram } = deps;
  if (!telegram) return { ready: false, reason: 'NO_TOKEN_OR_GROUP' };
  const { transport, groupId } = telegram;
  const fail = (reason: string) => {
    deps.log('SUPPORT_SETUP_FAILED', { reason });
    return { ready: false, reason };
  };
  try {
    const state = await transport.groupState({ chatId: groupId });
    if (!state.forum) return fail('GROUP_HAS_NO_TOPICS');
    if (!state.topics) return fail('BOT_CANNOT_MANAGE_TOPICS');
    if (!state.remove) return fail('BOT_CANNOT_DELETE_MESSAGES');
    let payouts = await deps.rpc.payoutsTopic(null);
    if (payouts === null) {
      const made = await transport.createTopic({ chatId: groupId, name: 'Виплати' });
      payouts = await deps.rpc.payoutsTopic(made);
    }
    await transport.setWebhook({
      url: `${deps.functionsUrl}/support-bot/telegram`,
      secretToken: telegram.webhookSecret
    });
    deps.log('SUPPORT_SETUP_READY', { payouts_topic: payouts });
    return { ready: true, payouts_topic: payouts ?? 0 };
  } catch (error) {
    return fail(nameOf(error));
  }
}

export async function handleSupportRequest(request: Request, deps: SupportDeps): Promise<Response> {
  const path = new URL(request.url).pathname.replace(/\/+$/u, '');
  const route = path.slice(path.lastIndexOf('/'));
  if (!['/telegram', '/tick', '/setup'].includes(route)) return jsonResponse(404, { ok: false });
  if (request.method !== 'POST') return jsonResponse(405, { ok: false });
  try {
    if (route === '/telegram') return await telegramRoute(request, deps);
    // An empty string, never undefined: the helper's default would read the environment itself.
    await requireNamedWorkerSecret(request, deps.secret ?? '', 'x-catalog-sync-secret');
    return successResponse(route === '/tick' ? await runTick(deps) : await setup(deps));
  } catch (error) {
    deps.log('SUPPORT_REQUEST_FAILED', { route, error: nameOf(error) });
    return errorResponse(mapUnknownError(error));
  }
}
