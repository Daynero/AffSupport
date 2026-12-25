import { useId, useLayoutEffect, useRef } from 'react';
import { ArrowRight, Minus, Plus, Users } from 'lucide-react';
import type { BillingClient } from '../../api/billing';
import { useOptionalAuth } from '../../auth/AuthContext';
import { money, planTitle, refusalKey, storageText } from '../../billing/format';
import { useOrderQuote } from '../../billing/PlanChooser';
import type { BillingOrder } from '../../billing/route';
import { Tween } from '../../billing/Tween';
import { ICON_SIZE, ICON_STROKE } from '../../components/icons';
import { Badge, Button, Card, IconButton } from '../../components/ui/index';
import type { Language } from '../../i18n';
import { BeforeChange } from '../../lib/before-change';
import { moveFromPlaces, rememberPlaces } from '../../lib/layout-move';
import { ContactAdminButton } from '../tariffs/ContactAdminButton';
import { formatTariffDay } from '../tariffs/format';
import { useOptionalSpaceAccess } from '../tariffs/useSpaceAccess';
import { BUY_STEP } from './poolMath';
import type { PlanAmounts, PoolPlanState } from './usePoolPlan';
import { usePoolWords } from './usePoolWords';

/** One amount of the plan. «−» is there only while there is something unpaid to take off. */
function Counter({
  name,
  less,
  more,
  value,
  format,
  changed,
  onLess,
  onMore
}: {
  name: string;
  less: string;
  more: string;
  value: number;
  format: (value: number) => string;
  changed: boolean;
  onLess: () => void;
  onMore: (() => void) | null;
}) {
  const root = useRef<HTMLDivElement>(null);
  // «−» leaves with the last unpaid step: the keyboard goes on from «+».
  const held = useRef(false);
  useLayoutEffect(() => {
    if (changed || !held.current) return;
    held.current = false;
    root.current?.querySelector<HTMLElement>('.pool-stepper-more')?.focus({ preventScroll: true });
  }, [changed]);
  return (
    <div
      className="pool-counter"
      role="group"
      aria-label={name}
      data-changed={changed || undefined}
    >
      <span aria-hidden="true">{name}</span>
      <div className="pool-stepper" ref={root}>
        <IconButton
          size="xs"
          className="pool-stepper-less"
          label={less}
          title=""
          disabled={!changed}
          onClick={() => {
            held.current = true;
            onLess();
          }}
        >
          <Minus size={ICON_SIZE - 4} strokeWidth={ICON_STROKE} aria-hidden="true" />
        </IconButton>
        <output className="pool-stepper-value">
          <Tween value={value} format={format} />
        </output>
        <IconButton
          size="xs"
          className="pool-stepper-more"
          label={more}
          title=""
          disabled={!onMore}
          onClick={() => {
            held.current = false;
            onMore?.();
          }}
        >
          <Plus size={ICON_SIZE - 4} strokeWidth={ICON_STROKE} aria-hidden="true" />
        </IconButton>
      </div>
    </div>
  );
}

const FIELDS = [
  ['buyers', 1, 'billingBuyers', 'billingBuyersLess', 'billingBuyersMore'],
  ['helpers', 1, 'billingHelpers', 'billingHelpersLess', 'billingHelpersMore'],
  ['storageGb', BUY_STEP, 'billingStorage', 'billingStorageLess', 'billingStorageMore']
] as const;

const NEAR_MS = 300 * 24 * 60 * 60 * 1000;
/** «14 січня»: in December that is the coming one, so the year is said only of a distant day. */
function untilText(day: string, language: Language, today: string | undefined) {
  const left = Date.parse(day) - (today ? Date.parse(today) : Date.now());
  return formatTariffDay(day, language, left < NEAR_MS ? day.slice(0, 10) : today);
}

