import { useCallback, useEffect, useId, useRef, useState, type ReactNode } from 'react';
import { ArrowLeft, Plus } from 'lucide-react';
import {
  adminReferralsApi,
  voidFailureText,
  type AdminReferralPartners,
  type AdminReferralRequest,
  type AdminReferrals,
  type AdminReferralsClient,
  type ReferralPublicCode
} from '../../api/referrals';
import { ICON_SIZE, ICON_STROKE } from '../../components/icons';
import {
  Alert,
  Badge,
  Button,
  Card,
  Collapse,
  ConfirmDialog,
  EmptyState,
  ErrorState,
  IconButton,
  Input
} from '../../components/ui/index';
import { useI18n } from '../../i18n';
import { crossfadePart } from '../../lib/auto-crossfade';
import { dayText, toCents, usdExact } from '../../referral/format';
import '../../styles/admin-referrals.lazy.css';
import { ReferralPartnerView } from './ReferralPartnerView';
import { ReferralRequestView, RequestState } from './ReferralRequestView';
import {
  Person,
  plainMoney,
  plainNumber,
  TwoFaces,
  typedCents,
  useSaid,
  WhyField
} from './referralParts';

/**
 * The referral program for an administrator (093, 27.03): the requests for money, the partners, and
 * the payments that made the accruals. A request and a partner open on the whole tab, in the place
 * of the lists and of what the tab shows beside them (`children`).
 */

const MAX_FEE = 5000;

type Opened = { kind: 'request'; id: string } | { kind: 'partner'; id: string | null };

function PayoutFee({
  client,
  feeUsd,
  onFee
}: {
  client: Pick<AdminReferralsClient, 'setPayoutFee'>;
  feeUsd: number;
  onFee: (feeUsd: number) => void;
}) {
  const { t, language } = useI18n();
  const id = `${useId()}fee`;
  const [text, setText] = useState(() => plainMoney(language, toCents(feeUsd)));
  const [why, setWhy] = useState<'adminPayoutFeeWrong' | 'adminReferralFailed' | null>(null);
  const [busy, setBusy] = useState(false);
  const [saved, say] = useSaid();
  const field = useRef<HTMLInputElement>(null);

  const save = async () => {
    const fee = typedCents(text);
    if (fee === null || fee > MAX_FEE) {
      setWhy('adminPayoutFeeWrong');
      field.current?.focus();
      return;
    }
    setWhy(null);
    setBusy(true);
    try {
      const kept = await client.setPayoutFee(fee / 100);
      onFee(kept);
      setText(plainMoney(language, toCents(kept)));
      say();
    } catch {
      setWhy('adminReferralFailed');
    } finally {
      setBusy(false);
    }
  };

  return (
    <form
      noValidate
      onSubmit={event => {
        event.preventDefault();
        void save();
      }}
    >
      <WhyField id={id} label={t('adminPayoutFee')} why={why && t(why)}>
        <div className="admin-referral-fee">
          <Input
            ref={field}
            id={id}
            size="lg"
            className="admin-referral-fee-field"
            inputMode="decimal"
            autoComplete="off"
            value={text}
            invalid={why !== null}
            aria-describedby={why ? `${id}-why` : undefined}
            onChange={event => {
              setText(event.target.value);
              setWhy(null);
            }}
          />
          <Button type="submit" size="lg" color="neutral" variant="outline" loading={busy}>
            <TwoFaces
              turned={saved}
              first={t('adminReferralSave')}
              second={t('adminReferralSaved')}
            />
          </Button>
        </div>
      </WhyField>
    </form>
  );
}

