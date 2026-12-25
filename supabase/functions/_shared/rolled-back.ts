/**
 * What the database cancelled by itself: a statement over its time, a lock not given in time, a
 * deadlock. The whole transaction is undone, so the same call may be made again at once and
 * nothing is done twice. A lost connection is not here: what it left behind is not known.
 */
const ROLLED_BACK = new Set(['57014', '55P03', '40P01']);

export function isRolledBack(error: unknown): boolean {
  const code = (error as { code?: unknown } | null | undefined)?.code;
  return typeof code === 'string' && ROLLED_BACK.has(code);
}

/** One more try, and only of a call the database undid. */
export async function againIfRolledBack<T extends { error: unknown }>(
  name: string,
  call: () => PromiseLike<T>
): Promise<T> {
  const first = await call();
  if (!isRolledBack(first.error)) return first;
  console.error(`${name} rolled back, asked again`, (first.error as { code: string }).code);
  return call();
}
