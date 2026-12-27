/** Stylesheets that did not arrive while the news were being fetched. */
const lost = new Set<HTMLLinkElement>();
document.addEventListener(
  'error',
  ({ target }) => {
    if (target instanceof HTMLLinkElement && target.rel === 'stylesheet') lost.add(target);
  },
  true
);

const fetchAgain = (link: HTMLLinkElement) =>
  new Promise<void>((resolve, reject) => {
    const again = link.cloneNode() as HTMLLinkElement;
    again.onload = () => resolve();
    // It is in `lost` by itself now, for the next press.
    again.onerror = () => reject(new Error('stylesheet'));
    lost.delete(link);
    link.replaceWith(again);
  });

/**
 * The bundler asks for a chunk's stylesheet once: after a failure the next import answers with the
 * code alone, and the screen would open undressed. Here what was lost is fetched again first.
 */
export async function withStyles<T>(load: () => Promise<T>): Promise<T> {
  const code = await load();
  await Promise.all([...lost].map(fetchAgain));
  return code;
}
