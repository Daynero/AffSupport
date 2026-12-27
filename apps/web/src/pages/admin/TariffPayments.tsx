import { useCallback, useEffect, useId, useRef, useState } from 'react';
import {
  adminReferralsApi,
  voidFailureText,
  type AdminTariffPayment,
  type AdminTariffPaymentsClient
} from '../../api/referrals';
import { Alert, Badge, Button, Collapse } from '../../components/ui/index';
import { useI18n, type Language } from '../../i18n';
import { crossfadePart } from '../../lib/auto-crossfade';
import { toCents, usdExact } from '../../referral/format';
import { formatTariffDay, pluralForm } from '../../team/tariffs/format';

type Translate = ReturnType<typeof useI18n>['t'];

/** What goes with a payment that is taken back, said before it is. */
function consequences(t: Translate, language: Language, payment: AdminTariffPayment): string[] {
  const money = (dollars: number) => usdExact(language, toCents(dollars));
  const said: string[] = [];
  if (payment.share) {
    const { name, amountUsd, paidOutUsd } = payment.share;
    said.push(t('adminPaymentVoidShare', { name, amount: money(amountUsd) }));
    if (paidOutUsd > 0) said.push(t('adminPaymentVoidPaidOut', { amount: money(paidOutUsd) }));
  }
  if (payment.welcome) said.push(t('adminPaymentVoidWelcome'));
  said.push(t('adminPaymentVoidPlanStays'));
  return said;
}

/**
 * Every payment of the plan in one place: the sum, its days, the purchase it went into, and the way
 * to take back one that was written down by mistake or returned.
 */
