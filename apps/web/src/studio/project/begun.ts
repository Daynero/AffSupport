/**
 * The ids of projects that were started in this browser and are not saved yet. An id nobody
 * has begun and no store has is a project that is gone (a stale link), not a new one. The ids
 * are kept in the tab's session as well, so reloading a page of a montage that was only begun
 * does not say it was not found.
 */

const KEY = 'soty.studio.begun';
const KEPT = 20;

function read(): string[] {
  try {
    const found = JSON.parse(sessionStorage.getItem(KEY) ?? '[]') as unknown;
    return Array.isArray(found) ? found.filter((id): id is string => typeof id === 'string') : [];
  } catch {
    return [];
  }
}

/** Makes an id for a project about to be made, and remembers that it is this browser's. */
export function begunId(): string {
  const id = crypto.randomUUID();
  rememberBegun(id);
  return id;
}

export function rememberBegun(id: string): void {
  try {
    sessionStorage.setItem(
      KEY,
      JSON.stringify([...read().filter(item => item !== id), id].slice(-KEPT))
    );
  } catch {
    // Not kept: only this page's memory knows it.
  }
}

export function wasBegun(id: string): boolean {
  return read().includes(id);
}
