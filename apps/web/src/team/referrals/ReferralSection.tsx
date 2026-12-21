import { useEffect, useState } from 'react';
import { Gift } from 'lucide-react';
import { referralsApi, type MyReferrals } from '../../api/referrals';
import { useToasts } from '../../components/toast';
import {
  Button,
  EmptyState,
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
 * «Реферальна програма» in the account (093, W6): the person's own code and link, one line of
 * terms, two sums and the people who entered the code. The server sends a first name (or
 * «Учасник N»), the plan code and the person's own accruals — nothing else about anyone.
 */

export interface ReferralSectionClient {
  mine: () => Promise<MyReferrals | null>;
}

function money(value: number): string {
  return `$${value.toFixed(2)}`;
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
  const [data, setData] = useState<MyReferrals | null>(null);
  const [failed, setFailed] = useState(false);
  const planName = (code: string | null) => {
    const spec = tariffPlanSpec(code);
    return spec ? t(spec.nameKey) : '—';
  };

  useEffect(() => {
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

  if (failed || !data) return null;

  const link = `${origin}/?ref=${data.code}`;
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(link);
      push({ tone: 'success', text: t('referralCopied') });
    } catch {
      push({ tone: 'error', text: t('referralCopyFailed') });
    }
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
            {t('referralCopyLink')}
          </Button>
        </span>
      </div>
      <p className="account-muted">
        {t('referralTerms', { percent: data.percent, months: data.months })}
      </p>
      <dl className="account-version">
        <dt>{t('referralPending')}</dt>
        <dd>{money(data.totals.pending)}</dd>
        <dt>{t('referralEarned')}</dt>
        <dd>{money(data.totals.confirmed)}</dd>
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
    </SettingsSection>
  );
}
