import { useEffect, useState } from 'react';
import { compareProductVersions } from '@video-compressor/shared';
import { useOptionalAgent } from '../../AgentContext.js';
import { windowsNeedsManualUpdate } from '../../components/ReleaseUpdateNotice.js';
import type { BackgroundRecoveryStatus } from '../../api/recovery.js';
import { Alert } from '../../components/ui/index.js';
import { useI18n } from '../../i18n.js';
import { UpdateSotyAction, useAgentTooOldForSpace, useUpdateSotyText } from './updateSoty.js';

/**
 * A space «retiring» this long is held by its old background credential, not leaving it.
 *
 * Production 2026-12-21 (Windows, Soty 1.8.1): the space stayed «retiring» for an hour, because
 * a Soty before 1.8.3 lets its old credential go only after its own pause (fixed in the agent,
 * e611ef301). A short «retiring» is the normal hand-over and shows nothing.
 */
export const RETIRING_STUCK_MS = 30_000;
/** The first Soty that lets a withdrawn credential go at once. */
const RETIRES_AT_ONCE = '1.8.3';

function useStuckRetiring(retiring: boolean): boolean {
  const [stuck, setStuck] = useState(false);
  useEffect(() => {
    setStuck(false);
    if (!retiring) return;
    const timer = window.setTimeout(() => setStuck(true), RETIRING_STUCK_MS);
    return () => window.clearTimeout(timer);
  }, [retiring]);
  return retiring && stuck;
}

/**
 * The one thing the person is told about work Soty does for a space: update it, when the
 * installed one is too old to do it. Everything else puts itself right without a word.
 */
export function SotyUpdateNotice({
  teamId,
  status,
  errorCode,
  onR2 = false
}: {
  teamId: string;
  status: BackgroundRecoveryStatus | null;
  errorCode: string | null;
  /** The space keeps its files on Soty storage: its work needs contract 3. */
  onR2?: boolean;
}) {
  const { t } = useI18n();
  const tooOld = useAgentTooOldForSpace(teamId, onR2);
  const updateText = useUpdateSotyText();
  const agent = useOptionalAgent();
  const agentVersion = agent?.agentVersion ?? null;
  const stuckRetiring =
    useStuckRetiring(status?.automaticSetup === 'retiring') &&
    agentVersion !== null &&
    compareProductVersions(agentVersion.split('+')[0], RETIRES_AT_ONCE) === -1;
  const outdated =
    errorCode === 'AGENT_UPDATE_REQUIRED' ||
    (status?.automaticSetup === 'blocked' && status.reason === 'needs_agent_setup' && tooOld);
  if (!outdated && !stuckRetiring) return null;
  // A Windows Soty before 1.8.5 cannot update itself: quit it in the tray, then install.
  const manual = windowsNeedsManualUpdate(agent?.agentRuntime?.platform, agentVersion);
  return (
    <Alert color="info" variant="subtle" action={<UpdateSotyAction />}>
      <span>{manual ? t('releaseManualInstruction') : updateText}</span>
    </Alert>
  );
}
