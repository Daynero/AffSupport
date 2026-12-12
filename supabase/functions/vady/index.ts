import { createClient } from 'npm:@supabase/supabase-js@2';
import { PRODUCTION_SITE_ORIGIN } from '../../../packages/shared/dist/release.js';
import { authorizeCaller, type CallerAuthClient } from '../_shared/auth.ts';
import type { ClaudeClient } from '../_shared/claude.ts';
import { createClaudeClient } from '../_shared/claude-sdk.ts';
import { DOSSIERS } from './dossiers.ts';
import { createFakeClient, isFakeMode } from './fake-provider.ts';
import { handleVadyRequest, type VadyDeps, type VadyRpc } from './handler.ts';
import type { OwnerDeps, OwnerRpc } from './owner.ts';
import { createFakeTelegram, createTelegramTransport, webhookSecret } from './telegram.ts';

/**
 * Wiring only. The key is `VADY_ANTHROPIC_API_KEY`, a secret of its own with its own spend limit;
 * the product's ANTHROPIC_API_KEY is not read here. `VADY_TELEGRAM_BOT_TOKEN` is the bot's.
 * `SOTY_VADY_PROVIDER=fake` (or fake-low, fake-down, fake-refuse) replaces the model and Telegram
 * with stand-ins that need no network.
 */
interface RpcResult {
  data: unknown;
  error: { message?: string } | null;
}
interface RpcClient {
  rpc: (name: string, parameters: Record<string, unknown>) => Promise<RpcResult>;
}

function serviceClient(): RpcClient & CallerAuthClient {
  const url = Deno.env.get('SUPABASE_URL');
  const key = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY');
  if (!url || !key) throw new Error('VADY_UNAVAILABLE');
  return createClient(url, key, {
    auth: { persistSession: false, autoRefreshToken: false }
  }) as unknown as RpcClient & CallerAuthClient;
}

function caller(client: () => RpcClient) {
  return async (name: string, parameters: Record<string, unknown>) => {
    const { data, error } = await client().rpc(name, parameters);
    // Only the function's name leaves: never the database's message.
    if (error) throw new Error(`VADY_RPC_${name}`);
    return data;
  };
}

function ownerRpcOf(client: () => RpcClient): OwnerRpc {
  const call = caller(client);
  return {
    connectBegin: async codeHash =>
      (await call('service_vady_connect_begin', { p_code_hash: codeHash })) as string,
    connectRedeem: async (codeHash, chatId) =>
      (await call('service_vady_connect_redeem', {
        p_code_hash: codeHash,
        p_chat_id: chatId
      })) === true,
    claimDelivery: async limit =>
      (await call('service_vady_claim_delivery', { p_limit: limit })) as never,
    deliveryDone: async input => {
      await call('service_vady_delivery_done', {
        p_kind: input.kind,
        p_sent: input.sent,
        p_finding: input.finding ?? null,
        p_message_id: input.messageId ?? null
      });
    },
    claimDigests: async () => (await call('service_vady_claim_digests', {})) as never,
    digestDone: async input => {
      await call('service_vady_digest_done', {
        p_kind: input.kind,
        p_period: input.period,
        p_sent: input.sent,
        p_message_id: input.messageId ?? null
      });
    },
    ownerAction: async (chatId, finding, to) =>
      (await call('service_vady_owner_action', {
        p_chat_id: chatId,
        p_finding: finding,
        p_to: to
      })) as never,
    report: async (chatId, finding) =>
      (await call('service_vady_report', { p_chat_id: chatId, p_finding: finding })) as never,
    card: async finding => (await call('service_vady_card', { p_finding: finding })) as never,
    cardsStale: async limit =>
      (await call('service_vady_cards_stale', { p_limit: limit })) as never,
    cardDone: async (finding, status) => {
      await call('service_vady_card_done', { p_finding: finding, p_status: status });
    },
    agent: async input =>
      (await call('service_vady_agent', {
        p_token_sha256: input.tokenHash,
        p_action: input.action,
        p_finding: input.finding,
        p_actor: input.actor,
        p_sha: input.sha,
        p_note: input.note
      })) as never
  };
}

