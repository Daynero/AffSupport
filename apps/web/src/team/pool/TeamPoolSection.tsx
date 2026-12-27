import '../../styles/team-pool.lazy.css';
import type { TeamPool, TeamPoolView } from '@video-compressor/shared';
import { billingApi, type BillingClient } from '../../api/billing';
import { billingRoute } from '../../billing/route';
import { navigateTo } from '../../lib/navigation';
import { MySharePanel } from './MySharePanel';
import { PoolPanel } from './PoolPanel';
import { PoolPlan } from './PoolPlan';
import { PoolSkeleton } from './PoolSkeleton';
import type { TeamPoolAct } from './usePoolChanges';
import { usePoolPlan, type PoolPlanClient } from './usePoolPlan';

interface Common {
  teamId: string;
  spaceName: string;
  failed: boolean;
  act: TeamPoolAct;
  client: PoolPlanClient;
  billing?: BillingClient;
}

/**
 * The space's storage as its people share it: the plan and the whole pool for the one who pays,
 * the pool for whoever runs it, one's own share for everybody else.
 */
export function TeamPoolSection({
  view,
  ...props
}: Common & { view: Extract<TeamPool, { pool: true }> }) {
  return view.scope === 'share' ? (
    <MySharePanel teamId={props.teamId} view={view} act={props.act} />
  ) : (
    <PoolSections {...props} view={view} />
  );
}

function PoolSections({
  teamId,
  spaceName,
  view,
  failed,
  act,
  client,
  billing = billingApi
}: Common & { view: TeamPoolView }) {
  const plan = usePoolPlan({ teamId, view, client, billing });
  return (
    <div className="pool-sections">
      {view.pays &&
        (plan ? (
          <PoolPlan
            teamId={teamId}
            spaceName={spaceName}
            plan={plan}
            billing={billing}
            onOrder={order => navigateTo(billingRoute({ screen: 'order', space: teamId, order }))}
          />
        ) : (
          <PoolSkeleton of="plan" />
        ))}
      <PoolPanel
        teamId={teamId}
        view={view}
        failed={failed}
        act={act}
        plan={plan}
        billing={billing}
      />
    </div>
  );
}
