import { requireNamedWorkerSecret } from '../_shared/auth.ts';
import {
  emailSenderConfigured,
  type EmailDeliveryInput,
  type EmailDeliveryResult
} from '../_shared/email.ts';
import {
  errorResponse,
  mapUnknownError,
  successResponse,
  TeamFunctionError
} from '../_shared/errors.ts';
import {
  buildReferralEmail,
  buildSupportMessage,
  noticeId,
  parseReferralNotice,
  siteLink,
  type ReferralNotice
} from './templates.ts';

/**
 * The referral messages worker (099), woken by `private.invoke_referral_notices`. It is built as
 * tariff-notices is, with one difference: a channel with nothing to send with skips its notices
 * instead of refusing the run, because the request is in the administrator's list all the same.
 *
 * The wallet, the address, the bot token and the message texts never reach a log, `p_error` or the
 * response: those carry the notice id, its kind and a short code. The Telegram URL holds the token,
 * so an error from that request is never passed on or logged.
 */

export interface ReferralNoticesDeps {
  /** `CATALOG_SYNC_SECRET`. */
  secret: string | undefined;
  environment: 'beta' | 'production';
  /** `WISHLY_SITE_URL`. */
  siteUrl: string;
  sender: { apiKey: string; from: string };
  /** `SUPPORT_TELEGRAM_BOT_TOKEN` and `SUPPORT_TELEGRAM_CHAT_ID`. */
  telegram: { token: string; chatId: string };
  /** `service_support_payouts_topic()`: the group's topic «Виплати», null before the bot's setup. */
  payoutsTopic: () => Promise<unknown>;
  /** `service_claim_referral_notices(p_limit)`. */
  claim: (limit: number) => Promise<unknown[]>;
  /** `service_finish_referral_notice(p_id, p_sent, p_error, p_skipped)`. */
  finish: (id: string, sent: boolean, error: string | null, skipped: boolean) => Promise<boolean>;
  send: (input: EmailDeliveryInput) => Promise<EmailDeliveryResult>;
  /** The request to Telegram. */
  fetch: typeof fetch;
  now: () => number;
  log?: (message: string, detail: Record<string, string | null>) => void;
}

export interface ReferralNoticesSummary {
  claimed: number;
  sent: number;
  skipped: number;
  failed: number;
}

export const CLAIM_LIMIT = 20;
const MAX_BATCHES = 5;
const BUDGET_MS = 30_000;
const TELEGRAM_TIMEOUT_MS = 10_000;

type Outcome =
  { state: 'sent' } | { state: 'skipped'; code: string } | { state: 'failed'; code: string };

/** The topic is a convenience: a request for money goes out without it rather than not at all. */
async function payoutsTopic(deps: ReferralNoticesDeps): Promise<number | null> {
  try {
    const topic = Number(await deps.payoutsTopic());
    return Number.isSafeInteger(topic) && topic > 0 ? topic : null;
  } catch {
    return null;
  }
}

async function sendTelegram(deps: ReferralNoticesDeps, text: string): Promise<Outcome> {
  const topic = await payoutsTopic(deps);
  const post = (threadId: number | null) =>
    deps.fetch(`https://api.telegram.org/bot${deps.telegram.token}/sendMessage`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        chat_id: deps.telegram.chatId,
        text,
        ...(threadId === null ? {} : { message_thread_id: threadId })
      }),
      signal: AbortSignal.timeout(TELEGRAM_TIMEOUT_MS)
    });
  try {
    let response = await post(topic);
    // Somebody deleted the topic: Telegram refuses it, and the group itself still takes the text.
    if (topic !== null && response.status === 400) response = await post(null);
    if (response.ok) return { state: 'sent' };
    return { state: 'failed', code: `TELEGRAM_${Number(response.status) || 0}` };
  } catch (error) {
    const timedOut =
      error instanceof Error && (error.name === 'TimeoutError' || error.name === 'AbortError');
    return { state: 'failed', code: timedOut ? 'TIMEOUT' : 'TELEGRAM_FAILED' };
  }
}

