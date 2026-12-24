import { useEffect, useId, useRef, useState, type FormEvent } from 'react';
import { Check, Wallet } from 'lucide-react';
import {
  ReferralRequestError,
  TRC20_WALLET,
  type MyReferrals,
  type ReferralRequestErrorCode,
  type referralsApi
} from '../api/referrals';
import { Tween } from '../billing/Tween';
import { Button, FormField, Input, Modal, Spinner } from '../components/ui/index';
import { useToasts } from '../components/toast';
import { useI18n, type TranslationKey } from '../i18n';
import { shortWallet, toCents, usd, usdExact } from './format';
import { ErrorLine, icon, Meter, Swap, Two } from './parts';

/** The next sum worth waiting for: the fee is one for any transfer, so a bigger one loses less. */
const BIGGER_CENTS = 10_000;

/** Refusals after which there is nothing to withdraw now. */
const CLOSED: Partial<Record<ReferralRequestErrorCode, TranslationKey>> = {
  REFERRAL_REQUEST_OPEN: 'referralErrOpen',
  PAYOUT_TOO_SOON: 'referralErrSoon',
  PAYOUT_BELOW_MINIMUM: 'referralFrom',
  REFERRAL_BALANCE_LOW: 'referralFrom',
  PAYOUT_DISABLED: 'referralErrDisabled'
};

/**
 * Withdrawing: the wallet, what the network takes and what arrives. The fee on screen goes with
 * the request; if it has changed since, nothing is sent and the new one is shown.
 */
