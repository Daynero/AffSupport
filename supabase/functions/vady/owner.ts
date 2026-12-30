/**
 * Vady's routes for people and agents, and the sending at the end of a tick (ARCHITECTURE.md §1,
 * §5, §6). Each route checks its own caller:
 *   /connect   a signed-in admin (the web app, with CORS);
 *   /telegram  Telegram, by the webhook's secret header; only the bound chat changes anything;
 *   /agent     `npm run vady`, by the agent's token, of which the database keeps the sha256.
 */
import { requireNamedWorkerSecret } from '../_shared/auth.ts';
import { corsHeadersForRequest } from '../_shared/cors.ts';
import {
  errorResponse,
  jsonResponse,
  mapUnknownError,
  TeamFunctionError
} from '../_shared/errors.ts';
import { reportMessages, type ReportData } from './report.ts';
import {
  BOT_USERNAME,
  BUTTON_STATUS,
  budgetText,
  digestKeyboard,
  digestText,
  findingText,
  keyboard,
  sha256Hex,
  stateLine,
  TEST_TEXT,
  type Digest,
  type TelegramTransport,
  type VadyMessage
} from './telegram.ts';

export interface DeliveryClaim {
  chat_id: number | null;
  test: boolean;
  budget: { cap_usd: number | string; spent_usd: number | string } | null;
  findings: Array<VadyMessage & { reason: string | null }>;
}

export interface DigestClaim {
  chat_id: number | null;
  digests: Digest[];
}

export type OwnerAnswer =
  ({ ok: true } & Partial<VadyMessage> & { status: string }) | { ok: false; code: string };

export type AgentAction = 'check' | 'take' | 'fixed';

/** A finding's Telegram message: where it is and what it shows now. */
export type Card = VadyMessage & { message_id: number; card_status: string | null };
export type CardAnswer = ({ ok: true; chat_id: number } & Card) | { ok: false; code: string };
export interface StaleCards {
  chat_id: number | null;
  cards: Card[];
}

export interface OwnerRpc {
  connectBegin(codeHash: string): Promise<string>;
  connectRedeem(codeHash: string, chatId: number): Promise<boolean>;
  claimDelivery(limit: number): Promise<DeliveryClaim>;
  deliveryDone(input: {
    kind: 'finding' | 'test' | 'budget';
    sent: boolean;
    finding?: string;
    messageId?: number;
  }): Promise<void>;
  claimDigests(): Promise<DigestClaim>;
  digestDone(input: {
    kind: Digest['kind'];
    period: string;
    sent: boolean;
    messageId?: number;
  }): Promise<void>;
  ownerAction(chatId: number, finding: string | null, to: string): Promise<OwnerAnswer>;
  /** What «Звіт» sends; only for the bound chat. */
  report(
    chatId: number,
    finding: string
  ): Promise<({ ok: true } & ReportData) | { ok: false; code: string }>;
  card(finding: string): Promise<CardAnswer>;
  cardsStale(limit: number): Promise<StaleCards>;
  /** The card now shows this status. */
  cardDone(finding: string, status: string): Promise<void>;
  agent(input: {
    tokenHash: string;
    action: AgentAction;
    finding: string;
    actor: string;
    sha: string | null;
    note: string | null;
  }): Promise<Record<string, unknown> & { ok: boolean; code?: string }>;
}

export interface OwnerDeps {
  rpc: OwnerRpc;
  /** Null: no bot token and no fake, so nothing is sent and the webhook accepts nobody. */
  telegram: { transport: TelegramTransport; webhookSecret: string } | null;
  /** Throws AUTH_REQUIRED for a caller who is not signed in. */
  isAdmin(request: Request): Promise<boolean>;
  /** The web app, for the «Звіт» button and CORS. */
  siteUrl: string;
  /** `<project>/functions/v1`, where Telegram is told to call. */
  functionsUrl: string;
}

type Log = (message: string, detail: Record<string, string | number | boolean | null>) => void;

export const DELIVERY_LIMIT = 10;
const CARD_LIMIT = 10;
/** A summary that went out but was not written down would go out again; so write it harder. */
const DIGEST_MARK_TRIES = 3;
export const AGENT_HEADER = 'x-vady-agent-token';
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/iu;
const MAX_BODY = 64 * 1024;

const nameOf = (error: unknown): string => (error instanceof Error ? error.message : 'unknown');

