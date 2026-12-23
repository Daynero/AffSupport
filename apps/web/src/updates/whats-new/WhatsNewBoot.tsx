import { useEffect, useState, type ComponentType } from 'react';
import { behaviourFlag } from '../../lib/feature-flags';
import { quietImport } from '../../lib/quiet-import';
import { OPEN_NEWS, type NewsPress } from './open';
import type { WhatsNewRootProps } from './WhatsNewRoot';

const fetchRoot = () => import('./WhatsNewRoot');

/**
 * All «What's new» puts in the first screen: with the flag on, its code is fetched once the page
 * has settled, or at once on a press. A fetch of its own accord that failed is left alone; a press
 * asks again, and then the page's own recovery may help.
 */
export function WhatsNewBoot() {
  const [Root, setRoot] = useState<ComponentType<WhatsNewRootProps> | null>(null);
  const [asked, setAsked] = useState<NewsPress | null>(null);

  useEffect(() => {
    if (!behaviourFlag('whatsNew')) return;
    const load = (code: ReturnType<typeof fetchRoot>) =>
      void code
        // While the recovery reloads the page, the import answers with no module at all.
        .then(({ default: Root }) => setRoot(() => Root))
        .catch(() => setAsked(null));
    const open = (event: Event) => {
      setAsked((event as CustomEvent<NewsPress>).detail);
      load(fetchRoot());
    };
    window.addEventListener(OPEN_NEWS, open);
    const settled = window.setTimeout(() => load(quietImport(fetchRoot)), 1_000);
    return () => {
      window.removeEventListener(OPEN_NEWS, open);
      window.clearTimeout(settled);
    };
  }, []);

  return Root && <Root asked={asked} onAnswered={() => setAsked(null)} />;
}
