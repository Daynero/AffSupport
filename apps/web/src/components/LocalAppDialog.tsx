import { useEffect, useId, useRef, useState } from 'react';
import type { SotyToolId } from '@video-compressor/shared';
import { useAgent } from '../AgentContext';
import { agentKnown, agentLocalUrl, markAgentInstallStarted } from '../api/client';
import type { ConnectionState } from '../connection';
import { useI18n } from '../i18n';
import { requireSupabaseClient } from '../lib/supabase';
import {
  downloadUrlForPlatform,
  macAppleSiliconDownloadUrl,
  type DownloadPlatform
} from '../release-manifest';
import {
  currentBrowserPlatform,
  canInstallAgentHere,
  currentWindowsX64Supported,
  platformFromAgentCapabilities
} from '../lib/platform';
import { analytics } from '../analytics/service';
import { markInstallStartedHere } from '../lib/install-handoff';
import { InstallerDownload } from './InstallerDownload';
import { openNativeAppUpdate } from '../updates/openNativeAppUpdate';
import { Modal } from './Modal';
import { ReconnectAction } from './ReconnectAction';
import { SotyMark } from './SotyLogo';
import { Button } from './ui/index';
import { ErrorState } from './ui/index';

export default function LocalAppDialog({
  tool,
  connection,
  subject,
  onClose
}: {
  tool: SotyToolId;
  connection: ConnectionState;
  /**
   * What the person asked for when this opened from a locked control (077): the dialog
   * then starts by saying that Soty on a computer does it, before it says how to get Soty.
   */
  subject?: string;
  onClose?: () => void;
}) {
  const { t } = useI18n();
  const { capabilities, releaseManifest, state, toolAvailability } = useAgent();
  const titleId = useId();
  const windowsButton = useRef<HTMLButtonElement>(null);
  const [windowsNoticeOpen, setWindowsNoticeOpen] = useState(false);
  const updatePending = state.update?.state === 'pending' || state.update?.state === 'draining';
  // "Update" is said only of an agent that answered and is too old for this
  // tool (032 FR-013). A lost link is `disconnected`, never `too_old`, so a
  // dropped connection cannot send anyone to download what they already have.
  const needsUpdate =
    toolAvailability(tool) === 'too_old' || connection === 'agent_update_required';
  const nativeUpdate = capabilities.includes('native-app-updates-v1');
  const macDownloadUrl = macAppleSiliconDownloadUrl(releaseManifest.manifest);
  const intelDownload = downloadUrlForPlatform(releaseManifest.manifest, 'macos-x64');
  const windowsDownload = downloadUrlForPlatform(releaseManifest.manifest, 'windows-x64');
  // An installed agent knows the host it runs on; the browser only claims one.
  const browserPlatform = platformFromAgentCapabilities(capabilities) ?? currentBrowserPlatform();
  const windowsFirst = windowsDownload.available && browserPlatform === 'windows';
  // Mac releases use Developer ID/notarization. Explain normal installation;
  // Windows retains its independent signing policy.
  const installNotice = windowsFirst
    ? currentWindowsX64Supported()
      ? t('windowsUnsignedNotice')
      : t('windowsUnsupportedArchitecture')
    : browserPlatform === 'macos'
      ? t('macInstallNotice')
      : null;
  const toolIdentifier =
    tool === 'landingOptimizer'
      ? 'landing-optimizer'
      : tool === 'landingPreview'
        ? 'landing-preview'
        : tool === 'transcription'
          ? 'transcription'
          : 'compressor';
  /**
   * Whether opening the Agent's own copy of the app is the way out of here.
   *
   * True for every disconnected state except the two that opening cannot fix:
   * a build too old for this tool needs a download, and one already installing
   * an update needs neither.
   *
   * This used to be offered only for `pairing_required`, which is the one case
   * where the page had already proved the Agent was reachable. The cases where
   * it is NOT reachable are exactly the cases where this link is the only way
   * through — the page cannot see the Agent, so it cannot tell "not installed"
   * apart from "installed, and the browser will not let me look".
   */
  const openingHelps = !updatePending && !needsUpdate && connection !== 'connected';
  // Evidence that Soty is already on this computer — a token, a past
  // connection, or an installer fetched from here. It is the difference between
  // "you need Soty" and "you have Soty — open it", and it decides which action
  // leads. The installers stay on screen either way, so guessing wrong here
  // never strands anyone.
  const installed = openingHelps && agentKnown();
  // A phone can open a space and work in it; it cannot run Soty (077). Offering it three
  // installers it cannot use reads as a broken page, so it is told where the act lives.
  const installable = canInstallAgentHere();
  // Asked from a space or from the site's bar, not from a tool's page: "this tool" names
  // nothing there, so the answer says what the computer does and what works without it.
  const inSpace = tool === 'teamWorkspace';
  const title = updatePending
    ? t('localAppBusyUpdateTitle')
    : needsUpdate
      ? t('localAppUpdateTitle')
      : installed
        ? t('localAppOpenTitle')
        : inSpace
          ? t('agentLockDialogTitle')
          : t('localAppDialogTitle');
  const body = updatePending
    ? t('localAppBusyUpdateBody')
    : needsUpdate
      ? t(nativeUpdate ? 'appUpdateRequired' : 'localAppUpdateBody')
      : installed
        ? t(inSpace ? 'agentLockOpenBody' : 'localAppOpenBody')
        : t(inSpace ? 'agentLockDialogBody' : 'localAppDialogBody');

  useEffect(() => {
    analytics.track('setup_prompt_shown', {
      tool_identifier: toolIdentifier,
      flow_step: needsUpdate ? 'update_required' : 'install_or_launch'
    });
  }, [needsUpdate, toolIdentifier]);

  const closeWindowsNotice = () => {
    setWindowsNoticeOpen(false);
    requestAnimationFrame(() => windowsButton.current?.focus());
  };

  const trackDownload = (installerTarget: DownloadPlatform) => {
    if (!needsUpdate) {
      markAgentInstallStarted();
      // This tab follows the app into the space once it connects (070).
      if (connection !== 'connected') markInstallStartedHere();
    }
    analytics.track(needsUpdate ? 'update_started' : 'install_download_clicked', {
      tool_identifier: toolIdentifier,
      installer_target: installerTarget
    });
  };

  const macAction = (
    <a
      className="ui-button ui-button--solid ui-button--lg ui-color-primary platform-download-button"
      href={macDownloadUrl}
      onClick={() => trackDownload('macos-arm64')}
    >
      {t('macAppleSilicon')}
    </a>
  );
  const intelAction = intelDownload.available ? (
    <a
      className="ui-button ui-button--solid ui-button--lg ui-color-primary platform-download-button"
      href={intelDownload.url}
      onClick={() => trackDownload('macos-x64')}
    >
      {t('macIntel')}
    </a>
  ) : (
    /* Said, not only greyed (070 T069): beside the lavender choices a disabled outline read as one
       more option. The word under the name is the reason; the hint says the rest. */
    <Button
      variant="outline"
      color="neutral"
      size="lg"
      className="platform-download-unavailable"
      disabled
      title={t('installerUnavailable')}
    >
      <span className="platform-download-name">{t('macIntel')}</span>
      <small className="platform-download-reason">{t('notAvailable')}</small>
    </Button>
  );
  const windowsAction = windowsDownload.available ? (
    <a
      className="ui-button ui-button--solid ui-button--lg ui-color-primary platform-download-button"
      href={windowsDownload.url}
      onClick={() => trackDownload('windows-x64')}
    >
      {t('windows')}
    </a>
  ) : (
    <Button
      ref={windowsButton}
      color="primary"
      variant="solid"
      size="lg"
      className="platform-download-button"
      onClick={() => {
        analytics.track('blocked_action_attempted', {
          tool_identifier: toolIdentifier,
          action_identifier: 'download_windows',
          outcome: 'blocked'
        });
        setWindowsNoticeOpen(true);
      }}
    >
      {t('windows')}
    </Button>
  );

  return (
    <>
      <Modal
        size="lg"
        className="local-app-modal"
        labelledBy={titleId}
        onClose={onClose}
        closeOnEscape={false}
        closeLabel={t('supportClose')}
        backdropAriaHidden={windowsNoticeOpen}
      >
        <div className="local-app-mark">
          <SotyMark size={54} />
        </div>
        <h2 id={titleId}>{installable ? title : t('agentLockMobileTitle')}</h2>
        {subject && installable && <p>{t('agentLockSubject', { subject })}</p>}
        <p>{installable ? body : t('agentLockMobileBody')}</p>
        {installable && installed && (
          // Above the installers, not beside them: someone who already has Soty
          // and is being shown a download button reads the whole dialog as "it
          // did not work", and downloading it a second time does not help them.
          // One click from here is the whole remaining journey — the link
          // carries this tool along, so the Agent opens on it rather than on its
          // home screen.
          <a
            className="ui-button ui-button--solid ui-button--md ui-color-primary local-app-open"
            href={agentLocalUrl()}
          >
            {t('openSoty')}
          </a>
        )}
        <div className="platform-download-actions" hidden={!installable}>
          {needsUpdate && nativeUpdate ? (
            <Button color="primary" onClick={openNativeAppUpdate}>
              {t('appUpdateDetails')}
            </Button>
          ) : needsUpdate ? (
            <InstallerDownload intent="update" toolIdentifier={toolIdentifier}>
              {t('downloadLatest')}
            </InstallerDownload>
          ) : windowsFirst ? (
            <>
              {windowsAction}
              {macAction}
              {intelAction}
            </>
          ) : (
            <>
              {macAction}
              {intelAction}
              {windowsAction}
            </>
          )}
        </div>
        {installable && installNotice && !(needsUpdate && nativeUpdate) && (
          <p className="platform-install-notice">
            {installNotice}
            {windowsFirst && ` ${t('windowsRequirements')}`}
          </p>
        )}
        <div className="inline-actions" hidden={!installable}>
          {openingHelps && !installed && (
            <a
              className="ui-button ui-button--outline ui-button--md ui-color-neutral"
              href={agentLocalUrl()}
            >
              {t('openSoty')}
            </a>
          )}
          {!updatePending && <ReconnectAction surface="home" size="md" />}
        </div>
      </Modal>
      {windowsNoticeOpen && <WindowsComingSoonDialog onClose={closeWindowsNotice} />}
    </>
  );
}

