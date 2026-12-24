import { useId, useRef, useState } from 'react';
import {
  CircleCheck,
  ExternalLink,
  Hourglass,
  Send,
  TriangleAlert,
  X,
  type LucideIcon
} from 'lucide-react';
import {
  AdminReferralError,
  type AdminReferralRequest,
  type AdminReferralsClient
} from '../../api/referrals';
import { Tween } from '../../billing/Tween';
import { ICON_SIZE, ICON_STROKE } from '../../components/icons';
import {
  Alert,
  Badge,
  Button,
  Card,
  Collapse,
  Input,
  uiClasses,
  type UiColor
} from '../../components/ui/index';
import { useI18n, type TranslationKey } from '../../i18n';
import { dayText, toCents, usdExact } from '../../referral/format';
import { CopyIcon, Person, plainMoney, typedCents, WhyField } from './referralParts';

/**
 * One request from a bonus account (mockup, screen 7): what to send and where, the transfer's hash
 * and what the network really took. Nothing here pays by itself: the administrator sends the money
 * first and then says so.
 */

const HASH = /^[0-9a-f]{64}$/i;
const TRONSCAN = 'https://tronscan.org/#/transaction/';
const short = (hash: string) => `${hash.slice(0, 6)}…${hash.slice(-4)}`;

const icon = (Icon: LucideIcon) => <Icon size={ICON_SIZE} strokeWidth={ICON_STROKE} />;

export function RequestState({ request }: { request: AdminReferralRequest }) {
  const { t, language } = useI18n();
  const usdt = request.kind === 'usdt';
  if (request.status === 'requested')
    return (
      <Badge size="md" color="warning" leading={icon(Hourglass)}>
        {t(usdt ? 'adminRequestWaits' : 'adminRequestWaitsPlan')}
      </Badge>
    );
  if (request.status === 'rejected')
    return (
      <Badge size="md" color="error" leading={icon(X)}>
        {t('adminRequestRejected')}
      </Badge>
    );
  return (
    <Badge size="md" color="success" leading={icon(CircleCheck)}>
      {t(usdt ? 'adminRequestPaidOn' : 'adminRequestDoneOn', {
        date: request.decidedAt ? dayText(language, request.decidedAt) : ''
      }).trim()}
    </Badge>
  );
}

const TELEGRAM: Record<
  NonNullable<AdminReferralRequest['telegram']>,
  [UiColor, LucideIcon, TranslationKey]
> = {
  sent: ['success', Send, 'adminRequestTelegramSent'],
  pending: ['neutral', Hourglass, 'adminRequestTelegramPending'],
  skipped: ['warning', TriangleAlert, 'adminRequestTelegramFailed'],
  failed: ['warning', TriangleAlert, 'adminRequestTelegramFailed']
};

type Problem = { at: 'hash' | 'fee' | 'request'; key: TranslationKey };
const PROBLEMS: Partial<Record<string, Problem>> = {
  REFERRAL_HASH_REQUIRED: { at: 'hash', key: 'adminRequestHashShape' },
  REFERRAL_HASH_USED: { at: 'hash', key: 'adminRequestHashUsed' },
  REFERRAL_AMOUNT_INVALID: { at: 'fee', key: 'adminRequestFeeWrong' },
  REFERRAL_REQUEST_CLOSED: { at: 'request', key: 'adminRequestClosed' },
  REFERRAL_BALANCE_LOW: { at: 'request', key: 'adminRequestBalanceLow' }
};

