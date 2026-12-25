/**
 * The Bot API of the support bot, and a stand-in for it. No database and no Deno here.
 *
 * The bot token is part of every Bot API URL, and a failed fetch names its URL in its message. So
 * nothing thrown by fetch leaves this file: only the method's name, the HTTP status and Telegram's
 * own short description, which never carries the token.
 */

export const ALLOWED_UPDATES = ['message', 'callback_query'] as const;

export interface Button {
  text: string;
  callback_data: string;
}

export interface TelegramUser {
  id: number;
  is_bot?: boolean;
  first_name?: string;
  last_name?: string;
  username?: string;
  language_code?: string;
}

export interface TelegramMessage {
  message_id: number;
  from?: TelegramUser;
  chat: { id: number; type: string };
  message_thread_id?: number;
  text?: string;
  caption?: string;
  photo?: { file_id: string; width: number; height: number; file_size?: number }[];
  reply_to_message?: { message_id: number; from?: TelegramUser; forum_topic_created?: unknown };
  [part: string]: unknown;
}

export interface TelegramUpdate {
  update_id: number;
  message?: TelegramMessage;
  callback_query?: { id: string; from: TelegramUser; data?: string; message?: TelegramMessage };
}

export interface SendTarget {
  chatId: number;
  threadId?: number | null;
  silent?: boolean;
}

export interface TelegramTransport {
  send(input: SendTarget & { text: string; buttons?: Button[][] }): Promise<number>;
  copy(input: SendTarget & { fromChatId: number; messageId: number }): Promise<number>;
  /** As copy, but with the author shown: the group sees that a person said it, not the bot. */
  forward(input: SendTarget & { fromChatId: number; messageId: number }): Promise<number>;
  createTopic(input: { chatId: number; name: string }): Promise<number>;
  deleteTopic(input: { chatId: number; threadId: number }): Promise<void>;
  answerCallback(input: { callbackId: string; text: string }): Promise<void>;
  setWebhook(input: { url: string; secretToken: string }): Promise<void>;
  /** The group, and whether the bot may make and delete topics in it. */
  groupState(input: {
    chatId: number;
  }): Promise<{ forum: boolean; topics: boolean; remove: boolean }>;
  /** A photo's bytes, or null when it is larger than `maxBytes`. */
  photo(input: { fileId: string; maxBytes: number }): Promise<Uint8Array | null>;
}

export class TelegramError extends Error {
  constructor(
    method: string,
    /** 0: no answer came, so the message may or may not have arrived. */
    readonly status: number,
    readonly description = '',
    readonly retryAfter = 0
  ) {
    super(`SUPPORT_TELEGRAM_${method} ${status}`);
    this.name = 'TelegramError';
  }
}

/** The bot's own id is the part of its token before the colon. */
export const botIdOf = (token: string): number => Number(token.split(':')[0]);

export function createTelegramTransport(
  token: string,
  fetcher: typeof fetch = fetch
): TelegramTransport {
  const call = async (method: string, body: Record<string, unknown>): Promise<unknown> => {
    let status = 0;
    let description = '';
    let retryAfter = 0;
    try {
      const response = await fetcher(`https://api.telegram.org/bot${token}/${method}`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(body),
        signal: AbortSignal.timeout(15_000)
      });
      status = response.status;
      const answer = (await response.json()) as {
        ok?: boolean;
        result?: unknown;
        description?: string;
        parameters?: { retry_after?: number };
      };
      if (answer.ok === true) return answer.result;
      description = String(answer.description ?? '').slice(0, 200);
      retryAfter = Number(answer.parameters?.retry_after) || 0;
    } catch {
      // The original error is dropped on purpose: it carries the URL. A 200 whose body never came
      // is a message that did arrive somewhere we cannot name.
      if (status === 200) status = 0;
    }
    throw new TelegramError(method, status, description, retryAfter);
  };
  const place = ({ chatId, threadId, silent }: SendTarget) => ({
    chat_id: chatId,
    ...(threadId ? { message_thread_id: threadId } : {}),
    ...(silent ? { disable_notification: true } : {})
  });
  const messageId = (method: string, result: unknown): number => {
    const id = (result as { message_id?: unknown } | null)?.message_id;
    if (typeof id !== 'number') throw new TelegramError(method, 0);
    return id;
  };

  const pass = async (
    method: string,
    input: SendTarget & { fromChatId: number; messageId: number }
  ): Promise<number> =>
    messageId(
      method,
      await call(method, {
        ...place(input),
        from_chat_id: input.fromChatId,
        message_id: input.messageId
      })
    );

  return {
    async send(input) {
      return messageId(
        'sendMessage',
        await call('sendMessage', {
          ...place(input),
          text: input.text,
          link_preview_options: { is_disabled: true },
          ...(input.buttons?.length ? { reply_markup: { inline_keyboard: input.buttons } } : {})
        })
      );
    },
    copy: input => pass('copyMessage', input),
    forward: input => pass('forwardMessage', input),
    async createTopic({ chatId, name }) {
      const made = (await call('createForumTopic', { chat_id: chatId, name })) as {
        message_thread_id?: unknown;
      } | null;
      if (typeof made?.message_thread_id !== 'number')
        throw new TelegramError('createForumTopic', 0);
      return made.message_thread_id;
    },
    async deleteTopic({ chatId, threadId }) {
      await call('deleteForumTopic', { chat_id: chatId, message_thread_id: threadId });
    },
    async answerCallback({ callbackId, text }) {
      await call('answerCallbackQuery', { callback_query_id: callbackId, text });
    },
    async setWebhook({ url, secretToken }) {
      await call('setWebhook', {
        url,
        secret_token: secretToken,
        allowed_updates: [...ALLOWED_UPDATES]
      });
    },
    async groupState({ chatId }) {
      const chat = (await call('getChat', { chat_id: chatId })) as { is_forum?: boolean } | null;
      const member = (await call('getChatMember', {
        chat_id: chatId,
        user_id: botIdOf(token)
      })) as { status?: string; can_manage_topics?: boolean; can_delete_messages?: boolean } | null;
      const admin = member?.status === 'administrator';
      return {
        forum: chat?.is_forum === true,
        topics: admin && member?.can_manage_topics === true,
        remove: admin && member?.can_delete_messages === true
      };
    },
    async photo({ fileId, maxBytes }) {
      const file = (await call('getFile', { file_id: fileId })) as {
        file_path?: string;
        file_size?: number;
      } | null;
      if (!file?.file_path || (file.file_size ?? 0) > maxBytes) return null;
      try {
        const response = await fetcher(
          `https://api.telegram.org/file/bot${token}/${file.file_path}`,
          { signal: AbortSignal.timeout(15_000) }
        );
        if (!response.ok) return null;
        const bytes = new Uint8Array(await response.arrayBuffer());
        return bytes.byteLength > maxBytes ? null : bytes;
      } catch {
        return null;
      }
    }
  };
}

