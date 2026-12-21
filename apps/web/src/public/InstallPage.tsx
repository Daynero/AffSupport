import { lazy, Suspense, useEffect, useState } from 'react';
import { InstallStepsMac } from '../components/InstallStepsMac';
import { Tabs, uiClasses } from '../components/ui/index';
import { analytics } from '../analytics/service';
import { useI18n } from '../i18n';
import { currentBrowserPlatform } from '../lib/platform';
import {
  downloadUrlForPlatform,
  loadStableReleaseManifest,
  macAppleSiliconDownloadUrl,
  type DownloadPlatform,
  type ReleaseManifestState
} from '../release-manifest';
import { PublicShell } from './PublicShell';

// The Windows picture and its steps load only for someone who opens that tab.
const WindowsInstallSteps = lazy(() => import('../components/WindowsInstallSteps'));

type System = 'mac' | 'windows';

/**
 * The open install page: the same steps the install dialog shows, and the same signed release
 * description behind the download buttons. A guest has no agent connection, so the description
 * is read here directly; when it cannot be read the steps stay and the buttons do not.
 */
export default function InstallPage() {
  const { t } = useI18n();
  const [system, setSystem] = useState<System>(() =>
    currentBrowserPlatform() === 'windows' ? 'windows' : 'mac'
  );
  const [release, setRelease] = useState<ReleaseManifestState>({
    status: 'checking',
    manifest: null
  });

  useEffect(() => {
    let active = true;
    loadStableReleaseManifest()
      .then(manifest => {
        if (active) setRelease({ status: 'ready', manifest });
      })
      .catch(() => {
        if (active) setRelease({ status: 'unavailable', manifest: null });
      });
    return () => {
      active = false;
    };
  }, []);

  const track = (target: DownloadPlatform) =>
    analytics.track('install_download_clicked', { installer_target: target });

  const macUrl = macAppleSiliconDownloadUrl(release.manifest);
  const intel = downloadUrlForPlatform(release.manifest, 'macos-x64');
  const windows = downloadUrlForPlatform(release.manifest, 'windows-x64');
  const ready = release.status === 'ready';
  const button = 'public-download';

  return (
    <PublicShell page="install">
      <section className="public-install" aria-labelledby="public-install-title">
        <div className="public-intro">
          <h1 id="public-install-title">{t('publicInstallTitle')}</h1>
          <p className="public-intro-text">{t('publicInstallSubtitle')}</p>
        </div>
        <Tabs<System>
          label={t('publicInstallTabs')}
          value={system}
          onChange={setSystem}
          panelId={id => `public-install-${id}`}
          items={[
            { id: 'mac', label: t('installMac') },
            { id: 'windows', label: t('windows') }
          ]}
        />
        <div className="public-install-panel" id={`public-install-${system}`} role="tabpanel">
          {system === 'mac' ? (
            <>
              {ready && (
                <div className="inline-actions">
                  <a
                    className={uiClasses('button', {
                      color: 'primary',
                      variant: 'solid',
                      size: 'lg',
                      className: button
                    })}
                    href={macUrl}
                    onClick={() => track('macos-arm64')}
                  >
                    {intel.available ? t('installMacApple') : t('installDownloadMac')}
                  </a>
                  {intel.available && (
                    <a
                      className={uiClasses('button', {
                        color: 'primary',
                        variant: 'solid',
                        size: 'lg',
                        className: button
                      })}
                      href={intel.url}
                      onClick={() => track('macos-x64')}
                    >
                      {t('installMacIntel')}
                    </a>
                  )}
                </div>
              )}
              <InstallStepsMac />
            </>
          ) : (
            <>
              {ready && windows.available && (
                <div className="inline-actions">
                  <a
                    className={uiClasses('button', {
                      color: 'primary',
                      variant: 'solid',
                      size: 'lg',
                      className: button
                    })}
                    href={windows.url}
                    onClick={() => track('windows-x64')}
                  >
                    {t('installDownloadWindows')}
                  </a>
                </div>
              )}
              <Suspense fallback={null}>
                <WindowsInstallSteps />
              </Suspense>
            </>
          )}
        </div>
        <p className="public-install-note">{t('publicInstallAfter')}</p>
      </section>
    </PublicShell>
  );
}
