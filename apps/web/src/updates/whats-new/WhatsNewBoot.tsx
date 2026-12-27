import { useCallback, useEffect, useState, type ComponentType, type ReactNode } from 'react';
import { ToastProvider, useToasts } from '../../components/toast';
import { useI18n } from '../../i18n';
import { behaviourFlag } from '../../lib/feature-flags';
import { quietImport } from '../../lib/quiet-import';
import { answerNews, openWhatsNew, type NewsPress } from './open';
import type { WhatsNewRootProps } from './WhatsNewRoot';

const fetchRoot = () => import('./WhatsNewRoot');

/**
 * Fetches the news' code at once: news that come late would cover what the person is doing. A
 * fetch of its own accord that failed is left alone; a press asks again, then the page's own
 * recovery may help, and where it does not the person is told.
 */
export function WhatsNewBoot(): ReactNode {
  const [Root, setRoot] = useState<ComponentType<WhatsNewRootProps> | null>(null);
  const [asked, setAsked] = useState<NewsPress | null>(null);
  const [failed, setFailed] = useState<NewsPress | null>(null);
  const answered = useCallback(() => setAsked(null), []);

  useEffect(() => {
    if (!behaviourFlag('whatsNew')) return;
    const load = (code: ReturnType<typeof fetchRoot>, press?: NewsPress) =>
      void code
        // While the recovery reloads the page, the import answers with no module at all.
        .then((module?: Awaited<typeof code>) =>
          module ? setRoot(() => module.default) : setAsked(null)
        )
        .catch(() => {
          setAsked(null);
          if (press) setFailed(press);
        });
    answerNews(press => {
      setAsked(press);
      load(fetchRoot(), press);
    });
    load(quietImport(fetchRoot));
    return () => answerNews(null);
  }, []);

  return (
    <>
      {Root && <Root asked={asked} onAnswered={answered} onFailed={setFailed} />}
      {failed && (
        <ToastProvider>
          <NewsFailed press={failed} />
        </ToastProvider>
      )}
    </>
  );
}

function NewsFailed({ press }: { press: NewsPress }) {
  const { push } = useToasts();
  const { t } = useI18n();
  useEffect(() => {
    push({
      tone: 'error',
      text: t('chunkFailedTitle'),
      action: { label: t('tryAgain'), run: () => openWhatsNew(press.source, press.from) }
    });
    // Once for a press, whatever language the page turns to meanwhile.
  }, [press]);
  return null;
}
