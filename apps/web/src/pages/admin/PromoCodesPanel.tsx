import { useCallback, useEffect, useId, useState } from 'react';
import {
  promoCodesApi,
  type AdminPromoCode,
  type AdminPromoRedemption
} from '../../api/promo-codes';
import {
  Alert,
  Badge,
  Button,
  Card,
  EmptyState,
  ErrorState,
  FormField,
  Input,
  InputNumber,
  Select,
  Table,
  TableCell,
  TableHeader,
  TableHeaderCell,
  TableRow
} from '../../components/ui/index';
import { ReferralsBlock } from './ReferralsBlock';
import { useI18n, type TranslationKey } from '../../i18n';
import { TARIFF_PLANS, tariffPlanSpec, type TariffPlanCode } from '../../lib/tariff-plans';

/**
 * «Коди» — promo codes a person activates without an administrator (093, W5): the list with how
 * many activated and how many of them hold a plan now, a form to make one, and a switch.
 */

const PLAN_CODES = Object.keys(TARIFF_PLANS) as TariffPlanCode[];

export interface PromoCodesClient {
  list: typeof promoCodesApi.list;
  create: typeof promoCodesApi.create;
  setActive: typeof promoCodesApi.setActive;
  redemptions: typeof promoCodesApi.redemptions;
}

function endOfDay(day: string): string | null {
  if (!day) return null;
  const at = new Date(`${day}T23:59:59`);
  return Number.isNaN(at.getTime()) ? null : at.toISOString();
}

