import { Suspense } from 'react';
import type { BillingClient } from '../../api/billing';
import { isR2Space } from '../../api/space-storage';
import type { TeamPoolClient } from '../../api/team-pool';
import { Alert, Button } from '../../components/ui/index';
import { useI18n } from '../../i18n';
import { recoverableLazy } from '../../lib/recoverable-lazy';
import { SpaceTariffSection } from '../tariffs/SpaceTariffSection';
import { PoolSkeletons } from './PoolSkeleton';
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
  const { view, failed, act, reload } = useTeamPool(teamId, pool ? { client: pool } : {});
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
  if (!owner) return failed && !view ? <PoolUnread onRetry={reload} /> : null;
  if (isR2Space(teamId) && !view && !failed) return <PoolSkeletons />;
  return <SpaceTariffSection teamId={teamId} spaceName={spaceName} client={client} />;
}
