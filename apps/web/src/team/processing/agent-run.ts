/**
 * One job handed to Soty, followed to its end through a break in the link.
 *
 * Soty answers a job once, when it is finished, on the request that started it. That request can
 * die minutes in — a restart, a sleeping laptop, a dropped socket — while the job goes on: Soty
 * does not stop work because the page stopped listening, and it is Soty, not the page, that
 * closes the space's operation. So a lost answer says nothing about the job. The page used to
 * read it as a failure and cancel the operation under work that was about to land.
 *
 * Here a lost answer is a question, asked first of Soty and then of the space:
 *  - Soty has the job — wait for its end, however long it takes;
 *  - Soty never got it — hand it over again under the same id. Soty refuses an id it is already
 *    working on, so there are never two jobs for one file;
 *  - Soty is about to update and takes nothing new — it is asked again under the same id, or
 *    the caller that waits for Soty is told at once and offers the job later;
 *  - Soty is away — a caller that can repeat the job waits until it is back, however long that
 *    takes: only the next Soty can say whether the job was cut off;
 *  - Soty restarted and lost it — the space still has the operation open, so it made nothing: a
 *    caller that can repeat the job is told it was cut off, with or without Soty's own record
 *    of it (an older Soty keeps none). For any other the lost link is reported as the failure it
 *    is, and the caller closes the operation. Soty does not tell the space about a job
 *    that failed on this computer, so nobody else would.
 *
 * Everything else Soty says is a real answer and passes straight through.
 */
import { PROCESS_INTERRUPTED, type TeamFileOperationResult } from '@video-compressor/shared';
import { agentUrl, downloadTeamFileWithAgent, fetchAgentDiagnostics } from '../../api/client';
import {
  agentLinkOr,
  isLinkBreak,
  OVER_LINK_LOOK_MS,
  OVER_LINK_WAIT_MS
} from '../../api/over-link';
import { pairingToken } from '../../api/pairing-token';
import { teamApi, type TeamOperationSnapshot } from '../../api/team';
import { agentFetchOptions } from '../../connection';

/** Looks at a job known to be running thin out to this: an encode is minutes, not seconds. */
const SLOW_LOOK_MS = 5_000;
/** How often the space is asked while Soty is away: it may have closed the operation already. */
const SERVER_ASK_MS = 6_000;
/** One look at Soty; a socket that neither answers nor fails must not hold the wait. */
const LOOK_TIMEOUT_MS = 10_000;
/**
 * A request that failed this quickly met a closed door. One that lived longer was accepted, so
 * a restart after it is a restart that took the job with it.
 */
const AT_THE_DOOR_MS = 3_000;
/** Soty refuses a job at once; a request still open after this was taken. */
const ACCEPTED_AFTER_MS = 1_000;
/**
 * How long the space may stay silent about a job Soty has finished. The file is there; calling
 * it failed would have the person make it a second time.
 */
const FINISHED_WAIT_MS = 10 * 60_000;

interface LocalRun {
  operationId: string;
  state: 'running' | 'succeeded' | 'failed' | 'canceled';
  errorCode: string | null;
}

/** What Soty says about one job: when Soty itself started, and the job if it knows it. */
export interface AgentLook {
  startedAt: number | null;
  run: Pick<LocalRun, 'state' | 'errorCode'> | null;
}

/** What the space says about the operation. `unknown` is a read that failed, not an answer. */
type Verdict<T> =
  { kind: 'done'; result: T } | { kind: 'over'; error: Error } | { kind: 'open' | 'unknown' };

interface FollowOptions {
  /** The person's own stop: ends the waiting at once with its reason. */
  signal?: AbortSignal;
  /** How long the job may stay unaccounted for. Time Soty spends working is not counted. */
  waitMs?: number;
  /** Asked at every look that finds no Soty: true waits on, for as long as it is away. */
  whileAway?: () => boolean;
  /** Told once Soty has clearly taken the job: a refusal would have come back by then. */
  accepted?: () => void;
  look?: (operationId: string, signal?: AbortSignal) => Promise<AgentLook>;
}

function stopIfAborted(signal?: AbortSignal): void {
  if (signal?.aborted) throw signal.reason ?? new Error('PROCESS_CANCELED');
}

