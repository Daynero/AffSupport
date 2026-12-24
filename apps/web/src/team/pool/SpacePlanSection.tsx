import { Suspense } from 'react';
import type { BillingClient } from '../../api/billing';
import { isR2Space } from '../../api/space-storage';
import type { TeamPoolClient } from '../../api/team-pool';
import { recoverableLazy } from '../../lib/recoverable-lazy';
import { SpaceTariffSection } from '../tariffs/SpaceTariffSection';
import { PoolSkeletons } from './PoolSkeleton';
import type { PoolPlanClient } from './usePoolPlan';
import { useTeamPool } from './useTeamPool';

const { Component: TeamPoolSection } = recoverableLazy(
  () => import('./TeamPoolSection'),
  module => module.TeamPoolSection
);

/**
 * The plan and the storage in the space's settings: a team's pool, for everybody in it; else the
 * tariff and the storage panel as they are, for the owner.
 */
export function SpacePlanSection({
  teamId,
  spaceName,
  owner,
  client,
  pool,
  billing
}: {
  teamId: string;
  spaceName: string;
  owner: boolean;
  client: PoolPlanClient;
  pool?: TeamPoolClient;
  billing?: BillingClient;
}) {
  const { view, failed, act } = useTeamPool(teamId, pool ? { client: pool } : {});
  if (view?.pool) {
    return (
      <Suspense fallback={owner ? <PoolSkeletons /> : null}>
        <TeamPoolSection
          teamId={teamId}
          spaceName={spaceName}
          view={view}
          failed={failed}
          act={act}
          client={client}
          billing={billing}
        />
      </Suspense>
    );
  }
  if (!owner) return null;
  if (isR2Space(teamId) && !view && !failed) return <PoolSkeletons />;
  return <SpaceTariffSection teamId={teamId} spaceName={spaceName} client={client} />;
}
