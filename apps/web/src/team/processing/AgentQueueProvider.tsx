import { createContext, useContext, useMemo, useState, type ReactNode } from 'react';
import { useI18n } from '../../i18n';
import { defaultMaterialActionsClient } from '../catalog/material-actions-client';
import { ProcessPanel } from '../explorer/ProcessPanel';
import { useAgentQueue, type AgentQueue, type AgentQueueItem } from '../explorer/useAgentQueue';
import { useSettled } from '../workspace/useSettled';

interface SpaceAgentQueue {
  queue: AgentQueue;
  /** The corner stack, so another long job can report beside the queue, not on top of it. */
  stack: HTMLElement | null;
}

const AgentQueueContext = createContext<SpaceAgentQueue | null>(null);

/** Which files the queue holds, for a tool, and whether each runs or waits. */
type AgentQueueMarks = ReadonlyMap<string, { tool: AgentQueueItem['tool']; running: boolean }>;

/*
 * Apart from the queue itself: the queue's value changes with every progress tick, and every
 * tile in a folder reading it would draw again each time. This changes only when a file joins,
 * starts or leaves.
 */
const AgentQueueMarksContext = createContext<AgentQueueMarks>(new Map());

/**
 * The local app's queue, owned by the space (024, FR-077).
 *
 * It lived inside Files, which meant two things nobody chose: only Files could
 * start a transcript or a compressed copy, and a run existed only while Files
 * was mounted. A performer on a task had to leave the task to ask for either.
 * Mounted once per space, the queue is reachable from a task attachment as
 * well, survives every section change, and its corner panel reports wherever
 * the person happens to be.
 */
export function AgentQueueProvider({
  teamId,
  onChanged,
  children
}: {
  teamId: string;
  onChanged: () => void;
  children: ReactNode;
}) {
  const { t } = useI18n();
  // Settled: the hook's result is a fresh object with inline `enqueue…` and `clearQueued` every render, and
  // this provider renders with the shell — every tab press re-drew every reader of the queue (092).
  const queue = useSettled(
    useAgentQueue({
      teamId,
      actionsClient: defaultMaterialActionsClient,
      onChanged
    }),
    ['enqueue', 'enqueueTranscriptions', 'clearQueued']
  );
  const [stack, setStack] = useState<HTMLElement | null>(null);
  const value = useMemo(() => ({ queue, stack }), [queue, stack]);
  const activeKey = queue.active ? `${queue.active.tool}:${queue.active.id}` : null;
  const marks = useMemo<AgentQueueMarks>(() => {
    const map = new Map<string, { tool: AgentQueueItem['tool']; running: boolean }>();
    for (const item of queue.queued)
      if (!map.has(item.id))
        map.set(item.id, { tool: item.tool, running: `${item.tool}:${item.id}` === activeKey });
    return map;
  }, [queue.queued, activeKey]);

  return (
    <AgentQueueContext.Provider value={value}>
      <AgentQueueMarksContext.Provider value={marks}>{children}</AgentQueueMarksContext.Provider>
      {/* One corner, one stack: the queue and any other long job share it. */}
      <div className="team-process-stack" ref={setStack}>
        {(queue.active || queue.queued.length > 0) && <AgentQueuePanel queue={queue} t={t} />}
      </div>
    </AgentQueueContext.Provider>
  );
}

/** The space's queue, or null outside a space (a Files shell mounted on its own). */
export function useOptionalSpaceAgentQueue(): SpaceAgentQueue | null {
  return useContext(AgentQueueContext);
}

/** This file's place in the space's queue, if it has one: a tile's quiet «queued» mark. */
export function useAgentQueueMark(
  id: string
): { tool: AgentQueueItem['tool']; running: boolean } | null {
  return useContext(AgentQueueMarksContext).get(id) ?? null;
}

export function AgentQueuePanel({
  queue,
  t
}: {
  queue: AgentQueue;
  t: ReturnType<typeof useI18n>['t'];
}) {
  return (
    <ProcessPanel
      title={t(
        queue.active?.tool === 'compressor'
          ? 'teamCompressQueueTitle'
          : queue.active?.tool === 'restitch'
            ? 'teamTrimQueueTitle'
            : queue.active?.tool === 'download'
              ? 'teamDownloadQueueTitle'
              : 'teamTranscribeQueueTitle'
      )}
      detail={
        queue.active
          ? t('teamTranscribeQueueProgress', {
              done: queue.done + 1,
              total: queue.total,
              name: queue.active.name
            })
          : null
      }
      phase={
        queue.paused
          ? t(
              queue.active
                ? queue.held
                  ? 'teamQueuePausedHeld'
                  : 'teamQueuePausedRunning'
                : 'teamQueuePausedIdle',
              { count: queue.queued.length }
            )
          : null
      }
      progress={queue.activeProgress}
      active={!queue.paused}
      actions={[
        {
          label: t(queue.paused ? 'teamQueueResume' : 'teamQueuePause'),
          run: () => queue.pause(!queue.paused)
        },
        // The running file is the head of `queued`: "after the current one" means
        // something only when there is a second.
        ...(queue.queued.length > 1
          ? [
              {
                label: t('teamTranscribeQueueStop'),
                run: () => {
                  queue.clearQueued(Boolean(queue.active));
                  // "After the current one" has to have a current one that is still
                  // moving; stopping while paused would leave a suspended file as the
                  // last thing this panel ever did.
                  if (queue.paused) queue.pause(false);
                }
              }
            ]
          : []),
        ...(queue.active
          ? [
              {
                label: t('teamQueueStopNow'),
                run: () => void queue.stopNow(),
                destructive: true
              }
            ]
          : [])
      ]}
    />
  );
}
