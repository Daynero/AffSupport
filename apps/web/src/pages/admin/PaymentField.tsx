import { adminReferralsApi } from '../../api/referrals';
import { FormField, Input } from '../../components/ui/index';
import { useI18n } from '../../i18n';

/**
 * «Сума платежу, $» (093, W6): optional, in the grant and edit dialogs. A recorded payment is
 * what feeds the referral accounting; leaving the field empty records nothing.
 */

/** A positive amount typed with a comma or a point, or null. */
export function parsePaymentAmount(text: string): number | null {
  const value = Number(text.trim().replace(',', '.'));
  return Number.isFinite(value) && value > 0 && value <= 100000 ? value : null;
}

/** Records the payment if an amount was typed. Resolves true when nothing was asked or it was saved. */
export async function recordPaymentIfAny(
  amountText: string,
  tariffId: string,
  paidOn: string | undefined
): Promise<boolean> {
  if (!amountText.trim()) return true;
  const amountUsd = parsePaymentAmount(amountText);
  if (amountUsd === null) return false;
  try {
    await adminReferralsApi.recordPayment({
      tariffId,
      amountUsd,
      paidOn: paidOn ?? new Date().toISOString().slice(0, 10)
    });
    return true;
  } catch {
    return false;
  }
}

export function PaymentField({
  id,
  value,
  onChange
}: {
  id: string;
  value: string;
  onChange: (value: string) => void;
}) {
  const { t } = useI18n();
  return (
    <FormField label={t('adminPaymentAmount')} htmlFor={id}>
      <Input
        id={id}
        inputMode="decimal"
        autoComplete="off"
        maxLength={12}
        value={value}
        onChange={event => onChange(event.target.value)}
      />
    </FormField>
  );
}
