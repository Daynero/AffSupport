import '../../styles/billing-expansion.lazy.css';
import { useCallback, useEffect, useRef, useState, type ReactNode } from 'react';
import type { BillingCatalog, BillingSubscription } from '@video-compressor/shared';
import { analytics } from '../../analytics/service';
import { TeamApiError } from '../../api/team';
import { Alert } from '../../components/ui/index';
import { useI18n } from '../../i18n';
import { crossfadeLayout } from '../../lib/navigation';
import type { BillingRoute } from '../route';
import { renewal as renewalOrder } from '../Row';
import { expansionApi, type ExpansionClient, type ExpansionSettings } from './api';
import { Asks, type Came } from './Asks';
import { Dashboard } from './Dashboard';
import { History } from './History';
import type {
  ExpansionNeed,
  ExpansionOrder,
  ExpansionPeople,
  ExpansionRenewal,
  TeamExpansion
} from './replies';
import { TeamCard } from './TeamCard';
import { useExpansionWords } from './words';

/** How long «Олена в команді» stands before it folds. */
const CAME_MS = 2_600;

/** What was on its way to be paid for when the owner left for the invoice; until they are back. */
const paidFor = new Map<string, { after: number; needs: ExpansionNeed[] }>();

/** Those of the paid-for that did come in: their needs are closed, and by a payment. */
function whoCame(space: string, view: TeamExpansion): Came | null {
  const was = paidFor.get(space);
  if (!was) return null;
  const paid = view.log.some(
    entry => entry.id > was.after && entry.kind === 'granted' && entry.outcome === 'paid'
  );
  if (!paid) return null;
  paidFor.delete(space);
  const open = new Set(view.needs.filter(need => need.state !== 'ready').map(need => need.id));
  const came = was.needs.filter(need => !open.has(need.id) && need.who !== null);
  return came.length === 0
    ? null
    : {
        seats: came.filter(need => need.resource === 'seat').map(need => need.who!),
        uploads: came
          .filter(need => need.resource === 'storage')
          .map(need => ({ who: need.who!, bytes: need.bytes }))
      };
}

/**
 * A «Команда» that grows by itself: who waits for the owner, the plan with the slider it grows to,
 * who takes the storage. It stands where the plan's card stood; where the server says it is not for
 * this space, and where it could not be asked, that card stays (`fallback`).
 */
