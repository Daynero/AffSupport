import { useEffect, useRef, useState, type CSSProperties, type HTMLAttributes } from 'react';
import type { CatalogRegistryRow } from '../../api/team';
import type { CatalogRestitchCount } from '../../api/catalog-manager-runtime';
import { useI18n, type TranslationKey } from '../../i18n';
import type { CatalogWorkMotion } from './catalogRowActivity';
import './catalog-manager-activity.css';

const STAGES = {
  preparing: [0.12, 'catalogUpdaterStagePreparing'],
  refreshing: [0.5, 'catalogUpdaterStageRefreshing'],
  building: [0.66, 'catalogUpdaterStageBuilding'],
  uploading: [0.82, 'catalogUpdaterStageUploading'],
  verifying: [0.94, 'catalogUpdaterStageVerifying'],
  finalizing: [0.98, 'catalogUpdaterStageFinalizing']
} as const;

const BEFORE_TABLE = new Set(['preparing', 'waiting_video', 'restitching']);

/**
 * How many of the round's re-stitched videos are ready, while the round re-stitches them: an R2
 * round's re-stitch sets (`restitchRound`, 20261231890000), else a Drive round's video set. Null
 * once the round has moved on to the table, and for a catalog that does not re-stitch.
 */
export function catalogRestitchCount(row: CatalogRegistryRow): CatalogRestitchCount | null {
  if (!row.updatePending || row.profile?.restitch === false) return null;
  if (row.updateStage && !BEFORE_TABLE.has(row.updateStage)) return null;
  if (row.restitchRound) return row.restitchRound;
  const generation = row.videoGeneration;
  if (
    !generation ||
    (generation.state !== 'accepted' && generation.state !== 'preparing') ||
    generation.requestedCount < 1
  )
    return null;
  return {
    ready: Math.min(generation.registeredCount, generation.requestedCount),
    total: generation.requestedCount
  };
}

/** The words of a stage: re-stitching says how many videos are ready when it is known. */
export function catalogStageText(
  t: ReturnType<typeof useI18n>['t'],
  label: TranslationKey,
  count?: CatalogRestitchCount | null
): string {
  return label === 'catalogRestitchingVideos' && count
    ? t('catalogRestitchingVideosCount', { ready: count.ready, total: count.total })
    : t(label);
}

/** Stage-based fill, never a timer pretending that a background operation advanced. */
export function catalogRowProgress(row: CatalogRegistryRow): {
  active: boolean;
  value: number;
  label: TranslationKey;
  /** While the round re-stitches: how many of its videos are ready. */
  count?: CatalogRestitchCount;
} {
  const verifying = row.profile?.reconciliationRequired && row.profile.lastResult === 'running';
  if (verifying) return { active: true, value: 0.94, label: 'catalogUpdaterStageVerifying' };
  const generation = row.videoGeneration;
  const restitch = catalogRestitchCount(row);
  if (generation && ['accepted', 'preparing', 'cancel_requested'].includes(generation.state)) {
    const childFraction =
      generation.activeChildOperationId != null &&
      generation.activeChildOperationId === row.restitchOperationId &&
      typeof row.restitchProgress === 'number' &&
      Number.isFinite(row.restitchProgress)
        ? Math.max(0, Math.min(99, row.restitchProgress)) / 100
        : 0;
    return {
      active: true,
      value:
        0.08 +
        0.32 *
          Math.min(1, (generation.registeredCount + childFraction) / generation.requestedCount),
      ...(generation.state === 'cancel_requested'
        ? { label: 'catalogVideoCreationCanceling' as const }
        : restitch
          ? { label: 'catalogRestitchingVideos' as const, count: restitch }
          : { label: 'catalogRunPreparingVideo' as const })
    };
  }
  if (!row.updatePending) return { active: false, value: 0, label: 'catalogUpdaterUpdatingNow' };
  // An R2 round's re-stitches, one set per creative (20261231830000): the round waits for them.
  if (restitch && row.restitchRound)
    return {
      active: true,
      value: 0.08 + 0.32 * (restitch.ready / restitch.total),
      label: 'catalogRestitchingVideos',
      count: restitch
    };
  // The round's videos are all made: whatever a lingering re-stitch record says, the
  // round has moved on to the table (1.4.3 next: «Готуємо відео для заміни…» stayed
  // from the videos being ready until success).
  const videosMade =
    generation?.state === 'ready' && generation.registeredCount >= generation.requestedCount;
  // Only for a round that waits on videos: a catalog without re-stitching whose first videos are
  // long ready read «building the table» while its round still waited its turn (072, П5).
  if (
    videosMade &&
    (row.updateStage === 'waiting_video' ||
      row.updateStage === 'restitching' ||
      ((row.updateStage === 'preparing' || !row.updateStage) && row.profile?.restitch !== false))
  )
    return { active: true, value: STAGES.building[0], label: STAGES.building[1] };
  if (row.updateStage === 'waiting_video')
    return { active: true, value: 0.04, label: 'catalogUpdaterVideoWaiting' };
  if (row.updateStage === 'restitching')
    return {
      active: true,
      value:
        0.08 +
        Math.max(
          0,
          Math.min(
            100,
            (row.restitchOperationId === undefined || row.restitchOperationId !== null) &&
              Number.isFinite(row.restitchProgress)
              ? row.restitchProgress!
              : 0
          )
        ) *
          0.0032,
      label: 'catalogRunPreparingVideo'
    };
  const belongsToAttempt =
    row.activeRoundAt === undefined ||
    (row.activeAttemptId != null && row.progressAttemptId === row.activeAttemptId);
  const stage =
    belongsToAttempt && row.updateStage && row.updateStage in STAGES
      ? STAGES[row.updateStage as keyof typeof STAGES]
      : STAGES.preparing;
  return { active: true, value: stage[0], label: stage[1] };
}

