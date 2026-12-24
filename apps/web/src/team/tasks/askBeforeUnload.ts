/** The page asks before it closes or reloads for as long as `work` goes on. */
export function askBeforeUnload<T>(work: Promise<T>): Promise<T> {
  const ask = (event: Event) => event.preventDefault();
  window.addEventListener('beforeunload', ask);
  return work.finally(() => window.removeEventListener('beforeunload', ask));
}
