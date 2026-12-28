import { Suspense } from 'react';
import type { BillingClient } from '../../api/billing';
import { isR2Space } from '../../api/space-storage';
import type { TeamPoolClient } from '../../api/team-pool';
import { Alert, Button } from '../../components/ui/index';
import { useI18n } from '../../i18n';
import { recoverableLazy } from '../../lib/recoverable-lazy';
import { SpaceStorageSection } from '../storage/SpaceStorageSection';
import { SpaceTariffSection } from '../tariffs/SpaceTariffSection';
import { PoolSkeleton, PoolSkeletons } from './PoolSkeleton';
import type { PoolPlanClient } from './usePoolPlan';
import { useTeamPool } from './useTeamPool';

const { Component: TeamPoolSection } = recoverableLazy(
  () => import('./TeamPoolSection'),
  module => module.TeamPoolSection
);

/** Neither the share nor the pool could be read: said once, with the way to try again. */
function PoolUnread({ onRetry }: { onRetry: () => void }) {
  const { t } = useI18n();
  return (
    <Alert
      color="error"
      action={
        <Button size="sm" variant="outline" color="neutral" onClick={onRetry}>
          {t('retry')}
        </Button>
      }
    >
      {t('shareUnread')}
    </Alert>
  );
}

/**
 * The plan and the storage in the space's settings: a team's pool, for everybody in it; else the
 * storage for everybody, and the tariff under it for the owner.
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
  const { view, failed, act, reload } = useTeamPool(teamId, pool ? { client: pool } : {});
  if (view?.pool) {
    return (
      <Suspense fallback={owner ? <PoolSkeletons /> : <PoolSkeleton of="plan" />}>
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
  if (!owner) {
    if (failed && !view) return <PoolUnread onRetry={reload} />;
    if (!isR2Space(teamId)) return null;
    return view ? <SpaceStorageSection teamId={teamId} /> : <PoolSkeleton of="plan" />;
  }
  if (isR2Space(teamId) && !view && !failed) return <PoolSkeletons />;
  return <SpaceTariffSection teamId={teamId} spaceName={spaceName} client={client} />;
}
