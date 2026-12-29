import { useState } from 'react';
import type { BillingInvoice, BillingOverview } from '@video-compressor/shared';
import type { BillingTrialAction, BillingTrialClient } from '../api/billing-trial';
import { Badge, Button } from '../components/ui/index';
import { useI18n, type TranslationKey } from '../i18n';
import { teamErrorCodeOf, teamErrorMessage } from '../team/errors';
import { counted } from './format';

/** The one word that tells a plan of the trial (101) from a paid one. */
export function TrialBadge() {
  const { t } = useI18n();
  return (
    <Badge color="secondary" variant="soft">
      {t('billingTrial')}
    </Badge>
  );
}

/** Money that has gone wrong, on its way or by halves, as often as paying itself. */
const OTHERWISE: [BillingTrialAction, TranslationKey][] = [
  ['pending', 'billingTrialPending'],
  ['half', 'billingTrialHalf'],
  ['fail', 'billingTrialFail']
];

/**
 * What the provider would have said, said by the head: the server hears it as any payment, and
 * the invoice is read again as after one.
 */
export function TrialPayment({
  invoice,
  pay,
  trial,
  onPlayed
}: {
  invoice: BillingInvoice;
  /** «Оплатити $30»; null where there is nothing left to pay. */
  pay: string | null;
  trial: BillingTrialClient;
  /** Reads the invoice again. */
  onPlayed: () => Promise<void>;
}) {
  const { t } = useI18n();
  const [busy, setBusy] = useState<BillingTrialAction | null>(null);
  const [problem, setProblem] = useState<TranslationKey | null>(null);
  const press = async (action: BillingTrialAction) => {
    setBusy(action);
    setProblem(null);
    try {
      const taken = await trial.play(invoice.id, action);
      await onPlayed();
      if (!taken) setProblem('billingRefusedOff');
    } catch {
      setProblem('billingUnreachable');
    } finally {
      setBusy(null);
    }
  };
  // Money already on its way does not set out again.
  const others =
    invoice.status === 'open'
      ? OTHERWISE
      : invoice.status === 'processing'
        ? OTHERWISE.filter(([action]) => action !== 'pending')
        : [];
  return (
    <>
      {pay && (
        <Button
          color="primary"
          size="lg"
          block
          loading={busy === 'pay'}
          disabled={busy !== null}
          onClick={() => void press('pay')}
        >
          {pay}
        </Button>
      )}
      {others.length > 0 && (
        <div className="billing-actions billing-trial-actions">
          {others.map(([action, label]) => (
            <Button
              key={action}
              variant="outline"
              color="neutral"
              loading={busy === action}
              disabled={busy !== null}
              onClick={() => void press(action)}
            >
              {t(label)}
            </Button>
          ))}
        </div>
      )}
      {invoice.status === 'paid' && (
        <Button
          variant="ghost"
          color="neutral"
          loading={busy === 'refund'}
          disabled={busy !== null}
          onClick={() => void press('refund')}
        >
          {t('billingTrialRefund')}
        </Button>
      )}
      {problem && (
        <p className="billing-warning" role="alert">
          {t(problem)}
        </p>
      )}
    </>
  );
}

const DAYS = [1, 7] as const;

/** The plan as if some days had gone by: the end of a term is met without waiting for it. */
export function TrialRewind({
  trial,
  onOverview
}: {
  trial: BillingTrialClient;
  onOverview: (overview: BillingOverview) => void;
}) {
  const { t, language } = useI18n();
  const [busy, setBusy] = useState<1 | 7 | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const press = async (days: 1 | 7) => {
    setBusy(days);
    setProblem(null);
    try {
      onOverview(await trial.rewind(days));
    } catch (error) {
      const code = teamErrorCodeOf(error);
      setProblem(code ? teamErrorMessage(code, t) : t('billingUnreachable'));
    } finally {
      setBusy(null);
    }
  };
  return (
    <>
      <span className="billing-actions">
        {DAYS.map(days => (
          <Button
            key={days}
            size="sm"
            variant="outline"
            color="neutral"
            loading={busy === days}
            disabled={busy !== null}
            onClick={() => void press(days)}
          >
            {counted(language, 'day', days)}
          </Button>
        ))}
      </span>
      {problem && (
        <span className="billing-warning" role="alert">
          {problem}
        </span>
      )}
    </>
  );
}
