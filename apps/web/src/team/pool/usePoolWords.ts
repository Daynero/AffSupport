import { numberText } from '../../billing/format';
import { useI18n } from '../../i18n';

/** The pool in words: always gigabytes, never «1,2 ТБ», so that the numbers add up on sight. */
export function usePoolWords() {
  const { t, language } = useI18n();
  const count = (n: number) => numberText(language, n);
  return {
    t,
    language,
    count,
    gb: (n: number) => t('billingGb', { n: count(n) }),
    called: (name: string | null | undefined) => name || t('teamMemberUnnamed')
  };
}

export type PoolWords = ReturnType<typeof usePoolWords>;
