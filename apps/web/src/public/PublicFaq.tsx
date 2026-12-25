import { useLayoutEffect, useRef, useState } from 'react';
import { Accordion } from '../components/ui/index';
import { useI18n, type TranslationKey } from '../i18n';
import { useFeatureLock } from '../lib/feature-flags';

export type FaqEntry = { id: string; question: string; answer: string };

const MOVE: KeyframeAnimationOptions = { duration: 300, easing: 'cubic-bezier(0.16, 1, 0.3, 1)' };

const ANSWER: KeyframeAnimationOptions = { duration: 200, delay: 100, fill: 'backwards' };

/** Everything an opened answer pushes: the questions, what stands under them, the page's foot. */
function pushed(section: HTMLElement): HTMLElement[] {
  const around = [...(section.parentElement?.children ?? [])] as HTMLElement[];
  return [
    ...section.querySelectorAll<HTMLElement>('.ui-accordion-item'),
    ...around.slice(around.indexOf(section) + 1),
    ...document.querySelectorAll<HTMLElement>('.public-foot')
  ];
}

/** Questions that open in place; what is below glides to its new place instead of jumping. */
export function PublicFaq({ entries }: { entries: ReadonlyArray<FaqEntry> }) {
  const { t } = useI18n();
  const section = useRef<HTMLElement>(null);
  const places = useRef<Map<HTMLElement, number> | null>(null);
  const opened = useRef('');
  const [open, setOpen] = useState<ReadonlySet<string>>(new Set());

  useLayoutEffect(() => {
    const before = places.current;
    places.current = null;
    if (!before || window.matchMedia?.('(prefers-reduced-motion: reduce)').matches) return;
    for (const [element, top] of before) {
      const gone = top - element.getBoundingClientRect().top;
      if (gone && typeof element.animate === 'function')
        element.animate([{ transform: `translateY(${gone}px)` }, { transform: 'none' }], MOVE);
    }
    // The answer shows once the questions below have made room for it.
    const answer = section.current?.querySelector<HTMLElement>(`#accordion-${opened.current}`);
    if (answer && !answer.hidden && typeof answer.animate === 'function')
      answer.animate([{ opacity: 0 }, { opacity: 1 }], ANSWER);
  }, [open]);

  return (
    <section ref={section} className="public-block" aria-labelledby="public-faq-title">
      <h2 id="public-faq-title">{t('publicFaqTitle')}</h2>
      <Accordion
        className="public-faq"
        openIds={open}
        onToggle={id => {
          opened.current = id;
          if (section.current)
            places.current = new Map(
              pushed(section.current).map(item => [item, item.getBoundingClientRect().top])
            );
          setOpen(current => {
            const next = new Set(current);
            if (!next.delete(id)) next.add(id);
            return next;
          });
        }}
        items={entries.map(entry => ({
          id: entry.id,
          title: entry.question,
          content: <p>{entry.answer}</p>
        }))}
      />
    </section>
  );
}

const SHARED = {
  plan: ['publicFaqPlanQ', 'publicFaqPlanA'],
  cells: ['publicFaqCellsQ', 'publicFaqCellsA'],
  get: ['publicFaqGetQ', 'publicFaqGetA'],
  ends: ['publicFaqEndsQ', 'publicFaqEndsA'],
  change: ['publicFaqChangeQ', 'publicFaqChangeA'],
  members: ['publicFaqMembersQ', 'publicFaqMembersA'],
  /** The same questions while a person pays by themselves (099). */
  getPaid: ['publicFaqGetQ', 'publicFaqGetPaidA'],
  changePaid: ['publicFaqChangeQ', 'publicFaqChangePaidA']
} as const satisfies Record<string, readonly [TranslationKey, TranslationKey]>;

/**
 * The questions about plans, which the home page and the pricing page both answer. While the
 * studio is locked, what a plan is for is said without naming it.
 */
export function useSharedFaq(ids: ReadonlyArray<keyof typeof SHARED>): FaqEntry[] {
  const { t } = useI18n();
  const studioLocked = useFeatureLock('studio');
  return ids.map(id => {
    const [question, answer] = SHARED[id];
    return {
      id,
      question: t(question),
      answer: t(id === 'plan' && studioLocked ? 'publicFaqPlanNoStudioA' : answer)
    };
  });
}