/** What is owed to the owner now. A send that fails is given back to the next tick. */
export async function deliver(
  owner: OwnerDeps,
  log?: Log
): Promise<{ sent: number; sendFailed: number }> {
  const result = { sent: 0, sendFailed: 0 };
  if (!owner.telegram) return result;
  const { transport } = owner.telegram;
  const claim = await owner.rpc.claimDelivery(DELIVERY_LIMIT);
  const chatId = claim.chat_id;
  if (chatId === null || chatId === undefined) return result;

  const one = async (
    kind: 'finding' | 'test' | 'budget',
    text: string,
    target: string | null,
    finding?: string,
    shown?: string
  ) => {
    let messageId: number;
    try {
      messageId = await transport.sendMessage({
        chatId,
        text,
        ...(target ? { buttons: keyboard(target, owner.siteUrl) } : {})
      });
    } catch (error) {
      result.sendFailed += 1;
      log?.('vady send failed', { kind, finding: finding ?? null, reason: nameOf(error) });
      await owner.rpc.deliveryDone({ kind, sent: false, finding }).catch(() => undefined);
      return;
    }
    result.sent += 1;
    // Sent but not written down: the claim stays, and runs out after five minutes.
    await owner.rpc
      .deliveryDone({ kind, sent: true, finding, messageId })
      .catch(error => log?.('vady mark failed', { kind, reason: nameOf(error) }));
    // The card shows the status of the message sent; a later change finds it stale.
    if (finding && shown)
      await owner.rpc
        .cardDone(finding, shown)
        .catch(error => log?.('vady card mark failed', { reason: nameOf(error) }));
  };

  const digest = async (item: Digest) => {
    const done = { kind: item.kind, period: item.period };
    let messageId: number;
    try {
      messageId = await transport.sendMessage({
        chatId,
        text: digestText(item),
        buttons: digestKeyboard(owner.siteUrl)
      });
    } catch (error) {
      result.sendFailed += 1;
      log?.('vady send failed', { kind: item.kind, finding: null, reason: nameOf(error) });
      await owner.rpc.digestDone({ ...done, sent: false }).catch(() => undefined);
      return;
    }
    result.sent += 1;
    for (let attempt = 1; attempt <= DIGEST_MARK_TRIES; attempt += 1) {
      try {
        await owner.rpc.digestDone({ ...done, sent: true, messageId });
        return;
      } catch (error) {
        log?.('vady mark failed', { kind: item.kind, reason: nameOf(error) });
      }
    }
  };

  if (claim.test) await one('test', TEST_TEXT, 'test');
  // A summary that cannot be taken does not keep the findings back.
  const summaries = await owner.rpc.claimDigests().catch((error: unknown) => {
    log?.('vady digest claim failed', { reason: nameOf(error) });
    return null;
  });
  for (const item of summaries?.digests ?? []) await digest(item);
  for (const item of claim.findings)
    await one('finding', findingText(item), item.finding_id, item.finding_id, item.status);
  if (claim.budget) await one('budget', budgetText(Number(claim.budget.cap_usd)), null);
  await syncCards(owner, log);
  return result;
}

/**
 * The card says what the finding's status is now. Best effort: a message that cannot be edited is
 * logged and left, never a failure of whatever changed the status. An edit into the same text is
 * not an error (the transport answers it as done).
 */
async function editCard(owner: OwnerDeps, chatId: number, card: Card, log?: Log): Promise<void> {
  if (!owner.telegram) return;
  try {
    await owner.telegram.transport.editMessage({
      chatId,
      messageId: card.message_id,
      text: findingText(card),
      buttons: keyboard(card.finding_id, owner.siteUrl)
    });
    await owner.rpc.cardDone(card.finding_id, card.status);
  } catch (error) {
    log?.('vady card edit failed', { finding: card.finding_id, reason: nameOf(error) });
  }
}

/** Cards that show another status than their finding has: the admin page's and the missed ones. */
export async function syncCards(owner: OwnerDeps, log?: Log): Promise<void> {
  if (!owner.telegram) return;
  try {
    const stale = await owner.rpc.cardsStale(CARD_LIMIT);
    if (typeof stale.chat_id !== 'number') return;
    for (const card of stale.cards) await editCard(owner, stale.chat_id, card, log);
  } catch (error) {
    log?.('vady card sync failed', { reason: nameOf(error) });
  }
}

/** The card of one finding, now: the agent door's own. Skipped when the message is unknown. */
export async function refreshCard(owner: OwnerDeps, finding: string, log?: Log): Promise<void> {
  if (!owner.telegram) return;
  try {
    const card = await owner.rpc.card(finding);
    if (!card.ok || card.card_status === card.status) return;
    await editCard(owner, card.chat_id, card, log);
  } catch (error) {
    log?.('vady card refresh failed', { finding, reason: nameOf(error) });
  }
}

