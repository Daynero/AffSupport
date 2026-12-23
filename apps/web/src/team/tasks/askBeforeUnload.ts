/** The page asks before it closes or reloads for as long as `work` goes on. */
export async function askBeforeUnload<T>(work: Promise<T>): Promise<T> {
  const ask = (event: Event) => event.preventDefault();
  window.addEventListener('beforeunload', ask);
  try {
    return await work;
  } finally {
    window.removeEventListener('beforeunload', ask);
  }
}
