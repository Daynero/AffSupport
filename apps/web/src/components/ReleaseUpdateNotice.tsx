import { NativeAppUpdateNotice } from './NativeAppUpdateNotice';
import { useEffect, useId, useRef, useState } from 'react';
import { useAgent } from '../AgentContext';
import { analytics } from '../analytics/service';
import { useI18n } from '../i18n';
import { installedReleaseStatus, localizedReleaseSummary } from '../release-manifest';
import { compareProductVersions } from '@video-compressor/shared';
import { InstallerDownload } from './InstallerDownload';
import { siteChannel } from '../lib/config';
import { useReleaseTester } from '../lib/release-tester';
import { Button, IconButton } from './ui/index';
import { X } from 'lucide-react';

const DISMISSED_RELEASE_KEY = 'wishly.release-notice.dismissed.v1';
const DISMISSED_MANUAL_KEY = 'soty.release-notice.manual-dismissed.v1';

/**
 * The first Windows build whose own update installs over a running Soty. Installers up to
 * 1.8.1 stop with «Setup was unable to automatically close all applications» while node.exe
 * still runs from the install folder (fixed 08.12; the fix reaches a computer only with the
 * next installer it runs), and about seven Windows computers stayed on 1.7.2–1.8.2 since.
 */
export const WINDOWS_SELF_UPDATING_VERSION = '1.8.5';

/** A Windows Soty that cannot update itself and needs the person to quit it first. */
export function windowsNeedsManualUpdate(
  platform: string | null | undefined,
  version: string | null | undefined
): boolean {
  return (
    platform === 'windows' &&
    Boolean(version) &&
    compareProductVersions(version!, WINDOWS_SELF_UPDATING_VERSION) === -1
  );
}

export default function ReleaseUpdateNotice() {
  const agent = useAgent();
  const native =
    agent.capabilities.includes('native-app-updates-v1') ||
    (!['connected', 'agent_update_required'].includes(agent.connection) &&
      agent.lastKnownAgent?.capabilities.includes('native-app-updates-v1')) ||
    agent.agentRuntime?.nativeAppUpdateStatus === 'recovery_required';
  return native ? (
    <NativeAppUpdateNotice fallback={<LegacyReleaseUpdateNotice />} />
  ) : (
    <LegacyReleaseUpdateNotice />
  );
}

function LegacyReleaseUpdateNotice() {
  const {
    agentVersion,
    agentChannel,
    connection,
    releaseManifest,
    state,
    toolAvailable,
    agentRuntime
  } = useAgent();
  const { language, t } = useI18n();
  const titleId = useId();
  const promptedBuild = useRef<string | null>(null);
  const [dismissedBuild, setDismissedBuild] = useState<string | null>(() =>
    typeof localStorage === 'undefined' ? null : localStorage.getItem(DISMISSED_RELEASE_KEY)
  );
  const manifest = releaseManifest.status === 'ready' ? releaseManifest.manifest : null;
  const status = installedReleaseStatus({
    manifest,
    installedVersion: agentVersion,
    installedChannel: agentChannel,
    compatible: toolAvailable('compressor')
  });
  const bootstrapTarget = agentRuntime?.packageTarget;
  const nativeBootstrap =
    (bootstrapTarget === 'macos-arm64' || bootstrapTarget === 'macos-x64') &&
    Boolean(manifest?.nativeUpdates?.[bootstrapTarget]);
  const manual = windowsNeedsManualUpdate(agentRuntime?.platform, agentVersion);
  // Said again in every new session: «Пізніше» on this one hides it until the tab closes,
  // not for the whole build — the computer stays stuck until the person acts.
  const [manualDismissed, setManualDismissed] = useState<boolean>(
    () =>
      typeof sessionStorage !== 'undefined' && sessionStorage.getItem(DISMISSED_MANUAL_KEY) === '1'
  );
  const updateAlreadyInstalled =
    state.update?.state === 'pending' || state.update?.state === 'draining';
  // 051: on the main site, a production agent newer than the signed channel
  // means production was rolled back (or a candidate was cancelled) after this
  // computer installed the newer build. Offer the stable one; installing it in
  // place activates it like any update. A tester trying a candidate is not
  // nagged about the build they are testing.
  const onMainSite = siteChannel() === 'production';
  const tester = useReleaseTester(onMainSite && status === 'newer');
  const returnToStable = onMainSite && status === 'newer' && tester === 'not_tester';
  const visible =
    Boolean(manifest) &&
    Boolean(agentVersion) &&
    connection !== 'checking' &&
    !updateAlreadyInstalled &&
    // `update_required` is no longer a dismissible banner: an unsupported
    // build is stopped at the tool gate, which cannot be waved away.
    (status === 'update_available' || returnToStable) &&
    (manual ? !manualDismissed : dismissedBuild !== manifest?.buildId);

  useEffect(() => {
    if (!visible || !manifest || promptedBuild.current === manifest.buildId) return;
    promptedBuild.current = manifest.buildId;
    if (returnToStable) {
      analytics.track('update_prompt_shown', {});
      return;
    }
    analytics.track('update_available', {});
    analytics.track('update_prompt_shown', {});
  }, [manifest, returnToStable, visible]);

  if (!visible || !manifest) return null;

  const dismiss = () => {
    if (manual) {
      sessionStorage.setItem(DISMISSED_MANUAL_KEY, '1');
      setManualDismissed(true);
      analytics.track('update_dismissed', {});
      return;
    }
    localStorage.setItem(DISMISSED_RELEASE_KEY, manifest.buildId);
    setDismissedBuild(manifest.buildId);
    analytics.track('update_dismissed', {});
  };
  const summary = returnToStable
    ? t('releaseRollbackBody')
    : (localizedReleaseSummary(manifest, language) ?? t('releaseNoticeMaintenance'));

  return (
    <aside
      className={manual ? 'release-update-notice is-manual' : 'release-update-notice'}
      role="region"
      aria-live="polite"
      aria-labelledby={titleId}
    >
      <IconButton
        className="release-update-close"
        size="lg"
        label={t('supportClose')}
        onClick={dismiss}
      >
        <X aria-hidden="true" />
      </IconButton>
      <div className="release-update-mark" aria-hidden="true">
        W
      </div>
      <div className="release-update-copy">
        <span className="release-update-eyebrow">
          {t(
            manual
              ? 'releaseManualEyebrow'
              : returnToStable
                ? 'releaseRollbackEyebrow'
                : 'releaseNoticeEyebrow'
          )}
        </span>
        <h2 id={titleId}>
          {t(
            manual
              ? 'releaseManualTitle'
              : returnToStable
                ? 'releaseRollbackTitle'
                : 'releaseNoticeTitle',
            { version: manifest.version }
          )}
        </h2>
        <p className="prose">{summary}</p>
        <small>
          {t(
            manual
              ? 'releaseManualInstruction'
              : returnToStable
                ? 'releaseRollbackInstruction'
                : nativeBootstrap
                  ? 'appUpdateBootstrap'
                  : 'releaseNoticeInstruction'
          )}
        </small>
      </div>
      <div className="release-update-actions">
        <InstallerDownload intent="update">
          {t(returnToStable ? 'releaseRollbackDownload' : 'releaseNoticeDownload')}
        </InstallerDownload>
        <Button color="neutral" variant="link" onClick={dismiss}>
          {t('releaseNoticeLater')}
        </Button>
      </div>
    </aside>
  );
}