async function deliver(deps: ReferralNoticesDeps, notice: ReferralNotice): Promise<Outcome> {
  if (deps.environment === 'beta') return { state: 'skipped', code: 'BETA' };
  if (notice.kind === 'request_support') {
    if (!deps.telegram.token || !deps.telegram.chatId) return { state: 'skipped', code: 'NO_BOT' };
    return sendTelegram(deps, buildSupportMessage(notice, deps.siteUrl));
  }
  if (!emailSenderConfigured(deps.sender.apiKey, deps.sender.from)) {
    return { state: 'skipped', code: 'NO_MAIL' };
  }
  try {
    const delivery = await deps.send({
      apiKey: deps.sender.apiKey,
      from: deps.sender.from,
      to: notice.recipientEmail,
      message: buildReferralEmail(notice, { siteUrl: deps.siteUrl, now: deps.now() })
    });
    if (delivery.state === 'sent') return { state: 'sent' };
    return { state: 'failed', code: delivery.reason === 'timeout' ? 'TIMEOUT' : 'EMAIL_FAILED' };
  } catch {
    return { state: 'failed', code: 'EMAIL_FAILED' };
  }
}

const FINISH_ATTEMPTS = 3;

export async function runReferralNotices(
  deps: ReferralNoticesDeps
): Promise<ReferralNoticesSummary> {
  const summary: ReferralNoticesSummary = { claimed: 0, sent: 0, skipped: 0, failed: 0 };
  const startedAt = deps.now();
  const seen = new Set<string>();
  const log = deps.log ?? (() => undefined);

  // What went out and was not recorded goes out again in five minutes, so recording is tried harder.
  const finish = async (id: string, outcome: Outcome): Promise<boolean> => {
    for (let attempt = 1; ; attempt += 1) {
      try {
        return (
          (await deps.finish(
            id,
            outcome.state === 'sent',
            outcome.state === 'sent' ? null : outcome.code,
            outcome.state === 'skipped'
          )) === true
        );
      } catch {
        if (attempt < FINISH_ATTEMPTS) continue;
        log('referral-notice-finish-failed', { id });
        return false;
      }
    }
  };

  for (let batch = 0; batch < MAX_BATCHES; batch += 1) {
    if (deps.now() - startedAt > BUDGET_MS) break;
    const rows = await deps.claim(CLAIM_LIMIT);
    let fresh = 0;

    for (const row of rows) {
      const id = noticeId(row);
      if (id && seen.has(id)) continue;
      if (id) seen.add(id);
      fresh += 1;
      summary.claimed += 1;

      const notice = parseReferralNotice(row);
      if (!notice) {
        summary.failed += 1;
        log('referral-notice-invalid', { id });
        if (id) await finish(id, { state: 'failed', code: 'INVALID_NOTICE' });
        continue;
      }

      const outcome = await deliver(deps, notice);
      if (outcome.state === 'failed') {
        log('referral-notice-delivery-failed', {
          id: notice.id,
          kind: notice.kind,
          reason: outcome.code
        });
      }
      const recorded = await finish(notice.id, outcome);
      // A message that went out counts as sent even if recording it failed.
      if (outcome.state === 'sent') summary.sent += 1;
      else if (outcome.state === 'skipped' && recorded) summary.skipped += 1;
      else summary.failed += 1;
    }

    // Rows already handled in this run wait for the next one.
    if (fresh === 0 || rows.length < CLAIM_LIMIT) break;
  }

  return summary;
}

export async function handleReferralNoticesRequest(
  request: Request,
  deps: ReferralNoticesDeps
): Promise<Response> {
  if (request.method !== 'POST') {
    return errorResponse(new TeamFunctionError('INVALID_INPUT', { retryable: false }));
  }
  try {
    // An empty string, never undefined: the helper's default would read the environment itself.
    await requireNamedWorkerSecret(request, deps.secret ?? '', 'x-catalog-sync-secret');
    try {
      siteLink(deps.siteUrl, '/account');
    } catch {
      throw new TeamFunctionError('DELIVERY_UNAVAILABLE', { retryable: false });
    }
    return successResponse(await runReferralNotices(deps));
  } catch (error) {
    return errorResponse(mapUnknownError(error));
  }
}