export type Delivery = 'sent' | 'retry' | 'refused' | 'blocked' | 'unknown' | 'thread_gone';

/** What a failed send means for the message. The person is never sent the same thing twice on a
 *  guess; the group may be. */
export function deliveryOf(error: unknown, target: 'user' | 'group'): Delivery {
  const { status, description } =
    error instanceof TelegramError ? error : { status: 0, description: '' };
  if (
    target === 'group' &&
    status === 400 &&
    /(thread|topic(?!_title)).*(not found|invalid|deleted)/iu.test(description)
  )
    return 'thread_gone';
  // 401 and 404 are about the token, 429 about the pace: Telegram took nothing.
  if (status === 429 || status === 401 || status === 404) return 'retry';
  // Only the message itself can be hopeless. Any other 400 is about the group (a right taken away, a
  // new number, a closed topic), and what waits for it is somebody's question.
  if (target === 'group')
    return status === 400 &&
      /message.*(to (copy|forward)|be (copied|forwarded)|is too long|is empty)|MESSAGE_ID_INVALID|parse entities/iu.test(
        description
      )
      ? 'refused'
      : 'retry';
  if (status === 403) return 'blocked';
  if (status === 400)
    return /chat not found|user is deactivated|PEER_ID_INVALID/iu.test(description)
      ? 'blocked'
      : 'refused';
  return 'unknown';
}

export interface FakeCall {
  method: keyof TelegramTransport;
  input: Record<string, unknown>;
}

/** No network: the beta and the tests. */
export function createFakeTelegram(
  log: (line: string) => void = () => undefined
): TelegramTransport & {
  calls: FakeCall[];
  /** Tests put here what the next calls throw. */
  failures: Partial<Record<keyof TelegramTransport, Error[]>>;
} {
  const calls: FakeCall[] = [];
  const failures: Partial<Record<keyof TelegramTransport, Error[]>> = {};
  let id = 1000;
  const record = async (method: keyof TelegramTransport, input: object): Promise<number> => {
    calls.push({ method, input: input as Record<string, unknown> });
    log(`support fake telegram: ${method}`);
    const failure = failures[method]?.shift();
    if (failure) throw failure;
    id += 1;
    return id;
  };
  return {
    calls,
    failures,
    send: input => record('send', input),
    copy: input => record('copy', input),
    forward: input => record('forward', input),
    createTopic: input => record('createTopic', input),
    deleteTopic: async input => void (await record('deleteTopic', input)),
    answerCallback: async input => void (await record('answerCallback', input)),
    setWebhook: async input => void (await record('setWebhook', input)),
    groupState: async input => {
      await record('groupState', input);
      return { forum: true, topics: true, remove: true };
    },
    photo: async input => {
      await record('photo', input);
      return new Uint8Array([0xff, 0xd8, 0xff, 0xd9]);
    }
  };
}

/** `secret_token` of the webhook: HMAC-SHA256 keyed with the bot token, so nothing else is stored. */
export async function webhookSecret(token: string): Promise<string> {
  const encoder = new TextEncoder();
  const key = await crypto.subtle.importKey(
    'raw',
    encoder.encode(token),
    { name: 'HMAC', hash: 'SHA-256' },
    false,
    ['sign']
  );
  const bytes = await crypto.subtle.sign('HMAC', key, encoder.encode('support-webhook'));
  return [...new Uint8Array(bytes)].map(byte => byte.toString(16).padStart(2, '0')).join('');
}
