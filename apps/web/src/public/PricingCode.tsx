import { useEffect, useState } from 'react';
import { analytics } from '../analytics/service';
import { REFERRAL_BOUND, redeemPromoCode } from '../api/promo-redeem';
import { useAuth } from '../auth/AuthContext';
import { Alert, Button, Input } from '../components/ui/index';
import { useI18n, type TranslationKey } from '../i18n';
import {
  cleanPromoCode,
  cleanReferralCode,
  isPersonalCode,
  pendingFieldCode,
  pendingReferralCode,
  rememberPromoCode
} from '../lib/acquisition';
import { internalLink } from '../lib/navigation';
import { PROMO_FAILURE_COPY, PROMO_FAILURE_REASON } from '../lib/promo-copy';
import { referralUiEnabled, useReferralUi } from '../lib/referral-flag';
import { REFERRAL } from '../lib/tariff-plans';

/** Where a person with a session and a fresh plan goes next: the lobby of their spaces. */
const SPACES_LOBBY = '/team?all=1';

type Outcome =
  /** A guest: the code waits in the browser and is activated after sign-in. */
  | { kind: 'saved'; code: string }
  /** Signed in: a friend's code was accepted by the server. */
  | { kind: 'bound' }
  /** Signed in: a friend's or a partner's code, kept for the order. */
  | { kind: 'payment'; code: string }
  /** Signed in: a promo code switched a plan on. */
  | { kind: 'plan' }
  | { kind: 'failed'; copy: TranslationKey };

/**
 * The code field on the open pricing page (093): always on screen, so everyone sees that codes
 * exist. A guest's code is only kept (the server meets it after sign-in); a signed-in person's
 * code is sent at once. `onFriendCode` tells the plan cards to show what a friend's code gives.
 *
 * Nothing from `team/**` is imported: this is a public page.
 */
export function PricingCode({
  onFriendCode,
  redeem = redeemPromoCode
}: {
  onFriendCode: (applied: boolean) => void;
  redeem?: typeof redeemPromoCode;
}) {
  const { t } = useI18n();
  const { session } = useAuth();
  const referralUi = useReferralUi();
  const [value, setValue] = useState(() => pendingFieldCode() ?? '');
  const [busy, setBusy] = useState(false);
  // A friend's link (`?ref=`) already left its code here: the page opens with it applied.
  const [outcome, setOutcome] = useState<Outcome | null>(() => {
    // Signed in, the same code only fills the field: «Застосувати» sends it.
    const friend = session || !referralUiEnabled() ? null : pendingReferralCode();
    return friend ? { kind: 'saved', code: friend } : null;
  });

  const friendCode =
    outcome?.kind === 'bound' ||
    ((outcome?.kind === 'saved' || outcome?.kind === 'payment') && isPersonalCode(outcome.code));
  useEffect(() => onFriendCode(friendCode), [friendCode, onFriendCode]);

  const submit = async () => {
    if (busy) return;
    const code = cleanPromoCode(value) ?? cleanReferralCode(value);
    if (!code) {
      setOutcome({ kind: 'failed', copy: 'publicCodeShape' });
      return;
    }
    if (!session) {
      rememberPromoCode(code);
      setOutcome({ kind: 'saved', code });
      return;
    }
    setBusy(true);
    try {
      const result = await redeem(code);
      if (!result.ok && result.code === 'CODE_AT_PAYMENT') {
        setOutcome({ kind: 'payment', code });
      } else if (!result.ok) {
        analytics.track('promo_code_rejected', {
          action_identifier: PROMO_FAILURE_REASON[result.code]
        });
        setOutcome({ kind: 'failed', copy: PROMO_FAILURE_COPY[result.code] });
      } else if (result.outcome === REFERRAL_BOUND) {
        analytics.track('referral_code_bound', {});
        setOutcome({ kind: 'bound' });
      } else {
        analytics.track('promo_code_redeemed', { feature_identifier: result.planCode });
        setOutcome({ kind: 'plan' });
      }
    } catch {
      setOutcome({ kind: 'failed', copy: PROMO_FAILURE_COPY.FAILED });
    } finally {
      setBusy(false);
    }
  };

  const failed = outcome?.kind === 'failed';
  return (
    <form
      className="public-code"
      onSubmit={event => {
        event.preventDefault();
        void submit();
      }}
    >
      <label className="public-code-label" htmlFor="public-code-input">
        {t(referralUi ? 'publicCodeLabel' : 'publicCodeLabelPromo')}
      </label>
      <div className="public-code-field">
        <Input
          id="public-code-input"
          className="public-code-input"
          autoComplete="off"
          autoCapitalize="characters"
          spellCheck={false}
          maxLength={24}
          value={value}
          invalid={failed}
          onChange={event => {
            setValue(event.target.value);
            if (failed) setOutcome(null);
          }}
        />
        <Button
          type="submit"
          color="primary"
          variant="outline"
          loading={busy}
          disabled={!value.trim()}
        >
          {t('promoCodeActivate')}
        </Button>
      </div>
      {failed ? (
        <Alert color="error" live="alert" className="public-code-alert">
          {t(outcome.copy)}
        </Alert>
      ) : outcome ? (
        <p className="public-code-note is-applied" role="status">
          {outcome.kind === 'saved' && t('publicCodeSaved', { code: outcome.code })}
          {outcome.kind === 'payment' && t('promoCodeAtPayment')}
          {outcome.kind === 'bound' && t(referralUi ? 'referralBound' : 'codeAccepted')}
          {outcome.kind === 'plan' && (
            <>
              {t('publicCodePlan')}{' '}
              <a href={SPACES_LOBBY} onClick={event => internalLink(event, SPACES_LOBBY)}>
                {t('publicCodeToSpaces')}
              </a>
            </>
          )}
        </p>
      ) : referralUi ? (
        <p className="public-code-note">{t('publicCodeGives', { days: REFERRAL.bonusDays })}</p>
      ) : null}
    </form>
  );
}
