import type { ReactNode } from 'react';
import type { BillingRefusal } from '@video-compressor/shared';
import { Badge, Button, Card } from '../../components/ui/index';
import { useI18n } from '../../i18n';
import { navigateTo } from '../../lib/navigation';
import { buildTeamRoute } from '../../team/routes';
import { addedText, dayText, money, refusalKey } from '../format';
import { Row } from '../Row';
import type { ExpansionNeed, ExpansionOrder, TeamExpansion } from './replies';
import { sizeText, useExpansionWords } from './words';

interface Paying {
  busy: boolean;
  onPay: (order: ExpansionOrder) => void;
  /** Raises the budget to what this order needs, then pays for what is to be paid now. */
  onRaise: (order: ExpansionOrder) => void;
}

/** «+1 баєр, +20 ГБ · $365 → $385 на місяць». */
function Change({ view, order }: { view: TeamExpansion; order: ExpansionOrder }) {
  const { language } = useI18n();
  const w = useExpansionWords();
  const { monthCents: after } = order;
  const before = view.monthCents;
  return (
    <p className="billing-quiet">
      {[
        addedText(language, {
          buyers: order.addBuyers,
          helpers: order.addHelpers,
          storageGb: order.addStorageGb
        }),
        before !== null && after !== null
          ? w('change', { before: money(language, before), after: money(language, after) })
          : ''
      ]
        .filter(Boolean)
        .join(' · ')}
    </p>
  );
}

/** The one button an order has, or the reason it has none. Every sum here is the server's. */
function Pay({
  view,
  order,
  quiet = false,
  busy,
  onPay,
  onRaise
}: Paying & { view: TeamExpansion; order: ExpansionOrder; quiet?: boolean }) {
  const { t, language } = useI18n();
  const w = useExpansionWords();
  const { amountCents: amount, budgetCents: budget } = order;
  if (order.reason !== null)
    return <p className="billing-warning">{t(refusalKey(order.reason as BillingRefusal))}</p>;
  if (order.over === 'plan_limit') return <p className="billing-warning">{w('planLimit')}</p>;
  // The money that is on its way changes the terms: a second payment would give nothing.
  if (view.paying && amount) return <p className="billing-quiet">{t('billingStatusProcessing')}</p>;
  if (amount === null || (order.over ? budget === null : amount === 0)) return null;
  const sum = money(language, amount);
  return (
    <Button
      color={quiet ? 'neutral' : 'primary'}
      variant={quiet ? 'outline' : 'solid'}
      disabled={busy}
      onClick={() => (order.over ? onRaise : onPay)(order)}
    >
      {order.over
        ? w(amount > 0 ? 'raise' : 'raiseOnly', { budget: money(language, budget ?? 0), sum })
        : w('pay', { sum, date: dayText(language, view.endsOn) })}
    </Button>
  );
}

/** What only the owner can let through, and what waits for their money. */
export function Decisions({
  space,
  view,
  ...paying
}: Paying & { space: string; view: TeamExpansion }) {
  const { language } = useI18n();
  const w = useExpansionWords();
  const { asked, due } = view;
  const refused = view.needs.filter(need => need.state === 'refused');
  const waiting = view.needs.filter(need => need.state === 'waiting' && need.due);
  const beyond = asked?.budgetCents ? asked.budgetCents - view.budgetCents : 0;
  // One thing to press first: while there is a decision to take, paying for the rest stands back.
  const raises =
    refused.length > 0 && asked !== null && asked.reason === null && asked.over !== 'plan_limit';
  return (
    <>
      {refused.length > 0 && (
        <Card as="section">
          <div className="billing-head">
            <h2 className="billing-subtitle">{w('decision')}</h2>
            {beyond > 0 && (
              <Badge color="warning" variant="soft">
                {w('over', { sum: `+${money(language, beyond)}` })}
              </Badge>
            )}
          </div>
          <Needs needs={refused} />
          {asked && <Change view={view} order={asked} />}
          <Actions>
            {refused.some(need => need.resource === 'storage') && (
              <Button
                variant="ghost"
                color="neutral"
                onClick={() =>
                  navigateTo(buildTeamRoute({ spaceId: space, query: { storage: true } }))
                }
              >
                {w('freeUp')}
              </Button>
            )}
            {asked && <Pay view={view} order={asked} {...paying} />}
          </Actions>
        </Card>
      )}
      {due && (
        <Card as="section">
          <h2 className="billing-subtitle">{w('due')}</h2>
          <Needs needs={waiting} />
          <Change view={view} order={due} />
          <Actions>
            <Pay view={view} order={due} quiet={raises} {...paying} />
          </Actions>
        </Card>
      )}
    </>
  );
}

const Actions = ({ children }: { children: ReactNode }) => (
  <div className="billing-actions expansion-actions">{children}</div>
);

/** Who asked, for what, and why the budget is not the answer to it. */
function Needs({ needs }: { needs: ExpansionNeed[] }) {
  const { language } = useI18n();
  const w = useExpansionWords();
  if (needs.length === 0) return null;
  return (
    <dl className="billing-rows">
      {needs.map(need => {
        const what =
          need.resource === 'storage'
            ? w('upload', { size: sizeText(language, need.bytes) })
            : w(need.seatKind === 'helper' ? 'seatHelper' : 'seatBuyer');
        return (
          <Row
            key={need.id}
            strong
            name={
              need.who ? (
                <>
                  {need.who}
                  <span className="billing-quiet billing-under">{what}</span>
                </>
              ) : (
                what
              )
            }
          >
            {need.state === 'refused' && need.reason === 'group_limit' && w('logGroupLimit')}
            {need.state === 'refused' && need.reason === 'plan_limit' && w('logPlanLimit')}
          </Row>
        );
      })}
    </dl>
  );
}
