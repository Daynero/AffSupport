/**
 * The address of one catalog in the manager (091): `?updater=1&catalog=<id>`.
 *
 * The manager reads the parameter once, as it opens, and takes it out of the address with
 * `replaceState` so a reload does not pull the list to that row again.
 */
export function consumeCatalogAddress(): string | null {
  if (typeof window === 'undefined') return null;
  const url = new URL(window.location.href);
  const id = url.searchParams.get('catalog')?.trim() || null;
  if (url.searchParams.has('catalog')) {
    url.searchParams.delete('catalog');
    window.history.replaceState(
      window.history.state,
      '',
      `${url.pathname}${url.search}${url.hash}`
    );
  }
  return id;
}
