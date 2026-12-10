/**
 * Edge function `vady`. Routes: /tick (this phase); /telegram, /agent and /connect belong to phase 3
 * and are answered "not available" until their handlers are added to ROUTES.
 *
 * A tick takes up to five findings whose report is out of date, asks Claude for each (Haiku, then
 * Sonnet when it asks for it, the class demands it or confidence is low), and writes the answer
 * through the database. Without a key, over budget, or after a failed call the finding gets a
 * template line and the raw report instead; a failed call is tried again at the next tick, three
 * times at most. The key is never logged and never leaves index.ts.
 */
import { requireNamedWorkerSecret } from '../_shared/auth.ts';
import {
  callStructured,
  type ClaudeClient,
  type ClaudeModel,
  type UsageRecord
} from '../_shared/claude.ts';
import { errorResponse, mapUnknownError, successResponse } from '../_shared/errors.ts';
import {
  MODELS,
  parseReport,
  REPORT_SCHEMA,
  renderReportMd,
  scrub,
  systemPrompt,
  templateLine,
  userMessage,
  type VadyPacket,
  type VadyReport
} from './packet.ts';

export interface TickBegin {
  busy: boolean;
  finding_ids?: string[];
  cap_usd?: number | string;
  spent_usd?: number | string;
  exhausted?: boolean;
}

export interface VadyRpc {
  tickBegin(limit: number): Promise<TickBegin>;
  tickEnd(detail: Record<string, unknown>): Promise<void>;
  packet(id: string): Promise<VadyPacket | null>;
  recordAttempt(input: {
    finding: string;
    evidenceHash: string | null;
    model: string;
    outcome: 'completed' | 'refused' | 'failed';
    costUsd: number;
    usage: Record<string, number> | null;
    reason: string | null;
  }): Promise<void>;
  saveReport(input: {
    finding: string;
    evidenceHash: string | null;
    ownerLine: string;
    reportMd: string;
    reportJson: Record<string, unknown>;
    model: string;
    final: boolean;
  }): Promise<boolean>;
}

export interface VadyDeps {
  /** `CATALOG_SYNC_SECRET`. */
  secret: string | undefined;
  /** Null: no key and no fake, so only templates are written. */
  client: ClaudeClient | null;
  /** 'fake' when the client is the stand-in; recorded as the report's model. */
  provider: 'claude' | 'fake' | 'none';
  rpc: VadyRpc;
  dossier: (klass: string) => string | null;
  now: () => number;
  log?: (message: string, detail: Record<string, string | number | boolean | null>) => void;
}

export const TICK_LIMIT = 5;
export const MAX_ATTEMPTS = 3;
/** Past this a tick starts no new finding: the platform's request limit is the hard stop. */
const WALL_MS = 100_000;

export interface TickSummary {
  busy: boolean;
  processed: number;
  claude: number;
  templates: number;
  escalated: number;
  failed: number;
  costUsd: number;
}

const num = (value: unknown): number => {
  const parsed = typeof value === 'number' ? value : Number(value);
  return Number.isFinite(parsed) ? parsed : 0;
};

interface Answer {
  report: VadyReport;
  model: string;
}

