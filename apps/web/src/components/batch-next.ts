/**
 * What the one yellow button of a queue does next.
 *
 * One rule for every tool: an explicit selection wins; then whatever has not been started;
 * then what failed; and when nothing is left to do, the folder with the results.
 */
export type BatchNext =
  | { kind: 'running' }
  | { kind: 'start'; ids: string[] }
  | { kind: 'repeat'; ids: string[] }
  | { kind: 'folder' }
  | { kind: 'none' };

export function batchNext({
  running,
  selected,
  ready,
  repeatable,
  failed,
  done
}: {
  running: boolean;
  selected: ReadonlySet<string>;
  /** Not started yet. */
  ready: readonly string[];
  /** Finished one way or another and able to run again; `failed` among them. */
  repeatable: readonly string[];
  failed: readonly string[];
  done: number;
}): BatchNext {
  if (running) return { kind: 'running' };
  // A cancelled row can be both «not started» and «able to run again»: it still runs once.
  const again = repeatable.filter(id => selected.has(id) && !ready.includes(id));
  const fresh = ready.filter(id => selected.has(id));
  if (fresh.length) return { kind: 'start', ids: [...fresh, ...again] };
  if (again.length) return { kind: 'repeat', ids: again };
  if (ready.length) return { kind: 'start', ids: [...ready] };
  const retry = failed.filter(id => repeatable.includes(id));
  if (retry.length) return { kind: 'repeat', ids: retry };
  return done > 0 ? { kind: 'folder' } : { kind: 'none' };
}