export default function Expansion({
  space,
  plan,
  catalog,
  fallback = null,
  onGo,
  onShown,
  client = expansionApi
}: {
  space: string;
  plan: BillingSubscription;
  catalog: BillingCatalog;
  fallback?: ReactNode;
  onGo: (route: BillingRoute) => void;
  /** This screen has taken the place of the plan's card. */
  onShown?: (shown: boolean) => void;
  client?: ExpansionClient;
}) {
  const { t } = useI18n();
  const w = useExpansionWords();
  const [view, setView] = useState<TeamExpansion | null>(null);
  const [people, setPeople] = useState<ExpansionPeople | null>(null);
  const [renewal, setRenewal] = useState<ExpansionRenewal | null>(null);
  const [trimmed, setTrimmed] = useState(false);
  const [came, setCame] = useState<Came | null>(null);
  const [own, setOwn] = useState<ReadonlySet<string>>(new Set());
  const [busy, setBusy] = useState(false);
  const [trouble, setTrouble] = useState<'conflict' | 'failed' | null>(null);
  /** The last question asked: an answer to an earlier one is dropped, and so is one after leaving. */
  const turn = useRef(0);
  /** Two presses in one frame are one. */
  const held = useRef(false);
  const stands = useRef(false);

  const load = useCallback(async () => {
    turn.current += 1;
    const mine = turn.current;
    try {
      const next = await client.read(space);
      // Undefined where it could not be read and what is shown stays.
      const [groups, fewer] = await Promise.all([
        next ? client.people(space).catch(() => undefined) : null,
        next ? client.renewal(space).catch(() => undefined) : null
      ]);
      if (mine !== turn.current) return;
      const show = () => {
        setView(next);
        if (groups !== undefined) setPeople(groups);
        if (fewer !== undefined) setRenewal(fewer);
        const arrived = next && whoCame(space, next);
        if (arrived) setCame(arrived);
        onShown?.(next !== null);
      };
      // The first time it takes another card's place: one becomes the other.
      if (next && !stands.current) crossfadeLayout(show);
      else show();
      stands.current = next !== null;
    } catch {
      // Nothing was shown and nothing is; what was shown stays.
    }
  }, [client, onShown, space]);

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
      onShown?.(false);
    };
  }, [load, onShown]);
  useEffect(() => {
    if (!came) return;
    const timer = setTimeout(() => setCame(null), CAME_MS);
    return () => clearTimeout(timer);
  }, [came]);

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

  if (!view) return fallback;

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
  const pay = (order: ExpansionOrder, needs: ExpansionNeed[]) => {
    paidFor.set(space, { after: Math.max(0, ...view.log.map(entry => entry.id)), needs });
    const { buyers, helpers, storageGb } = order;
    onGo({ screen: 'order', space, order: { kind: 'adjust', buyers, helpers, storageGb } });
  };
  /** The order pressed is the order paid for, whatever the reply has made of the rest. */
  const raiseAndPay = async (order: ExpansionOrder, needs: ExpansionNeed[]) => {
    if (order.over && order.budgetCents !== null) {
      if (!(await save({ budgetCents: order.budgetCents }))) return;
      // A seat asked for ahead of its invitation is only let through.
      if (!order.amountCents) return void load();
    }
    if (order.amountCents) pay(order, needs);
  };
  const limit = async (buyer: string, gb: number | null) => {
    const saved = await change(async () => {
      const groups = await client.limit(space, buyer, gb);
      return () => setPeople(groups);
    });
    // A need that was over the limit may be over it no more.
    if (saved) void load();
    return saved;
  };
  const { next } = plan;
  const fewer = trimmed ? renewal : null;

  return (
    <div className="expansion">
      {trouble && (
        <Alert color="warning" live="alert">
          {trouble === 'conflict' ? w('conflict') : t('billingRefusedOther')}
        </Alert>
      )}
      <Asks
        view={view}
        catalog={catalog}
        busy={busy}
        came={came}
        hidden={own}
        onPay={(order, needs) => void raiseAndPay(order, needs)}
        onLift={lift => {
          void limit(lift.id, lift.toGb).then(saved => {
            if (saved && lift.order) void raiseAndPay(lift.order, view.needs);
          });
        }}
      />
      <TeamCard
        view={view}
        plan={plan}
        catalog={catalog}
        renewal={renewal}
        trimmed={fewer !== null}
        busy={busy}
        onTrim={setTrimmed}
        onChange={() => onGo({ screen: 'plans', space })}
        onRenew={
          next
            ? null
            : () =>
                onGo({
                  screen: 'order',
                  space,
                  order: fewer
                    ? {
                        ...renewalOrder(plan),
                        buyers: fewer.buyers,
                        helpers: fewer.helpers,
                        storageGb: fewer.storageGb
                      }
                    : renewalOrder(plan)
                })
        }
        onSave={async budgetCents => {
          const saved = await save(
            budgetCents === null
              ? { enabled: false }
              : { enabled: true, budgetCents, seats: true, storage: true }
          );
          // Who waits, and what they would cost, follows the budget.
          if (saved) void load();
          return saved;
        }}
      />
      {people && people.groups.length > 0 && (
        <Dashboard
          view={view}
          people={people}
          buyers={view.buyers.total - (fewer?.fewerBuyers ?? 0)}
          busy={busy}
          onLimit={async (buyer, gb) => {
            const saved = await limit(buyer, gb);
            if (saved) setOwn(was => new Set(was).add(buyer));
            return saved;
          }}
        />
      )}
      <History log={view.log} />
    </div>
  );
}
