import { useCallback, useEffect, useState } from 'react';
import { Gift } from 'lucide-react';
import {
  referralsApi,
  ReferralRequestError,
  TRC20_WALLET,
  type ReferralRequestErrorCode,
  type MyReferrals,
  type ReferralPurpose
} from '../../api/referrals';
import { ReferralRules } from '../../components/ReferralRules';
import { useCellsVisible } from '../../credits/useCellsVisible';
import { useToasts } from '../../components/toast';
import {
  Accordion,
  Button,
  EmptyState,
  FormField,
  Input,
  Modal,
  Select,
  Table,
  TableCell,
  TableHeader,
  TableHeaderCell,
  TableRow
} from '../../components/ui/index';
import { useI18n } from '../../i18n';
import { SettingsSection } from '../workspace/SettingsSection';
import { tariffPlanSpec } from '../../lib/tariff-plans';

/**
 * «Реферальна програма» in the account (093, W6): the person's own code and link, the bonus
 * account (what is earned, held, available, paid out or spent), the two ways to use it — pay for
 * a plan, cells or storage inside Soty from any amount, or withdraw USDT from the minimum — and
 * the people who entered the code. Nothing here moves money: both ways send a request that an
 * administrator carries out by hand. The server sends a first name (or «Учасник N»), the plan
 * code and the person's own sums — nothing else about anyone.
 */

export interface ReferralSectionClient {
  mine: () => Promise<MyReferrals | null>;
  requestPayout?: typeof referralsApi.requestPayout;
  requestSpend?: typeof referralsApi.requestSpend;
}

const PURPOSES: ReadonlyArray<{
  value: ReferralPurpose;
  label: 'referralSpendPlan' | 'referralSpendCells' | 'referralSpendStorage';
}> = [
  { value: 'plan', label: 'referralSpendPlan' },
  { value: 'cells', label: 'referralSpendCells' },
  { value: 'storage', label: 'referralSpendStorage' }
];
/** The least that can be spent inside Soty, in dollars. */
const MIN_SPEND_USD = 1;

function money(value: number): string {
  return `$${value.toFixed(2)}`;
}

type Dialog = 'spend' | 'withdraw' | null;

const FAILURES = {
  REFERRAL_REQUEST_OPEN: 'referralErrOpen',
  REFERRAL_BALANCE_LOW: 'referralErrBalance',
  PAYOUT_BELOW_MINIMUM: 'referralErrMin',
  PAYOUT_DISABLED: 'referralErrDisabled'
} as const satisfies Record<ReferralRequestErrorCode, string>;
type FailureKey = (typeof FAILURES)[ReferralRequestErrorCode] | 'referralRequestFailed';
const FAILURE_KEYS: readonly string[] = [...Object.values(FAILURES), 'referralRequestFailed'];

/** The line a failed request says: the server's reason when it is one we word, else the general one. */
function failureCopy(error: unknown): FailureKey {
  return error instanceof ReferralRequestError ? FAILURES[error.code] : 'referralRequestFailed';
}
function isFailure(error: string | null): error is FailureKey {
  return error !== null && FAILURE_KEYS.includes(error);
}

