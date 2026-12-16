/**
 * Says that the videos are ready, or why they are not, to a person who is not looking at the
 * export window: it may take minutes, and by then they are editing or in another section.
 * Several variations made in a row are one piece of news, told when the last of them ends.
 */

import { useEffect, useRef } from 'react';
import { useToasts } from '../../components/toast';
import { useI18n } from '../../i18n';
import { navigateTo } from '../../lib/navigation';
import type { ExportModel } from './types';

export function useExportNotice(model: ExportModel, looking: boolean): void {
  const { running, waiting, results } = model;
  const { push } = useToasts();
  const { t } = useI18n();
  // What was there when the project opened is old news.
  const told = useRef<Set<string> | null>(null);
  told.current ??= new Set(results.map(result => result.id));
  const busy = running !== null || waiting.length > 0;

  useEffect(() => {
    const known = told.current;
    if (busy || !known) return;
    const fresh = results.filter(result => !known.has(result.id));
    for (const result of fresh) known.add(result.id);
    if (looking) return;
    const [done, ...more] = fresh.filter(result => result.state === 'done');
    if (done) {
      const { href, show } = done;
      const run = href ? () => navigateTo(href) : show;
      push({
        tone: 'success',
        text: more.length
          ? t('montageExportedMany', { count: more.length + 1 })
          : t('montageExported'),
        ...(run ? { action: { label: t('studioFolder'), run } } : {})
      });
    }
    const failed = fresh.find(result => result.state === 'failed' || result.state === 'unknown');
    if (failed)
      push({
        tone: 'error',
        text: failed.text || t(failed.state === 'unknown' ? 'studioUnknown' : 'studioFailed')
      });
  }, [busy, results, looking, push, t]);
}