/** The payments of the people who came by a code. A refunded one is voided here. */
function ReferredPayments({
  client,
  people,
  onVoided
}: {
  client: Pick<AdminReferralsClient, 'voidPayment'>;
  people: AdminReferrals['people'];
  onVoided: () => Promise<void>;
}) {
  const { t, language } = useI18n();
  const headingId = useId();
  const [busy, setBusy] = useState<string | null>(null);
  // What was asked about stays while the question leaves.
  const [asked, setAsked] = useState<{ id: string; title: string; body: string } | null>(null);
  const [asking, setAsking] = useState(false);
  const [failed, setFailed] = useState<{ id: string; text: string } | null>(null);
  const said = useRef('');
  if (failed) said.current = failed.text;
  const paid = people.filter(person => person.payments.length > 0);
  // Only the answer may have been lost: then the list says it is given back.
  const stands =
    failed !== null &&
    !paid.some(person => person.payments.some(row => row.id === failed.id && row.voided));
  if (paid.length === 0) return null;

  const voidPayment = async (id: string) => {
    setAsking(false);
    setFailed(null);
    setBusy(id);
    try {
      await client.voidPayment(id);
      await onVoided();
    } catch (cause) {
      // The payment stays in the list as it was, with its button.
      setFailed({ id, text: voidFailureText(cause, t) });
      await onVoided();
    } finally {
      setBusy(null);
    }
  };

  return (
    <Card className="admin-card" aria-labelledby={headingId}>
      <div className="admin-card-heading">
        <h3 id={headingId}>{t('adminReferralsPayments')}</h3>
      </div>
      <Collapse open={stands}>
        {said.current && (
          <Alert color="error" live="alert">
            {said.current}
          </Alert>
        )}
      </Collapse>
      <ul className="admin-referral-rows">
        {paid.flatMap(person =>
          person.payments.map(payment => (
            <li key={payment.id} className="admin-referral-row is-payment">
              <Person name={person.name ?? person.email ?? '—'} email={person.email} />
              <span className="admin-referral-quiet">
                {t('adminReferralsReferrer')}: {person.referrerName} ·{' '}
                {dayText(language, payment.paidOn)}
              </span>
              <strong>
                {usdExact(language, toCents(payment.amountUsd))}
                {payment.accrualUsd !== null &&
                  ` → ${usdExact(language, toCents(payment.accrualUsd))}`}
              </strong>
              {payment.voided ? (
                <Badge size="md">{t('adminReferralsVoided')}</Badge>
              ) : (
                <Button
                  size="lg"
                  color="neutral"
                  variant="ghost"
                  className="admin-referral-reject"
                  loading={busy === payment.id}
                  onClick={() => {
                    setAsked({
                      id: payment.id,
                      title: t('adminReferralsVoidTitle', {
                        amount: usdExact(language, toCents(payment.amountUsd))
                      }),
                      body: [
                        `${person.name ?? person.email ?? '—'} · ${dayText(language, payment.paidOn)}`,
                        payment.accrualUsd
                          ? t('adminPaymentVoidShare', {
                              name: person.referrerName,
                              amount: usdExact(language, toCents(payment.accrualUsd))
                            })
                          : '',
                        t('adminPaymentVoidAlso')
                      ]
                        .filter(Boolean)
                        .join('. ')
                    });
                    setAsking(true);
                  }}
                >
                  {t('adminReferralsVoid')}
                </Button>
              )}
            </li>
          ))
        )}
      </ul>
      {asked && (
        <ConfirmDialog
          open={asking}
          title={asked.title}
          body={asked.body}
          confirmLabel={t('adminReferralsVoid')}
          cancelLabel={t('teamCancel')}
          onCancel={() => setAsking(false)}
          onConfirm={() => void voidPayment(asked.id)}
        />
      )}
    </Card>
  );
}

