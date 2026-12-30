import { query } from './db.js';
import type { ResolvedPeriod } from './types.js';

/**
 * soty-mcp: what a person's own agent did in Soty through a key. Reads two projections granted to
 * the read-only role: ids, tools, codes, states and times. No key, no name of a key, no argument
 * and no answer is there to select.
 */
export interface AgentCall {
  id: string;
  access_id: string;
  tool: string;
  level: string;
  client: string | null;
  state: string;
  code: string | null;
  steps: number;
  audited: boolean;
  started_at: string;
  duration_ms: number | null;
}
export interface AgentAccess {
  id: string;
  level: string;
  spaces: number;
  created_at: string;
  expires_at: string | null;
  revoked_at: string | null;
  last_used_at: string | null;
}
export interface AgentAccessTrail {
  supported: boolean;
  accesses: AgentAccess[];
  /** Newest first. */
  calls: AgentCall[];
  /** made → used → ended (revoked or over); for one call its own state. */
  last_proven_stage: string | null;
  findings: string[];
  blind_spots: string[];
}
export interface AgentAccessSummary {
  supported: boolean;
  accesses: { made: number; used: number; revoked: number; working_now: number; people: number };
  calls: {
    total: number;
    by_state: { state: string; count: number }[];
    by_tool: { tool: string; count: number; not_done: number }[];
    by_code: { code: string; count: number }[];
    by_client: { client: string; count: number }[];
  };
  blind_spots: string[];
}

const BLIND_SPOTS = [
  'A request without a valid key leaves no row: the 401 answers are only in the logs of the edge function mcp.',
  'A call over the rate limit is refused without a row, so RATE_LIMITED is not counted here.',
  'What the agent did with an answer is not known to Soty. What a write changed is in the space history (details.via = agent) and in the tables of the tool itself.'
];
const UUID = /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/u;
const CALL = `id::text, access_id::text, tool, level, client, state, code, steps, audited,
  started_at::text, round(extract(epoch from finished_at - started_at) * 1000)::int as duration_ms`;
const ACCESS = `id::text, level, spaces, created_at::text, expires_at::text, revoked_at::text, last_used_at::text`;

async function installed(): Promise<boolean> {
  const rows = await query<{ count: number }>(
    `select count(*)::int as count from information_schema.views where table_schema = 'public'
      and table_name in ('analytics_agent_accesses', 'analytics_agent_access_calls')`,
    []
  );
  return Number(rows[0]?.count) === 2;
}

/** One call, one access with its last calls, or everything of one person. */
export async function getAgentAccessTrail(subject: string, limit = 50): Promise<AgentAccessTrail> {
  const trail: AgentAccessTrail = {
    supported: await installed(),
    accesses: [],
    calls: [],
    last_proven_stage: null,
    findings: [],
    blind_spots: [...BLIND_SPOTS]
  };
  if (!trail.supported) {
    trail.blind_spots.unshift(
      'The agent access views are not installed (migration 20270426100000).'
    );
    return trail;
  }
  const wanted = subject.trim().toLowerCase();
  if (UUID.test(wanted)) {
    trail.calls = await query<AgentCall>(
      `select ${CALL} from public.analytics_agent_access_calls
        where id = $1::uuid or access_id = $1::uuid order by started_at desc limit $2`,
      [wanted, limit]
    );
    trail.accesses = await query<AgentAccess>(
      `select ${ACCESS} from public.analytics_agent_accesses
        where id = $1::uuid or id = $2::uuid or user_id = $1::uuid order by created_at desc limit 50`,
      [wanted, trail.calls[0]?.access_id ?? null]
    );
  } else {
    trail.accesses = await query<AgentAccess>(
      `select ${ACCESS} from public.analytics_agent_accesses
        where user_id = (select id from public.analytics_users where email_normalized = $1 limit 1)
        order by created_at desc limit 50`,
      [wanted]
    );
  }
  if (!trail.calls.length && trail.accesses.length)
    trail.calls = await query<AgentCall>(
      `select ${CALL} from public.analytics_agent_access_calls
        where access_id = any($1::uuid[]) order by started_at desc limit $2`,
      [trail.accesses.map(access => access.id), limit]
    );
  explain(trail, UUID.test(wanted) ? trail.calls.find(call => call.id === wanted) : undefined);
  return trail;
}