export function TariffPayments({
  tariffId,
  tariffToday,
  client = adminReferralsApi,
  onPayments,
  onTakenBack
}: {
  tariffId: string;
  tariffToday?: string;
  client?: AdminTariffPaymentsClient;
  onPayments?: (payments: readonly AdminTariffPayment[]) => void;
  onTakenBack?: () => void;
}) {
  const { t, language } = useI18n();
  const id = useId();
  const [payments, setPayments] = useState<AdminTariffPayment[]>([]);
  const [unread, setUnread] = useState(false);
  const [asked, setAsked] = useState<string | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [failed, setFailed] = useState<{ id: string; text: string } | null>(null);
  const section = useRef<HTMLElement>(null);
  const heading = useRef<HTMLHeadingElement>(null);
  // Folding away, a refusal still says what it said.
  const said = useRef<{ id: string; text: string } | null>(null);
  if (failed) said.current = failed;
  const told = useRef({ onPayments, onTakenBack });
  told.current = { onPayments, onTakenBack };
  const shown = useRef(false);
  const alive = useRef(true);
  useEffect(() => {
    alive.current = true;
    return () => {
      alive.current = false;
    };
  }, []);

  const load = useCallback(async () => {
    try {
      const next = await client.tariffPayments(tariffId);
      if (!alive.current) return;
      // The first time the list unfolds; later it changes in place.
      if (shown.current) crossfadePart(section.current, { brief: true });
      shown.current = next.length > 0;
      setPayments(next);
      told.current.onPayments?.(next);
      setUnread(false);
      return next;
    } catch {
      if (alive.current) setUnread(true);
      return null;
    }
  }, [client, tariffId]);
  useEffect(() => {
    void load();
  }, [load]);

  const takeBack = async (payment: AdminTariffPayment) => {
    setBusy(payment.id);
    setFailed(null);
    try {
      await client.voidPayment(payment.id);
      if (!alive.current) return;
      setAsked(null);
      // Said at once, whether or not the list can be read again.
      setPayments(rows =>
        rows.map(row =>
          row.id === payment.id ? { ...row, voided: true, share: null, welcome: false } : row
        )
      );
      heading.current?.focus();
      told.current.onTakenBack?.();
      await load();
    } catch (cause) {
      if (!alive.current) return;
      // It may have gone into a purchase meanwhile, and then the row says which one; or it is taken
      // back, and only the answer was lost.
      const now = await load();
      if (!alive.current) return;
      if (now?.find(row => row.id === payment.id)?.voided) {
        setAsked(null);
        told.current.onTakenBack?.();
      } else setFailed({ id: payment.id, text: voidFailureText(cause, t) });
    } finally {
      if (alive.current) setBusy(null);
    }
  };

  const day = (value: string) => formatTariffDay(value, language, tariffToday);
  const money = (dollars: number) => usdExact(language, toCents(dollars));

  return (
    <Collapse open={payments.length > 0 || unread}>
      <section ref={section} className="flex flex-col gap-3" aria-labelledby={id}>
        <h3 id={id} ref={heading} tabIndex={-1} className="m-0 text-label outline-none">
          {t('adminTariffPayments')}
        </h3>
        {unread && (
          <Alert
            color="error"
            action={
              <Button size="sm" color="neutral" variant="outline" onClick={() => void load()}>
                {t('retry')}
              </Button>
            }
          >
            {t('adminTariffPaymentsUnread')}
          </Alert>
        )}
        <ul className="m-0 flex list-none flex-col gap-4 p-0">
          {payments.map(payment => {
            const { purchase } = payment;
            const canVoid = !payment.voided && !payment.online && !purchase;
            const panel = `${id}-${payment.id}`;
            return (
              <li key={payment.id} className="flex flex-col gap-2">
                <div className="flex flex-wrap items-center gap-2">
                  <strong className="numeric">{money(payment.amountUsd)}</strong>
                  {payment.online && <Badge>{t('adminPaymentByCard')}</Badge>}
                  {payment.voided && <Badge>{t('adminPaymentVoided')}</Badge>}
                  {purchase && !payment.voided && (
                    <Badge color="info">{t('adminPaymentCredited')}</Badge>
                  )}
                  {canVoid && (
                    <Button
                      size="sm"
                      color="neutral"
                      variant="ghost"
                      className="ml-auto"
                      disabled={busy !== null}
                      aria-expanded={asked === payment.id}
                      aria-controls={panel}
                      aria-label={`${t('adminPaymentVoid')}: ${money(payment.amountUsd)}, ${day(payment.paidOn)}`}
                      onClick={() => setAsked(now => (now === payment.id ? null : payment.id))}
                    >
                      {t('adminPaymentVoid')}
                    </Button>
                  )}
                </div>
                <p className="m-0 text-label text-ink-muted">
                  {payment.from && payment.until
                    ? t('adminPaymentTerm', {
                        from: day(payment.from),
                        until: day(payment.until),
                        day: day(payment.paidOn)
                      })
                    : t('adminPaymentPaidOn', { day: day(payment.paidOn) })}
                </p>
                {purchase && !payment.voided && !payment.online && (
                  <p className="m-0 text-label text-ink-muted">
                    {t('adminPaymentInPurchase', {
                      day: day(purchase.on),
                      amount: money(purchase.creditUsd)
                    })}{' '}
                    {purchase.days > 0
                      ? t(
                          pluralForm(language, purchase.days, {
                            one: 'adminPaymentInsteadOne' as const,
                            few: 'adminPaymentInsteadFew' as const,
                            many: 'adminPaymentInsteadMany' as const
                          }),
                          { days: purchase.days }
                        )
                      : t('adminPaymentDaysGone')}
                    {payment.share &&
                      ` ${t('adminPaymentShareStays', {
                        name: payment.share.name,
                        amount: money(payment.share.amountUsd)
                      })}`}
                  </p>
                )}
                <Collapse open={canVoid && asked === payment.id}>
                  <div id={panel}>
                    <Alert
                      color="warning"
                      live="none"
                      action={
                        <Button
                          size="sm"
                          color="error"
                          loading={busy === payment.id}
                          onClick={() => void takeBack(payment)}
                        >
                          {t('adminPaymentVoidConfirm')}
                        </Button>
                      }
                    >
                      {consequences(t, language, payment).map(line => (
                        <span key={line} className="block">
                          {line}
                        </span>
                      ))}
                    </Alert>
                  </div>
                </Collapse>
                <Collapse open={failed?.id === payment.id}>
                  {said.current?.id === payment.id && (
                    <Alert color="error" live="alert">
                      {said.current.text}
                    </Alert>
                  )}
                </Collapse>
              </li>
            );
          })}
        </ul>
      </section>
    </Collapse>
  );
}
