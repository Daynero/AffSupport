import { useEffect, useState, type ComponentType } from 'react';
import { behaviourFlag } from '../../lib/feature-flags';
import { quietImport } from '../../lib/quiet-import';
import { answerNews, type NewsPress } from './open';
import type { WhatsNewRootProps } from './WhatsNewRoot';

const fetchRoot = () => import('./WhatsNewRoot');

/**
 * Fetches the news' code at once: news that come late would cover what the person is doing. A
 * fetch of its own accord that failed is left alone; a press asks again, and then the page's own recovery may help.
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
    answerNews(press => {
      setAsked(press);
      load(fetchRoot());
    });
    load(quietImport(fetchRoot));
    return () => answerNews(null);
  }, []);

  return Root && <Root asked={asked} onAnswered={() => setAsked(null)} />;
}