function explain(trail: AgentAccessTrail, one: AgentCall | undefined): void {
  const say = (line: string) => trail.findings.push(line);
  if (!trail.accesses.length) {
    say('insufficient: no access of this person or id (keys gone for 90 days are deleted).');
    return;
  }
  const now = Date.now();
  const over = (access: AgentAccess) =>
    access.revoked_at !== null ||
    (access.expires_at !== null && Date.parse(access.expires_at) <= now);
  if (one) {
    trail.last_proven_stage = one.state;
    if (one.code) say(`fact: the call ended with ${one.code}.`);
  } else
    trail.last_proven_stage = trail.accesses.every(over)
      ? 'ended'
      : trail.accesses.some(access => access.last_used_at !== null)
        ? 'used'
        : 'made';
  if (trail.accesses.every(over)) say('fact: every access here is revoked or over.');
  if (trail.last_proven_stage === 'made')
    say(
      'fact: the access was made and no tool was ever called: the agent was not connected, or its header is wrong (then the edge log of mcp shows 401).'
    );
  const cut = trail.calls.filter(
    call => call.state === 'running' && Date.parse(call.started_at) < now - 180_000
  );
  if (cut.length)
    say(
      `fact: ${cut.length} call(s) began and never ended: the function was cut off; the same request_id finishes them.`
    );
  const failed = trail.calls.filter(call => call.state === 'failed');
  if (failed.length)
    say(
      `fact: ${failed.length} call(s) failed on Soty's side: ${[...new Set(failed.map(call => `${call.tool}/${call.code ?? 'no code'}`))].join(', ')}.`
    );
}

export async function getAgentAccessSummary(period: ResolvedPeriod): Promise<AgentAccessSummary> {
  const summary: AgentAccessSummary = {
    supported: await installed(),
    accesses: { made: 0, used: 0, revoked: 0, working_now: 0, people: 0 },
    calls: { total: 0, by_state: [], by_tool: [], by_code: [], by_client: [] },
    blind_spots: [...BLIND_SPOTS]
  };
  if (!summary.supported) return summary;
  const range = [period.start ?? '1970-01-01T00:00:00Z', period.end];
  const within = (column: string) => `${column} between $1::timestamptz and $2::timestamptz`;
  const accesses = await query<AgentAccessSummary['accesses']>(
    `select count(*) filter (where ${within('created_at')})::int as made,
            count(*) filter (where ${within('last_used_at')})::int as used,
            count(*) filter (where ${within('revoked_at')})::int as revoked,
            count(*) filter (where revoked_at is null and (expires_at is null or expires_at > now()))::int as working_now,
            count(distinct user_id) filter (where ${within('last_used_at')})::int as people
       from public.analytics_agent_accesses`,
    range
  );
  if (accesses[0]) summary.accesses = accesses[0];
  const by = <T>(columns: string, where = 'true') =>
    query<T & Record<string, unknown>>(
      `select ${columns} from public.analytics_agent_access_calls
        where ${within('started_at')} and ${where} group by 1 order by 2 desc, 1 limit 50`,
      range
    );
  summary.calls.by_state = await by('state, count(*)::int as count');
  summary.calls.by_tool = await by(
    `tool, count(*)::int as count,
     count(*) filter (where state <> 'succeeded' and code is distinct from 'CONFIRMATION_REQUIRED')::int as not_done`
  );
  summary.calls.by_code = await by('code, count(*)::int as count', 'code is not null');
  summary.calls.by_client = await by(
    `coalesce(client, 'unknown') as client, count(*)::int as count`
  );
  summary.calls.total = summary.calls.by_state.reduce((sum, row) => sum + row.count, 0);
  return summary;
}
