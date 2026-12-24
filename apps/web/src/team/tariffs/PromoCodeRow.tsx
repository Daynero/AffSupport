import { useEffect, useRef, useState } from 'react';
import { redeemPromoCode, type PromoErrorCode } from '../../api/promo-redeem';
import { Alert, Button, Input } from '../../components/ui/index';
import { useI18n, type TranslationKey } from '../../i18n';
import { pendingFieldCode, takePromoFlash } from '../../lib/acquisition';
import { PROMO_FAILURE_COPY } from '../../lib/promo-copy';
import { useReferralUi } from '../../lib/referral-flag';
import { useRedeemCode } from '../../lib/use-redeem-code';

/**
 * «Маю код» — a person types a promo code and the plan it carries is switched on (093, W5).
 * The server decides the plan, the days and the bonus; this row only sends the text.
 */

const FAILURE_COPY = PROMO_FAILURE_COPY;

export function PromoCodeRow({
  redeem,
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
  const activate = useRedeemCode(redeem);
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

  const running = useRef(false);
  const submit = async () => {
    const value = code.trim();
    if (!value || running.current) return;
    running.current = true;
    setBusy(true);
    setFailure(null);
    const outcome = await activate(value);
    running.current = false;
    setBusy(false);
    if (typeof outcome === 'object') return setFailure(FAILURE_COPY[outcome.refused]);
    if (outcome === 'plan') onPlanGranted?.();
    setCode('');
    setOpen(false);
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
