import { useCallback, useEffect, useRef, useState } from 'react';
import { pauseTeamAgentProcess } from '../../api/client';

/**
 * The queue's pause. Nothing new starts, and the file already in flight is suspended too when the
 * local app can do that (`held`). Both are needed — a pause that leaves the machine at full load
 * for the next twenty minutes is not the pause anyone pressed. Split out of `useAgentQueue.ts`
 * (the explorer keeps each file under 800 lines).
 */
export function useQueueHold(operationId: string | null) {
  const [paused, setPaused] = useState(false);
  const [held, setHeld] = useState(false);
  /** The operation this browser has already asked the local app to hold. */
  const heldAsked = useRef<string | null>(null);
  // Read by the running job, which outlives the render that started it.
  const pausedRef = useRef(paused);
  pausedRef.current = paused;

  /**
   * Holds the batch, and the running file with it where that is possible.
   *
   * The local app is asked separately from the queue on purpose: an older build,
   * a transfer rather than an encode, or the moment between two children all
   * answer "nothing held", and the panel then says the current file is finishing
   * rather than claiming a quiet machine it cannot deliver.
   */
  const pause = useCallback(
    (next: boolean) => {
      setPaused(next);
      heldAsked.current = next ? operationId : null;
      if (!operationId) {
        setHeld(false);
        return;
      }
      void pauseTeamAgentProcess(operationId, next)
        .then(held => setHeld(next && held))
        .catch(() => setHeld(false));
    },
    [operationId]
  );

  /*
   * A hold the local app keeps only while this page keeps asking for it.
   *
   * A reload does not close the request the run is riding on — the socket stays
   * open and the agent keeps working, which is why a refresh costs no work. The
   * pause would survive that reload too, with nothing left to lift it, so the
   * page says "still paused" every half minute and the agent lets go on its own
   * if that stops arriving.
   */
  useEffect(() => {
    if (!paused || !held || !operationId) return;
    const timer = window.setInterval(() => {
      void pauseTeamAgentProcess(operationId, true).catch(() => undefined);
    }, 30_000);
    return () => window.clearInterval(timer);
  }, [operationId, held, paused]);

  // Pause pressed in the second between "started" and "the operation has an
  // id": there was nothing to hold then, so the hold is taken as soon as there
  // is. Asked once per operation — an agent that cannot hold has answered, and
  // repeating the question on every render would be a request per frame.
  useEffect(() => {
    if (!paused || !operationId || held || heldAsked.current === operationId) return;
    heldAsked.current = operationId;
    void pauseTeamAgentProcess(operationId, true)
      .then(held => setHeld(held))
      .catch(() => undefined);
  }, [operationId, held, paused]);

  const release = useCallback(() => {
    setPaused(false);
    setHeld(false);
  }, []);
  return { paused, held, pausedRef, pause, release };
}