export function ReferralRequestView({
  client,
  request,
  currentFeeUsd,
  onDecided,
  onStale
}: {
  client: Pick<AdminReferralsClient, 'decideRequest'>;
  request: AdminReferralRequest;
  /** The network's fee from the settings, for a request that carries none. */
  currentFeeUsd: number;
  onDecided: (request: AdminReferralRequest) => void;
  /** Somebody else has already answered it: the list is read again. */
  onStale: () => void;
}) {
  const { t, language } = useI18n();
  const id = useId();
  const usdt = request.kind === 'usdt';
  const amount = toCents(request.amountUsd);
  const [hash, setHash] = useState('');
  const [fee, setFee] = useState(() =>
    plainMoney(language, toCents(request.feeUsd || currentFeeUsd))
  );
  const [problem, setProblem] = useState<Problem | null>(null);
  const [busy, setBusy] = useState<'done' | 'rejected' | null>(null);
  const hashField = useRef<HTMLInputElement>(null);
  const feeField = useRef<HTMLInputElement>(null);

  // The sum follows the fee as it is typed and stays while what is typed is not a sum yet.
  const typed = typedCents(fee);
  const fits = typed !== null && typed < amount;
  const lastFee = useRef(0);
  if (fits) lastFee.current = typed;
  const open = request.status === 'requested';
  const toSend = !usdt
    ? amount
    : request.status !== 'done'
      ? amount - lastFee.current
      : request.sentUsd === null
        ? amount
        : toCents(request.sentUsd);

  const refuse = (next: Problem) => {
    setProblem(next);
    if (next.at === 'hash') hashField.current?.focus();
    if (next.at === 'fee') feeField.current?.focus();
  };

  const decide = async (decision: 'done' | 'rejected') => {
    if (busy) return;
    const txHash = hash.trim().toLowerCase();
    if (decision === 'done' && usdt) {
      if (!HASH.test(txHash)) return refuse({ at: 'hash', key: 'adminRequestHashShape' });
      if (!fits) return refuse({ at: 'fee', key: 'adminRequestFeeWrong' });
    }
    const transfer =
      decision === 'done' && usdt ? { txHash, sentUsd: (amount - lastFee.current) / 100 } : null;
    setProblem(null);
    setBusy(decision);
    try {
      await client.decideRequest(request.id, decision, transfer);
      onDecided({
        ...request,
        status: decision,
        txHash: transfer?.txHash ?? null,
        sentUsd: transfer?.sentUsd ?? null,
        covered: null,
        decidedAt: new Date().toISOString()
      });
    } catch (error) {
      const code = error instanceof AdminReferralError ? error.code : '';
      refuse(PROBLEMS[code] ?? { at: 'request', key: 'adminReferralFailed' });
      if (code === 'REFERRAL_REQUEST_CLOSED') onStale();
    } finally {
      setBusy(null);
    }
  };

  const telegram = request.telegram && TELEGRAM[request.telegram];
  return (
    <div className="admin-referral-pair">
      <Card className="admin-card">
        <Person name={request.name} email={request.email} />
        <div className="admin-referral-sum">
          <span className="admin-referral-quiet">
            {t(usdt ? 'adminRequestToSend' : 'adminRequestAmount')}
          </span>
          <Tween
            className="admin-referral-big"
            value={toSend}
            format={value => usdExact(language, value)}
          />
        </div>
        {usdt && (
          <dl className="admin-referral-lines">
            <div>
              <dt>{t('adminRequestAmount')}</dt>
              <dd>{usdExact(language, amount)}</dd>
            </div>
            <div>
              <dt>{t('adminRequestFee')}</dt>
              <dd>
                <Tween value={amount - toSend} format={value => usdExact(language, value)} />
              </dd>
            </div>
          </dl>
        )}
        {telegram && (
          <div className="admin-referral-foot">
            <Badge size="md" color={telegram[0]} leading={icon(telegram[1])}>
              {t(telegram[2])}
            </Badge>
          </div>
        )}
      </Card>

      <Card className="admin-card">
        {usdt ? (
          request.wallet && (
            <div className="admin-referral-sum">
              <span className="admin-referral-quiet">{t('adminRequestWallet')}</span>
              <div className="admin-referral-box">
                <span className="admin-referral-mono">{request.wallet}</span>
                <CopyIcon text={request.wallet} label={t('adminRequestCopyWallet')} />
              </div>
            </div>
          )
        ) : (
          <div className="admin-referral-sum">
            <span className="admin-referral-quiet">{t('adminRequestSoty')}</span>
            {request.userNote && <p className="admin-referral-note">{request.userNote}</p>}
          </div>
        )}
        {/* What is asked folds into what was answered, on one place. */}
        <div>
          <Collapse open={open}>
            <form
              className="admin-referral-form"
              noValidate
              onSubmit={event => {
                event.preventDefault();
                void decide('done');
              }}
            >
              {request.covered === false && problem?.key !== 'adminRequestBalanceLow' && (
                <Alert color="warning">{t('adminRequestBalanceLow')}</Alert>
              )}
              {usdt && (
                <>
                  <WhyField
                    id={`${id}hash`}
                    label={t('adminRequestHash')}
                    why={problem?.at === 'hash' ? t(problem.key) : null}
                  >
                    <Input
                      ref={hashField}
                      id={`${id}hash`}
                      size="lg"
                      className="admin-referral-mono-field"
                      autoComplete="off"
                      autoCapitalize="none"
                      spellCheck={false}
                      value={hash}
                      invalid={problem?.at === 'hash'}
                      aria-describedby={problem?.at === 'hash' ? `${id}hash-why` : undefined}
                      onChange={event => {
                        setHash(event.target.value);
                        if (problem?.at === 'hash') setProblem(null);
                      }}
                    />
                  </WhyField>
                  <WhyField
                    id={`${id}fee`}
                    label={t('adminRequestRealFee')}
                    why={problem?.at === 'fee' ? t(problem.key) : null}
                  >
                    <Input
                      ref={feeField}
                      id={`${id}fee`}
                      size="lg"
                      className="admin-referral-fee-field"
                      inputMode="decimal"
                      autoComplete="off"
                      value={fee}
                      invalid={problem?.at === 'fee'}
                      aria-describedby={problem?.at === 'fee' ? `${id}fee-why` : undefined}
                      onChange={event => {
                        setFee(event.target.value);
                        if (problem?.at === 'fee') setProblem(null);
                      }}
                    />
                  </WhyField>
                </>
              )}
              {problem?.at === 'request' && (
                <Alert color="error" live="alert">
                  {t(problem.key)}
                </Alert>
              )}
              <div className="admin-referral-actions">
                <Button
                  size="lg"
                  color="neutral"
                  variant="ghost"
                  className="admin-referral-reject"
                  loading={busy === 'rejected'}
                  disabled={busy !== null}
                  onClick={() => void decide('rejected')}
                >
                  {t('adminRequestReject')}
                </Button>
                <Button
                  type="submit"
                  size="lg"
                  color="primary"
                  loading={busy === 'done'}
                  disabled={busy !== null}
                >
                  {t(usdt ? 'adminRequestPaid' : 'adminRequestDone')}
                </Button>
              </div>
            </form>
          </Collapse>
          <Collapse open={!open}>
            <div className="admin-referral-form" role="status">
              <div className="admin-referral-line">
                <h4>
                  {t(
                    request.status === 'rejected'
                      ? 'adminRequestReturned'
                      : usdt
                        ? 'adminRequestTransfer'
                        : 'adminRequestSoty'
                  )}
                </h4>
                <span
                  className={
                    request.status === 'done' ? 'admin-referral-mid is-ok' : 'admin-referral-mid'
                  }
                >
                  {usdExact(language, request.status === 'done' ? toSend : amount)}
                </span>
              </div>
              {request.txHash && (
                <div className="admin-referral-box">
                  <span className="admin-referral-mono">{short(request.txHash)}</span>
                  <span className="admin-referral-box-acts">
                    <CopyIcon text={request.txHash} label={t('adminRequestCopyHash')} />
                    <a
                      className={uiClasses('icon-button', {
                        color: 'neutral',
                        variant: 'ghost',
                        size: 'lg'
                      })}
                      href={`${TRONSCAN}${request.txHash}`}
                      target="_blank"
                      rel="noreferrer"
                      aria-label={t('adminRequestOpenTransfer')}
                    >
                      <ExternalLink size={ICON_SIZE} strokeWidth={ICON_STROKE} aria-hidden="true" />
                    </a>
                  </span>
                </div>
              )}
            </div>
          </Collapse>
        </div>
      </Card>
    </div>
  );
}
