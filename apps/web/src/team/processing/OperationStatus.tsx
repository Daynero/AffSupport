import type { TeamOperationSnapshot } from '../../api/team';
import { Button, Progress } from '../../components/ui/index';
import { useI18n } from '../../i18n';
import { teamErrorMessage } from '../errors';
import { RefusalAlert } from '../pool/RefusalAlert';

export interface LocalTeamProgress {
  stage: string;
  progress: number | null;
  /** The upload waits for the storage to answer again. */
  waiting?: boolean;
}

export function OperationStatus({
  operation,
  localProgress,
  localFailureCode = null,
  measuredProgress,
  onCancel,
  onRetry
}: {
  operation: TeamOperationSnapshot;
  localProgress: LocalTeamProgress | null;
  /**
   * Set when the local run failed before the server could learn why.
   *
   * The client cancels the server-side operation to release it, which used to
   * leave the only visible word as "canceled" — as if the person had stopped it
   * themselves (finding S6). This is the truth, and it wins over that state.
   */
  localFailureCode?: string | null;
  /** Explicit null means the current operation has no measured percentage. */
  measuredProgress?: number | null;
  onCancel: () => void | Promise<void>;
  onRetry: () => void | Promise<void>;
}) {
  const { t } = useI18n();
  const failedLocally = localFailureCode !== null;
  const running =
    !failedLocally && (operation.state === 'pending' || operation.state === 'running');
  const reportedProgress = measuredProgress === undefined ? operation.progress : measuredProgress;
  // Terminal state stops the work, not the validity of its last measured
  // progress. A canceled run may have a sparse cloud counter behind the agent.
  const localValue = localProgress?.progress;
  const progress =
    reportedProgress === null || !Number.isFinite(reportedProgress)
      ? null
      : Math.max(
          reportedProgress,
          localValue !== null && localValue !== undefined && Number.isFinite(localValue)
            ? localValue
            : 0
        );
  const stage = running && localProgress ? localProgress.stage : operation.stage;

  return (
    <section className={`team-operation-status is-${operation.state}`} aria-live="polite">
      <div className="team-operation-status-heading">
        <strong>{operationLabel(failedLocally ? 'failed' : operation.state, t)}</strong>
        {progress === null ? null : <span>{Math.round(progress)}%</span>}
      </div>
      <Progress
        value={progress ?? undefined}
        flowing={running}
        label={t('teamOperationProgressLabel')}
      />
      <small>{stageLabel(stage, t)}</small>
      {/* The code is the contract; the sentence is what a person reads. */}
      {/* Named as well as coloured: the word "failed" carries the state for a
          reader who cannot see the red (FR-032). */}
      {(localFailureCode ?? operation.errorCode) && (
        <RefusalAlert
          teamId={operation.teamId}
          cause={{ code: localFailureCode ?? operation.errorCode }}
          variant="soft"
          live="alert"
          title={t('teamOperationFailed')}
        >
          {teamErrorMessage(localFailureCode ?? operation.errorCode, t)}
        </RefusalAlert>
      )}
      <div className="team-material-action-buttons">
        {running && (
          <Button type="button" variant="ghost" onClick={() => void onCancel()}>
            {t('teamOperationCancel')}
          </Button>
        )}
        {operation.state === 'failed' && operation.retryable && (
          <Button type="button" variant="secondary" onClick={() => void onRetry()}>
            {t('teamOperationRetry')}
          </Button>
        )}
      </div>
    </section>
  );
}

function operationLabel(state: TeamOperationSnapshot['state'], t: ReturnType<typeof useI18n>['t']) {
  if (state === 'succeeded') return t('teamOperationSucceeded');
  if (state === 'failed') return t('teamOperationFailed');
  if (state === 'canceled') return t('teamOperationCanceled');
  return t('teamOperationRunning');
}

function stageLabel(stage: string, t: ReturnType<typeof useI18n>['t']) {
  const known: Record<string, string> = {
    downloading: t('teamOperationDownloading'),
    processing: t('teamOperationProcessing'),
    uploading: t('teamOperationUploading'),
    finalizing: t('teamOperationFinalizing'),
    completed: t('teamOperationSucceeded'),
    canceled: t('teamOperationCanceled'),
    failed: t('teamOperationFailed')
  };
  return known[stage] ?? stage.replaceAll('_', ' ');
}
