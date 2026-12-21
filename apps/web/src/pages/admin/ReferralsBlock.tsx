import { useCallback, useEffect, useState } from 'react';
import {
  adminReferralsApi,
  ReferralRequestError,
  type AdminReferralRequest,
  type AdminReferrals,
  type AdminReferralsClient
} from '../../api/referrals';
import {
  Button,
  EmptyState,
  Input,
  Table,
  TableCell,
  TableHeader,
  TableHeaderCell,
  TableRow
} from '../../components/ui/index';
import { useI18n } from '../../i18n';

/**
 * «Реферали» in the «Коди» tab (093, W6): who brought whom, the payments recorded against each
 * person, what every payment accrued and each referrer's balance. Read-only except one act: a
 * refunded payment can be voided, which stops its accrual counting.
 */

function money(value: number): string {
  return `$${value.toFixed(2)}`;
}

export function ReferralsBlock({ client = adminReferralsApi }: { client?: AdminReferralsClient }) {
  const { t } = useI18n();
  const [data, setData] = useState<AdminReferrals | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [requests, setRequests] = useState<AdminReferralRequest[]>([]);
  const [notes, setNotes] = useState<Record<string, string>>({});
  const [lowId, setLowId] = useState<string | null>(null);

  const load = useCallback(() => {
    client
      .list()
      .then(setData)
      .catch(() => undefined);
    client
      .listRequests()
      .then(setRequests)
      .catch(() => undefined);
  }, [client]);
  useEffect(load, [load]);

  const voidPayment = async (id: string) => {
    setBusy(id);
    try {
      await client.voidPayment(id);
      load();
    } finally {
      setBusy(null);
    }
  };

  const decide = async (id: string, decision: 'done' | 'rejected') => {
    setBusy(id);
    setLowId(null);
    try {
      await client.decideRequest(id, decision, notes[id]?.trim() || null);
      load();
    } catch (error) {
      // A payment was refunded while the request waited: «done» is refused, decline it instead.
      if (error instanceof ReferralRequestError && error.code === 'REFERRAL_BALANCE_LOW')
        setLowId(id);
    } finally {
      setBusy(null);
    }
  };

  if (!data) return null;
  const purposeLabel = {
    plan: t('referralSpendPlan'),
    cells: t('referralSpendCells'),
    storage: t('referralSpendStorage')
  } as const;
  return (
    <section className="flex flex-col gap-3" aria-label={t('adminReferralsTitle')}>
      <h3>{t('adminReferralRequests')}</h3>
      {requests.length === 0 ? (
        <EmptyState className="admin-empty" size="sm" title={t('adminReferralsEmpty')} />
      ) : (
        <Table
          size="sm"
          className="admin-table"
          columns="minmax(0, 1fr) minmax(0, 1.4fr) minmax(0, 0.6fr) minmax(0, 0.7fr) minmax(0, 1.6fr)"
          label={t('adminReferralRequests')}
        >
          <TableHeader>
            <TableHeaderCell>{t('adminRequestWho')}</TableHeaderCell>
            <TableHeaderCell>{t('adminRequestWhat')}</TableHeaderCell>
            <TableHeaderCell>{t('adminRequestAmount')}</TableHeaderCell>
            <TableHeaderCell>{t('adminRequestDate')}</TableHeaderCell>
            <TableHeaderCell>{t('adminRequestNote')}</TableHeaderCell>
          </TableHeader>
          {requests.map(request => (
            <TableRow key={request.id}>
              <TableCell>{request.name}</TableCell>
              <TableCell>
                {request.kind === 'usdt' ? (
                  <span className="flex flex-wrap items-center gap-2">
                    <span>{t('adminRequestUsdt')}</span>
                    <span className="numeric">{request.wallet}</span>
                    <Button
                      size="sm"
                      color="neutral"
                      variant="ghost"
                      onClick={() => void navigator.clipboard?.writeText(request.wallet ?? '')}
                    >
                      {t('adminRequestCopy')}
                    </Button>
                  </span>
                ) : (
                  <span>
                    {t('adminRequestSoty')}
                    {request.purpose && ` · ${purposeLabel[request.purpose]}`}
                    {request.userNote && ` · ${request.userNote}`}
                  </span>
                )}
              </TableCell>
              <TableCell>{money(request.amountUsd)}</TableCell>
              <TableCell>{request.requestedAt.slice(0, 10)}</TableCell>
              <TableCell>
                {request.status === 'requested' ? (
                  <span className="flex flex-wrap items-center gap-2">
                    <Input
                      size="sm"
                      aria-label={t('adminRequestNote')}
                      maxLength={500}
                      value={notes[request.id] ?? ''}
                      onChange={event =>
                        setNotes(current => ({ ...current, [request.id]: event.target.value }))
                      }
                    />
                    <Button
                      size="sm"
                      color="primary"
                      loading={busy === request.id}
                      onClick={() => void decide(request.id, 'done')}
                    >
                      {t('adminRequestDone')}
                    </Button>
                    <Button
                      size="sm"
                      color="neutral"
                      variant="outline"
                      disabled={busy === request.id}
                      onClick={() => void decide(request.id, 'rejected')}
                    >
                      {t('adminRequestReject')}
                    </Button>
                    {lowId === request.id && (
                      <span role="alert">{t('adminRequestBalanceLow')}</span>
                    )}
                  </span>
                ) : (
                  <span>
                    {t(
                      request.status === 'done'
                        ? 'adminRequestStatusDone'
                        : 'adminRequestStatusRejected'
                    )}
                    {request.adminNote && ` · ${request.adminNote}`}
                  </span>
                )}
              </TableCell>
            </TableRow>
          ))}
        </Table>
      )}
      <h3>{t('adminReferralsTitle')}</h3>
      {data.referrers.length === 0 ? (
        <EmptyState className="admin-empty" size="sm" title={t('adminReferralsEmpty')} />
      ) : (
        <>
          <Table
            size="sm"
            className="admin-table"
            columns="minmax(0, 1.4fr) minmax(0, 0.8fr) minmax(0, 0.5fr) minmax(0, 0.7fr) minmax(0, 0.7fr)"
            label={t('adminReferralsReferrers')}
          >
            <TableHeader>
              <TableHeaderCell>{t('adminReferralsReferrer')}</TableHeaderCell>
              <TableHeaderCell>{t('adminCodesCode')}</TableHeaderCell>
              <TableHeaderCell>{t('adminReferralsPeople')}</TableHeaderCell>
              <TableHeaderCell>{t('referralPending')}</TableHeaderCell>
              <TableHeaderCell>{t('referralEarned')}</TableHeaderCell>
            </TableHeader>
            {data.referrers.map(row => (
              <TableRow key={row.referrerId}>
                <TableCell>{row.name}</TableCell>
                <TableCell>
                  <span className="numeric">{row.code ?? '—'}</span>
                </TableCell>
                <TableCell>{row.people}</TableCell>
                <TableCell>{money(row.pending)}</TableCell>
                <TableCell>{money(row.confirmed)}</TableCell>
              </TableRow>
            ))}
          </Table>
          <Table
            size="sm"
            className="admin-table"
            columns="minmax(0, 1.2fr) minmax(0, 1fr) minmax(0, 2.4fr)"
            label={t('adminReferralsPeople')}
          >
            <TableHeader>
              <TableHeaderCell>{t('adminReferralsReferred')}</TableHeaderCell>
              <TableHeaderCell>{t('adminReferralsReferrer')}</TableHeaderCell>
              <TableHeaderCell>{t('adminReferralsPayments')}</TableHeaderCell>
            </TableHeader>
            {data.people.map(person => (
              <TableRow key={person.referredId}>
                <TableCell>{person.email ?? person.name ?? '—'}</TableCell>
                <TableCell>{person.referrerName}</TableCell>
                <TableCell>
                  <span className="flex flex-wrap items-center gap-2">
                    {person.payments.length === 0 && '—'}
                    {person.payments.map(payment => (
                      <span key={payment.id} className="flex items-center gap-1">
                        <span className="numeric">
                          {payment.paidOn} · {money(payment.amountUsd)}
                          {payment.accrualUsd !== null &&
                            ` → ${money(payment.accrualUsd)} (${payment.accrualState})`}
                          {payment.voided && ` · ${t('adminReferralsVoided')}`}
                        </span>
                        {!payment.voided && (
                          <Button
                            size="sm"
                            color="neutral"
                            variant="ghost"
                            loading={busy === payment.id}
                            onClick={() => void voidPayment(payment.id)}
                          >
                            {t('adminReferralsVoid')}
                          </Button>
                        )}
                      </span>
                    ))}
                  </span>
                </TableCell>
              </TableRow>
            ))}
          </Table>
        </>
      )}
    </section>
  );
}
