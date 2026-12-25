/**
 * A paid AI step on screen (087): the press, whether it is running, and what went wrong.
 *
 * One job at a time, closed before anything is awaited, so a second press does nothing. The
 * panel stays open while it runs: the result is laid down only while the person still looks at
 * what it was asked about, and one that was not needed stays with the server under its key.
 */

import { useCallback, useEffect, useRef, useState } from 'react';
import { cellsCopy } from '../../credits/access';
import { refreshCredits, useCredits } from '../../credits/store';
import { useI18n } from '../../i18n';
import { teamErrorCodeOf, teamErrorMessageFor } from '../../team/errors';
import { studioAttempt, type StudioAction } from '../diagnostics';
import { askPaid, paidFailure, type PaidAnswer, type PaidJob } from './paidStep';

export interface PaidRun<Result> extends PaidJob {
  /** The answer as the result that was paid for; throws when it does not fit what was asked. */
  read(answer: PaidAnswer): Result;
  /** Whether the person still looks at what this was asked about. */
  stands(): boolean;
  /** Lays the result down. */
  done(result: Result): void;
  /**
   * The job ended without a result: it failed, or what it was asked about changed meanwhile. For
   * a caller that waits for the result (the search waits for its labels); the words are said by
   * the step itself.
   */
  failed?(): void;
  /** The server counts another price than the button showed: nothing was charged or made. */
  repriced?(price: number): void;
}

export interface PaidStepHandle {
  running: boolean;
  /** In the person's words; null when nothing went wrong. */
  error: string | null;
  /** Starts a job; false when one is running already, and then nothing happens. */
  run<Result>(job: PaidRun<Result>): boolean;
}

/** `action` names the step in the journal of attempts (031). */
export function usePaidStep(action: StudioAction, flow: string): PaidStepHandle {
  const { t } = useI18n();
  const [running, setRunning] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const busy = useRef(false);
  const salt = useRef('');
  const mounted = useRef(true);
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);

  const run = useCallback(
    <Result>(job: PaidRun<Result>): boolean => {
      if (busy.current) return false;
      busy.current = true;
      setRunning(true);
      setError(null);
      void execute().finally(() => {
        busy.current = false;
        if (mounted.current) setRunning(false);
      });
      return true;

      async function execute() {
        const trace = studioAttempt(action, flow);
        try {
          const answer = await askPaid(job, salt.current);
          void refreshCredits();
          if (!job.stands()) {
            job.failed?.();
            return trace('source_changed', 'failed');
          }
          job.done(job.read(answer));
          trace(answer.reused ? 'reused' : 'charged', 'success');
        } catch (caught) {
          void refreshCredits();
          job.failed?.();
          const details = (caught as { details?: Record<string, unknown> } | null)?.details;
          if (teamErrorCodeOf(caught) === 'PRICE_CHANGED' && typeof details?.price === 'number')
            job.repriced?.(details.price);
          const { copy, freshKey } = paidFailure(teamErrorCodeOf(caught), details);
          trace(details?.refunded ? 'refunded' : 'uncertain', 'failed');
          if (freshKey) salt.current = crypto.randomUUID();
          // Not said when something else is on screen by now: it would be about the wrong thing.
          if (mounted.current && job.stands())
            setError(copy ? t(cellsCopy(copy)) : teamErrorMessageFor(caught, t));
        }
      }
    },
    [action, flow, t]
  );

  return { running, error, run };
}

/** How many чарунки are missing for a price; 0 when there are enough, or it cannot be told. */
export function useMissingCredits(price: number | null): number {
  const { status } = useCredits(false);
  return price !== null && status ? Math.max(0, price - status.available) : 0;
}
