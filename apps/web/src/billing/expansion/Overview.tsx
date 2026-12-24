import { Progress } from '../../components/ui/index';
import { useI18n } from '../../i18n';
import { money, numberText } from '../format';
import { Row } from '../OrderScreen';
import type { SeatCount, TeamExpansion } from './replies';
import { askWord, sizeText, useExpansionWords } from './words';

const share = (part: number, whole: number) =>
  whole > 0 ? Math.min(100, (part / whole) * 100) : 100;

/** The month against its budget, the storage against its room, the seats against what is paid. */
export function Overview({ view }: { view: TeamExpansion }) {
  const { t, language } = useI18n();
  const w = useExpansionWords();
  const { monthCents: month, budgetCents: budget, space } = view;
  const held = view.heldMonthCents ?? month ?? 0;
  const taken = space.usedBytes + space.heldBytes;
  const refused = view.needs.filter(need => need.state === 'refused');

  const seats = (kind: 'buyer' | 'helper', count: SeatCount) => {
    const asks = refused.filter(need => need.seatKind === kind).length;
    if (count.total + count.used + count.held + asks === 0) return null;
    return (
      <Row name={t(kind === 'buyer' ? 'billingBuyers' : 'billingHelpers')}>
        {[
          w('seats', { used: count.used, total: count.total }),
          count.held > 0 ? w('seatsReserved', { n: count.held }) : '',
          asks > 0 ? w(askWord(language, asks), { n: numberText(language, asks) }) : ''
        ]
          .filter(Boolean)
          .join(' · ')}
      </Row>
    );
  };

  return (
    <>
      <div className="expansion-meters">
        {month !== null && (
          <Meter
            name={w('budget')}
            value={money(language, month)}
            of={w('ofMonth', { sum: money(language, budget) })}
            aside={[
              held > month ? w('reserved', { what: money(language, held - month) }) : '',
              held > budget
                ? w('over', { sum: money(language, held - budget) })
                : w('left', { sum: money(language, budget - held) })
            ]}
            ratio={share(held, budget)}
            warns={held > budget || refused.some(need => need.reason === 'over_budget')}
          />
        )}
        {space.capacityBytes > 0 && (
          <Meter
            name={t('billingStorage')}
            value={sizeText(language, space.usedBytes)}
            of={w('ofSize', { size: sizeText(language, space.capacityBytes) })}
            aside={[
              space.heldBytes > 0
                ? w('reserved', { what: sizeText(language, space.heldBytes) })
                : '',
              w('free', { size: sizeText(language, Math.max(0, space.capacityBytes - taken)) })
            ]}
            ratio={share(taken, space.capacityBytes)}
            warns={taken >= space.capacityBytes}
          />
        )}
      </div>
      <dl className="billing-rows">
        {seats('buyer', view.buyers)}
        {seats('helper', view.helpers)}
      </dl>
    </>
  );
}

function Meter({
  name,
  value,
  of,
  aside,
  ratio,
  warns
}: {
  name: string;
  value: string;
  of: string;
  aside: string[];
  ratio: number;
  warns: boolean;
}) {
  return (
    <div className="expansion-meter">
      <div className="expansion-meter-head">
        <span>
          <strong>{value}</strong> <span className="billing-quiet">{of}</span>
        </span>
        <span className="billing-quiet expansion-aside">{aside.filter(Boolean).join(' · ')}</span>
      </div>
      <Progress
        size="sm"
        value={ratio}
        color={warns ? 'warning' : 'primary'}
        label={name}
        valueText={`${value} ${of}`}
      />
    </div>
  );
}
