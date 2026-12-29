/**
 * The button of a paid step: what it does and what it costs, in one. Without enough чарунки it
 * cannot be pressed, and says how many are missing.
 */

import { Button } from '../../components/ui/index';
import { useAiWithheld } from '../../credits/access';
import { useCellsVisible } from '../../credits/useCellsVisible';
import { creditsCountKey, useI18n, type TranslationKey } from '../../i18n';

export interface PaidButtonProps {
  /** The action's words, with `{price}` in them. */
  label: TranslationKey;
  /** How many things it makes, for words with `{count}` in them. */
  count?: number;
  /** Other values its words name. */
  values?: Readonly<Record<string, string | number>>;
  /** The action's words when it costs nothing (it was paid for before): no price is shown. */
  free?: TranslationKey;
  /** In чарунки; null when it cannot be told: the button is there and cannot be pressed. */
  price: number | null;
  /** `useMissingCredits`. */
  missing: number;
  /** There is a result already: the button offers another one, it does not call for it. */
  quiet?: boolean;
  /** In a row of actions under a result: as wide as its words, and beside the main action neutral. */
  foot?: boolean;
  disabled?: boolean;
  onPress(): void;
}

export function PaidButton({
  label,
  count = 1,
  values,
  free,
  price,
  missing,
  quiet = false,
  foot = false,
  disabled = false,
  onPress
}: PaidButtonProps) {
  const { t, language } = useI18n();
  const cells = useCellsVisible();
  const withheld = useAiWithheld();
  // What costs nothing asks nothing of the model.
  if (withheld && price !== 0) return null;
  // Without чарунки the label is the action alone: its «· {price}» goes with the price.
  const words =
    !cells || price === null
      ? t(label, { ...values, count, price: '' }).replace(/\s*·\s*$/u, '')
      : t(label, {
          ...values,
          count,
          price: t(creditsCountKey(language, price), { count: price })
        });
  return (
    <>
      <Button
        block={!foot}
        className={foot ? undefined : 'montage-paid'}
        size={foot ? 'md' : undefined}
        color={foot && quiet ? 'neutral' : 'primary'}
        variant={quiet ? 'soft' : 'solid'}
        disabled={disabled || price === null || missing > 0}
        onClick={onPress}
      >
        {price === 0 && free ? t(free) : words}
      </Button>
      {missing > 0 && (
        <p className="montage-muted montage-foot-short">
          {cells ? t('studioShort', { count: missing }) : t('aiLimitToday')}
        </p>
      )}
    </>
  );
}