/** The admin check is the database's own, asked with the caller's token. */
async function isAdmin(request: Request, service: () => CallerAuthClient): Promise<boolean> {
  const { jwt } = await authorizeCaller(request, service());
  const url = Deno.env.get('SUPABASE_URL');
  const anonKey = Deno.env.get('SUPABASE_ANON_KEY');
  if (!url || !anonKey) throw new Error('VADY_UNAVAILABLE');
  const asCaller = createClient(url, anonKey, {
    global: { headers: { authorization: `Bearer ${jwt}` } },
    auth: { persistSession: false, autoRefreshToken: false }
  }) as unknown as RpcClient;
  const { data, error } = await asCaller.rpc('is_admin', {});
  return !error && data === true;
}

async function telegramChannel(): Promise<OwnerDeps['telegram']> {
  const token = Deno.env.get('VADY_TELEGRAM_BOT_TOKEN') ?? '';
  if (isFakeMode(Deno.env.get('SOTY_VADY_PROVIDER'))) {
    // Without a bot token the stand-in's webhook secret still derives from something secret.
    const seed = token || `fake:${Deno.env.get('SUPABASE_SERVICE_ROLE_KEY') ?? ''}`;
    return {
      transport: createFakeTelegram(line => console.log(line)),
      webhookSecret: await webhookSecret(seed)
    };
  }
  if (!token) return null;
  return {
    transport: createTelegramTransport(token),
    webhookSecret: await webhookSecret(token)
  };
}

function rpcOf(client: () => RpcClient): VadyRpc {
  const call = caller(client);
  return {
    tickBegin: async limit => (await call('service_vady_tick_begin', { p_limit: limit })) as never,
    tickEnd: async detail => {
      await call('service_vady_tick_end', { p_detail: detail });
    },
    packet: async id => (await call('service_vady_packet', { p_finding: id })) as never,
    recordAttempt: async input => {
      await call('service_vady_record_attempt', {
        p_finding: input.finding,
        p_evidence_hash: input.evidenceHash,
        p_model: input.model,
        p_outcome: input.outcome,
        p_cost_usd: input.costUsd,
        p_usage: input.usage,
        p_reason: input.reason
      });
    },
    saveReport: async input =>
      (await call('service_vady_save_report', {
        p_finding: input.finding,
        p_evidence_hash: input.evidenceHash,
        p_owner_line: input.ownerLine,
        p_report_md: input.reportMd,
        p_report_json: input.reportJson,
        p_model: input.model,
        p_final: input.final
      })) === true
  };
}

function provider(): { client: ClaudeClient | null; kind: VadyDeps['provider'] } {
  const fake = Deno.env.get('SOTY_VADY_PROVIDER');
  if (isFakeMode(fake)) return { client: createFakeClient(fake), kind: 'fake' };
  const apiKey = Deno.env.get('VADY_ANTHROPIC_API_KEY') ?? '';
  if (apiKey) return { client: createClaudeClient(apiKey, { maxRetries: 0 }), kind: 'claude' };
  return { client: null, kind: 'none' };
}

Deno.serve(async request => {
  let service: (RpcClient & CallerAuthClient) | null = null;
  const lazy = () => (service ??= serviceClient());
  const { client, kind } = provider();
  return handleVadyRequest(request, {
    secret: Deno.env.get('CATALOG_SYNC_SECRET'),
    client,
    provider: kind,
    rpc: rpcOf(lazy),
    owner: {
      rpc: ownerRpcOf(lazy),
      telegram: await telegramChannel(),
      isAdmin: incoming => isAdmin(incoming, lazy),
      siteUrl: Deno.env.get('WISHLY_SITE_URL') || PRODUCTION_SITE_ORIGIN,
      functionsUrl: `${(Deno.env.get('SUPABASE_URL') ?? '').replace(/\/+$/u, '')}/functions/v1`
    },
    dossier: klass => DOSSIERS[klass] ?? null,
    now: () => Date.now(),
    log: (message, detail) => console.error(message, JSON.stringify(detail))
  });
});