const base64url = (bytes: Uint8Array): string =>
  btoa(String.fromCharCode(...bytes))
    .replaceAll('+', '-')
    .replaceAll('/', '_')
    .replace(/=+$/u, '');

const refusal = (status: number, code: string, headers: Record<string, string> = {}): Response =>
  jsonResponse(status, { ok: false, error: { code, retryable: status >= 500 } }, headers);

async function readJson(request: Request): Promise<Record<string, unknown> | null> {
  const text = await request.text();
  if (text.length > MAX_BODY) return null;
  try {
    const value = JSON.parse(text) as unknown;
    return value && typeof value === 'object' ? (value as Record<string, unknown>) : null;
  } catch {
    return null;
  }
}

export async function connectRoute(request: Request, owner: OwnerDeps): Promise<Response> {
  const cors = corsHeadersForRequest(request, owner.siteUrl);
  if (!cors) return new Response(null, { status: 403 });
  if (request.method === 'OPTIONS') return new Response(null, { status: 204, headers: cors });
  if (request.method !== 'POST') return refusal(405, 'INVALID_INPUT', cors);
  try {
    if (!(await owner.isAdmin(request))) throw new TeamFunctionError('PERMISSION_DENIED');
    if (!owner.telegram) return refusal(503, 'VADY_TELEGRAM_NOT_CONFIGURED', cors);
    const code = base64url(crypto.getRandomValues(new Uint8Array(24)));
    try {
      await owner.telegram.transport.setWebhook({
        url: `${owner.functionsUrl}/vady/telegram`,
        secretToken: owner.telegram.webhookSecret
      });
    } catch {
      return refusal(503, 'VADY_TELEGRAM_UNAVAILABLE', cors);
    }
    const expiresAt = await owner.rpc.connectBegin(await sha256Hex(code));
    return jsonResponse(
      200,
      { url: `https://t.me/${BOT_USERNAME}?start=${code}`, expires_at: expiresAt },
      cors
    );
  } catch (error) {
    return errorResponse(mapUnknownError(error), cors);
  }
}

const object = (value: unknown): Record<string, unknown> =>
  value && typeof value === 'object' ? (value as Record<string, unknown>) : {};

/**
 * Telegram resends an update that is not answered 200, so everything understood or ignored is 200;
 * only a database that did not answer is an error worth a resend.
 */
