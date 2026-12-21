import { lazy, Suspense, useEffect, useId, useRef, useState } from 'react';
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
import { InstallStepsMac } from './InstallStepsMac';
import { Button, ErrorState, Spinner } from './ui/index';

// Windows steps and their picture only load for someone who is shown them.
const WindowsInstallSteps = lazy(() => import('./WindowsInstallSteps'));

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
  // What the person is shown: the system we detected, until they download for another one.
  const [chosen, setChosen] = useState<DownloadPlatform | null>(null);
  const detected = browserPlatform === 'windows' && windowsDownload.available ? 'windows' : 'mac';
  const selected = chosen ? (chosen === 'windows-x64' ? 'windows' : 'mac') : detected;
  const windowsSelected = selected === 'windows' && windowsDownload.available;
  const windowsSupported = currentWindowsX64Supported();
  const showWindowsSteps = windowsSelected && windowsSupported;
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
  const windowsAction = (main: boolean) =>
    windowsDownload.available ? (
      <a
        className={buttonClass(main)}
        href={windowsDownload.url}
        onClick={() => trackDownload('windows-x64')}
      >
        {t(main ? 'installDownloadWindows' : 'windows')}
      </a>
    ) : (
      <Button
        ref={windowsButton}
        color={main ? 'primary' : 'neutral'}
        variant={main ? 'solid' : 'outline'}
        size={main ? 'lg' : 'md'}
        className={main ? 'platform-download-button' : undefined}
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
  const mainActions = selected === 'windows' ? windowsAction(true) : macActions(true);
  const otherActions = selected === 'windows' ? macActions(false) : windowsAction(false);
  const twoMain = selected === 'mac' && intelDownload.available;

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
              {selected === 'windows' && windowsDownload.available && (
                <p className="platform-install-notice">
                  {windowsSupported
                    ? t('windowsRequirements')
                    : t('windowsUnsupportedArchitecture')}
                </p>
              )}
              {showWindowsSteps && (
                <Suspense fallback={null}>
                  <WindowsInstallSteps />
                </Suspense>
              )}
              {chosen && chosen !== 'windows-x64' && (
                <div className="installation-help">
                  <InstallStepsMac />
                </div>
              )}
              {chosen && (
                <p className="platform-install-notice" role="status">
                  <Spinner /> {t('installWaiting')}
                </p>
              )}
              <a className="ui-link ui-link--inline" href="/install">
                {t('installOpenGuide')}
              </a>
              {/* One quiet row: the label and the other system's button side by side. */}
              <div className="inline-actions install-other-system">
                <span>{t('installOtherSystem')}</span>
                {otherActions}
              </div>
            </>
          )}
        </div>
        <div className="inline-actions" hidden={!installable}>
          {openingHelps && !installed && (
            <a
              className="ui-button ui-button--outline ui-button--md ui-color-neutral"
              href={agentLocalUrl()}
            >
              {t('openSoty')}
            </a>
          )}
          {!updatePending && (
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
