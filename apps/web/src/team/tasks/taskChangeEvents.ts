/**
 * «A task was written here», said across the page (089).
 *
 * The figure on the Tasks tab counts what is on me. The other people's changes reach it through
 * Realtime; this browser's own — I closed a task, gave one to myself, deleted one — must not wait
 * for the round trip, nor depend on a channel that may be down.
 */
const EVENT = 'soty:tasks-written';

export function announceTasksWritten(): void {
  if (typeof window === 'undefined') return;
  window.dispatchEvent(new CustomEvent(EVENT));
}

export function onTasksWritten(listener: () => void): () => void {
  window.addEventListener(EVENT, listener);
  return () => window.removeEventListener(EVENT, listener);
}