export function PromoCodesPanel({ client = promoCodesApi }: { client?: PromoCodesClient }) {
  const { t, language } = useI18n();
  const headingId = useId();
  const codeId = useId();
  const [codes, setCodes] = useState<AdminPromoCode[] | null>(null);
  const [failed, setFailed] = useState(false);
  const [busy, setBusy] = useState<string | null>(null);
  const [problem, setProblem] = useState<TranslationKey | null>(null);
  const [who, setWho] = useState<{ id: string; rows: AdminPromoRedemption[] } | null>(null);

  const [code, setCode] = useState('');
  const [plan, setPlan] = useState<TariffPlanCode>('student');
  const [days, setDays] = useState(60);
  const [limit, setLimit] = useState(100);
  const [expires, setExpires] = useState('');
  const [owner, setOwner] = useState('');
  const [bonus, setBonus] = useState(0);

  const load = useCallback(async () => {
    setFailed(false);
    try {
      setCodes(await client.list());
    } catch {
      setFailed(true);
    }
  }, [client]);

  useEffect(() => {
    void load();
  }, [load]);

  const create = async () => {
    setBusy('create');
    setProblem(null);
    try {
      await client.create({
        code: code.trim(),
        plan,
        days,
        maxRedemptions: limit,
        expiresAt: endOfDay(expires),
        ownerLabel: owner.trim() || null,
        bonusCredits: bonus > 0 ? bonus : null
      });
      setCode('');
      setOwner('');
      await load();
    } catch {
      // A taken code, a bad number and a refused session all read the same here.
      setProblem('adminCodesFailed');
    } finally {
      setBusy(null);
    }
  };

  const toggle = async (row: AdminPromoCode) => {
    setBusy(row.id);
    setProblem(null);
    try {
      await client.setActive(row.id, !row.active);
      await load();
    } catch {
      setProblem('adminCodesFailed');
    } finally {
      setBusy(null);
    }
  };

  const showWho = async (row: AdminPromoCode) => {
    if (who?.id === row.id) {
      setWho(null);
      return;
    }
    try {
      setWho({ id: row.id, rows: await client.redemptions(row.id) });
    } catch {
      setProblem('adminCodesFailed');
    }
  };

  const planName = (planCode: string) => {
    const spec = tariffPlanSpec(planCode);
    return spec ? t(spec.nameKey) : planCode;
  };
  const day = (iso: string) =>
    new Date(iso).toLocaleDateString(language === 'uk' ? 'uk-UA' : 'en-US');

  if (failed && !codes) {
    return (
      <ErrorState message={t('adminError')} onRetry={() => void load()} retryLabel={t('retry')} />
    );
  }

  return (
    <Card className="admin-card" aria-labelledby={headingId}>
      <div className="admin-card-heading">
        <h3 id={headingId}>{t('adminTabCodes')}</h3>
      </div>

      <form
        className="flex flex-wrap items-end gap-3"
        onSubmit={event => {
          event.preventDefault();
          void create();
        }}
      >
        <FormField label={t('adminCodesCode')} htmlFor={codeId}>
          <Input
            id={codeId}
            autoComplete="off"
            maxLength={24}
            value={code}
            onChange={event => setCode(event.target.value)}
          />
        </FormField>
        <FormField label={t('adminTariffPlan')}>
          <Select
            aria-label={t('adminTariffPlan')}
            value={plan}
            options={PLAN_CODES.map(value => ({
              value,
              label: t(TARIFF_PLANS[value].nameKey)
            }))}
            onChange={value => setPlan(value as TariffPlanCode)}
          />
        </FormField>
        <FormField label={t('adminCodesDays')}>
          <InputNumber
            aria-label={t('adminCodesDays')}
            value={days}
            min={1}
            max={366}
            onChange={setDays}
          />
        </FormField>
        <FormField label={t('adminCodesLimit')}>
          <InputNumber
            aria-label={t('adminCodesLimit')}
            value={limit}
            min={1}
            max={100000}
            onChange={setLimit}
          />
        </FormField>
        <FormField label={t('adminCodesBonus')}>
          <InputNumber
            aria-label={t('adminCodesBonus')}
            value={bonus}
            min={0}
            max={100000}
            onChange={setBonus}
          />
        </FormField>
        <FormField label={t('adminCodesExpires')}>
          <Input
            type="date"
            aria-label={t('adminCodesExpires')}
            value={expires}
            onChange={event => setExpires(event.target.value)}
          />
        </FormField>
        <FormField label={t('adminCodesOwner')}>
          <Input
            aria-label={t('adminCodesOwner')}
            maxLength={120}
            value={owner}
            onChange={event => setOwner(event.target.value)}
          />
        </FormField>
        <Button type="submit" color="primary" loading={busy === 'create'}>
          {t('adminCodesCreate')}
        </Button>
      </form>

      {problem && (
        <Alert color="error" live="alert">
          {t(problem)}
        </Alert>
      )}

      {codes && codes.length > 0 ? (
        <Table
          size="sm"
          className="admin-table"
          columns="minmax(0, 1.2fr) minmax(0, 0.8fr) minmax(0, 0.5fr) minmax(0, 0.6fr) minmax(0, 0.7fr) minmax(0, 0.7fr) minmax(0, 1.2fr) minmax(0, 0.8fr) minmax(12rem, 1.4fr)"
          label={t('adminTabCodes')}
        >
          <TableHeader>
            <TableHeaderCell>{t('adminCodesCode')}</TableHeaderCell>
            <TableHeaderCell>{t('adminTariffPlan')}</TableHeaderCell>
            <TableHeaderCell>{t('adminCodesDays')}</TableHeaderCell>
            <TableHeaderCell>{t('adminCodesLimit')}</TableHeaderCell>
            <TableHeaderCell>{t('adminCodesRedeemed')}</TableHeaderCell>
            <TableHeaderCell>{t('adminCodesActiveNow')}</TableHeaderCell>
            <TableHeaderCell>{t('adminCodesOwner')}</TableHeaderCell>
            <TableHeaderCell>{t('adminCodesExpires')}</TableHeaderCell>
            <TableHeaderCell>
              <span className="visually-hidden">{t('adminTariffActions')}</span>
            </TableHeaderCell>
          </TableHeader>
          {codes.map(row => (
            <TableRow key={row.id} busy={busy === row.id}>
              <TableCell>
                <span className="flex flex-wrap items-center gap-1">
                  <span className="numeric">{row.code}</span>
                  {!row.active && (
                    <Badge size="xs" color="neutral">
                      {t('adminCodesOff')}
                    </Badge>
                  )}
                </span>
              </TableCell>
              <TableCell>{planName(row.planCode)}</TableCell>
              <TableCell>{row.days}</TableCell>
              <TableCell>{row.maxRedemptions}</TableCell>
              <TableCell>{row.redemptions}</TableCell>
              <TableCell>{row.activeNow}</TableCell>
              <TableCell>{row.ownerLabel ?? '—'}</TableCell>
              <TableCell>{row.expiresAt ? day(row.expiresAt) : '—'}</TableCell>
              <TableCell>
                <span className="flex items-center justify-end gap-1">
                  <Button
                    size="sm"
                    color="neutral"
                    variant="ghost"
                    onClick={() => void showWho(row)}
                  >
                    {t('adminCodesWho')}
                  </Button>
                  <Button
                    size="sm"
                    color="neutral"
                    variant="outline"
                    loading={busy === row.id}
                    onClick={() => void toggle(row)}
                  >
                    {t(row.active ? 'adminCodesDisable' : 'adminCodesEnable')}
                  </Button>
                </span>
              </TableCell>
            </TableRow>
          ))}
        </Table>
      ) : (
        codes && <EmptyState className="admin-empty" size="sm" title={t('adminCodesEmpty')} />
      )}

      {who && (
        <ul className="flex flex-col gap-1">
          {who.rows.map((entry, index) => (
            <li key={`${entry.email ?? ''}-${entry.at}-${index}`}>
              {entry.email ?? '—'} · {planName(entry.planCode)} · {day(entry.at)}
            </li>
          ))}
        </ul>
      )}

      <ReferralsBlock />
    </Card>
  );
}