function WindowsComingSoonDialog({ onClose }: { onClose: () => void }) {
  const { t } = useI18n();
  const titleId = useId();
  const [waitlistState, setWaitlistState] = useState<'idle' | 'saving' | 'saved' | 'error'>('idle');

  const joinWaitlist = async () => {
    if (waitlistState === 'saving' || waitlistState === 'saved') return;
    setWaitlistState('saving');
    const { error } = await requireSupabaseClient().rpc('join_windows_app_waitlist');
    setWaitlistState(error ? 'error' : 'saved');
  };

  return (
    <Modal
      size="sm"
      className="local-app-modal windows-coming-soon-modal"
      labelledBy={titleId}
      onClose={onClose}
      closeLabel={t('supportClose')}
      nested
      initialFocus=".dialog-actions button"
    >
      <div className="local-app-mark">
        <SotyMark size={54} />
      </div>
      <h2 id={titleId}>{t('windowsComingSoonTitle')}</h2>
      <p>{t('windowsComingSoonBody')}</p>
      <div className="dialog-actions">
        <Button
          variant="primary"
          loading={waitlistState === 'saving'}
          disabled={waitlistState === 'saved'}
          onClick={() => void joinWaitlist()}
        >
          {t(waitlistState === 'saved' ? 'windowsAppWaitlistSaved' : 'windowsAppWaitlist')}
        </Button>
        {waitlistState === 'error' && (
          <ErrorState className="support-error" message={t('windowsAppWaitlistError')} />
        )}
      </div>
    </Modal>
  );
}
