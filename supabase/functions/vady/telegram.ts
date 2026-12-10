/**
 * The bot's side of Vady: the transport (real Bot API or a stand-in), the webhook's secret and the
 * wording of the messages. No database and no Deno here.
 *
 * The bot token is part of every Bot API URL, and a failed fetch names its URL in its message. So
 * nothing thrown by fetch leaves this file: only the method's name and the HTTP status.
 */

export const BOT_USERNAME = 'soty_vady_bot';
export const ALLOWED_UPDATES = ['message', 'callback_query'] as const;

export type Button = { text: string; callback_data: string } | { text: string; url: string };

export interface TelegramTransport {
  sendMessage(input: { chatId: number; text: string; buttons?: Button[][] }): Promise<number>;
  editMessage(input: {
    chatId: number;
    messageId: number;
    text: string;
    buttons?: Button[][];
  }): Promise<void>;
  answerCallback(input: { callbackId: string; text: string }): Promise<void>;
  setWebhook(input: { url: string; secretToken: string }): Promise<void>;
}

export class TelegramError extends Error {
  constructor(method: string, status: number) {
    super(`VADY_TELEGRAM_${method} ${status}`);
    this.name = 'TelegramError';
  }
}

export function createTelegramTransport(
  token: string,
  fetcher: typeof fetch = fetch
): TelegramTransport {
  const call = async (method: string, body: Record<string, unknown>): Promise<unknown> => {
    let status = 0;
    try {
      const response = await fetcher(`https://api.telegram.org/bot${token}/${method}`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(body),
        signal: AbortSignal.timeout(10_000)
      });
      status = response.status;
      const answer = (await response.json()) as { ok?: boolean; result?: unknown };
      if (answer.ok === true) return answer.result;
    } catch {
      // The original error is dropped on purpose: it carries the URL.
    }
    throw new TelegramError(method, status);
  };
  const markup = (buttons?: Button[][]) =>
    buttons ? { reply_markup: { inline_keyboard: buttons } } : {};

  return {
    async sendMessage({ chatId, text, buttons }) {
      const result = (await call('sendMessage', {
        chat_id: chatId,
        text,
        ...markup(buttons)
      })) as { message_id?: number };
      if (typeof result?.message_id !== 'number') throw new TelegramError('sendMessage', 200);
      return result.message_id;
    },
    async editMessage({ chatId, messageId, text, buttons }) {
      await call('editMessageText', {
        chat_id: chatId,
        message_id: messageId,
        text,
        ...markup(buttons)
      });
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
    }
  };
}

export interface FakeCall {
  method: 'sendMessage' | 'editMessage' | 'answerCallback' | 'setWebhook';
  input: Record<string, unknown>;
}

/** No network: the beta and the tests. */
export function createFakeTelegram(
  log: (line: string) => void = () => undefined
): TelegramTransport & { calls: FakeCall[] } {
  const calls: FakeCall[] = [];
  let messageId = 0;
  const record = (method: FakeCall['method'], input: object) => {
    calls.push({ method, input: input as Record<string, unknown> });
    log(`vady fake telegram: ${method}`);
  };
  return {
    calls,
    sendMessage: input => {
      record('sendMessage', input);
      messageId += 1;
      return Promise.resolve(messageId);
    },
    editMessage: input => {
      record('editMessage', input);
      return Promise.resolve();
    },
    answerCallback: input => {
      record('answerCallback', input);
      return Promise.resolve();
    },
    setWebhook: input => {
      record('setWebhook', input);
      return Promise.resolve();
    }
  };
}

const hex = (bytes: ArrayBuffer): string =>
  [...new Uint8Array(bytes)].map(byte => byte.toString(16).padStart(2, '0')).join('');

export async function sha256Hex(value: string): Promise<string> {
  return hex(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(value)));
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
  return hex(await crypto.subtle.sign('HMAC', key, encoder.encode('vady-webhook')));
}

export interface VadyMessage {
  finding_id: string;
  severity: number;
  owner_line: string;
  status: string;
  status_at: string | null;
  reopened_count: number;
  fix_sha: string | null;
  /** Why it is sent: new | growth | regression | later_expired. Absent when a message is edited. */
  reason?: string | null;
}

const MARKS: Record<number, string> = { 3: '🔴', 2: '🟠', 1: '🟡' };
const STATES: Record<string, string> = {
  approved: '✅ Фіксимо',
  later: '⏸ Пізніше',
  ignored: '🚫 Ігнор',
  in_progress: '🔧 У роботі',
  fixed: '✔️ Виправлено'
};

const kyivTime = (iso: string | null): string => {
  const at = iso ? new Date(iso) : null;
  if (!at || Number.isNaN(at.getTime())) return '';
  return new Intl.DateTimeFormat('uk-UA', {
    timeZone: 'Europe/Kyiv',
    hour: '2-digit',
    minute: '2-digit',
    hourCycle: 'h23'
  }).format(at);
};

/** «✅ Фіксимо · 14:03»; empty for a finding nobody has touched. */
export function stateLine(status: string, statusAt: string | null): string {
  const state = STATES[status];
  if (!state) return '';
  const time = kyivTime(statusAt);
  return time ? `${state} · ${time}` : state;
}

export function findingText(message: VadyMessage): string {
  const prefix =
    message.reopened_count > 0
      ? message.fix_sha
        ? `Знову після ${message.fix_sha.slice(0, 7)}: `
        : 'Знову: '
      : message.reason === 'growth'
        ? 'Росте: '
        : message.reason === 'later_expired'
          ? 'Нагадую: '
          : '';
  const line = `${MARKS[message.severity] ?? '🟡'} ${prefix}${message.owner_line}`;
  const state = stateLine(message.status, message.status_at);
  return state ? `${line}\n${state}` : line;
}

export const TEST_TEXT = 'Тестове повідомлення Вад. Натисніть кнопку, щоб перевірити.';
export const budgetText = (capUsd: number): string =>
  `🟡 Бюджет Вад на Claude вичерпано ($${capUsd}). До кінця місяця звіти без моделі.`;

export const BUTTON_STATUS = { a: 'approved', l: 'later', i: 'ignored' } as const;

/** `target` is a finding id, or `test`. callback_data stays within Telegram's 64 bytes. */
export function keyboard(target: string, siteUrl: string): Button[][] {
  const base = `${siteUrl.replace(/\/+$/u, '')}/admin`;
  return [
    [
      { text: 'Фіксити', callback_data: `v:a:${target}` },
      { text: 'Пізніше', callback_data: `v:l:${target}` },
      { text: 'Ігнор', callback_data: `v:i:${target}` }
    ],
    [{ text: 'Звіт ↗', url: target === 'test' ? `${base}?vady` : `${base}?vady=${target}` }]
  ];
}