export async function runTick(deps: VadyDeps): Promise<TickSummary> {
  const summary: TickSummary = {
    busy: false,
    processed: 0,
    claude: 0,
    templates: 0,
    escalated: 0,
    failed: 0,
    costUsd: 0
  };
  const begin = await deps.rpc.tickBegin(TICK_LIMIT);
  if (begin.busy) return { ...summary, busy: true };
  const started = deps.now();
  const cap = num(begin.cap_usd);
  let spent = num(begin.spent_usd);

  try {
    for (const id of begin.finding_ids ?? []) {
      if (deps.now() - started > WALL_MS) break;
      const raw = await deps.rpc.packet(id);
      if (!raw) continue;
      const packet = scrub(raw);
      const f = packet.finding;
      const dossier = deps.dossier(f.class);
      let answer: Answer | null = null;
      let tried = false;

      const ask = async (kind: 'cheap' | 'strong'): Promise<Answer | null> => {
        if (!deps.client || spent >= cap) return null;
        tried = true;
        const { model, effort } = MODELS[kind];
        let usage: UsageRecord | null = null;
        const outcome = await callStructured(
          deps.client,
          {
            model,
            effort,
            system: systemPrompt(dossier, f.class),
            user: userMessage(packet),
            schema: REPORT_SCHEMA,
            maxTokens: 4096,
            cacheSystem: true
          },
          {
            signal: AbortSignal.timeout(90_000),
            record: entry => {
              usage = entry;
            },
            now: deps.now
          }
        );
        const report = outcome.ok ? parseReport(outcome.value, packet) : null;
        const cost = outcome.costMicroUsd / 1_000_000;
        spent += cost;
        summary.costUsd += cost;
        const recorded = usage as UsageRecord | null;
        await deps.rpc.recordAttempt({
          finding: id,
          evidenceHash: f.evidence_hash,
          model,
          outcome: report
            ? 'completed'
            : !outcome.ok && outcome.reason === 'refused'
              ? 'refused'
              : 'failed',
          costUsd: cost,
          usage: recorded && recorded.costMicroUsd > 0 ? { ...recorded.usage } : null,
          reason: outcome.ok ? (report ? null : 'invalid_shape') : outcome.reason
        });
        if (!report) {
          deps.log?.('vady call failed', {
            finding: id,
            model,
            reason: outcome.ok ? 'invalid_shape' : outcome.reason
          });
          return null;
        }
        summary.claude += 1;
        return { report, model };
      };

      const first = f.escalate_model ? 'strong' : 'cheap';
      answer = await ask(first);
      if (
        answer &&
        first === 'cheap' &&
        (answer.report.escalate || answer.report.confidence === 'low')
      ) {
        const stronger = await ask('strong');
        if (stronger) {
          summary.escalated += 1;
          answer = stronger;
        }
      }

      const model = answer ? (deps.provider === 'fake' ? 'fake' : answer.model) : 'template';
      const report = answer?.report ?? null;
      // A failed call leaves the finding to the next tick until the third failure; with no model
      // to ask (no key, no budget) there is nothing to retry, so the template is the answer.
      const final = !tried || answer !== null || f.failed_attempts + 1 >= MAX_ATTEMPTS;
      const saved = await deps.rpc.saveReport({
        finding: id,
        evidenceHash: f.evidence_hash,
        ownerLine: report ? report.owner_line : templateLine(packet),
        reportMd: renderReportMd(packet, report, model, dossier),
        reportJson: report
          ? { ...report, model: answer!.model }
          : { template: true, failed_attempts: f.failed_attempts + (tried ? 1 : 0) },
        model,
        final
      });
      if (saved) summary.processed += 1;
      if (!report) summary.templates += 1;
      if (tried && !answer) summary.failed += 1;
    }
  } finally {
    await deps.rpc
      .tickEnd({ ...summary, costUsd: Number(summary.costUsd.toFixed(6)) })
      .catch(() => undefined);
  }
  return summary;
}

type Route = (request: Request, deps: VadyDeps) => Promise<Response>;

/** Phase 3 adds '/telegram', '/agent' and '/connect' here, each with its own authentication. */
const ROUTES: Record<string, Route> = {
  '/tick': async (request, deps) => {
    // An empty string, never undefined: the helper's default would read the environment itself.
    await requireNamedWorkerSecret(request, deps.secret ?? '', 'x-catalog-sync-secret');
    return successResponse(await runTick(deps));
  }
};

export function routeOf(request: Request): string {
  const path = new URL(request.url).pathname.replace(/\/+$/u, '');
  const at = path.lastIndexOf('/');
  return at < 0 ? '/' : path.slice(at);
}

export async function handleVadyRequest(request: Request, deps: VadyDeps): Promise<Response> {
  const route = ROUTES[routeOf(request)];
  if (!route) {
    return new Response(JSON.stringify({ ok: false, code: 'VADY_ROUTE_NOT_AVAILABLE' }), {
      status: 404,
      headers: { 'content-type': 'application/json' }
    });
  }
  if (request.method !== 'POST') {
    return new Response(JSON.stringify({ ok: false, code: 'INVALID_INPUT' }), {
      status: 405,
      headers: { 'content-type': 'application/json' }
    });
  }
  try {
    return await route(request, deps);
  } catch (error) {
    return errorResponse(mapUnknownError(error));
  }
}

export type { ClaudeModel };