export async function telegramRoute(
  request: Request,
  owner: OwnerDeps,
  log?: Log
): Promise<Response> {
  const telegram = owner.telegram;
  await requireNamedWorkerSecret(
    request,
    telegram?.webhookSecret ?? '',
    'x-telegram-bot-api-secret-token'
  );
  const done = () => jsonResponse(200, { ok: true });
  const update = await readJson(request);
  if (!update || !telegram) return done();
  const quiet = async (work: Promise<unknown>) => {
    try {
      await work;
    } catch (error) {
      log?.('vady telegram call failed', { reason: nameOf(error) });
    }
  };

  const message = object(update.message);
  const messageChat = object(message.chat);
  if (typeof message.text === 'string' && messageChat.type === 'private') {
    const code = /^\/start(?:@\w+)?\s+([A-Za-z0-9_-]{16,64})\s*$/u.exec(message.text)?.[1];
    const chatId = messageChat.id;
    if (!code || typeof chatId !== 'number') return done();
    if (await owner.rpc.connectRedeem(await sha256Hex(code), chatId))
      await quiet(telegram.transport.sendMessage({ chatId, text: 'Підключено' }));
    return done();
  }

  const callback = object(update.callback_query);
  if (typeof callback.id !== 'string' || typeof callback.data !== 'string') return done();
  const shown = object(callback.message);
  const chatId = object(shown.chat).id;
  const messageId = shown.message_id;
  // A private chat: the one pressing is the chat itself.
  if (typeof chatId !== 'number' || object(callback.from).id !== chatId) return done();
  const parsed = /^v:([alir]):(.+)$/u.exec(callback.data);
  if (!parsed) return done();
  const target = parsed[2]!;
  if (target !== 'test' && !UUID.test(target)) return done();

  if (parsed[1] === 'r') {
    // The test message has no report. The report is a read: the status never moves.
    if (target === 'test') return done();
    const report = await owner.rpc.report(chatId, target);
    if (!report.ok) {
      // A foreign chat is not answered at all.
      if (report.code === 'VADY_FINDING_NOT_FOUND')
        await quiet(
          telegram.transport.answerCallback({
            callbackId: callback.id,
            text: 'Знахідку не знайдено'
          })
        );
      return done();
    }
    await quiet(
      telegram.transport.answerCallback({ callbackId: callback.id, text: 'Надсилаю звіт' })
    );
    for (const text of reportMessages(report, owner.siteUrl)) {
      try {
        await telegram.transport.sendMessage({ chatId, text });
      } catch (error) {
        // Parts out of order are worse than a short report: stop at the first that fails.
        log?.('vady report send failed', { finding: target, reason: nameOf(error) });
        break;
      }
    }
    return done();
  }

  const status = BUTTON_STATUS[parsed[1] as keyof typeof BUTTON_STATUS];

  if (status === 'approved' && target !== 'test') {
    // «Фіксити» on an old card must not send finished or running work round again. A fixed finding
    // that came back is `new` by itself, and one still seen after its fix has no `cleared_at`.
    const now = await owner.rpc.report(chatId, target);
    const text =
      now.ok && now.status === 'fixed' && now.cleared_at
        ? 'Вже виправлено'
        : now.ok && now.status === 'in_progress'
          ? 'Вже в роботі'
          : null;
    if (text) {
      await quiet(telegram.transport.answerCallback({ callbackId: callback.id, text }));
      return done();
    }
  }

  const answer = await owner.rpc.ownerAction(chatId, target === 'test' ? null : target, status);
  if (!answer.ok) {
    // A foreign chat is not answered at all.
    if (answer.code === 'VADY_FINDING_NOT_FOUND')
      await quiet(
        telegram.transport.answerCallback({ callbackId: callback.id, text: 'Знахідку не знайдено' })
      );
    return done();
  }
  const statusAt = answer.status_at ?? null;
  await quiet(
    telegram.transport.answerCallback({
      callbackId: callback.id,
      text: stateLine(answer.status, null)
    })
  );
  if (typeof messageId === 'number') {
    const text =
      target === 'test'
        ? `${TEST_TEXT}\n${stateLine(answer.status, statusAt)}`
        : findingText(answer as unknown as VadyMessage);
    // The buttons stay: the owner may change his mind. Pressing the same one twice makes Telegram
    // refuse an unchanged edit, which is fine.
    try {
      await telegram.transport.editMessage({
        chatId,
        messageId,
        text,
        buttons: keyboard(target, owner.siteUrl)
      });
      if (target !== 'test') await owner.rpc.cardDone(target, answer.status);
    } catch (error) {
      log?.('vady telegram call failed', { reason: nameOf(error) });
    }
  }
  return done();
}

const AGENT_LABEL = /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/u;

export async function agentRoute(request: Request, owner: OwnerDeps, log?: Log): Promise<Response> {
  const token = request.headers.get(AGENT_HEADER) ?? '';
  if (token.length < 32 || token.length > 256) return refusal(401, 'VADY_AGENT_UNAUTHORIZED');
  const body = await readJson(request);
  const action = body?.action;
  const id = body?.id;
  const label = body?.agent ?? 'cli';
  const commit = body?.sha ?? null;
  const note = body?.note ?? null;
  if (
    (action !== 'check' && action !== 'take' && action !== 'fixed') ||
    typeof id !== 'string' ||
    !UUID.test(id) ||
    typeof label !== 'string' ||
    !AGENT_LABEL.test(label) ||
    (commit !== null && (typeof commit !== 'string' || !/^[0-9a-f]{7,40}$/u.test(commit))) ||
    (note !== null && (typeof note !== 'string' || note.length > 500))
  )
    return refusal(400, 'INVALID_INPUT');
  const answer = await owner.rpc.agent({
    tokenHash: await sha256Hex(token),
    action,
    finding: id,
    actor: `agent:${label}`,
    sha: commit,
    note
  });
  if (answer.ok) {
    // The card follows the work; a changed status only, and never at the cost of the answer.
    if (answer.changed === true && (action === 'take' || action === 'fixed'))
      await refreshCard(owner, id, log);
    return jsonResponse(200, answer);
  }
  const status =
    answer.code === 'VADY_AGENT_UNAUTHORIZED'
      ? 401
      : answer.code === 'VADY_FINDING_NOT_FOUND'
        ? 404
        : 409;
  return jsonResponse(status, answer);
}