export function ReferralsAdmin({
  client = adminReferralsApi,
  children
}: {
  client?: AdminReferralsClient;
  /** What else the tab shows; it leaves while a request or a partner is open. */
  children?: ReactNode;
}) {
  const { t, language } = useI18n();
  const ids = { requests: useId(), partners: useId(), row: useId() };
  const [requests, setRequests] = useState<AdminReferralRequest[] | null>(null);
  const [partners, setPartners] = useState<AdminReferralPartners | null>(null);
  const [earned, setEarned] = useState<AdminReferrals | null>(null);
  const [failed, setFailed] = useState(false);
  const [opened, setOpened] = useState<Opened | null>(null);
  const section = useRef<HTMLDivElement>(null);
  const title = useRef<HTMLHeadingElement>(null);
  const cameFrom = useRef<string | null>(null);

  const load = useCallback(async () => {
    setFailed(false);
    const read = async <T,>(ask: () => Promise<T>, keep: (value: T) => void) => {
      try {
        keep(await ask());
      } catch {
        setFailed(true);
      }
    };
    await Promise.all([
      read(client.listRequests, setRequests),
      read(client.listPartners, setPartners),
      read(client.list, setEarned)
    ]);
  }, [client]);
  useEffect(() => {
    void load();
  }, [load]);

  const go = (next: Opened | null, from?: string) => {
    crossfadePart(section.current, { brief: true });
    if (next) cameFrom.current = from ?? null;
    setOpened(next);
  };
  // The keyboard follows: to what opened, and back to the row it was opened from.
  const shown = opened !== null;
  const wasShown = useRef(false);
  useEffect(() => {
    if (shown) title.current?.focus();
    else if (wasShown.current && cameFrom.current)
      document.getElementById(cameFrom.current)?.focus();
    wasShown.current = shown;
  }, [shown]);

  const heading = (text: string, state?: ReactNode) => (
    <div className="admin-referral-head">
      <IconButton size="lg" label={t('adminReferralBack')} onClick={() => go(null)}>
        <ArrowLeft size={ICON_SIZE} strokeWidth={ICON_STROKE} aria-hidden="true" />
      </IconButton>
      <h3 ref={title} tabIndex={-1}>
        {text}
      </h3>
      {state}
    </div>
  );

  const request =
    opened?.kind === 'request' ? requests?.find(item => item.id === opened.id) : undefined;
  const partner =
    opened?.kind === 'partner'
      ? (partners?.partners.find(item => item.userId === opened.id) ?? null)
      : null;
  const keepCodes = (codes: ReferralPublicCode[]) =>
    setPartners(
      current =>
        current && {
          ...current,
          partners: current.partners.map(item =>
            item.userId === partner?.userId
              ? {
                  ...item,
                  publicCodes: codes,
                  publicCode: codes.find(code => code.current)?.code ?? null
                }
              : item
          )
        }
    );

  return (
    <div className="admin-loaded admin-referrals" ref={section}>
      {/* Kept while something is open: the tab comes back as it was left. */}
      <div className="admin-referral-beside" hidden={shown}>
        {children}
      </div>
      {request ? (
        <>
          {heading(
            t('adminRequestNumber', { n: request.number }),
            <RequestState request={request} />
          )}
          <ReferralRequestView
            key={request.id}
            client={client}
            request={request}
            currentFeeUsd={partners?.payoutFeeUsd ?? 0}
            onDecided={next =>
              setRequests(list => list?.map(item => (item.id === next.id ? next : item)) ?? null)
            }
            onStale={() => void load()}
          />
        </>
      ) : opened?.kind === 'partner' ? (
        <>
          {heading(t(partner ? 'adminPartner' : 'adminPartnerNew'))}
          <ReferralPartnerView
            client={client}
            partner={partner}
            money={earned?.referrers.find(item => item.referrerId === partner?.userId) ?? null}
            onSaved={async userId => {
              await load();
              if (userId) setOpened({ kind: 'partner', id: userId });
            }}
            onCodes={keepCodes}
          />
        </>
      ) : (
        <>
          {failed && (
            <ErrorState
              message={t('adminError')}
              retryLabel={t('retry')}
              onRetry={() => void load()}
            />
          )}
          {requests && (
            <Card className="admin-card" aria-labelledby={ids.requests}>
              <div className="admin-card-heading admin-referral-heading">
                <h3 id={ids.requests}>{t('adminReferralRequests')}</h3>
                {partners && (
                  <PayoutFee
                    client={client}
                    feeUsd={partners.payoutFeeUsd}
                    onFee={payoutFeeUsd =>
                      setPartners(current => current && { ...current, payoutFeeUsd })
                    }
                  />
                )}
              </div>
              {requests.length === 0 ? (
                <EmptyState className="admin-empty" size="sm" title={t('adminRequestsEmpty')} />
              ) : (
                <ul className="admin-referral-rows">
                  {requests.map(item => (
                    <li key={item.id}>
                      <button
                        type="button"
                        id={`${ids.row}${item.id}`}
                        className="admin-referral-row"
                        onClick={() => go({ kind: 'request', id: item.id }, `${ids.row}${item.id}`)}
                      >
                        <Person name={item.name} email={item.email} />
                        <span className="admin-referral-quiet">
                          № {item.number} · {dayText(language, item.requestedAt)}
                        </span>
                        <strong>{usdExact(language, toCents(item.amountUsd))}</strong>
                        <RequestState request={item} />
                      </button>
                    </li>
                  ))}
                </ul>
              )}
            </Card>
          )}
          {partners && (
            <Card className="admin-card" aria-labelledby={ids.partners}>
              <div className="admin-card-heading admin-referral-heading">
                <h3 id={ids.partners}>{t('adminPartners')}</h3>
                <Button
                  id={`${ids.row}new`}
                  size="lg"
                  color="neutral"
                  variant="outline"
                  leading={<Plus size={ICON_SIZE} strokeWidth={ICON_STROKE} />}
                  onClick={() => go({ kind: 'partner', id: null }, `${ids.row}new`)}
                >
                  {t('adminPartnerAdd')}
                </Button>
              </div>
              {partners.partners.length === 0 ? (
                <EmptyState className="admin-empty" size="sm" title={t('adminPartnersEmpty')} />
              ) : (
                <ul className="admin-referral-rows">
                  {partners.partners.map(item => (
                    <li key={item.userId}>
                      <button
                        type="button"
                        id={`${ids.row}${item.userId}`}
                        className="admin-referral-row"
                        onClick={() =>
                          go({ kind: 'partner', id: item.userId }, `${ids.row}${item.userId}`)
                        }
                      >
                        <Person name={item.name} email={item.email} />
                        <span className="admin-referral-quiet">
                          {t('adminPartnerPeople', { n: item.people })}
                        </span>
                        <strong>{usdExact(language, toCents(item.accruedUsd))}</strong>
                        <Badge size="md" color={item.active ? 'success' : 'neutral'}>
                          {item.active
                            ? t('adminPartnerPercent', { n: plainNumber(language, item.percent) })
                            : t('adminCodesOff')}
                        </Badge>
                      </button>
                    </li>
                  ))}
                </ul>
              )}
            </Card>
          )}
          {earned && <ReferredPayments client={client} people={earned.people} onVoided={load} />}
        </>
      )}
    </div>
  );
}
