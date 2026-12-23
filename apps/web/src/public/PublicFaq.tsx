import { useState } from 'react';
import { Accordion } from '../components/ui/index';
import { useI18n, type TranslationKey } from '../i18n';

export type FaqEntry = { id: string; question: TranslationKey; answer: TranslationKey };

/** Questions that open in place; the inventory's accordion, one open at a time or none. */
export function PublicFaq({ entries }: { entries: ReadonlyArray<FaqEntry> }) {
  const { t } = useI18n();
  const [open, setOpen] = useState<ReadonlySet<string>>(new Set());
  return (
    <section className="public-block" aria-labelledby="public-faq-title">
      <h2 id="public-faq-title">{t('publicFaqTitle')}</h2>
      <Accordion
        className="public-faq"
        openIds={open}
        onToggle={id =>
          setOpen(current => {
            const next = new Set(current);
            if (!next.delete(id)) next.add(id);
            return next;
          })
        }
        items={entries.map(entry => ({
          id: entry.id,
          title: t(entry.question),
          content: <p>{t(entry.answer)}</p>
        }))}
      />
    </section>
  );
}

export const HOME_FAQ: ReadonlyArray<FaqEntry> = [
  { id: 'why-app', question: 'publicFaqWhyAppQ', answer: 'publicFaqWhyAppA' },
  { id: 'windows', question: 'publicFaqWindowsQ', answer: 'publicFaqWindowsA' },
  { id: 'after-sign-in', question: 'publicFaqAfterSignInQ', answer: 'publicFaqAfterSignInA' },
  { id: 'plan', question: 'publicFaqPlanQ', answer: 'publicFaqPlanA' },
  { id: 'cells', question: 'publicFaqCellsQ', answer: 'publicFaqCellsA' },
  { id: 'get', question: 'publicFaqGetQ', answer: 'publicFaqGetA' }
];

export const PRICING_FAQ: ReadonlyArray<FaqEntry> = [
  { id: 'plan', question: 'publicFaqPlanQ', answer: 'publicFaqPlanA' },
  { id: 'cells', question: 'publicFaqCellsQ', answer: 'publicFaqCellsA' },
  { id: 'get', question: 'publicFaqGetQ', answer: 'publicFaqGetA' },
  { id: 'ends', question: 'publicFaqEndsQ', answer: 'publicFaqEndsA' },
  { id: 'change', question: 'publicFaqChangeQ', answer: 'publicFaqChangeA' },
  { id: 'members', question: 'publicFaqMembersQ', answer: 'publicFaqMembersA' }
];

/** The same questions while a person pays by themselves (099). */
export const PRICING_FAQ_PAID: ReadonlyArray<FaqEntry> = PRICING_FAQ.map(entry =>
  entry.id === 'get'
    ? { ...entry, answer: 'publicFaqGetPaidA' }
    : entry.id === 'change'
      ? { ...entry, answer: 'publicFaqChangePaidA' }
      : entry
);
