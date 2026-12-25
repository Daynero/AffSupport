import { createContext, useContext, useMemo, useState, type ReactNode } from 'react';
import { ReconnectAction } from '../../components/ReconnectAction';
import { useI18n, type TranslationKey } from '../../i18n';
import { defaultMaterialActionsClient } from '../catalog/material-actions-client';
import { ProcessPanel } from '../explorer/ProcessPanel';
import { useAgentQueue, type AgentQueue, type AgentQueueItem } from '../explorer/useAgentQueue';

interface SpaceAgentQueue {
  queue: AgentQueue;
  /** The corner stack, so another long job can report beside the queue, not on top of it. */
  stack: HTMLElement | null;
}

const AgentQueueContext = createContext<SpaceAgentQueue | null>(null);

/** Which files the queue holds, for a tool, and whether each runs or waits. */
interface AgentQueueMark {
  tool: AgentQueueItem['tool'];
  running: boolean;
  /** Its turn has come, and it waits for Soty. */
  waiting: boolean;
}
type AgentQueueMarks = ReadonlyMap<string, AgentQueueMark>;

/*
 * Apart from the queue itself: the queue's value changes with every progress tick, and every
 * tile in a folder reading it would draw again each time. This changes only when a file joins,
 * starts, waits or leaves.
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
  const queue = useAgentQueue({
    teamId,
    actionsClient: defaultMaterialActionsClient,
    onChanged
  });
  const [stack, setStack] = useState<HTMLElement | null>(null);
  const value = useMemo(() => ({ queue, stack }), [queue, stack]);
  const activeKey = queue.active ? `${queue.active.tool}:${queue.active.id}` : null;
  const held = queue.wait === 'away' || queue.wait === 'updating';
  const marks = useMemo<AgentQueueMarks>(() => {
    const map = new Map<string, AgentQueueMark>();
    for (const item of queue.queued) {
      if (map.has(item.id)) continue;
      const running = `${item.tool}:${item.id}` === activeKey;
      map.set(item.id, { tool: item.tool, running, waiting: running && held });
    }
    return map;
  }, [queue.queued, activeKey, held]);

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
export function useAgentQueueMark(id: string): AgentQueueMark | null {
  return useContext(AgentQueueMarksContext).get(id) ?? null;
}

const WAIT_WORDS = {
  away: 'catalogVideoCreationWaitingAgent',
  updating: 'teamQueueWaitUpdating',
  again: 'teamQueueWaitAgain'
} as const satisfies Record<string, TranslationKey>;

export function AgentQueuePanel({
  queue,
  t
}: {
  queue: AgentQueue;
  t: ReturnType<typeof useI18n>['t'];
}) {
  const held = queue.wait === 'away' || queue.wait === 'updating';
  // Between two files nothing is active for a moment; the panel keeps the name of what is next.
  const tool = (queue.active ?? queue.queued[0])?.tool;
  const handed = Boolean(queue.active?.operationId ?? queue.active?.localOperationId);
  return (
    <ProcessPanel
      title={t(
        tool === 'compressor'
          ? 'teamCompressQueueTitle'
          : tool === 'restitch'
            ? 'teamTrimQueueTitle'
            : tool === 'download'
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
              // A file that waits for Soty is not being finished by anybody.
              handed && !held
                ? queue.held
                  ? 'teamQueuePausedHeld'
                  : 'teamQueuePausedRunning'
                : 'teamQueuePausedIdle',
              { count: queue.queued.length }
            )
          : queue.wait
            ? t(WAIT_WORDS[queue.wait])
            : null
      }
      progress={queue.activeProgress}
      active={!queue.paused && !held}
      aside={queue.wait === 'away' ? <ReconnectAction surface="team_process_dialog" /> : null}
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
