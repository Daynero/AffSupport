import { useEffect, useRef, useState } from 'react';
import { adminReferralsApi, type AdminPaidDays } from '../../api/referrals';
import { Alert, Collapse, FormField, Input } from '../../components/ui/index';
import { useI18n, type Language } from '../../i18n';
import { toCents, usd } from '../../referral/format';
import { formatTariffDay } from '../../team/tariffs/format';
import { TariffDateField } from './TariffDateField';
import { kyivToday } from './tariffModel';

/**
 * «Сума платежу, $» (093, W6) and the days it is for (099), in the grant and edit dialogs. The sum is
 * optional: a recorded payment is what feeds the referral accounting, and an empty field records
 * nothing. The server offers the days, the administrator may put others.
 */

/** A positive amount typed with a comma or a point, or null. */
export function parsePaymentAmount(text: string): number | null {
  const value = Number(text.trim().replace(',', '.'));
  return Number.isFinite(value) && value > 0 && value <= 100000 ? value : null;
}

type Side = 'from' | 'until';
const NO_DAYS: Record<Side, string | null> = { from: null, until: null };

/** What is about to be saved together with the money. */
export interface PaymentQuestion {
  /** Null while the tariff is only being given. */
  tariffId: string | null;
  endsOn: string | null;
  /** The plan or its seats are other ones. */
  changed: boolean;
}

export function usePayment({ tariffId, endsOn, changed }: PaymentQuestion) {
  const [amount, setAmount] = useState('');
  const [days, setDays] = useState(NO_DAYS);
  const [paid, setPaid] = useState<AdminPaidDays[]>([]);
  const [asking, setAsking] = useState(true);
  // A day the administrator put stays, whatever else changes in the form.
  const touched = useRef({ from: false, until: false });
  const asked = useRef(false);

  useEffect(() => {
    let active = true;
    const settle = (offered: Record<Side, string | null> | null, found: AdminPaidDays[]) => {
      if (!active) return;
      setDays(now => ({
        from: touched.current.from ? now.from : (offered?.from ?? null),
        until: touched.current.until ? now.until : (offered?.until ?? null)
      }));
      setPaid(found);
      setAsking(false);
    };
    if (!endsOn) {
      settle(null, []);
      return;
    }
    setAsking(true);
    const timer = window.setTimeout(
      () => {
        asked.current = true;
        void adminReferralsApi.paymentDays({ tariffId, endsOn, changed }).then(
          answer => settle(answer.days, answer.paid),
          () => settle(null, [])
        );
      },
      asked.current ? 250 : 0
    );
    return () => {
      active = false;
      window.clearTimeout(timer);
    };
  }, [tariffId, endsOn, changed]);

  const settled = !asking || (touched.current.from && touched.current.until);
  return {
    amount,
    setAmount,
    days,
    setDay: (side: Side, day: string) => {
      touched.current[side] = true;
      setDays(now => ({ ...now, [side]: day }));
    },
    /** The payments for the days that go when the plan ends sooner. */
    paid,
    /** Money is written down only with both of its days. */
    ready: !amount.trim() || Boolean(settled && days.from && days.until && days.from < days.until)
  };
}
export type Payment = ReturnType<typeof usePayment>;

/** Records the payment if an amount was typed. Resolves true when nothing was asked or it was saved. */
export async function recordPaymentIfAny(
  payment: Payment,
  tariffId: string,
  paidOn: string | undefined
): Promise<boolean> {
  if (!payment.amount.trim()) return true;
  const amountUsd = parsePaymentAmount(payment.amount);
  const { from, until } = payment.days;
  if (amountUsd === null || !from || !until) return false;
  try {
    await adminReferralsApi.recordPayment({
      tariffId,
      amountUsd,
      paidOn: paidOn ?? kyivToday(),
      from,
      until
    });
    return true;
  } catch {
    return false;
  }
}

export function PaymentField({
  id,
  payment,
  tariffToday
}: {
  id: string;
  payment: Payment;
  tariffToday?: string;
}) {
  const { t } = useI18n();
  const { days } = payment;
  return (
    <div className="flex flex-wrap gap-4">
      <FormField className="basis-full" label={t('adminPaymentAmount')} htmlFor={id}>
        <Input
          id={id}
          inputMode="decimal"
          autoComplete="off"
          maxLength={12}
          value={payment.amount}
          onChange={event => payment.setAmount(event.target.value)}
        />
      </FormField>
      <FormField label={t('adminPaymentFrom')}>
        <TariffDateField
          tariffToday={tariffToday}
          minDay={null}
          value={days.from}
          onChange={day => payment.setDay('from', day)}
          label={t('adminPaymentFrom')}
        />
      </FormField>
      <FormField label={t('adminPaymentUntil')}>
        <TariffDateField
          tariffToday={tariffToday}
          minDay={days.from && dayAfter(days.from)}
          value={days.until}
          onChange={day => payment.setDay('until', day)}
          label={t('adminPaymentUntil')}
        />
      </FormField>
    </div>
  );
}

function dayAfter(day: string): string {
  const next = new Date(`${day}T00:00:00Z`);
  next.setUTCDate(next.getUTCDate() + 1);
  return next.toISOString().slice(0, 10);
}

/** «За дні з … по … записано оплату $200»: said, never acted on. */
export function paidDaysText(
  t: ReturnType<typeof useI18n>['t'],
  language: Language,
  paid: AdminPaidDays,
  tariffToday?: string
): string {
  return t('adminPaymentCovers', {
    from: formatTariffDay(paid.from, language, tariffToday),
    until: formatTariffDay(paid.until, language, tariffToday),
    amount: usd(language, toCents(paid.amountUsd))
  });
}

export function PaidDaysWarning({
  paid,
  tariffToday
}: {
  paid: readonly AdminPaidDays[];
  tariffToday?: string;
}) {
  const { t, language } = useI18n();
  // Folding away, it still says what it said.
  const [shown, setShown] = useState(paid);
  useEffect(() => {
    if (paid.length > 0) setShown(paid);
  }, [paid]);
  return (
    <Collapse open={paid.length > 0}>
      {shown.length > 0 && (
        <Alert color="warning" variant="subtle">
          {shown.map((row, index) => (
            <span key={index} className="block">
              {paidDaysText(t, language, row, tariffToday)}
            </span>
          ))}
        </Alert>
      )}
    </Collapse>
  );
}
