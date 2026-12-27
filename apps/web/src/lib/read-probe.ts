import { namedFlightsSince, pendingFetchCount } from './fetch-activity';

/**
 * What a read was waiting for when it ran out of time (Vady b92b00d1).
 *
 * A read that hits its 15 s deadline said only «timed out»: 590 of them in two days, from the
 * same few computers, while the database answered in 15 ms. This keeps, for each call that goes
 * through `withFreshSession`, when it began and which step it is in, and reads the named
 * requests `fetch-activity` saw, so the deadline can say which request hung, for how long and
 * where. It only observes: it never changes, delays or retries a request, and it holds names of
 * functions and tables, never an address, a query or a value.
 *
 * Phases (tokens only; none spells «token», a word the database guard refuses):
 * - `session`            waiting for the stored session (the auth lock lives here);
 * - `before_send`        the call runs but no named request has gone out yet (still inside the
 *                        client's own session handling);
 * - `awaiting_response`  a request went out and no answer came: line, server or proxy;
 * - `answered`           an answer's head came and the call has not finished: body not read;
 * - `refresh`            renewing a rejected session;
 * - `retry_…`            the request sent again with the renewed session, then one of the above.
 */
interface Call {
  startedAt: number;
  step: 'session' | 'request' | 'refresh' | 'retry';
  retryStartedAt: number;
}

const calls = new Set<Call>();
const now = () => (typeof performance !== 'undefined' ? performance.now() : Date.now());

export interface ReadProbeHandle {
  step(step: Call['step']): void;
  end(): void;
}

/** Starts watching one call. */
export function beginReadProbe(): ReadProbeHandle {
  const call: Call = { startedAt: now(), step: 'session', retryStartedAt: 0 };
  calls.add(call);
  return {
    step(step) {
      call.step = step;
      if (step === 'retry') call.retryStartedAt = now();
    },
    end() {
      calls.delete(call);
    }
  };
}

export interface ReadProbeReport {
  /** `rpc:<name>`, `fn:<name>`, `rest:<table>`, `unnamed` (no named request seen) or `none`. */
  request: string;
  /** See the phases above; `no_request` when the read had no call in flight. */
  phase: string;
  /** How long that request, or that step, had been waiting. */
  waitedMs: number;
  /** Requests of the page still unanswered, the read's own included. */
  parallel: number;
}

/** The start time to give `readProbeReport`: a `performance.now()` reading. */
export const readProbeClock = now;

/**
 * What the read that began at `since` was waiting for. Call it before aborting anything: an
 * abort ends the calls and with them the evidence.
 */
export function readProbeReport(since: number): ReadProbeReport {
  const at = now();
  const parallel = pendingFetchCount();
  const mine = namedFlightsSince(since);
  const owners = [...calls].filter(call => call.startedAt >= since).sort(by);
  const call = owners[0];
  const retry = call?.step === 'retry' ? 'retry_' : '';
  const pending = mine.find(flight => flight.answeredAt === null && !flight.failed);
  if (pending)
    return {
      request: pending.label,
      phase: `${retry}awaiting_response`,
      waitedMs: wait(at - pending.startedAt),
      parallel
    };
  if (!call) return { request: 'none', phase: 'no_request', waitedMs: 0, parallel };
  if (call.step === 'session' || call.step === 'refresh')
    return { request: 'unnamed', phase: call.step, waitedMs: wait(at - call.startedAt), parallel };
  const since2 = call.step === 'retry' ? call.retryStartedAt : call.startedAt;
  const answered = mine.filter(flight => flight.startedAt >= since2 && flight.answeredAt !== null);
  const last = answered[answered.length - 1];
  return {
    request: last?.label ?? 'unnamed',
    phase: `${retry}${last ? 'answered' : 'before_send'}`,
    waitedMs: wait(at - (last?.answeredAt ?? since2)),
    parallel
  };
}

function by(a: Call, b: Call): number {
  return a.startedAt - b.startedAt;
}

function wait(milliseconds: number): number {
  return Math.max(0, Math.round(milliseconds));
}

/** Where the page was: in front or not, online or not. `visible_online`, `hidden_offline`, … */
export function pageContext(): string {
  const visible = typeof document === 'undefined' || document.visibilityState === 'visible';
  const online = typeof navigator === 'undefined' || navigator.onLine !== false;
  return `${visible ? 'visible' : 'hidden'}_${online ? 'online' : 'offline'}`;
}

/** For tests. */
export function resetReadProbe(): void {
  calls.clear();
}