export default function ReferralSection({
  client = referralsApi,
  origin = typeof window === 'undefined' ? '' : window.location.origin
}: {
  client?: ReferralSectionClient;
  origin?: string;
}) {
  const { t } = useI18n();
  const { push } = useToasts();
  const cells = useCellsVisible();
  const [data, setData] = useState<MyReferrals | null>(null);
  const [failed, setFailed] = useState(false);
  const [dialog, setDialog] = useState<Dialog>(null);
  const [rulesOpen, setRulesOpen] = useState<ReadonlySet<string>>(new Set());
  const planName = (code: string | null) => {
    const spec = tariffPlanSpec(code);
    return spec ? t(spec.nameKey) : '—';
  };

  const load = useCallback(() => {
    let alive = true;
    client
      .mine()
      .then(result => {
        if (!alive) return;
        if (result) setData(result);
        else setFailed(true);
      })
      .catch(() => alive && setFailed(true));
    return () => {
      alive = false;
    };
  }, [client]);
  useEffect(() => load(), [load]);

  if (failed || !data) return null;

  const link = `${origin}/?ref=${data.code}`;
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(link);
      push({ tone: 'success', text: t('publicLinkCopied') });
    } catch {
      push({ tone: 'error', text: t('referralCopyFailed') });
    }
  };

  const { totals } = data;
  const canSpend = totals.available >= MIN_SPEND_USD;
  const canWithdraw = data.payoutsEnabled && totals.available >= data.minPayoutUsd;
  const hasUsdtOpen = data.openRequests.some(request => request.kind === 'usdt');
  const hasSotyOpen = data.openRequests.some(request => request.kind === 'soty');
  const sent = () => {
    setDialog(null);
    push({ tone: 'success', text: t('referralRequestSent') });
    load();
  };

  return (
    <SettingsSection
      icon={Gift}
      titleId="account-referral-title"
      title={t('referralTitle')}
      className="account-referral"
    >
      <div className="account-row">
        <span className="numeric" aria-label={t('referralCodeLabel')}>
          {data.code}
        </span>
        <span className="account-row-actions">
          <Button color="neutral" variant="outline" onClick={() => void copy()}>
            {t('publicCopyLink')}
          </Button>
        </span>
      </div>
      <p className="account-muted">
        {t('referralTerms', {
          percent: data.percent,
          months: data.months,
          holdDays: data.holdDays,
          min: `$${data.minPayoutUsd}`
        })}
      </p>
      <Accordion
        items={[
          {
            id: 'rules',
            title: t('referralRulesTitle'),
            content: (
              <ReferralRules
                cells={cells}
                percent={data.percent}
                months={data.months}
                holdDays={data.holdDays}
                minPayoutUsd={data.minPayoutUsd}
              />
            )
          }
        ]}
        openIds={rulesOpen}
        onToggle={id =>
          setRulesOpen(current => {
            const next = new Set(current);
            if (!next.delete(id)) next.add(id);
            return next;
          })
        }
      />
      <p className="account-row">
        <strong>
          {t('referralBalance', { amount: money(totals.available) })}
          {totals.available < data.minPayoutUsd &&
            t('referralBalanceTail', { left: money(data.minPayoutUsd - totals.available) })}
        </strong>
        <span className="account-row-actions">
          <Button
            color="primary"
            variant="solid"
            disabled={!canSpend || hasSotyOpen}
            onClick={() => setDialog('spend')}
          >
            {t('referralSpend')}
          </Button>
          <Button
            color="neutral"
            variant="outline"
            disabled={!canWithdraw || hasUsdtOpen}
            onClick={() => setDialog('withdraw')}
          >
            {t('referralWithdraw')}
          </Button>
        </span>
      </p>
      {data.openRequests.map(request => (
        <p key={request.kind} className="account-muted" role="status">
          {t(request.kind === 'usdt' ? 'referralOpenUsdt' : 'referralOpenSoty', {
            amount: money(request.amountUsd)
          })}
        </p>
      ))}
      {data.openRequests.length === 0 && data.lastDecided && (
        <p className="account-muted">
          {t(data.lastDecided.status === 'done' ? 'referralLastDone' : 'referralLastRejected')}
        </p>
      )}
      <dl className="account-referral-totals">
        <div>
          <dt>{t('referralTotalAccrued')}</dt>
          <dd>{money(totals.accrued)}</dd>
        </div>
        <div>
          <dt>{t('referralTotalHold')}</dt>
          <dd>{money(totals.onHold)}</dd>
        </div>
        <div>
          <dt>{t('referralTotalAvailable')}</dt>
          <dd>{money(totals.available)}</dd>
        </div>
        <div>
          <dt>{t('referralTotalOut')}</dt>
          <dd>{money(totals.paid + totals.spent)}</dd>
        </div>
      </dl>
      {data.people.length === 0 ? (
        <EmptyState size="sm" title={t('referralEmpty')} />
      ) : (
        <Table
          size="sm"
          columns="minmax(0, 1.2fr) minmax(0, 1fr) minmax(0, 0.8fr)"
          label={t('referralTitle')}
        >
          <TableHeader>
            <TableHeaderCell>{t('referralColName')}</TableHeaderCell>
            <TableHeaderCell>{t('referralColPlan')}</TableHeaderCell>
            <TableHeaderCell>{t('referralColEarned')}</TableHeaderCell>
          </TableHeader>
          {data.people.map(person => (
            <TableRow key={person.n}>
              <TableCell>{person.name ?? t('referralMember', { n: person.n })}</TableCell>
              <TableCell>{planName(person.plan)}</TableCell>
              <TableCell>{money(person.confirmed + person.pending)}</TableCell>
            </TableRow>
          ))}
        </Table>
      )}
      {dialog === 'spend' && (
        <SpendDialog
          available={totals.available}
          minPayoutUsd={data.minPayoutUsd}
          send={client.requestSpend ?? referralsApi.requestSpend}
          onClose={() => setDialog(null)}
          onSent={sent}
        />
      )}
      {dialog === 'withdraw' && (
        <WithdrawDialog
          amount={totals.available}
          minPayoutUsd={data.minPayoutUsd}
          send={client.requestPayout ?? referralsApi.requestPayout}
          onClose={() => setDialog(null)}
          onSent={sent}
        />
      )}
    </SettingsSection>
  );
}