/** The plan behind the pool: its price, its last day and what can be added, all in one place. */
export function PoolPlan({
  teamId,
  spaceName,
  plan,
  billing,
  onOrder
}: {
  teamId: string;
  spaceName: string;
  plan: PoolPlanState;
  billing: BillingClient;
  onOrder: (order: BillingOrder) => void;
}) {
  const { t, language, count } = usePoolWords();
  const id = useId();
  const price = useRef<HTMLDivElement>(null);
  const access = useOptionalSpaceAccess()?.access?.showcase;
  const email = access?.email || useOptionalAuth()?.user?.email || '';
  const { sells, extend } = plan;
  const order = sells?.order ?? null;
  const { quote, current } = useOrderQuote(billing, teamId, order);
  const refused = current && quote && !quote.ok ? quote.code : null;
  const next = sells?.nextMonthCents ?? null;
  const cents = (value: number) => money(language, value);
  const title = planTitle(language, plan.planCode) || t('tariffPlanNameLead');
  const until = plan.endsOn ? untilText(plan.endsOn, language, plan.today) : '';

  // The words stay on the button while it fades away.
  const payWords = useRef(t('poolPay'));
  if (order)
    payWords.current = quote?.ok
      ? t('billingPay', { sum: money(language, quote.amountCents) })
      : t('poolPay');

  useLayoutEffect(() => {
    moveFromPlaces(price.current);
  }, [next === null]);

  const step = (field: keyof PlanAmounts, by: number): PlanAmounts => ({
    ...sells!.chosen,
    [field]: sells!.chosen[field] + by
  });

  return (
    <Card
      as="section"
      role="section"
      className="settings-section pool-card"
      aria-labelledby={`${id}-title`}
    >
      <BeforeChange
        of={next === null}
        run={() => rememberPlaces(price.current, '.pool-price-per')}
      />
      <div className="pool-plan" data-changed={order ? true : undefined}>
        <h2 className="pool-title" id={`${id}-title`}>
          <Users size={ICON_SIZE} strokeWidth={ICON_STROKE} aria-hidden="true" />
          {title}
        </h2>
        <div className="pool-price" ref={price}>
          {plan.monthCents !== null && (
            <>
              <Tween className="pool-price-now" value={plan.monthCents} format={cents} />
              {next !== null && (
                <span className="pool-price-next">
                  <ArrowRight size={ICON_SIZE - 4} strokeWidth={ICON_STROKE} aria-hidden="true" />
                  <Tween value={next} format={cents} />
                </span>
              )}
              <small className="pool-price-per">{t('poolPerMonth')}</small>
            </>
          )}
        </div>
        <div className="pool-date">
          {refused ? (
            <span className="pool-refused" role="alert">
              {t(refusalKey(refused))}
            </span>
          ) : (
            <span className="pool-until">
              {plan.state && (
                <Badge color={plan.state === 'grace' ? 'error' : 'warning'} variant="soft">
                  {t(plan.state === 'grace' ? 'tariffStateGrace' : 'tariffStateExpiring')}
                </Badge>
              )}
              {until && <span>{t('poolPaidUntil', { date: until })}</span>}
            </span>
          )}
          {(extend || order) && (
            <div className="pool-swap">
              <div className="pool-swap-side" data-on={!order || undefined} inert={Boolean(order)}>
                {extend && (
                  <Button
                    size="sm"
                    variant="outline"
                    color="neutral"
                    className="pool-button"
                    onClick={() => onOrder(extend)}
                  >
                    {t('billingExtend')}
                  </Button>
                )}
              </div>
              <div className="pool-swap-side" data-on={order ? true : undefined} inert={!order}>
                <Button
                  size="sm"
                  color="primary"
                  className="pool-button"
                  disabled={Boolean(refused)}
                  onClick={() => order && onOrder(order)}
                >
                  {/* A sum of the choice before this one is no price of it: it dims meanwhile. */}
                  <span className="pool-pay-words" data-stale={(order && !current) || undefined}>
                    {payWords.current}
                  </span>
                </Button>
              </div>
            </div>
          )}
        </div>
        {sells && (
          <div className="pool-counters">
            {FIELDS.map(([field, by, name, less, more]) => {
              if (field === 'storageGb' && !sells.storage) return null;
              const paid = sells.paid[field];
              const value = sells.chosen[field];
              // «+» for helpers is not there where the plan has none.
              if (value === paid && !sells.allows(step(field, by)) && paid === 0) return null;
              return (
                <Counter
                  key={field}
                  name={t(name)}
                  less={t(less)}
                  more={t(more)}
                  value={field === 'storageGb' ? sells.storageTotalGb : value}
                  format={n => (field === 'storageGb' ? storageText(language, n) : count(n))}
                  changed={value > paid}
                  onLess={() => sells.choose(step(field, -by))}
                  onMore={
                    sells.allows(step(field, by)) ? () => sells.choose(step(field, by)) : null
                  }
                />
              );
            })}
          </div>
        )}
        {!extend && !sells && (
          <div className="pool-contact">
            <ContactAdminButton
              contact={access?.contact}
              variant="link"
              color="secondary"
              size="sm"
              icon={false}
              label={t('tariffSettingsContact')}
              buy={{ screen: 'home', space: teamId }}
              subject={t('tariffMessageSubject')}
              message={t('tariffMessageRenewOrSeats', { plan: title, space: spaceName, email })}
            />
          </div>
        )}
      </div>
    </Card>
  );
}
