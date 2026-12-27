import { PROCESS_INTERRUPTED, type TeamFileOperationResult } from '@video-compressor/shared';
import { teamApi, TeamApiError } from '../../api/team';
import { agentLinkOr, OVER_LINK_LOOK_MS, OVER_LINK_WAIT_MS } from '../../api/over-link';
import { lookAtRun } from './agent-run';

/**
 * Soty's end cut this run off, and the space has closed it: it can no longer produce a result,
 * so the file may be handed over again without a second copy appearing.
 */
export class RunCutOff extends Error {
  constructor(readonly operationId: string) {
    super(PROCESS_INTERRUPTED);
  }
}

export interface CutOffRun {
  operationId: string;
  /** When the run was handed to the Soty that ended with it. */
  handedAt: number;
}

function cutOff(cause: unknown): boolean {
  return cause instanceof Error && cause.message === PROCESS_INTERRUPTED;
}

/** How long a Soty that answered "canceled" is watched: one that is quitting is gone by then. */
const QUITTING_MS = 6_000;

/**
 * A Soty that keeps no record of its runs says "canceled" both when the person stops one and when
 * it quits itself. The page did not ask, the space has not closed the operation, and Soty is gone
 * a moment later: that is Soty's own end, and nobody wished for it. A file saved to this computer
 * (`teamId` null) has no operation in the space, and only Soty is watched.
 */
export async function whoCanceled(
  cause: unknown,
  teamId: string | null,
  operationId: string,
  handedAt: number,
  signal: AbortSignal
): Promise<unknown> {
  const canceled = cause instanceof Error && /^(?:PROCESS|DOWNLOAD)_CANCELED$/u.test(cause.message);
  if (!canceled || signal.aborted) return cause;
  if (teamId) {
    const space = await teamApi.getOperation(teamId, operationId).catch(() => null);
    if (!space || ['canceled', 'failed', 'succeeded'].includes(space.state)) return cause;
  }
  for (const until = Date.now() + QUITTING_MS; ;) {
    const soty = await lookAtRun(operationId, signal).catch(() => null);
    if (signal.aborted) throw signal.reason;
    if (!soty || (soty.startedAt !== null && soty.startedAt > handedAt))
      return new Error(PROCESS_INTERRUPTED);
    if (Date.now() >= until) return cause;
    await agentLinkOr(OVER_LINK_LOOK_MS, signal);
  }
}

/**
 * What a run in the space came to after Soty's end cut it off. The upload may have been taken a
 * moment before, so the space is asked by closing the run: the answer is its final state either
 * way. Without an answer, or with a refusal, the file is not repeated — nobody can say it was not made, and that is
 * what the person is told: a lost link, not a lost file.
 */
export async function settleCutOff(
  cause: unknown,
  teamId: string,
  operationId: string,
  signal: AbortSignal
): Promise<TeamFileOperationResult> {
  if (!cutOff(cause)) throw cause;
  for (const until = Date.now() + OVER_LINK_WAIT_MS; ;) {
    const closed = await teamApi.cancelOperation(teamId, operationId).catch((error: unknown) => {
      if (error instanceof TeamApiError && !error.retryable) throw new Error('CONNECTION_FAILED');
      return null;
    });
    if (signal.aborted) throw signal.reason;
    if (closed?.state === 'succeeded')
      return {
        operationId,
        state: 'succeeded',
        materialId: closed.resultMaterialId,
        reused: false
      };
    if (closed?.state === 'canceled' || closed?.state === 'failed')
      throw new RunCutOff(operationId);
    if (Date.now() >= until) throw new Error('CONNECTION_FAILED');
    await agentLinkOr(OVER_LINK_LOOK_MS, signal);
  }
}

/** The same for a file saved to this computer: Soty removed what it had not finished. */
export function settleLocalCutOff(cause: unknown, operationId: string): never {
  throw cutOff(cause) ? new RunCutOff(operationId) : cause;
}

/** The run to repeat, when this is one and the file has not been repeated yet. */
export function repeatOf(
  cause: unknown,
  item: { repeats?: CutOffRun | null },
  handedAt: number
): CutOffRun | null {
  return cause instanceof RunCutOff && !item.repeats
    ? { operationId: cause.operationId, handedAt }
    : null;
}

/**
 * Holds a repeat until another Soty is there. The one that ended answers for a few seconds more,
 * and the page still calls it connected: a file handed over then would run out of patience before
 * an update has put the next Soty in place. Not bounded while Soty is away, like the wait between
 * files; one that answers all along is taken as it is.
 */
export async function anotherSoty(
  repeats: CutOffRun | null | undefined,
  wanted: () => boolean,
  signal: AbortSignal
): Promise<void> {
  let answersSince: number | null = null;
  while (repeats && wanted()) {
    const soty = await lookAtRun(repeats.operationId, signal).catch(() => null);
    if (signal.aborted) throw signal.reason;
    if (!soty) answersSince = null;
    else {
      answersSince ??= Date.now();
      if (soty.startedAt === null || soty.startedAt > repeats.handedAt) return;
      if (Date.now() - answersSince >= OVER_LINK_WAIT_MS) return;
    }
    await agentLinkOr(OVER_LINK_LOOK_MS, signal);
  }
}
