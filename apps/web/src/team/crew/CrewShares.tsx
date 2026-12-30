import '../../styles/crew-shares.lazy.css';
import { useId, useState } from 'react';
import { ChartPie, Minus, Plus } from 'lucide-react';
import type { CrewAmount, CrewShareSpace, CrewSharesClient } from '../../api/crew-shares';
import { counted } from '../../billing/format';
import { billingRoute } from '../../billing/route';
import { Tween } from '../../billing/Tween';
import { ICON_SIZE, ICON_STROKE } from '../../components/icons';
import { Alert, Button, ErrorState, IconButton } from '../../components/ui/index';
import { ShareSlider } from '../../components/ui/ShareSlider';
import { useBillingOpen } from '../../lib/billing-open';
import { navigateTo } from '../../lib/navigation';
import { usePoolWords } from '../pool/usePoolWords';
import { formatTariffDay } from '../tariffs/format';
import { SettingsSection } from '../workspace/SettingsSection';
import { useCrewShares } from './useCrewShares';

/** One track for every space, so the shares compare: 50, 100, 150… */
const SCALE_STEP = 50;

const said = (language: Parameters<typeof counted>[0], share: CrewAmount, gb: string) =>
  [gb, counted(language, 'buyer', share.buyers), counted(language, 'helper', share.helpers)].join(
    ' · '
  );

/**
 * The head's plan between the spaces of the team (101): gigabytes, places of buyers and of
 * helpers. Whoever joined sees what is theirs; a space of no team has nothing here.
 */
export function CrewShares({
  teamId,
  crew,
  client,
  used,
  onGiven
}: {
  teamId: string;
  /** Who is in the team, in any words: the shares are read again when it is another one. */
  crew?: string;
  client?: CrewSharesClient;
  /** How full a space is, in the words the page says it elsewhere. */
  used?: (id: string) => string | undefined;
  onGiven?: () => void;
}) {
  const { t, language, gb, count } = usePoolWords();
  const titleId = useId();
  const paying = useBillingOpen();
  const { shares, problem, give, load } = useCrewShares(teamId, { client, crew, onGiven });
  const [drag, setDrag] = useState<{ id: string; gb: number } | null>(null);
  if (!shares)
    return problem ? (
      <SettingsSection icon={ChartPie} titleId={titleId} title={t('crewShares')}>
        <ErrorState message={problem} retryLabel={t('retry')} onRetry={() => void load()} />
      </SettingsSection>
    ) : null;
  if (shares.role === 'none') return null;

  if (shares.role === 'joined')
    return (
      <SettingsSection icon={ChartPie} titleId={titleId} title={t('crewShareMine')}>
        <p className="crew-share-mine">{said(language, shares, gb(shares.gb))}</p>
      </SettingsSection>
    );

  const { needs, shared } = shares;
  if (!shared)
    return (
      <SettingsSection icon={ChartPie} titleId={titleId} title={t('crewShares')}>
        <div className="crew-share-needs">
          <p>{t('crewNeeds', { what: said(language, needs, gb(needs.gb)) })}</p>
          {paying && (
            <Button
              color="primary"
              onClick={() => navigateTo(billingRoute({ screen: 'plans', space: teamId }))}
            >
              {t('billingPlan')}
            </Button>
          )}
        </div>
      </SettingsSection>
    );

  const { pool, spaces, until } = shared;
  const dragged = drag && spaces.find(space => space.id === drag.id);
  // Under the hand the free part shrinks as the share grows.
  const free = {
    ...shared.free,
    gb: shared.free.gb - (dragged ? drag.gb - dragged.gb : 0)
  };
  const room = Math.max(0, shared.free.gb);
  const scale =
    SCALE_STEP *
    Math.max(1, Math.ceil(Math.max(...spaces.map(space => space.gb + room)) / SCALE_STEP));
  return (
    <SettingsSection
      icon={ChartPie}
      titleId={titleId}
      title={t('crewShares')}
      aside={until && t('billingUntil', { date: formatTariffDay(until, language) })}
    >
      <p id={`${titleId}-free`} className="m-0 text-ink-muted">
        {t('poolLeft')}
      </p>
      <dl className="crew-share-free" aria-labelledby={`${titleId}-free`}>
        {(
          [
            ['billingStorage', free.gb, pool.gb, gb],
            ['billingBuyers', free.buyers, pool.buyers, count],
            ['billingHelpers', free.helpers, pool.helpers, count]
          ] as const
        ).map(([name, left, whole, format]) => (
          <div key={name} data-out={left < 0 || undefined}>
            <dt>{t(name)}</dt>
            <dd>
              <b>{drag ? count(left) : <Tween value={left} format={count} />}</b> {t('poolOf')}{' '}
              {format(whole)}
            </dd>
          </div>
        ))}
      </dl>
      <ul className="crew-share-list">
        {spaces.map((space, index) => (
          <Share
            key={space.id}
            space={space}
            used={used?.(space.id)}
            place={index}
            free={shared.free}
            scale={scale}
            dragged={drag?.id === space.id ? drag.gb : null}
            onDrag={value => setDrag(value === null ? null : { id: space.id, gb: value })}
            onGive={change => give(space.id, change)}
          />
        ))}
      </ul>
      {problem && (
        <Alert color="error" live="alert">
          {problem}
        </Alert>
      )}
    </SettingsSection>
  );
}

