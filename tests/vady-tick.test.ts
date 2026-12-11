import { readFileSync, readdirSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import {
  ClaudeTransportError,
  type ClaudeClient,
  type ClaudeRequest
} from '../supabase/functions/_shared/claude.ts';
import { render } from '../scripts/generate-vady-dossiers.mjs';
import {
  handleVadyRequest,
  runTick,
  type VadyDeps,
  type VadyRpc
} from '../supabase/functions/vady/handler.ts';
import {
  estimateTokens,
  OWNER_LINE_MAX,
  parseReport,
  renderReportMd,
  REPORT_SCHEMA,
  scrub,
  systemPrompt,
  type VadyPacket
} from '../supabase/functions/vady/packet.ts';
import { createFakeClient } from '../supabase/functions/vady/fake-provider.ts';
import { DOSSIERS } from '../supabase/functions/vady/dossiers.ts';

/**
 * Vady, phase 2: the edge function's logic on the fake provider and a recording database. What must
 * hold: nothing that looks like a person leaves for the model; the line fits; the strong model is
 * asked exactly when it should be; a failed call is a template, retried twice more and then final;
 * over budget nobody is asked; the secret guards the route.
 */

const SECRET = 's'.repeat(40);

function packet(over: Partial<VadyPacket['finding']> = {}): VadyPacket {
  return {
    finding: {
      id: '11111111-1111-4111-8111-111111111111',
      class: 'catalog.r2_reconciliation_stuck',
      area: 'catalogs',
      title_uk: 'Каталоги R2 не оновлюються',
      severity: 3,
      escalate_model: false,
      cause_key: 'r2_reconciliation',
      status: 'new',
      first_seen_at: '2026-12-10T09:12:00Z',
      last_seen_at: '2026-12-10T10:55:00Z',
      occurrences: 12,
      open_subjects: 9,
      teams: 4,
      peak_subjects: 9,
      reopened_count: 0,
      fix_sha: null,
      evidence_hash: 'abc',
      failed_attempts: 0,
      ...over
    },
    subjects: [
      {
        subject_key: 'catalog:1',
        space_id: '22222222-2222-4222-8222-222222222222',
        space_name: 'Space A',
        since: null,
        evidence: { reason: 'x', owner_email: 'a@b.com', note: 'write to boss@example.org' }
      }
    ],
    subjects_more: 8,
    drill: { kind: 'attempts' }
  };
}

interface Saved {
  ownerLine: string;
  model: string;
  final: boolean;
  reportMd: string;
}

function harness(
  options: {
    packets?: VadyPacket[];
    client?: ClaudeClient | null;
    provider?: VadyDeps['provider'];
    cap?: number;
    spent?: number;
    busy?: boolean;
  } = {}
) {
  const packets = options.packets ?? [packet()];
  const saved: Saved[] = [];
  const attempts: Array<{ model: string; outcome: string; costUsd: number }> = [];
  const ended: Array<Record<string, unknown>> = [];
  const rpc: VadyRpc = {
    tickBegin: () =>
      Promise.resolve({
        busy: options.busy ?? false,
        finding_ids: packets.map(p => p.finding.id),
        cap_usd: options.cap ?? 15,
        spent_usd: options.spent ?? 0,
        exhausted: false
      }),
    tickEnd: detail => {
      ended.push(detail);
      return Promise.resolve();
    },
    packet: id => Promise.resolve(packets.find(p => p.finding.id === id) ?? null),
    recordAttempt: input => {
      attempts.push({ model: input.model, outcome: input.outcome, costUsd: input.costUsd });
      return Promise.resolve();
    },
    saveReport: input => {
      saved.push(input);
      return Promise.resolve(true);
    }
  };
  const deps: VadyDeps = {
    secret: SECRET,
    client: options.client === undefined ? createFakeClient('fake') : options.client,
    provider: options.provider ?? 'fake',
    rpc,
    dossier: klass => DOSSIERS[klass] ?? null,
    now: () => Date.now()
  };
  return { deps, saved, attempts, ended };
}

/** A client that records what it was asked and answers from a script. */
function scripted(answer: (request: ClaudeRequest) => Record<string, unknown> | 'down') {
  const requests: ClaudeRequest[] = [];
  const client: ClaudeClient = {
    create(request) {
      requests.push(request);
      const reply = answer(request);
      if (reply === 'down') return Promise.reject(new ClaudeTransportError(500));
      return Promise.resolve({
        stopReason: 'end_turn',
        text: JSON.stringify(reply),
        usage: { input: 10_000, output: 1_000, cacheRead: 5_000, cacheWrite: 0 }
      });
    }
  };
  return { client, requests };
}

const good = (over: Record<string, unknown> = {}) => ({
  owner_line: 'Каталоги не оновлюються.',
  summary: 's',
  impact: { subjects: 1, teams: 1, since: 'x' },
  hypothesis: 'h',
  code_refs: [],
  confidence: 'high',
  next_steps: [],
  verify_sql: ['select 1', 'delete from x'],
  escalate: false,
  ...over
});

describe('what leaves for the model', () => {
  it('scrubs emails and the keys that name a person', () => {
    expect(scrub(packet()).subjects[0]!.evidence).toEqual({
      reason: 'x',
      note: 'write to [email]'
    });
    expect(JSON.stringify(scrub({ a: ['x@y.io'], full_name: 'Іван' }))).toBe('{"a":["[email]"]}');
  });

  it('sends the packet scrubbed, the dossier in a cached system prompt of 512 tokens or more', async () => {
    const { client, requests } = scripted(() => good());
    const h = harness({ client, provider: 'claude' });
    await runTick(h.deps);
    expect(requests).toHaveLength(1);
    const request = requests[0]!;
    expect(request.model).toBe('claude-haiku-5-5');
    expect(request.effort).toBe('medium');
    expect(request.cacheSystem).toBe(true);
    expect(request.schema).toBe(REPORT_SCHEMA);
    expect(request.system).toContain('# catalog.r2_reconciliation_stuck');
    expect(estimateTokens(request.system)).toBeGreaterThanOrEqual(512);
    expect(request.user).not.toMatch(/a@b\.com|boss@example\.org/u);
    expect(request.user).toContain('Space A');
  });

  it('every class has a system prompt of 512 tokens or more', () => {
    for (const klass of Object.keys(DOSSIERS))
      expect(estimateTokens(systemPrompt(DOSSIERS[klass]!, klass)), klass).toBeGreaterThanOrEqual(
        512
      );
    expect(estimateTokens(systemPrompt(null, 'x.y'))).toBeGreaterThanOrEqual(512);
  });
});

describe('the answer', () => {
  it('is checked against the schema and the line is cut to 110', () => {
    const p = packet();
    const long = parseReport(good({ owner_line: 'д'.repeat(400) }), p)!;
    expect(long.owner_line.length).toBeLessThanOrEqual(OWNER_LINE_MAX);
    expect(long.verify_sql).toEqual(['select 1']);
    expect(long.impact).toEqual({ subjects: 9, teams: 4, since: '2026-12-10T09:12:00Z' });
    expect(parseReport(good({ confidence: 'sure' }), p)).toBeNull();
    expect(parseReport({ owner_line: 'x' }, p)).toBeNull();
    expect(parseReport('text', p)).toBeNull();
  });

  it('the schema asks for every field of the contract', () => {
    expect(REPORT_SCHEMA.required).toEqual([
      'owner_line',
      'summary',
      'impact',
      'hypothesis',
      'code_refs',
      'confidence',
      'next_steps',
      'verify_sql',
      'escalate'
    ]);
  });
});

describe('escalation', () => {
  const run = async (answer: (r: ClaudeRequest) => Record<string, unknown> | 'down', over = {}) => {
    const s = scripted(answer);
    const h = harness({ client: s.client, provider: 'claude', packets: [packet(over)] });
    const summary = await runTick(h.deps);
    return { ...h, ...s, summary };
  };

  it('stays on Haiku when it is sure', async () => {
    const r = await run(() => good());
    expect(r.requests.map(x => x.model)).toEqual(['claude-haiku-5-5']);
    expect(r.saved[0]).toMatchObject({ model: 'claude-haiku-5-5', final: true });
  });

  it('asks Sonnet when Haiku says escalate or is not confident', async () => {
    for (const flag of [{ escalate: true }, { confidence: 'low' }]) {
      const r = await run(x =>
        x.model === 'claude-haiku-5-5' ? good(flag) : good({ owner_line: 'Sonnet.' })
      );
      expect(r.requests.map(x => x.model)).toEqual(['claude-haiku-5-5', 'claude-sonnet-5-5']);
      expect(r.saved[0]).toMatchObject({ model: 'claude-sonnet-5-5', ownerLine: 'Sonnet.' });
      expect(r.summary.escalated).toBe(1);
    }
  });

  it('goes straight to Sonnet for a class that demands it', async () => {
    const r = await run(() => good(), { escalate_model: true });
    expect(r.requests.map(x => x.model)).toEqual(['claude-sonnet-5-5']);
  });

  it("keeps Haiku's answer when the strong model fails", async () => {
    const r = await run(x =>
      x.model === 'claude-haiku-5-5' ? good({ confidence: 'low' }) : 'down'
    );
    expect(r.saved[0]).toMatchObject({ model: 'claude-haiku-5-5', final: true });
    expect(r.attempts.map(a => a.outcome)).toEqual(['completed', 'failed']);
  });
});

describe('the report the owner reads', () => {
  const answer = (over: Partial<Parameters<typeof renderReportMd>[1] & object> = {}) => ({
    owner_line: 'Рядок.',
    summary: 'Не оновлюються з 2026-12-10T09:12:00Z.',
    impact: { subjects: 9, teams: 4, since: '2026-12-10T09:12:00Z' },
    hypothesis: 'Раунд завис о 2026-12-10 10:55:00.123456+00:00.',
    code_refs: [],
    confidence: 'high' as const,
    next_steps: ['Перевірити спроби після 2026-12-10T10:55:00+00:00'],
    verify_sql: ["select 1 where now() > '2026-12-10T09:12:00Z'"],
    escalate: false,
    ...over
  });

  it('shows dates as Kyiv day and time, never as ISO', () => {
    const md = renderReportMd(packet(), answer(), 'm', null);
    expect(md).toContain('Вперше 10.12, 11:12, востаннє 10.12, 12:55,');
    expect(md).toContain('Не оновлюються з 10.12, 11:12.');
    expect(md).toContain('Раунд завис о 10.12, 12:55.');
    expect(md).toContain('- Перевірити спроби після 10.12, 12:55');
    // A literal of a query stays a literal.
    expect(md).toContain("now() > '2026-12-10T09:12:00Z'");
  });

  it('follows Kyiv across midnight and summer time', () => {
    const md = renderReportMd(
      packet({ first_seen_at: '2026-06-30T21:05:00Z', last_seen_at: '2026-12-31T22:00:00+00:00' }),
      null,
      'template',
      null
    );
    expect(md).toContain('Вперше 01.07, 00:05, востаннє 01.01, 00:00,');
  });

  it('names the confidence in Ukrainian', () => {
    for (const [confidence, word] of [
      ['high', 'висока'],
      ['medium', 'середня'],
      ['low', 'низька']
    ] as const) {
      const md = renderReportMd(packet(), answer({ confidence }), 'm', null);
      expect(md).toContain(`**Гіпотеза (${word} впевненість):**`);
      expect(md).not.toContain(`(${confidence})`);
    }
  });
});

describe('failures and the budget', () => {
  it('a failed call is a template with the raw report, retried until the third time', async () => {
    for (const [failed, final] of [
      [0, false],
      [1, false],
      [2, true]
    ] as const) {
      const s = scripted(() => 'down');
      const h = harness({
        client: s.client,
        provider: 'claude',
        packets: [packet({ failed_attempts: failed })]
      });
      const summary = await runTick(h.deps);
      expect(h.saved[0]).toMatchObject({ model: 'template', final });
      expect(h.saved[0]!.reportMd).toContain('## Досьє класу');
      expect(h.saved[0]!.ownerLine.length).toBeLessThanOrEqual(OWNER_LINE_MAX);
      expect(h.attempts).toEqual([
        expect.objectContaining({ model: 'claude-haiku-5-5', outcome: 'failed', costUsd: 0 })
      ]);
      expect(summary).toMatchObject({ failed: 1, templates: 1 });
    }
  });

  it('a malformed answer counts as a failed attempt, and is billed', async () => {
    const s = scripted(() => ({ nonsense: true }));
    const h = harness({ client: s.client, provider: 'claude' });
    await runTick(h.deps);
    expect(h.attempts[0]).toMatchObject({ outcome: 'failed' });
    expect(h.attempts[0]!.costUsd).toBeGreaterThan(0);
    expect(h.saved[0]).toMatchObject({ model: 'template', final: false });
  });

  it('no key: a final template, nothing recorded as an attempt', async () => {
    const h = harness({ client: null, provider: 'none' });
    await runTick(h.deps);
    expect(h.saved[0]).toMatchObject({ model: 'template', final: true });
    expect(h.attempts).toEqual([]);
  });

  it('prices a call from its usage: Haiku 0.10 / 0.50 / 0.01 per MTok', async () => {
    const s = scripted(() => good());
    const h = harness({ client: s.client, provider: 'claude' });
    const summary = await runTick(h.deps);
    // 10 000 in, 1 000 out, 5 000 cache read.
    expect(h.attempts[0]!.costUsd).toBeCloseTo(0.001 + 0.0005 + 0.00005, 9);
    expect(summary.costUsd).toBeCloseTo(0.00155, 9);
  });

  it('at the cap nobody is asked: templates, final', async () => {
    const s = scripted(() => good());
    const h = harness({ client: s.client, provider: 'claude', cap: 15, spent: 15 });
    await runTick(h.deps);
    expect(s.requests).toHaveLength(0);
    expect(h.saved[0]).toMatchObject({ model: 'template', final: true });
  });

  it('stops asking mid-tick when the cap is reached', async () => {
    const s = scripted(() => good());
    const two = [packet(), packet({ evidence_hash: 'z' })];
    two[1]!.finding.id = '33333333-3333-4333-8333-333333333333';
    const h = harness({ client: s.client, provider: 'claude', packets: two, cap: 0.001, spent: 0 });
    await runTick(h.deps);
    expect(s.requests).toHaveLength(1);
    expect(h.saved.map(x => x.model)).toEqual(['claude-haiku-5-5', 'template']);
  });

  it('fake provider answers without a network and is saved as fake', async () => {
    const h = harness({ client: createFakeClient('fake-low'), provider: 'fake' });
    const summary = await runTick(h.deps);
    expect(h.saved[0]).toMatchObject({ model: 'fake', final: true });
    expect(summary.escalated).toBe(1);
    const down = harness({ client: createFakeClient('fake-down'), provider: 'fake' });
    await runTick(down.deps);
    expect(down.saved[0]).toMatchObject({ model: 'template' });
    const refuse = harness({ client: createFakeClient('fake-refuse'), provider: 'fake' });
    await runTick(refuse.deps);
    expect(refuse.attempts[0]).toMatchObject({ outcome: 'refused' });
  });

  it('answers busy and does nothing while another tick runs', async () => {
    const h = harness({ busy: true });
    expect(await runTick(h.deps)).toMatchObject({ busy: true, processed: 0 });
    expect(h.saved).toEqual([]);
  });

  it('always ends the tick in the journal', async () => {
    const h = harness();
    await runTick(h.deps);
    expect(h.ended).toHaveLength(1);
  });
});

describe('the route', () => {
  const post = (path: string, secret?: string, method = 'POST') =>
    new Request(`https://x.test/functions/v1/vady${path}`, {
      method,
      headers: secret ? { 'x-catalog-sync-secret': secret } : {}
    });

  it('needs the worker secret', async () => {
    const h = harness();
    expect((await handleVadyRequest(post('/tick'), h.deps)).status).not.toBe(200);
    expect((await handleVadyRequest(post('/tick', 'x'.repeat(40)), h.deps)).status).not.toBe(200);
    expect(h.saved).toEqual([]);
    const ok = await handleVadyRequest(post('/tick', SECRET), h.deps);
    expect(ok.status).toBe(200);
    expect(h.saved).toHaveLength(1);
  });

  it('has no owner routes without their wiring, and refuses other methods', async () => {
    const h = harness();
    for (const route of ['/telegram', '/agent', '/connect', '/nothing'])
      expect((await handleVadyRequest(post(route, SECRET), h.deps)).status).toBe(404);
    expect((await handleVadyRequest(post('/tick', SECRET, 'GET'), h.deps)).status).toBe(405);
  });
});

describe('dossiers.ts', () => {
  it('is what the markdown produces', () => {
    expect(readFileSync('supabase/functions/vady/dossiers.ts', 'utf8')).toBe(render());
    expect(Object.keys(DOSSIERS).sort()).toEqual(
      readdirSync('supabase/functions/vady/dossiers')
        .filter(name => name.endsWith('.md'))
        .map(name => name.slice(0, -3))
        .sort()
    );
  });
});
