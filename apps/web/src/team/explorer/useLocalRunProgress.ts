import { useEffect, useState, type MutableRefObject } from 'react';
import { toolEventUrl } from '../../api/client';
import { useAgentEventStream } from '../../api/useAgentEventStream';
import { localCompressProgress, localDownloadProgress } from './agentQueueParts';

interface TeamOperationsEvent {
  type: 'team:operations';
  operations: Array<{ operationId: string; state?: string; stage: string; progress: number }>;
}

/**
 * A local run (B5) has no operation in the space: how far it is, and that it is alive at all,
 * comes straight from the app. Split out of `useAgentQueue.ts` (the explorer keeps each file
 * under 800 lines).
 */
export function useLocalRunProgress({
  operationId,
  download,
  multiplexed,
  signal,
  underWay
}: {
  operationId: string | null;
  download: boolean;
  multiplexed: boolean;
  /** When the app last said anything about the run (a clock reading). */
  signal: MutableRefObject<number>;
  /** The run the app was seen working on: its folder has been chosen by then. */
  underWay: MutableRefObject<string | null>;
}): number {
  const [progress, setProgress] = useState(0);
  useEffect(() => setProgress(0), [operationId]);
  useAgentEventStream<TeamOperationsEvent>({
    url: operationId ? toolEventUrl('team') : null,
    channel: 'team',
    multiplexed,
    enabled: Boolean(operationId),
    onMessage: event => {
      if (event.type !== 'team:operations' || !operationId) return;
      const local = event.operations.find(item => item.operationId === operationId);
      if (!local) return;
      signal.current = Date.now();
      if (local.state === 'running') underWay.current = operationId;
      const next = (download ? localDownloadProgress : localCompressProgress)(
        local.stage,
        local.progress
      );
      // Forwards only: a late event from an earlier stage must not pull the bar back.
      setProgress(current => Math.max(current, next));
    }
  });
  return progress;
}