async function followRun<T>({
  operationId,
  send,
  verdict,
  spaceKnows = false,
  signal,
  waitMs = OVER_LINK_WAIT_MS,
  whileAway,
  accepted,
  look = lookAtRun
}: FollowOptions & {
  operationId: string;
  send: () => Promise<T>;
  verdict: (finishedLocally: boolean) => Promise<Verdict<T>>;
  /** The verdict is the space's own: "open" there means that no result was made. */
  spaceKnows?: boolean;
}): Promise<T> {
  /** The first break: what the caller is told if the job turns out to be lost. */
  let lost: unknown = null;
  /** Soty has shown this job to the page at least once. */
  let seen = false;
  /** Soty said the job is done; it may restart after that and no longer say so. */
  let finished = false;
  /** Since when nobody has been able to say where the job is. */
  let doubtSince: number | null = null;
  let askedServerAt = 0;

  for (let attempt = 1; ; attempt += 1) {
    const sentAt = Date.now();
    /** Soty refused this id: it holds the job, even if it has not listed it yet. */
    let held = false;
    const taken = accepted && setTimeout(accepted, ACCEPTED_AFTER_MS);
    try {
      return await send();
    } catch (error) {
      if (signal?.aborted) throw error;
      const updating = error instanceof Error && error.message === 'UPDATE_PENDING';
      if (updating && whileAway) {
        // The caller holds its queue for an update; nothing should stay open for hours meanwhile.
        if (!lost) throw error;
        doubtSince = null;
      }
      if (isLinkBreak(error) || updating) lost ??= error;
      else if (lost && error instanceof Error && error.message === 'WRONG_STATE') held = true;
      else throw error;
    } finally {
      clearTimeout(taken);
    }
    const lasted = Date.now() - sentAt;
    if (doubtSince === null || lasted >= waitMs) doubtSince = Date.now();

    // The first look is taken at once — most breaks are one lost request, not a lost Soty.
    let pause = attempt === 1 ? 0 : OVER_LINK_LOOK_MS;
    for (;;) {
      if (pause > 0) await agentLinkOr(pause, signal);
      pause = Math.max(pause, OVER_LINK_LOOK_MS);
      const agent = await look(operationId, signal).catch(() => null);
      stopIfAborted(signal);
      const restarted = agent?.startedAt != null && agent.startedAt > sentAt;
      const run = agent?.run ?? null;

      if (run?.state === 'running') {
        seen = true;
        doubtSince = null;
        pause = Math.min(SLOW_LOOK_MS, pause + 1_000);
        continue;
      }
      if (run?.state === 'succeeded') finished = true;
      // Soty's own end cut the job off. The space may still have taken the result a moment
      // before, so it is asked first; if it has none, the caller is told what happened.
      const cutOff = run?.state === 'failed' && run.errorCode === PROCESS_INTERRUPTED;
      if (run?.state === 'failed' && !cutOff) throw new Error(run.errorCode ?? 'PROCESS_FAILED');
      // Soty restores a job its own shutdown cut off as "canceled". Nobody stopped that one:
      // it is a lost job, and is reported as such below.
      if (run?.state === 'canceled' && !restarted)
        throw new Error(run.errorCode ?? 'PROCESS_CANCELED');
      if (agent && !run && held && !restarted) {
        doubtSince = null;
        continue;
      }

      let answer: Verdict<T> = { kind: 'unknown' };
      if (agent || Date.now() - askedServerAt >= SERVER_ASK_MS) {
        askedServerAt = Date.now();
        answer = await verdict(finished);
        stopIfAborted(signal);
      }
      if (answer.kind === 'done') return answer.result;
      if (answer.kind === 'over') throw answer.error;
      if (cutOff && answer.kind === 'open') throw new Error(PROCESS_INTERRUPTED);

      if (!agent && !finished && whileAway?.()) {
        doubtSince = null;
        continue;
      }
      doubtSince ??= Date.now();
      const patience = finished ? Math.max(waitMs, FINISHED_WAIT_MS) : waitMs;
      if (Date.now() - doubtSince >= patience) throw lost;
      // Only an answer from both sides decides between "never arrived" and "lost".
      if (!agent || answer.kind === 'unknown' || finished) continue;
      if (!restarted && !seen) break;
      if (restarted) {
        if (seen || run || lasted >= AT_THE_DOOR_MS)
          throw spaceKnows && whileAway ? new Error(PROCESS_INTERRUPTED) : lost;
        break;
      }
    }
  }
}

/**
 * Runs `send` — the request that hands the space's operation to Soty — and resolves with what
 * the job made, whether Soty said so itself or the space did after the answer was lost.
 */
