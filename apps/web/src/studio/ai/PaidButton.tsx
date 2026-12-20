/**
 * The button of a paid step: what it does and what it costs, in one. Without enough чарунки it
 * cannot be pressed, and says how many are missing.
 */

import { Button } from '../../components/ui/index';
import { creditsCountKey, useI18n, type TranslationKey } from '../../i18n';

export interface PaidButtonProps {
  /** The action's words, with `{price}` in them. */
  label: TranslationKey;
  /** The action's words when it costs nothing (it was paid for before): no price is shown. */
  free?: TranslationKey;
  /** In чарунки. */
  price: number;
  /** `useMissingCredits`. */
  missing: number;
  /** There is a result already: the button offers another one, it does not call for it. */
  quiet?: boolean;
  onPress(): void;
}

export function PaidButton({
  label,
  free,
  price,
  missing,
  quiet = false,
  onPress
}: PaidButtonProps) {
  const { t, language } = useI18n();
  return (
    <>
      <Button
        block
        color="primary"
        variant={quiet ? 'soft' : 'solid'}
        disabled={missing > 0}
        onClick={onPress}
      >
        {price === 0 && free
          ? t(free)
          : t(label, { price: t(creditsCountKey(language, price), { count: price }) })}
      </Button>
      {missing > 0 && (
        <p className="montage-muted montage-foot-short">{t('studioShort', { count: missing })}</p>
      )}
    </>
  );
}
