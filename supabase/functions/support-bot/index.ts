import { createClient } from 'npm:@supabase/supabase-js@2';
import type { ClaudeClient } from '../_shared/claude.ts';
import { createClaudeClient } from '../_shared/claude-sdk.ts';
import { createFakeClient } from './fake-provider.ts';
import { handleSupportRequest, type SupportDeps, type SupportRpc } from './handler.ts';
import { botIdOf, createFakeTelegram, createTelegramTransport, webhookSecret } from './telegram.ts';

/**
 * Wiring only. `SUPPORT_TELEGRAM_BOT_TOKEN` and `SUPPORT_TELEGRAM_CHAT_ID` are the bot and its
 * group, `SUPPORT_ANTHROPIC_API_KEY` is a key of its own with its own spend limit; without it every
 * question goes to a person. `SOTY_SUPPORT_PROVIDER=fake` replaces the model and Telegram with
 * stand-ins that need no network.
 */
declare const EdgeRuntime: { waitUntil(promise: Promise<unknown>): void } | undefined;

interface RpcClient {
  rpc: (
    name: string,
    parameters: Record<string, unknown>
  ) => Promise<{ data: unknown; error: { message?: string } | null }>;
}

function serviceClient(): RpcClient {
  const url = Deno.env.get('SUPABASE_URL');
  const key = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY');
  if (!url || !key) throw new Error('SUPPORT_UNAVAILABLE');
  return createClient(url, key, {
    auth: { persistSession: false, autoRefreshToken: false }
  }) as unknown as RpcClient;
}

function rpcOf(client: () => RpcClient): SupportRpc {
  const call = async <T>(name: string, parameters: Record<string, unknown>): Promise<T> => {
    const { data, error } = await client().rpc(`service_support_${name}`, parameters);
    // Only the function's name leaves: never the database's message, which may quote the person.
    if (error) throw new Error(`SUPPORT_RPC_${name}`);
    return data as T;
  };
  return {
    receive: input =>
      call('receive', {
        p_update_id: input.updateId,
        p_chat_id: input.chatId,
        p_message_id: input.messageId,
        p_name: input.name,
        p_lang: input.lang,
        p_kind: input.kind,
        p_text: input.text,
        p_file_id: input.fileId,
        p_sensitive: input.sensitive,
        p_words: input.words
      }),
    claim: conversation => call('claim', { p_conversation: conversation }),
    recordUsage: (conversation, entry) =>
      call('record_usage', {
        p_conversation: conversation,
        p_model: entry.model,
        p_outcome: entry.outcome,
        p_cost_usd: entry.costMicroUsd / 1_000_000,
        p_input: entry.usage.input + entry.usage.cacheWrite,
        p_output: entry.usage.output,
        p_cache_read: entry.usage.cacheRead
      }),
    tryLater: (conversation, claim) =>
      call('try_later', { p_conversation: conversation, p_claim: claim }),
    answer: input =>
      call('answer', {
        p_conversation: input.conversation,
        p_claim: input.claim,
        p_text: input.text,
        p_buttons: input.buttons,
        p_handover: input.handover
      }),
    humanReply: input =>
      call('human_reply', {
        p_update_id: input.updateId,
        p_group_id: input.groupId,
        p_thread_id: input.threadId,
        p_message_id: input.messageId,
        p_by: input.by,
        p_text: input.text
      }),
    deskNote: threadId => call('desk_note', { p_thread_id: threadId }),
    deskAction: input =>
      call('desk_action', {
        p_update_id: input.updateId,
        p_conversation: input.conversation,
        p_thread_id: input.threadId,
        p_action: input.action,
        p_by: input.by,
        p_helped_uk: input.helped.uk,
        p_helped_en: input.helped.en
      }),
    personAction: input =>
      call('person_action', {
        p_update_id: input.updateId,
        p_chat_id: input.chatId,
        p_action: input.action,
        p_called: input.called,
        p_already: input.already,
        p_solved: input.solved
      }),
    outboxClaim: conversation => call('outbox_claim', { p_conversation: conversation }),
    topicMade: (conversation, threadId) =>
      call('topic_made', { p_conversation: conversation, p_thread_id: threadId }),
    outboxDone: input =>
      call('outbox_done', {
        p_id: input.id,
        p_outcome: input.outcome,
        p_message_id: input.messageId,
        p_error: input.error,
        p_retry_after: input.retryAfter
      }),
    opens: () => call('opens', {}),
    payoutsTopic: threadId => call('payouts_topic', { p_thread_id: threadId })
  };
}

const fake = Deno.env.get('SOTY_SUPPORT_PROVIDER') === 'fake';

async function telegramChannel(): Promise<SupportDeps['telegram']> {
  const token = Deno.env.get('SUPPORT_TELEGRAM_BOT_TOKEN') ?? '';
  const groupId = Number(Deno.env.get('SUPPORT_TELEGRAM_CHAT_ID') ?? '');
  if (fake) {
    // Without a bot token the stand-in's webhook secret still derives from something secret.
    const seed = token || `fake:${Deno.env.get('SUPABASE_SERVICE_ROLE_KEY') ?? ''}`;
    return {
      transport: createFakeTelegram(line => console.log(line)),
      webhookSecret: await webhookSecret(seed),
      botId: botIdOf(token) || 1,
      groupId: groupId || -1
    };
  }
  if (!token || !Number.isSafeInteger(groupId) || groupId === 0) return null;
  return {
    transport: createTelegramTransport(token),
    webhookSecret: await webhookSecret(token),
    botId: botIdOf(token),
    groupId
  };
}

function modelClient(): ClaudeClient | null {
  if (fake) return createFakeClient();
  const apiKey = Deno.env.get('SUPPORT_ANTHROPIC_API_KEY') ?? '';
  return apiKey ? createClaudeClient(apiKey, { maxRetries: 0 }) : null;
}

Deno.serve(async request => {
  let service: RpcClient | null = null;
  return handleSupportRequest(request, {
    secret: Deno.env.get('CATALOG_SYNC_SECRET'),
    rpc: rpcOf(() => (service ??= serviceClient())),
    telegram: await telegramChannel(),
    client: modelClient(),
    functionsUrl: `${(Deno.env.get('SUPABASE_URL') ?? '').replace(/\/+$/u, '')}/functions/v1`,
    background: work => {
      if (typeof EdgeRuntime !== 'undefined' && EdgeRuntime?.waitUntil) EdgeRuntime.waitUntil(work);
    },
    sleep: ms => new Promise(resolve => setTimeout(resolve, ms)),
    now: () => Date.now(),
    log: (message, detail) => console.error(message, JSON.stringify(detail))
  });
});