export function WithdrawDialog({
  data,
  send,
  onChanged,
  onSent,
  onClose
}: {
  data: MyReferrals;
  send: typeof referralsApi.requestPayout;
  /** The server knows something this page does not: read it again. */
  onChanged: () => Promise<void>;
  onSent: (wallet: string) => void;
  onClose: () => void;
}) {
  const { language, t } = useI18n();
  const { push } = useToasts();
  const title = useId();
  const [wallet, setWallet] = useState('');
  const [busy, setBusy] = useState(false);
  const [wrong, setWrong] = useState<string | null>(null);
  const [refused, setRefused] = useState<string | null>(null);
  const [accepted, setAccepted] = useState<{ number: number; cents: number } | null>(null);
  const field = useRef<HTMLInputElement>(null);
  const finish = useRef<HTMLButtonElement>(null);

  const amount = toCents(data.totals.available);
  const fee = toCents(data.payoutFeeUsd);
  const exact = (cents: number) => usdExact(language, cents);
  const about = (cents: number) => `≈ ${exact(cents)}`;

  useEffect(() => {
    if (accepted) finish.current?.focus({ preventScroll: true });
  }, [accepted]);

  const bad = (words: string) => {
    setWrong(words);
    setBusy(false);
    // The field is disabled until the next frame of React's.
    setTimeout(() => field.current?.focus());
  };

  const submit = async (event: FormEvent) => {
    event.preventDefault();
    if (busy) return;
    const clean = wallet.trim();
    if (!TRC20_WALLET.test(clean)) return bad(t('referralErrWalletShape'));
    setBusy(true);
    setRefused(null);
    try {
      const answer = await send(clean, data.payoutFeeUsd);
      setAccepted({
        number: answer.number,
        cents: toCents(answer.amountUsd) - toCents(answer.feeUsd)
      });
      setBusy(false);
      onSent(clean);
    } catch (failure) {
      const code = failure instanceof ReferralRequestError ? failure.code : null;
      if (code === 'PAYOUT_WALLET_INVALID') return bad(t('referralErrWallet'));
      const closed = code && CLOSED[code];
      if (code) await onChanged();
      if (closed) {
        // Nothing can be sent from here any more; the page already shows why.
        const min = usd(language, toCents(data.minPayoutUsd));
        push({ tone: 'warning', text: t(closed, { amount: min }) });
        return onClose();
      }
      setRefused(t(code === 'PAYOUT_FEE_CHANGED' ? 'referralErrFee' : 'referralRequestFailed'));
      setBusy(false);
    }
  };

  return (
    <Modal
      open
      onClose={onClose}
      size="sm"
      busy={busy}
      labelledBy={title}
      initialFocus="input"
      closeOnEscape={!busy}
      closeOnBackdrop={accepted !== null}
      className="referral-dialog"
    >
      <Swap id={accepted ? 'done' : 'form'}>
        {accepted ? (
          <div className="referral-done">
            <span className="referral-mark">{icon(Check)}</span>
            <h2 id={title}>{t('referralAccepted', { n: accepted.number })}</h2>
            <span className="referral-mid referral-gain">{about(accepted.cents)}</span>
            <span className="referral-inline referral-muted">
              {icon(Wallet)}
              <span className="referral-mono referral-caption">{shortWallet(wallet.trim())}</span>
            </span>
            <Button ref={finish} size="lg" color="primary" block onClick={onClose}>
              {t('referralDone')}
            </Button>
          </div>
        ) : (
          <form className="referral-form" noValidate onSubmit={event => void submit(event)}>
            <h2 id={title}>{t('referralWithdrawTitle')}</h2>
            <div>
              <FormField label={t('referralWalletLabel')} htmlFor={`${title}-wallet`}>
                <Input
                  ref={field}
                  id={`${title}-wallet`}
                  size="lg"
                  className="referral-mono"
                  autoComplete="off"
                  autoCapitalize="off"
                  spellCheck={false}
                  disabled={busy}
                  invalid={wrong !== null}
                  aria-describedby={wrong ? `${title}-wrong` : undefined}
                  value={wallet}
                  onChange={event => {
                    setWallet(event.target.value);
                    setWrong(null);
                  }}
                />
              </FormField>
              <ErrorLine id={`${title}-wrong`}>{wrong}</ErrorLine>
            </div>
            <dl className="referral-lines">
              <div>
                <dt>{t('referralAmount')}</dt>
                <dd>
                  <Tween value={amount} format={exact} />
                </dd>
              </div>
              <div>
                <dt>{t('referralFee')}</dt>
                <dd>
                  <Tween value={fee} format={about} />
                </dd>
              </div>
              <div className="referral-get">
                <dt>{t('referralGet')}</dt>
                <dd className="referral-mid referral-gain">
                  <Tween value={Math.max(0, amount - fee)} format={about} />
                </dd>
              </div>
            </dl>
            {fee > 0 && amount > 0 && amount < BIGGER_CENTS && (
              <div className="referral-fees">
                <FeeShare tone="warning" label={t('referralFeeNow')} value={fee / amount} />
                <FeeShare
                  tone="success"
                  label={t('referralFeeLater', { amount: usd(language, BIGGER_CENTS) })}
                  value={fee / BIGGER_CENTS}
                />
              </div>
            )}
            <div className="referral-refusal">
              <ErrorLine>{refused}</ErrorLine>
              <div className="referral-acts">
                <Button
                  size="lg"
                  color="neutral"
                  variant="outline"
                  disabled={busy}
                  onClick={onClose}
                >
                  {t('cancel')}
                </Button>
                <Button size="lg" color="primary" type="submit" disabled={busy}>
                  <Two
                    on={busy}
                    first={t('referralSend')}
                    second={
                      <>
                        <Spinner />
                        {t('referralSending')}
                      </>
                    }
                  />
                </Button>
              </div>
            </div>
          </form>
        )}
      </Swap>
    </Modal>
  );
}

function FeeShare({
  tone,
  label,
  value
}: {
  tone: 'warning' | 'success';
  label: string;
  value: number;
}) {
  const { t } = useI18n();
  return (
    <div data-tone={tone}>
      <span className="referral-head">
        <span className="referral-caption">{label}</span>
        <Tween
          className="referral-share"
          value={Math.max(1, Math.round(value * 100))}
          format={percent => t('referralPercent', { percent })}
        />
      </span>
      <Meter color={tone} value={Math.min(1, value)} />
    </div>
  );
}