function SpendDialog({
  available,
  minPayoutUsd,
  send,
  onClose,
  onSent
}: {
  available: number;
  minPayoutUsd: number;
  send: typeof referralsApi.requestSpend;
  onClose: () => void;
  onSent: () => void;
}) {
  const { t } = useI18n();
  const [amount, setAmount] = useState(available.toFixed(2));
  const [purpose, setPurpose] = useState<ReferralPurpose>('plan');
  const cells = useCellsVisible();
  const [note, setNote] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<'referralErrAmount' | FailureKey | null>(null);

  const value = Number(amount.replace(',', '.'));
  const valid =
    Number.isFinite(value) &&
    value >= MIN_SPEND_USD &&
    value <= available &&
    Math.abs(value * 100 - Math.round(value * 100)) < 1e-6;

  const submit = async () => {
    if (!valid) {
      setError('referralErrAmount');
      return;
    }
    setBusy(true);
    try {
      await send({ amountUsd: Math.round(value * 100) / 100, purpose, note: note.trim() || null });
      onSent();
    } catch (failure) {
      setError(failureCopy(failure));
      setBusy(false);
    }
  };

  return (
    <Modal
      open
      onClose={onClose}
      size="sm"
      busy={busy}
      title={t('referralSpendTitle')}
      footer={
        <>
          <Button color="neutral" variant="outline" onClick={onClose} disabled={busy}>
            {t('referralCancel')}
          </Button>
          <Button color="primary" loading={busy} onClick={() => void submit()}>
            {t('referralSend')}
          </Button>
        </>
      }
    >
      <FormField
        label={t('referralSpendAmount')}
        htmlFor="referral-spend-amount"
        error={error === 'referralErrAmount' ? t('referralErrAmount') : undefined}
      >
        <Input
          id="referral-spend-amount"
          inputMode="decimal"
          value={amount}
          onChange={event => {
            setAmount(event.target.value);
            setError(null);
          }}
        />
      </FormField>
      <FormField label={t('referralSpendFor')} htmlFor="referral-spend-purpose">
        <Select
          id="referral-spend-purpose"
          value={purpose}
          options={PURPOSES.filter(item => cells || item.value !== 'cells').map(item => ({
            value: item.value,
            label: t(item.label)
          }))}
          onChange={next => setPurpose(next as ReferralPurpose)}
        />
      </FormField>
      <FormField label={t('referralSpendNote')} htmlFor="referral-spend-note">
        <Input
          id="referral-spend-note"
          maxLength={200}
          value={note}
          onChange={event => setNote(event.target.value)}
        />
      </FormField>
      <p className="account-muted">{t('referralSpendHint')}</p>
      {isFailure(error) && (
        <p className="account-muted" role="alert">
          {t(error, { min: `$${minPayoutUsd}` })}
        </p>
      )}
    </Modal>
  );
}

function WithdrawDialog({
  amount,
  minPayoutUsd,
  send,
  onClose,
  onSent
}: {
  amount: number;
  minPayoutUsd: number;
  send: typeof referralsApi.requestPayout;
  onClose: () => void;
  onSent: () => void;
}) {
  const { t } = useI18n();
  const [wallet, setWallet] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<'referralErrWallet' | FailureKey | null>(null);

  const submit = async () => {
    const clean = wallet.trim();
    if (!TRC20_WALLET.test(clean)) {
      setError('referralErrWallet');
      return;
    }
    setBusy(true);
    try {
      await send(clean);
      onSent();
    } catch (failure) {
      setError(failureCopy(failure));
      setBusy(false);
    }
  };

  return (
    <Modal
      open
      onClose={onClose}
      size="sm"
      busy={busy}
      title={t('referralWithdrawTitle')}
      footer={
        <>
          <Button color="neutral" variant="outline" onClick={onClose} disabled={busy}>
            {t('referralCancel')}
          </Button>
          <Button color="primary" loading={busy} onClick={() => void submit()}>
            {t('referralSend')}
          </Button>
        </>
      }
    >
      <p>
        <strong>{t('referralWithdrawSum', { amount: money(amount) })}</strong>
      </p>
      <FormField
        label={t('referralWalletLabel')}
        htmlFor="referral-wallet"
        error={error === 'referralErrWallet' ? t('referralErrWallet') : undefined}
      >
        <Input
          id="referral-wallet"
          autoComplete="off"
          spellCheck={false}
          value={wallet}
          onChange={event => {
            setWallet(event.target.value);
            setError(null);
          }}
        />
      </FormField>
      <p className="account-muted">{t('referralFeeNote')}</p>
      {isFailure(error) && (
        <p className="account-muted" role="alert">
          {t(error, { min: `$${minPayoutUsd}` })}
        </p>
      )}
    </Modal>
  );
}