export function runOverLink({
  teamId,
  readOperation = (team, operation) => teamApi.getOperation(team, operation),
  ...input
}: FollowOptions & {
  teamId: string;
  operationId: string;
  send: () => Promise<TeamFileOperationResult>;
  readOperation?: (teamId: string, operationId: string) => Promise<TeamOperationSnapshot>;
}): Promise<TeamFileOperationResult> {
  const { operationId } = input;
  return followRun<TeamFileOperationResult>({
    ...input,
    spaceKnows: true,
    verdict: async () => {
      let operation: TeamOperationSnapshot;
      try {
        operation = await readOperation(teamId, operationId);
      } catch {
        return { kind: 'unknown' };
      }
      if (operation.state === 'succeeded')
        return {
          kind: 'done',
          result: {
            operationId,
            state: 'succeeded',
            materialId: operation.resultMaterialId,
            reused: false
          }
        };
      if (operation.state === 'failed')
        return { kind: 'over', error: new Error(operation.errorCode ?? 'PROCESS_FAILED') };
      if (operation.state === 'canceled')
        return { kind: 'over', error: new Error('PROCESS_CANCELED') };
      return { kind: 'open' };
    }
  });
}

type LocalDownload = Parameters<typeof downloadTeamFileWithAgent>[0] & { operationId: string };

/**
 * The same for a file saved to this computer. The space has no operation for it, so Soty is the
 * only one to ask; a second request after the first had saved the file would save a second copy.
 */
export function downloadOverLink(
  input: LocalDownload,
  options: FollowOptions = {}
): ReturnType<typeof downloadTeamFileWithAgent> {
  return followRun<Awaited<ReturnType<typeof downloadTeamFileWithAgent>>>({
    ...options,
    operationId: input.operationId,
    send: () => downloadTeamFileWithAgent(input),
    // The lost answer carried the final name and folder; what was asked for stands in for them.
    verdict: async finishedLocally =>
      finishedLocally
        ? {
            kind: 'done',
            result: {
              saved: true,
              fileName: input.fileName,
              sizeBytes: 0,
              destination: input.destination ?? null
            }
          }
        : { kind: 'open' }
  });
}

/**
 * Holds a queue between two jobs while `away` says Soty is not there. Not bounded: nothing is
 * open meanwhile, on the server or in Soty, and going on would only fail the files one by one.
 */
export async function linkBeforeNext(away: () => boolean, signal?: AbortSignal): Promise<void> {
  while (away()) await agentLinkOr(OVER_LINK_LOOK_MS, signal);
}

export async function lookAtRun(operationId: string, signal?: AbortSignal): Promise<AgentLook> {
  const own = new AbortController();
  const stop = () => own.abort();
  const timer = setTimeout(stop, LOOK_TIMEOUT_MS);
  signal?.addEventListener('abort', stop, { once: true });
  try {
    const { startedAt } = await fetchAgentDiagnostics(0, 1, own.signal);
    const runs = await readLocalRuns(own.signal);
    // ISO time from current builds, a number from older ones.
    const started = startedAt === undefined ? NaN : new Date(startedAt).getTime();
    return {
      startedAt: Number.isFinite(started) ? started : null,
      run: runs.find(run => run.operationId === operationId) ?? null
    };
  } finally {
    clearTimeout(timer);
    signal?.removeEventListener('abort', stop);
    // Closes the event stream: only its first frame was wanted.
    own.abort();
  }
}

/** Soty's list of jobs: the first frame of its team events is the whole of it. */
async function readLocalRuns(signal: AbortSignal): Promise<LocalRun[]> {
  const response = await fetch(`${agentUrl}/api/team/events`, {
    signal,
    cache: 'no-store',
    headers: { 'x-session-token': pairingToken() },
    ...agentFetchOptions(agentUrl, location.origin)
  });
  const reader = response.ok ? response.body?.getReader() : undefined;
  if (!reader) throw new Error('CONNECTION_FAILED');
  const decoder = new TextDecoder();
  let text = '';
  for (;;) {
    const { done, value } = await reader.read();
    if (value) text += decoder.decode(value, { stream: true });
    const frame = /^data: (.*)\r?\n\r?\n/mu.exec(text);
    if (frame) {
      const event = JSON.parse(frame[1]) as { operations?: LocalRun[] };
      if (!Array.isArray(event.operations)) throw new Error('INVALID_RESPONSE');
      return event.operations;
    }
    if (done) throw new Error('CONNECTION_FAILED');
  }
}
