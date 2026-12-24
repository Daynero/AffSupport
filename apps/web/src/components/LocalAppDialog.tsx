import { lazy, Suspense, useEffect, useId, useRef, useState } from 'react';
import type { SotyToolId } from '@video-compressor/shared';
import { useAgent } from '../AgentContext';
import { agentKnown, agentLocalUrl, markAgentInstallStarted } from '../api/client';
import type { ConnectionState } from '../connection';
import { useI18n } from '../i18n';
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
import {
  clearInstallDownloading,
  installDownloadPending,
  markInstallDownloading,
  markInstallStartedHere
} from '../lib/install-handoff';
import { InstallerDownload } from './InstallerDownload';
import { openNativeAppUpdate } from '../updates/openNativeAppUpdate';
import { Modal } from './Modal';
import { ReconnectAction } from './ReconnectAction';
import { SotyMark } from './SotyLogo';
import { InstallStepsMac } from './InstallStepsMac';
import { Button, Spinner } from './ui/index';

// The Windows note and its picture only load for someone who is shown them.
const WindowsInstallSteps = lazy(() => import('./WindowsInstallSteps'));

export default function LocalAppDialog({
  tool,
  connection,
  subject,
  capability,
  onClose
}: {
  tool: SotyToolId;
  connection: ConnectionState;
  /**
   * What the person asked for when this opened from a locked control (077): the dialog
   * then starts by saying that Soty on a computer does it, before it says how to get Soty.
   */
  subject?: string;
  /** What the act needs of the program, where one that is otherwise ready may lack it. */
  capability?: string;
  onClose?: () => void;
}) {
  const { t } = useI18n();
  const { capabilities, releaseManifest, state, toolAvailability } = useAgent();
  const titleId = useId();
  const updatePending = state.update?.state === 'pending' || state.update?.state === 'draining';
  // "Update" is said only of an agent that answered and is too old for this
  // tool (032 FR-013). A lost link is `disconnected`, never `too_old`, so a
  // dropped connection cannot send anyone to download what they already have.
  const needsUpdate =
    toolAvailability(tool) === 'too_old' ||
    connection === 'agent_update_required' ||
    (connection === 'connected' && capability !== undefined && !capabilities.includes(capability));
  const nativeUpdate = capabilities.includes('native-app-updates-v1');
  const macDownloadUrl = macAppleSiliconDownloadUrl(releaseManifest.manifest);
  const intelDownload = downloadUrlForPlatform(releaseManifest.manifest, 'macos-x64');
  const windowsDownload = downloadUrlForPlatform(releaseManifest.manifest, 'windows-x64');
  // An installed agent knows the host it runs on; the browser only claims one.
  const browserPlatform = platformFromAgentCapabilities(capabilities) ?? currentBrowserPlatform();
  // What the person is shown: the system we detected, until they download for another one.
  const [chosen, setChosen] = useState<DownloadPlatform | null>(null);
  // The Windows installer always has a link (the channel's, or this build's own release), so
  // there is no «not available yet» state for it and no second window to say so.
  const detected = browserPlatform === 'windows' ? 'windows' : 'mac';
  const selected = chosen ? (chosen === 'windows-x64' ? 'windows' : 'mac') : detected;
  const windowsSupported = currentWindowsX64Supported();
  const showWindowsSteps = selected === 'windows' && windowsSupported;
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
  // Someone who started the download here, and has not yet said they installed it, is not
  // "someone who has Soty": the click itself makes the app known, so it is tracked apart.
  const [downloading, setDownloading] = useState(installDownloadPending);
  const downloadingNow = downloading && openingHelps;
  const installed = openingHelps && agentKnown() && !downloadingNow;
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
      : downloadingNow
        ? t('localAppDownloadingTitle')
        : installed
          ? t('localAppOpenTitle')
          : inSpace
            ? t('agentLockDialogTitle')
            : t('localAppDialogTitle');
  const body = updatePending
    ? t('localAppBusyUpdateBody')
    : needsUpdate
      ? t(nativeUpdate ? 'appUpdateRequired' : 'localAppUpdateBody')
      : downloadingNow
        ? t('localAppDownloadingBody')
        : installed
          ? t(inSpace ? 'agentLockOpenBody' : 'localAppOpenBody')
          : t(inSpace ? 'agentLockDialogBody' : 'localAppDialogBody');

  useEffect(() => {
    analytics.track('setup_prompt_shown', {
      tool_identifier: toolIdentifier,
      flow_step: needsUpdate ? 'update_required' : 'install_or_launch'
    });
  }, [needsUpdate, toolIdentifier]);

  const trackDownload = (installerTarget: DownloadPlatform) => {
    if (!needsUpdate) {
      // Read before the click makes the app "known": only a first download is an intermediate step.
      if (!agentKnown()) {
        markInstallDownloading();
        setDownloading(true);
      }
      markAgentInstallStarted();
      // This tab follows the app into the space once it connects (070).
      if (connection !== 'connected') markInstallStartedHere();
    }
    analytics.track(needsUpdate ? 'update_started' : 'install_download_clicked', {
      tool_identifier: toolIdentifier,
      installer_target: installerTarget
    });
    if (!needsUpdate) {
      analytics.track('install_platform_chosen', {
        tool_identifier: toolIdentifier,
        installer_target: installerTarget
      });
      setChosen(installerTarget);
    }
  };

  const windowsNoticeTracked = useRef(false);
  useEffect(() => {
    if (!showWindowsSteps || needsUpdate || windowsNoticeTracked.current) return;
    windowsNoticeTracked.current = true;
    analytics.track('windows_notice_shown', { tool_identifier: toolIdentifier });
  }, [showWindowsSteps, needsUpdate, toolIdentifier]);

  const buttonClass = (main: boolean) =>
    main
      ? 'ui-button ui-button--solid ui-button--lg ui-color-primary platform-download-button'
      : 'ui-button ui-button--outline ui-button--md ui-color-neutral';
  // An Intel build that is not published is not shown at all (it only read as one more option).
  const macActions = (main: boolean) => {
    const choose = intelDownload.available;
    return (
      <>
        <a
          className={buttonClass(main)}
          href={macDownloadUrl}
          onClick={() => trackDownload('macos-arm64')}
        >
          {choose ? t('installMacApple') : t(main ? 'installDownloadMac' : 'installMac')}
        </a>
        {choose && (
          <a
            className={buttonClass(main)}
            href={intelDownload.url}
            onClick={() => trackDownload('macos-x64')}
          >
            {t('installMacIntel')}
          </a>
        )}
      </>
    );
  };
  const windowsAction = (main: boolean) => (
    <a
      className={buttonClass(main)}
      href={windowsDownload.url}
      onClick={() => trackDownload('windows-x64')}
    >
      {t(main ? 'installDownloadWindows' : 'windows')}
    </a>
  );
  const mainActions = selected === 'windows' ? windowsAction(true) : macActions(true);
  const otherActions = selected === 'windows' ? macActions(false) : windowsAction(false);
  const twoMain = selected === 'mac' && intelDownload.available;

  return (
    <Modal
      size="lg"
      className="local-app-modal"
      labelledBy={titleId}
      onClose={onClose}
      closeOnEscape={false}
      closeLabel={t('supportClose')}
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
      <div hidden={!installable}>
        {needsUpdate && nativeUpdate ? (
          <Button color="primary" onClick={openNativeAppUpdate}>
            {t('appUpdateDetails')}
          </Button>
        ) : needsUpdate ? (
          <InstallerDownload intent="update" toolIdentifier={toolIdentifier}>
            {t('downloadLatest')}
          </InstallerDownload>
        ) : (
          <>
            <div className={twoMain ? 'platform-download-actions' : 'inline-actions'}>
              {mainActions}
            </div>
            {selected === 'windows' && (
              <p className="platform-install-notice">
                {windowsSupported ? t('windowsRequirements') : t('windowsUnsupportedArchitecture')}
              </p>
            )}
            {showWindowsSteps && (
              <Suspense fallback={null}>
                <WindowsInstallSteps compact />
              </Suspense>
            )}
            {selected === 'mac' && (chosen || downloadingNow) && (
              <div className="installation-help">
                <InstallStepsMac />
              </div>
            )}
            {chosen && !downloadingNow && (
              <p className="platform-install-notice" role="status">
                <Spinner /> {t('installWaiting')}
              </p>
            )}
            {downloadingNow ? (
              // The step's own row: what to press when the installer is done, the guide beside it.
              <div className="inline-actions install-done-row">
                <Button
                  color="primary"
                  onClick={() => {
                    clearInstallDownloading();
                    setDownloading(false);
                  }}
                >
                  {t('localAppInstalledDone')}
                </Button>
                <a className="ui-link ui-link--inline" href="/install">
                  {t('installOpenGuide')}
                </a>
              </div>
            ) : (
              <a className="ui-link ui-link--inline" href="/install">
                {t('installOpenGuide')}
              </a>
            )}
            {/* One quiet row: the label and the other system's button side by side. */}
            <div className="inline-actions install-other-system">
              <span>{t('installOtherSystem')}</span>
              {otherActions}
            </div>
          </>
        )}
      </div>
      <div className="inline-actions" hidden={!installable}>
        {openingHelps && !installed && !downloadingNow && (
          <a
            className="ui-button ui-button--outline ui-button--md ui-color-neutral"
            href={agentLocalUrl()}
          >
            {t('openSoty')}
          </a>
        )}
        {!updatePending && !downloadingNow && (
          <ReconnectAction
            surface="home"
            size="md"
            // A link that dropped is reconnected by its own name; «already installed» is for
            // a person the page has never seen the app with.
            label={
              needsUpdate || connection === 'disconnected'
                ? undefined
                : t('installAlreadyInstalled')
            }
          />
        )}
      </div>
    </Modal>
  );
}
