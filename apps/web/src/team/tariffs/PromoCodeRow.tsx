import { useEffect, useRef, useState } from 'react';
import { analytics } from '../../analytics/service';
import { REFERRAL_BOUND, redeemPromoCode, type PromoErrorCode } from '../../api/promo-redeem';
import { useToasts } from '../../components/toast';
import { Alert, Button, Input } from '../../components/ui/index';
import { useI18n, type TranslationKey } from '../../i18n';
import { pendingFieldCode, takePromoFlash } from '../../lib/acquisition';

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
  REFERRAL_SELF: 'referralSelf',
  REFERRAL_ALREADY_BOUND: 'referralAlreadyBound',
  REFERRAL_MUTUAL: 'referralMutual',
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
  REFERRAL_SELF: 'referral-self',
  REFERRAL_ALREADY_BOUND: 'referral-bound',
  REFERRAL_MUTUAL: 'referral-mutual',
  FAILED: 'failed'
};

export function PromoCodeRow({
  redeem = redeemPromoCode,
  defaultOpen = false,
  onPlanGranted
}: {
  redeem?: typeof redeemPromoCode;
  /** A code turned a plan on: the screen behind the row re-reads the person's access. */
  onPlanGranted?: () => void;
  /** Starts with the field showing; otherwise a quiet «I have a code» link opens it. */
  defaultOpen?: boolean;
}) {
  const { t } = useI18n();
  const { push } = useToasts();
  const [code, setCode] = useState(() => pendingFieldCode() ?? '');
  const [busy, setBusy] = useState(false);
  // A refusal the sign-in's automatic activation left: shown here, with the code in the field.
  const [failure, setFailure] = useState<TranslationKey | null>(() => {
    const left = takePromoFlash('failed');
    if (!left) return null;
    return FAILURE_COPY[
      (left.failed as PromoErrorCode) in FAILURE_COPY ? (left.failed as PromoErrorCode) : 'FAILED'
    ];
  });
  // A code already waiting (a friend's link, a refusal left at sign-in) shows the field at once.
  const [open, setOpen] = useState(() => defaultOpen || code !== '' || failure !== null);
  const [focusField, setFocusField] = useState(false);
  const formRef = useRef<HTMLFormElement>(null);
  useEffect(() => {
    if (open && focusField) {
      formRef.current?.querySelector('input')?.focus();
      setFocusField(false);
    }
  }, [open, focusField]);

  const submit = async () => {
    const value = code.trim();
    if (!value || busy) return;
    setBusy(true);
    setFailure(null);
    try {
      const result = await redeem(value);
      if (result.ok) {
        if (result.outcome === REFERRAL_BOUND) {
          analytics.track('referral_code_bound', {});
          push({ tone: 'success', text: t('referralBound') });
        } else {
          analytics.track('promo_code_redeemed', { feature_identifier: result.planCode });
          push({ tone: 'success', text: t('promoCodeSuccess') });
          onPlanGranted?.();
        }
        setCode('');
        setOpen(false);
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

  if (!open) {
    return (
      <Button
        type="button"
        color="secondary"
        variant="link"
        size="sm"
        className="promo-code-trigger"
        onClick={() => {
          setOpen(true);
          setFocusField(true);
        }}
      >
        {t('promoCodeLabel')}
      </Button>
    );
  }

  return (
    <form
      ref={formRef}
      className="promo-code-row"
      onSubmit={event => {
        event.preventDefault();
        void submit();
      }}
      onKeyDown={event => {
        if (event.key === 'Escape') {
          event.stopPropagation();
          setOpen(false);
        }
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
        <Alert color="error" live="alert" className="promo-code-alert">
          {t(failure)}
        </Alert>
      )}
    </form>
  );
}
