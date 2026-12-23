import { useEffect, useState, type ComponentType } from 'react';
import { behaviourFlag } from '../../lib/feature-flags';
import { quietImport } from '../../lib/quiet-import';
import { OPEN_NEWS, type NewsPress } from './open';
import type { WhatsNewRootProps } from './WhatsNewRoot';

/**
 * All «What's new» puts in the first screen: with the flag on, its code is fetched in idle
 * time, or at once on a press. An idle fetch that failed is left alone; a press asks again, and
 * then the page's own recovery may help.
 */
export function WhatsNewBoot() {
  const [on] = useState(() => behaviourFlag('whatsNew'));
  return on ? <ActiveBoot /> : null;
}

function ActiveBoot() {
  const [Root, setRoot] = useState<ComponentType<WhatsNewRootProps> | null>(null);
  const [asked, setAsked] = useState<NewsPress | null>(null);

  useEffect(() => {
    let gone = false;
    const fetchRoot = () => import('./WhatsNewRoot');
    const load = (pressed: boolean) =>
      void (pressed ? fetchRoot() : quietImport(fetchRoot))
        // While the recovery reloads the page, the import answers with no module at all.
        .then(({ default: Root }) => gone || setRoot(() => Root))
        .catch(() => gone || setAsked(null));
    const loadIdle = () => load(false);
    const open = (event: Event) => {
      setAsked((event as CustomEvent<NewsPress>).detail);
      load(true);
    };
    window.addEventListener(OPEN_NEWS, open);
    // Safari has no requestIdleCallback.
    const idleApi = typeof requestIdleCallback === 'function';
    const idle = idleApi ? requestIdleCallback(loadIdle) : window.setTimeout(loadIdle, 1_000);
    return () => {
      gone = true;
      window.removeEventListener(OPEN_NEWS, open);
      if (idleApi) cancelIdleCallback(idle);
      else window.clearTimeout(idle);
    };
  }, []);

  return Root && <Root asked={asked} onAnswered={() => setAsked(null)} />;
}
