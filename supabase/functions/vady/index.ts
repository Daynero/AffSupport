import { createClient } from 'npm:@supabase/supabase-js@2';
import type { ClaudeClient } from '../_shared/claude.ts';
import { createClaudeClient } from '../_shared/claude-sdk.ts';
import { DOSSIERS } from './dossiers.ts';
import { createFakeClient, isFakeMode } from './fake-provider.ts';
import { handleVadyRequest, type VadyDeps, type VadyRpc } from './handler.ts';

/**
 * Wiring only. The key is `VADY_ANTHROPIC_API_KEY`, a secret of its own with its own spend limit;
 * the product's ANTHROPIC_API_KEY is not read here. `SOTY_VADY_PROVIDER=fake` (or fake-low,
 * fake-down, fake-refuse) replaces the model with a stand-in that needs no network.
 */
interface RpcResult {
  data: unknown;
  error: { message?: string } | null;
}
interface RpcClient {
  rpc: (name: string, parameters: Record<string, unknown>) => Promise<RpcResult>;
}

function serviceClient(): RpcClient {
  const url = Deno.env.get('SUPABASE_URL');
  const key = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY');
  if (!url || !key) throw new Error('VADY_UNAVAILABLE');
  return createClient(url, key, {
    auth: { persistSession: false, autoRefreshToken: false }
  }) as unknown as RpcClient;
}

function rpcOf(client: () => RpcClient): VadyRpc {
  const call = async (name: string, parameters: Record<string, unknown>) => {
    const { data, error } = await client().rpc(name, parameters);
    // Only the function's name leaves: never the database's message.
    if (error) throw new Error(`VADY_RPC_${name}`);
    return data;
  };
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

Deno.serve(request => {
  let service: RpcClient | null = null;
  const { client, kind } = provider();
  return handleVadyRequest(request, {
    secret: Deno.env.get('CATALOG_SYNC_SECRET'),
    client,
    provider: kind,
    rpc: rpcOf(() => (service ??= serviceClient())),
    dossier: klass => DOSSIERS[klass] ?? null,
    now: () => Date.now(),
    log: (message, detail) => console.error(message, JSON.stringify(detail))
  });
});
