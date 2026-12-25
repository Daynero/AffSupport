import { useEffect, useRef, useState } from 'react';
import {
  adminReferralsApi,
  type AdminPaidDays,
  type AdminTariffPayment
} from '../../api/referrals';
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
  /** Grows when a payment is taken back: the days it was for are free again. */
  asked?: number;
}

export function usePayment({ tariffId, endsOn, changed, asked: again = 0 }: PaymentQuestion) {
  const [amount, setAmount] = useState('');
  const [days, setDays] = useState(NO_DAYS);
  const [paid, setPaid] = useState<AdminPaidDays[]>([]);
  // An answer is for its own question: after another choice in the form there is none yet.
  const question = JSON.stringify([tariffId, endsOn, changed, again]);
  const [answered, setAnswered] = useState<string | null>(null);
  const asking = answered !== question;
  const [failed, setFailed] = useState(false);
  // A day the administrator put stays, whatever else changes in the form.
  const touched = useRef({ from: false, until: false });
  const asked = useRef(false);

  useEffect(() => {
    let active = true;
    const settle = (
      offered: Record<Side, string | null> | null,
      found: AdminPaidDays[],
      broken = false
    ) => {
      if (!active) return;
      setDays(now => ({
        from: touched.current.from ? now.from : (offered?.from ?? null),
        until: touched.current.until ? now.until : (offered?.until ?? null)
      }));
      setPaid(found);
      setFailed(broken);
      setAnswered(question);
    };
    if (!endsOn) {
      settle(null, []);
      return;
    }
    const timer = window.setTimeout(
      () => {
        asked.current = true;
        void adminReferralsApi.paymentDays({ tariffId, endsOn, changed }).then(
          answer => settle(answer.days, answer.paid),
          () => settle(null, [], true)
        );
      },
      asked.current ? 250 : 0
    );
    return () => {
      active = false;
      window.clearTimeout(timer);
    };
  }, [tariffId, endsOn, changed, question]);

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
    /** Whether there are such payments is not known yet, or could not be found out. */
    asking,
    failed: failed && !asking,
    /** Money is written down only with both of its days. */
    ready: !amount.trim() || Boolean(settled && days.from && days.until && days.from < days.until)
  };
}
export type Payment = ReturnType<typeof usePayment>;

/**
 * Records the payment if an amount was typed. What there is to say about it, or null: it is written
 * down, or nothing was asked. An answer that got lost is asked for once more with the very same days,
 * and then «already there» is this payment: asked anew, the server would offer the days after them.
 */
export async function recordPaymentIfAny(
  payment: Payment,
  tariffId: string,
  paidOn: string | undefined
): Promise<'adminPaymentFailed' | 'adminPaymentAlready' | null> {
  if (!payment.amount.trim()) return null;
  const amountUsd = parsePaymentAmount(payment.amount);
  const { from, until } = payment.days;
  if (amountUsd === null || !from || !until) return 'adminPaymentFailed';
  const send = () =>
    adminReferralsApi.recordPayment({
      tariffId,
      amountUsd,
      paidOn: paidOn ?? kyivToday(),
      from,
      until
    });
  try {
    return (await send()) ? null : 'adminPaymentAlready';
  } catch {
    return send().then(
      () => null,
      () => 'adminPaymentFailed' as const
    );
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
  // A year from 30 September to 30 September is not one day: across years, each day says its own.
  const across = paid.from.slice(0, 4) !== paid.until.slice(0, 4);
  return t('adminPaymentCovers', {
    from: formatTariffDay(paid.from, language, across ? paid.until : tariffToday),
    until: formatTariffDay(paid.until, language, across ? paid.from : tariffToday),
    amount: usd(language, toCents(paid.amountUsd))
  });
}

export function PaidDaysWarning({
  paid,
  failed,
  tariffToday
}: {
  paid: readonly AdminPaidDays[];
  /** The question got no answer: said as well, or silence would mean «nothing is paid». */
  failed: boolean;
  tariffToday?: string;
}) {
  const { t, language } = useI18n();
  const said = failed
    ? t('adminPaymentUnchecked')
    : paid.map(row => paidDaysText(t, language, row, tariffToday)).join('\n');
  // Folding away, it still says what it said.
  const [shown, setShown] = useState(said);
  useEffect(() => {
    if (said) setShown(said);
  }, [said]);
  return (
    <Collapse open={said !== ''}>
      {shown && (
        <Alert color="warning" variant="subtle">
          {shown.split('\n').map((line, index) => (
            <span key={index} className="block">
              {line}
            </span>
          ))}
        </Alert>
      )}
    </Collapse>
  );
}

/** The sum being typed is one a purchase has already taken: written down again, it would count twice. */
export function CreditedSumWarning({
  amount,
  payments,
  tariffToday
}: {
  amount: string;
  payments: readonly AdminTariffPayment[];
  tariffToday?: string;
}) {
  const { t, language } = useI18n();
  const typed = parsePaymentAmount(amount);
  const same = payments.find(
    row =>
      typed !== null && row.purchase && !row.online && toCents(row.amountUsd) === toCents(typed)
  );
  const said = same
    ? t('adminPaymentSameCredited', {
        amount: usd(language, toCents(same.amountUsd)),
        day: formatTariffDay(same.paidOn, language, tariffToday)
      })
    : '';
  // Folding away, it still says what it said.
  const last = useRef('');
  if (said) last.current = said;
  return (
    <Collapse open={said !== ''}>
      {last.current && (
        <Alert color="warning" variant="subtle">
          {last.current}
        </Alert>
      )}
    </Collapse>
  );
}
