/** Stylesheets of the page that did not arrive: the link that last asked, by its address. */
const lost = new Map<string, HTMLLinkElement>();
document.addEventListener(
  'error',
  ({ target }) => {
    if (target instanceof HTMLLinkElement && target.rel === 'stylesheet')
      lost.set(target.href, target);
  },
  true
);

/** What was lost while each load was failing: its next try asks for the same ones. */
const missed = new Map<string, Set<string>>();

const fetchAgain = (link: HTMLLinkElement) =>
  new Promise<void>((resolve, reject) => {
    const again = link.cloneNode() as HTMLLinkElement;
    again.onload = () => resolve();
    // It is in `lost` by itself now, for the next try.
    again.onerror = () => reject(new Error('stylesheet'));
    lost.delete(link.href);
    link.replaceWith(again);
  });

/**
 * The bundler asks for a chunk's stylesheet once: after a failure the next import answers with the
 * code alone, and the screen would open undressed. Here what this load has lost is fetched again
 * first; what was lost elsewhere on the page does not hold it back.
 */
export async function withStyles<T>(name: string, load: () => Promise<T>): Promise<T> {
  const before = new Map(lost);
  const mine = missed.get(name) ?? new Set<string>();
  missed.set(name, mine);
  let code: T;
  try {
    code = await load();
  } catch (error) {
    // A load that succeeded has all of its own: what was lost meanwhile is a neighbour's.
    for (const [href, link] of lost) if (before.get(href) !== link) mine.add(href);
    throw error;
  }
  await Promise.all([...mine].map(href => lost.has(href) && fetchAgain(lost.get(href)!)));
  return code;
}
