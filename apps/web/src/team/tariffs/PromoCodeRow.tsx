import { useEffect, useImperativeHandle, useRef, useState, type Ref } from 'react';
import { analytics } from '../../analytics/service';
import { REFERRAL_BOUND, redeemPromoCode, type PromoErrorCode } from '../../api/promo-redeem';
import { useToasts } from '../../components/toast';
import { Alert, Button, Input } from '../../components/ui/index';
import { useI18n, type TranslationKey } from '../../i18n';
import { pendingFieldCode, takePromoFlash } from '../../lib/acquisition';
import { PROMO_FAILURE_COPY, PROMO_FAILURE_REASON } from '../../lib/promo-copy';
import { useReferralUi } from '../../lib/referral-flag';

/**
 * «Маю код» — a person types a promo code and the plan it carries is switched on (093, W5).
 * The server decides the plan, the days and the bonus; this row only sends the text.
 */

const FAILURE_COPY = PROMO_FAILURE_COPY;
const FAILURE_REASON = PROMO_FAILURE_REASON;

/** What became of the code in the field; `none` — there is nothing to send. */
export type PromoOutcome = 'none' | 'bound' | 'plan' | 'refused';

export function PromoCodeRow({
  redeem = redeemPromoCode,
  defaultOpen = false,
  apply,
  onPlanGranted
}: {
  /**
   * Sends what is in the field, for a button outside the row. A refusal that is on the screen
   * already is `none`: the person has read it and goes on without the code.
   */
  apply?: Ref<() => Promise<PromoOutcome>>;
  redeem?: typeof redeemPromoCode;
  /** A code turned a plan on: the screen behind the row re-reads the person's access. */
  onPlanGranted?: () => void;
  /** Starts with the field showing; otherwise a quiet «I have a code» link opens it. */
  defaultOpen?: boolean;
}) {
  const { t } = useI18n();
  const { push } = useToasts();
  const referralUi = useReferralUi();
  const codeLabel = referralUi ? 'publicCodeLabel' : 'publicCodeLabelPromo';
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

  const running = useRef<Promise<PromoOutcome> | null>(null);
  const submit = () =>
    (running.current ??= send().finally(() => {
      running.current = null;
    }));
  const send = async (): Promise<PromoOutcome> => {
    const value = code.trim();
    if (!value) return 'none';
    setBusy(true);
    setFailure(null);
    try {
      const result = await redeem(value);
      if (result.ok) {
        if (result.outcome === REFERRAL_BOUND) {
          analytics.track('referral_code_bound', {});
          push({
            tone: 'success',
            text: t(referralUi ? 'referralBoundApp' : 'codeAccepted')
          });
        } else {
          analytics.track('promo_code_redeemed', { feature_identifier: result.planCode });
          push({ tone: 'success', text: t('promoCodeSuccess') });
          onPlanGranted?.();
        }
        setCode('');
        setOpen(false);
        return result.outcome === REFERRAL_BOUND ? 'bound' : 'plan';
      }
      analytics.track('promo_code_rejected', { action_identifier: FAILURE_REASON[result.code] });
      setFailure(FAILURE_COPY[result.code]);
    } catch {
      setFailure(FAILURE_COPY.FAILED);
    } finally {
      setBusy(false);
    }
    return 'refused';
  };
  useImperativeHandle(apply, () => async () => {
    if (!running.current && (!open || (failure && failure !== FAILURE_COPY.FAILED))) return 'none';
    const outcome = await submit();
    if (outcome === 'refused') formRef.current?.querySelector('input')?.focus();
    return outcome;
  });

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
        aria-label={t(codeLabel)}
        placeholder={t(codeLabel)}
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
