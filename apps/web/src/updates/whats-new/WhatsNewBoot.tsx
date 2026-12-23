import { useEffect, useState, type ComponentType } from 'react';
import { behaviourFlag } from '../../lib/feature-flags';
import { OPEN_NEWS, type NewsSource } from './open';
import type { WhatsNewRootProps } from './WhatsNewRoot';

/**
 * All «What's new» puts in the first screen: with the flag on, its code is fetched in idle
 * time, or at once on a press. A fetch that failed is tried again by the next press.
 */
export function WhatsNewBoot() {
  const [on] = useState(() => behaviourFlag('whatsNew'));
  return on ? <ActiveBoot /> : null;
}

function ActiveBoot() {
  const [Root, setRoot] = useState<ComponentType<WhatsNewRootProps> | null>(null);
  const [asked, setAsked] = useState<NewsSource | null>(null);

  useEffect(() => {
    let gone = false;
    const load = () =>
      void import('./WhatsNewRoot').then(
        module => gone || setRoot(() => module.default),
        // Not a reason to trouble anyone: a press asks for it again.
        () => gone || setAsked(null)
      );
    const open = (event: Event) => {
      setAsked((event as CustomEvent<NewsSource>).detail);
      load();
    };
    window.addEventListener(OPEN_NEWS, open);
    // Safari has no requestIdleCallback.
    const idleApi = typeof requestIdleCallback === 'function';
    const idle = idleApi ? requestIdleCallback(load) : window.setTimeout(load, 1_000);
    return () => {
      gone = true;
      window.removeEventListener(OPEN_NEWS, open);
      if (idleApi) cancelIdleCallback(idle);
      else window.clearTimeout(idle);
    };
  }, []);

  return Root && <Root asked={asked} onAnswered={() => setAsked(null)} />;
}
