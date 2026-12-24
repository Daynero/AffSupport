import '../../styles/billing-expansion.lazy.css';
import { useCallback, useEffect, useRef, useState } from 'react';
import type { BillingSubscription } from '@video-compressor/shared';
import { analytics } from '../../analytics/service';
import { TeamApiError } from '../../api/team';
import { Alert, Button, Card, Switch } from '../../components/ui/index';
import { useI18n } from '../../i18n';
import { money } from '../format';
import type { BillingRoute } from '../route';
import { renewal as renewalOrder } from '../Row';
import { expansionApi, type ExpansionClient, type ExpansionSettings } from './api';
import { Decisions } from './Decisions';
import { Journal } from './Journal';
import { Overview } from './Overview';
import { People } from './People';
import type { ExpansionOrder, ExpansionPeople, ExpansionRenewal, TeamExpansion } from './replies';
import { Settings } from './Settings';
import { fewerText, useExpansionWords } from './words';

/**
 * A «Команда» that grows by itself: what waits for the owner, how much of the budget is taken, who
 * takes the storage. A chunk of the plan's screen; where the server says it is not for this space,
 * and where it could not be asked, the screen is as it was without it.
 */
export default function Expansion({
  space,
  plan,
  onGo,
  onRenewal,
  client = expansionApi
}: {
  space: string;
  plan: BillingSubscription;
  onGo: (route: BillingRoute) => void;
  /** The renewal without what stands unused, for the screen's own button. */
  onRenewal: (renewal: ExpansionRenewal | null) => void;
  client?: ExpansionClient;
}) {
  const { t, language } = useI18n();
  const w = useExpansionWords();
  const [view, setView] = useState<TeamExpansion | null>(null);
  const [people, setPeople] = useState<ExpansionPeople | null>(null);
  const [renewal, setRenewal] = useState<ExpansionRenewal | null>(null);
  const [setting, setSetting] = useState(false);
  const [busy, setBusy] = useState(false);
  const [trouble, setTrouble] = useState<'conflict' | 'failed' | null>(null);
  /** The last question asked: an answer to an earlier one is dropped, and so is one after leaving. */
  const turn = useRef(0);
  /** Two presses in one frame are one. */
  const held = useRef(false);

  /** What hangs on the main reply; undefined where it could not be read and what is shown stays. */
  const rest = useCallback(
    (next: TeamExpansion | null) =>
      Promise.all([
        next?.enabled ? client.people(space).catch(() => undefined) : null,
        next?.shrink ? client.renewal(space).catch(() => undefined) : null
      ]),
    [client, space]
  );
  const load = useCallback(async () => {
    turn.current += 1;
    const mine = turn.current;
    try {
      const next = await client.read(space);
      const [groups, fewer] = await rest(next);
      if (mine !== turn.current) return;
      setView(next);
      if (groups !== undefined) setPeople(groups);
      if (fewer !== undefined) setRenewal(fewer);
    } catch {
      // Nothing was shown and nothing is; what was shown stays.
    }
  }, [client, rest, space]);

  useEffect(() => {
    void load();
    // Paid, or changed, on another tab.
    const look = () => {
      if (document.visibilityState !== 'hidden' && !held.current) void load();
    };
    document.addEventListener('visibilitychange', look);
    return () => {
      turn.current += 1;
      document.removeEventListener('visibilitychange', look);
    };
  }, [load]);
  useEffect(() => {
    onRenewal(renewal);
    return () => onRenewal(null);
  }, [onRenewal, renewal]);

  /** One change at a time. True once the server has taken it and this screen is still open. */
  const change = async (work: () => Promise<() => void>): Promise<boolean> => {
    if (held.current) return false;
    held.current = true;
    turn.current += 1;
    const mine = turn.current;
    setBusy(true);
    setTrouble(null);
    let done = false;
    try {
      const show = await work();
      if (mine !== turn.current) return false;
      show();
      done = true;
    } catch (error) {
      if (mine !== turn.current) return false;
      setTrouble(
        error instanceof TeamApiError && error.code === 'EDIT_CONFLICT' ? 'conflict' : 'failed'
      );
      // Whatever it was, the next attempt starts from what is true now.
      await load();
    } finally {
      held.current = false;
      setBusy(false);
    }
    return done;
  };

  if (!view) return null;

  const save = async (next: Partial<ExpansionSettings>) => {
    const { enabled, budgetCents, seats, storage, shrink } = view;
    const saved = await change(async () => {
      const reply = await client.save(space, view.revision, {
        enabled,
        budgetCents,
        seats,
        storage,
        shrink,
        ...next
      });
      return () => setView(reply);
    });
    if (saved && next.enabled !== undefined && next.enabled !== enabled)
      analytics.track(next.enabled ? 'feature_enabled' : 'feature_disabled', {
        feature_identifier: 'team-expansion'
      });
    return saved;
  };
  const pay = ({ buyers, helpers, storageGb }: ExpansionOrder) =>
    onGo({ screen: 'order', space, order: { kind: 'adjust', buyers, helpers, storageGb } });
  const regroup = (work: () => Promise<ExpansionPeople>) =>
    void change(async () => {
      const groups = await work();
      return () => setPeople(groups);
    }).then(saved => {
      // A need that was over a group's limit may be over it no more.
      if (saved) void load();
    });
  const said = trouble && (trouble === 'conflict' ? w('conflict') : t('billingRefusedOther'));

  return (
    <div className="expansion content-appear">
      {said && !setting && (
        <Alert color="warning" live="alert">
          {said}
        </Alert>
      )}
      <Decisions
        space={space}
        view={view}
        busy={busy}
        onPay={pay}
        onRaise={async order => {
          // The order pressed is the order paid for, whatever the reply has made of the rest.
          if (order.budgetCents !== null && (await save({ budgetCents: order.budgetCents })))
            // A seat asked for ahead of its invitation is only let through.
            if (order.amountCents) pay(order);
        }}
      />
      <Card as="section">
        <div className="billing-head">
          <h2 className="billing-subtitle">{w('title')}</h2>
          <div className="billing-actions expansion-actions">
            {view.enabled && (
              <Button
                variant="ghost"
                color="neutral"
                disabled={busy}
                onClick={() => {
                  setTrouble(null);
                  setSetting(true);
                }}
              >
                {w('settings')}
              </Button>
            )}
            <Switch
              aria-label={w('title')}
              checked={view.enabled}
              disabled={busy}
              onChange={on => {
                setTrouble(null);
                // Nothing grows without a budget: it is turned on where the budget is set.
                if (on) setSetting(true);
                else void save({ enabled: false });
              }}
            />
          </div>
        </div>
        {view.enabled && <Overview view={view} />}
      </Card>
      {renewal && (
        <Card as="section">
          <div className="billing-head">
            <div>
              <h2 className="billing-subtitle">{w('renewal')}</h2>
              <p className="billing-quiet">
                {[
                  fewerText(language, {
                    buyers: renewal.fewerBuyers,
                    helpers: renewal.fewerHelpers,
                    storageGb: renewal.fewerStorageGb
                  }),
                  w('change', {
                    before: money(language, renewal.beforeCents),
                    after: money(language, renewal.monthCents)
                  })
                ]
                  .filter(Boolean)
                  .join(' · ')}
              </p>
            </div>
            <Button
              variant="outline"
              color="neutral"
              onClick={() => onGo({ screen: 'order', space, order: renewalOrder(plan) })}
            >
              {w('renewAsIs')}
            </Button>
          </div>
        </Card>
      )}
      {view.enabled && people && people.groups.length > 0 && (
        <People
          people={people}
          busy={busy}
          onLimit={(buyer, gb) => regroup(() => client.limit(space, buyer, gb))}
          onGroup={(helper, buyer) => regroup(() => client.group(space, helper, buyer))}
        />
      )}
      <Journal log={view.log} />
      {setting && (
        <Settings
          view={view}
          busy={busy}
          trouble={said}
          onClose={() => {
            setTrouble(null);
            setSetting(false);
          }}
          onSave={async settings => {
            if (!(await save(settings))) return;
            setSetting(false);
            // The people and the renewal follow the settings.
            void load();
          }}
        />
      )}
    </div>
  );
}
