import { useState } from 'react';
import { analytics } from '../../analytics/service';
import { redeemPromoCode, type PromoErrorCode } from '../../api/promo-codes';
import { useToasts } from '../../components/toast';
import { Alert, Button, Input } from '../../components/ui/index';
import { useI18n, type TranslationKey } from '../../i18n';
import { pendingPromoCode } from '../../lib/acquisition';

/**
 * «Маю код» — a person types a promo code and the plan it carries is switched on (093, W5).
 * The server decides the plan, the days and the bonus; this row only sends the text.
 */

const FAILURE_COPY: Record<PromoErrorCode | 'FAILED', TranslationKey> = {
  PROMO_NOT_FOUND: 'promoCodeNotFound',
  PROMO_EXPIRED: 'promoCodeExpired',
  PROMO_EXHAUSTED: 'promoCodeUsed',
  PROMO_ALREADY_USED: 'promoCodeUsed',
  PROMO_LOWER_PLAN: 'promoCodeLowerPlan',
  PROMO_HAS_PLAN: 'promoCodeHasPlan',
  PROMO_RATE_LIMITED: 'promoCodeRateLimited',
  PROMO_SEATS_IN_USE: 'promoCodeSeatsInUse',
  FAILED: 'promoCodeFailed'
};

/** The closed word an analytics event carries for a refusal (tokens never hold `_`). */
const FAILURE_REASON: Record<PromoErrorCode | 'FAILED', string> = {
  PROMO_NOT_FOUND: 'not-found',
  PROMO_EXPIRED: 'expired',
  PROMO_EXHAUSTED: 'exhausted',
  PROMO_ALREADY_USED: 'already-used',
  PROMO_LOWER_PLAN: 'lower-plan',
  PROMO_HAS_PLAN: 'has-plan',
  PROMO_RATE_LIMITED: 'rate-limited',
  PROMO_SEATS_IN_USE: 'seats-in-use',
  FAILED: 'failed'
};

export function PromoCodeRow({ redeem = redeemPromoCode }: { redeem?: typeof redeemPromoCode }) {
  const { t } = useI18n();
  const { push } = useToasts();
  const [code, setCode] = useState(() => pendingPromoCode() ?? '');
  const [busy, setBusy] = useState(false);
  const [failure, setFailure] = useState<TranslationKey | null>(null);

  const submit = async () => {
    const value = code.trim();
    if (!value || busy) return;
    setBusy(true);
    setFailure(null);
    try {
      const result = await redeem(value);
      if (result.ok) {
        analytics.track('promo_code_redeemed', { feature_identifier: result.planCode });
        push({ tone: 'success', text: t('promoCodeSuccess') });
        setCode('');
      } else {
        analytics.track('promo_code_rejected', { action_identifier: FAILURE_REASON[result.code] });
        setFailure(FAILURE_COPY[result.code]);
      }
    } catch {
      setFailure(FAILURE_COPY.FAILED);
    } finally {
      setBusy(false);
    }
  };

  return (
    <form
      className="flex flex-wrap items-center gap-2"
      onSubmit={event => {
        event.preventDefault();
        void submit();
      }}
    >
      <Input
        className="promo-code-input"
        aria-label={t('promoCodeLabel')}
        placeholder={t('promoCodeLabel')}
        autoComplete="off"
        autoCapitalize="characters"
        spellCheck={false}
        maxLength={24}
        value={code}
        invalid={failure !== null}
        onChange={event => {
          setCode(event.target.value);
          setFailure(null);
        }}
      />
      <Button
        type="submit"
        color="neutral"
        variant="outline"
        loading={busy}
        disabled={!code.trim()}
      >
        {t('promoCodeActivate')}
      </Button>
      {failure && (
        <Alert color="error" live="alert" className="w-full">
          {t(failure)}
        </Alert>
      )}
    </form>
  );
}
