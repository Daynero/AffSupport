import { useEffect, useState } from 'react';
import { Laptop } from 'lucide-react';
import { useI18n } from '../../i18n';
import { observeBackgroundRetry } from '../catalog-updater/backgroundSetupAnalytics';
import { Button } from '../../components/ui/index';
import { SettingsSection } from '../workspace/SettingsSection';
import { useOptionalAgent } from '../../AgentContext';
import { useTeam } from '../TeamContext';
import { teamErrorCodeOf } from '../errors';
import {
  backgroundRecoveryStatus,
  retryBackgroundRecovery,
  enableBackgroundRecovery,
  disableBackgroundRecovery,
  type BackgroundRecoveryStatus
} from '../../api/recovery';

/** Used wherever the native worker reports a retryable checkpoint. */
export function BackgroundRecoveryRetryButton({
  teamId,
  onRetried,
  onError,
  disabled = false
}: {
  teamId: string;
  onRetried?: (status: BackgroundRecoveryStatus) => void;
  onError?: (code: string | null) => void;
  disabled?: boolean;
}) {
  const { t } = useI18n();
  const [busy, setBusy] = useState(false);
  return (
    <Button
      variant="outline"
      size="sm"
      loading={busy}
      disabled={disabled || busy}
      onClick={() => {
        setBusy(true);
        onError?.(null);
        const flowId = crypto.randomUUID();
        observeBackgroundRetry(flowId, 'started');
        void retryBackgroundRecovery(teamId, flowId)
          .then(status => {
            onRetried?.(status);
            observeBackgroundRetry(flowId, 'succeeded');
          })
          .catch(error => {
            const code = teamErrorCodeOf(error) ?? 'NETWORK';
            onError?.(code);
            observeBackgroundRetry(flowId, 'failed', code);
          })
          .finally(() => setBusy(false));
      }}
    >
      {t('tryAgain')}
    </Button>
  );
}

export function BackgroundRecoverySettings({ teamId }: { teamId: string }) {
  const agent = useOptionalAgent();
  const readable = agent?.capabilities?.includes('team-background-recovery') === true;
  const supported =
    readable && agent?.capabilities?.includes('team-background-recovery-actor-bound') === true;
  // Discard the old projection immediately when its native/team scope changes.
  // A late read or mutation completion then belongs to an unmounted panel.
  const scope = JSON.stringify([
    teamId,
    agent?.lastKnownAgent?.instanceId,
    agent?.connection,
    readable,
    supported
  ]);
  return (
    <BackgroundRecoveryPanel
      key={scope}
      teamId={teamId}
      readable={readable}
      supported={supported}
    />
  );
}

function BackgroundRecoveryPanel({
  teamId,
  readable,
  supported
}: {
  teamId: string;
  readable: boolean;
  supported: boolean;
}) {
  const { t } = useI18n();
  const { can } = useTeam();
  const [status, setStatus] = useState<BackgroundRecoveryStatus | null>(null);
  const [busy, setBusy] = useState(false);
  const [failure, setFailure] = useState<
    'tariffBackgroundFailed' | 'tariffBackgroundUpgrade' | null
  >(null);
  useEffect(() => {
    if (!readable) return;
    let live = true;
    void backgroundRecoveryStatus(teamId)
      .then(value => {
        if (live) setStatus(value);
      })
      .catch(() => {
        if (live) setFailure('tariffBackgroundFailed');
      });
    return () => {
      live = false;
    };
  }, [teamId, readable]);
  if (!can('process')) return null;
  const change = async () => {
    setBusy(true);
    setFailure(null);
    try {
      setStatus(
        await (status?.enabled
          ? disableBackgroundRecovery(teamId)
          : enableBackgroundRecovery(teamId))
      );
    } catch (error) {
      setFailure(
        teamErrorCodeOf(error) === 'AGENT_UPDATE_REQUIRED'
          ? 'tariffBackgroundUpgrade'
          : 'tariffBackgroundFailed'
      );
      setStatus(await backgroundRecoveryStatus(teamId).catch(() => null));
    } finally {
      setBusy(false);
    }
  };
  return (
    <SettingsSection
      titleId={`background-recovery-${teamId}`}
      icon={Laptop}
      title={t('tariffBackgroundTitle')}
    >
      <p>{t(supported ? 'tariffBackgroundDescription' : 'tariffBackgroundUpgrade')}</p>
      {status !== null && (supported || status.enabled) && (
        <Button variant="soft" loading={busy} onClick={() => void change()}>
          {t(status?.enabled ? 'tariffBackgroundDisable' : 'tariffBackgroundEnable')}
        </Button>
      )}
      {status?.state === 'blocked' && (
        <p role="status">
          {t(
            status.reason === 'retry_exhausted'
              ? 'tariffRecoveryRetry'
              : status.reason === 'needs_agent_setup'
                ? 'tariffRecoverySetup'
                : status.reason === 'checkpoint_unavailable'
                  ? 'tariffBackgroundPaused'
                  : 'tariffRecoveryCheckpoint'
          )}
        </p>
      )}
      {/* The agent's retry() accepts both (1.4.3): a paused worker used to offer
          no way out but switching background work off and on. */}
      {(status?.reason === 'retry_exhausted' || status?.reason === 'checkpoint_unavailable') && (
        <BackgroundRecoveryRetryButton
          teamId={teamId}
          disabled={busy}
          onRetried={setStatus}
          onError={code => setFailure(code ? 'tariffBackgroundFailed' : null)}
        />
      )}
      {failure && <p role="alert">{t(failure)}</p>}
    </SettingsSection>
  );
}