export function CatalogProgressRow({
  row,
  motion = null,
  children,
  className,
  onAnimationEnd,
  ...props
}: HTMLAttributes<HTMLTableRowElement> & {
  row: CatalogRegistryRow;
  /** Whether the work moves (072, П5): only `live` animates the bar; standing work is still. */
  motion?: CatalogWorkMotion | null;
}) {
  const { t } = useI18n();
  const current = catalogRowProgress(row);
  const identity = `${row.catalogId}:${row.videoGeneration?.setId ?? row.activeAttemptId ?? row.activeRoundAt ?? 'legacy'}`;
  const child = row.videoGeneration?.activeChildOperationId ?? row.restitchOperationId;
  const progressLabel =
    row.videoGeneration && !current.count
      ? `${t('catalogVideoCreationProgress', {
          ready: row.videoGeneration.registeredCount,
          total: row.videoGeneration.requestedCount
        })}. ${t(current.label)}`
      : catalogStageText(t, current.label, current.count);

  const last = useRef({
    active: current.active,
    success: row.profile?.lastSuccessfulAt,
    identity,
    child
  });
  // The bar grows from nothing on its own (catalog-manager-activity.css, `catalog-row-fill-in`).
  const [fill, setFill] = useState(current.value);
  const [complete, setComplete] = useState(false);
  const success = row.profile?.lastSuccessfulAt;
  const confirmed = !row.profile?.reconciliationRequired && row.profile?.lastResult === 'success';
  useEffect(() => {
    const sameAttempt = identity === last.current.identity;
    const newChild = child != null && last.current.child != null && child !== last.current.child;
    const wasActive = last.current.active && sameAttempt && !newChild;
    const finished =
      !current.active &&
      confirmed &&
      Boolean(success) &&
      success !== last.current.success &&
      (wasActive || last.current.success !== undefined);
    if (finished) {
      setFill(1);
      setComplete(true);
    } else if (current.active) {
      setFill(previous => (wasActive ? Math.max(previous, current.value) : current.value));
      setComplete(false);
    } else if (!complete) setFill(0);
    last.current = {
      active: current.active,
      success,
      identity,
      child: sameAttempt ? (child ?? last.current.child) : child
    };
  }, [current.active, current.value, confirmed, success, complete, identity, child]);
  return (
    <tr
      {...props}
      className={[className, 'catalog-progress-row', complete ? 'is-update-complete' : '']
        .filter(Boolean)
        .join(' ')}
      aria-busy={current.active || undefined}
      data-work-motion={current.active ? (motion ?? undefined) : undefined}
      title={current.active ? progressLabel : undefined}
      aria-label={current.active && row.videoGeneration ? progressLabel : props['aria-label']}
      style={
        {
          ...props.style,
          '--catalog-row-progress': fill,
          '--catalog-row-progress-visible': current.active || complete ? 1 : 0
        } as CSSProperties
      }
      onAnimationEnd={event => {
        if (
          (event.target === event.currentTarget ||
            event.target === event.currentTarget.firstElementChild) &&
          event.animationName === 'catalog-row-complete'
        )
          setComplete(false);
        onAnimationEnd?.(event);
      }}
    >
      {children}
    </tr>
  );
}