function Share({
  space,
  used,
  place,
  free,
  scale,
  dragged,
  onDrag,
  onGive
}: {
  space: CrewShareSpace;
  used?: string;
  place: number;
  free: CrewAmount;
  scale: number;
  /** The share under the hand right now. */
  dragged: number | null;
  onDrag: (value: number | null) => void;
  onGive: (change: Partial<CrewAmount>) => Promise<void>;
}) {
  const { t, count, gb } = usePoolWords();
  // Every person has a place: helpers sit on buyers' free ones too, never the other way round.
  const least = {
    buyers: Math.max(space.usedBuyers, space.people - space.helpers),
    helpers: Math.max(0, space.people - space.buyers)
  };
  return (
    <li className="crew-share">
      <div className="crew-share-who">
        <strong title={space.name}>{space.name}</strong>
        <span title={space.owner}>{space.own ? t('poolYou') : space.owner}</span>
      </div>
      <div className="crew-share-track">
        <ShareSlider
          value={space.gb}
          min={Math.min(space.gb, space.usedGb)}
          max={space.gb + Math.max(0, free.gb)}
          scale={scale}
          taken={space.usedGb}
          place={place}
          label={t('poolShare', { name: space.name })}
          valueText={gb}
          onDrag={onDrag}
          onCommit={value => {
            const sent = onGive({ gb: value });
            onDrag(null);
            return sent;
          }}
        />
        <span className="crew-share-gb">
          {used ?? count(space.usedGb)} {t('poolOf')}{' '}
          <b>{dragged === null ? <Tween value={space.gb} format={count} /> : count(dragged)}</b>{' '}
          {t('poolUnit')}
        </span>
      </div>
      <div className="crew-share-seats">
        {(['buyers', 'helpers'] as const).map(kind => (
          <Seats
            key={kind}
            name={t(kind === 'buyers' ? 'billingBuyers' : 'billingHelpers')}
            less={`${space.name}: ${t(kind === 'buyers' ? 'billingBuyersLess' : 'billingHelpersLess')}`}
            more={`${space.name}: ${t(kind === 'buyers' ? 'billingBuyersMore' : 'billingHelpersMore')}`}
            value={space[kind]}
            min={least[kind]}
            canAdd={free[kind] > 0}
            onChange={value => void onGive({ [kind]: value })}
          />
        ))}
      </div>
    </li>
  );
}

function Seats({
  name,
  less,
  more,
  value,
  min,
  canAdd,
  onChange
}: {
  name: string;
  less: string;
  more: string;
  value: number;
  min: number;
  canAdd: boolean;
  onChange: (value: number) => void;
}) {
  return (
    <div className="crew-share-counter" role="group" aria-label={name}>
      <span aria-hidden="true">{name}</span>
      <IconButton
        size="sm"
        variant="outline"
        label={less}
        disabled={value <= min}
        onClick={() => onChange(value - 1)}
      >
        <Minus size={ICON_SIZE - 4} strokeWidth={ICON_STROKE} aria-hidden="true" />
      </IconButton>
      <output>{value}</output>
      <IconButton
        size="sm"
        variant="outline"
        label={more}
        disabled={!canAdd}
        onClick={() => onChange(value + 1)}
      >
        <Plus size={ICON_SIZE - 4} strokeWidth={ICON_STROKE} aria-hidden="true" />
      </IconButton>
    </div>
  );
}
