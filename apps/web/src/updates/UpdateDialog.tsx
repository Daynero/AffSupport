import { useId, type ReactNode } from 'react';
import { Check, X } from 'lucide-react';
import { ICON_SIZE, ICON_STROKE } from '../components/icons';
import { Button, IconButton, Modal, Progress } from '../components/ui/index';
import type { AppAbility } from './app-abilities';
import { nativeUpdateReason } from './native-update-reason';
import type { UpdateButtonState } from './update-button';
import type { Os } from './update-memory';
import { useUpdateWords } from './update-words';
import './update-dialog.lazy.css';

export interface UpdateActions {
  /** The app's own updater; an installer goes through the `download` slot instead. */
  start: () => void;
  install: () => void;
  retry: () => void;
  check: () => void;
  cancel: () => void;
  defer: () => void;
}

/** What the person pressed when the window answers a press on something else. */
export interface AskedAct {
  /** The act as the person would name it. */
  text: string;
  /** Its `AppAbility`, so the list below does not repeat it. */
  id?: string;
}

const LISTED = 3;
/** Stands for the file's name while the sentence around it is translated. */
const FILE = '\u0000';

/** One window for every state of the button; what it says is the state, what it does is one act. */
export function UpdateDialog({
  state,
  os,
  installed,
  missing,
  asked,
  summary,
  file,
  checking = false,
  act,
  download,
  onLater,
  onNews,
  onClose
}: {
  state: UpdateButtonState;
  os: Os;
  installed: string | null;
  /** What this app cannot do and the offered one can, the biggest loss first. */
  missing: readonly AppAbility[];
  asked: AskedAct | null;
  /** The offered release in a line; null when the channel says nothing. */
  summary: string | null;
  /** The installer as it lies in Downloads. */
  file: string;
  /** «Перевірити ще раз» was pressed and has not answered yet. */
  checking?: boolean;
  act: UpdateActions;
  /** The link to the installer itself; `quiet` is the one beside the main button. */
  download: (label: string, quiet: boolean) => ReactNode;
  /** «Пізніше»: puts away a window that offers something. */
  onLater: () => void;
  /** Opens the news of the version the window is about; absent when there are none to show. */
  onNews?: () => void;
  onClose: () => void;
}) {
  const { t, language } = useUpdateWords();
  const sentence = (text: string) => text.charAt(0).toLocaleUpperCase(language) + text.slice(1);
  const id = useId();
  // The installer is already on the computer: its window only says how to open it.
  const offers =
    state.kind === 'available' ||
    state.kind === 'failed' ||
    (state.kind === 'ready' && state.how === 'native');
  const rest = missing.filter(ability => ability.id !== asked?.id).slice(0, LISTED);

  const version = ('version' in state && state.version) || '';
  const back = state.kind === 'available' && state.back;
  const byInstaller = state.kind === 'failed' && !state.canRetry;

  const heading = () => {
    if (asked) return t('updateWindowAsked', { action: sentence(asked.text), version });
    switch (state.kind) {
      case 'available':
        return t(back ? 'updateWindowBack' : 'releaseNoticeTitle', { version });
      case 'ready':
        return t(state.how === 'native' ? 'updateWindowReady' : 'updateWindowInstall', { version });
      case 'downloading':
        return t('updateWindowDownloading', { version });
      case 'installing':
        return state.waiting ? t('updateWindowWaiting') : t('updateWindowInstalling', { version });
      case 'failed':
        return t('updateWindowFailed');
      case 'offline':
        return t('updateButtonOffline');
      case 'latest':
        return t('updateWindowLatest');
      case 'unverified':
        return t('updateWindowVersion', { version: state.version });
    }
  };
  // A channel without a version leaves its place in the sentence empty.
  const title = heading().replace(/\s+/gu, ' ').trim();

  const main = (label: string, run: () => void, loading = false) => (
    <Button color="primary" loading={loading} onClick={run}>
      {label}
    </Button>
  );
  const primary = () => {
    switch (state.kind) {
      case 'available':
        return state.how === 'native'
          ? main(t('updateButtonUpdate'), act.start)
          : download(t(back ? 'updateActDownload' : 'updateButtonDownload'), false);
      case 'ready':
        return state.how === 'native'
          ? main(t('updateButtonRestart'), act.install)
          : main(t('appUpdateDone'), onClose);
      case 'failed':
        return byInstaller
          ? download(t('updateActDownloadApp'), false)
          : main(t('appUpdateRetry'), act.retry);
      case 'offline':
      case 'unverified':
        return main(t('updateActCheck'), act.check, checking);
      case 'downloading':
      case 'installing':
        return main(t('supportClose'), onClose);
      case 'latest':
        return main(t('appUpdateDone'), onClose);
    }
  };
  const failure = () => {
    if (byInstaller) return t('updateWindowByFile');
    if (state.kind !== 'failed') return null;
    switch (state.code) {
      case 'APP_UPDATE_DISK_FULL':
        return t('updateWindowNoSpace');
      case 'APP_UPDATE_DOWNLOAD_FAILED':
      case 'APP_UPDATE_DOWNLOAD_TIMEOUT':
        return t('updateWindowNoInternet');
      default:
        return t(nativeUpdateReason(state.code) ?? 'updateWindowTryAgain');
    }
  };
  const [beforeFile, afterFile] = t('updateWindowOpenFile', { file: FILE }).split(FILE);

  return (
    <Modal
      size="sm"
      labelledBy={id}
      onClose={offers ? onLater : onClose}
      className="update-dialog"
      // The window can open by itself: a key already on its way must not answer it.
      initialFocus=".update-dialog-heading h2"
      footer={
        <>
          {onNews && (
            <Button color="neutral" variant="ghost" className="update-dialog-news" onClick={onNews}>
              {t('updateWindowWhatsNew')}
            </Button>
          )}
          {offers && (
            <Button color="neutral" variant="ghost" onClick={onLater}>
              {t('releaseNoticeLater')}
            </Button>
          )}
          {state.kind === 'downloading' && (
            <Button color="neutral" variant="ghost" onClick={act.cancel}>
              {t('cancel')}
            </Button>
          )}
          {state.kind === 'installing' && state.canDefer && (
            <Button color="neutral" variant="ghost" onClick={act.defer}>
              {t('updateActDefer')}
            </Button>
          )}
          {state.kind === 'ready' &&
            state.how === 'installer' &&
            download(t('updateActDownloadAgain'), true)}
          {primary()}
        </>
      }
    >
      <div className="update-dialog-heading">
        <h2 id={id} tabIndex={-1}>
          {title}
        </h2>
        <IconButton label={t('supportClose')} title="" onClick={offers ? onLater : onClose}>
          <X size={ICON_SIZE} strokeWidth={ICON_STROKE} aria-hidden="true" />
        </IconButton>
      </div>

      {state.kind === 'available' && (
        <>
          {!back && installed && (
            <p className="update-dialog-version">
              {t('updateWindowYouHave', { version: installed })}
            </p>
          )}
          {back ? (
            <p>{t('updateWindowRecalled', { version: installed ?? '' })}</p>
          ) : rest.length > 0 ? (
            <Lines
              title={t(asked ? 'updateWindowMissingToo' : 'updateWindowMissing')}
              lines={rest.map(ability => sentence(ability[language]))}
              lost
            />
          ) : (
            !asked && summary && <Lines lines={[summary]} />
          )}
        </>
      )}
      {state.kind === 'latest' && (
        <>
          <p className="update-dialog-version">Soty {state.version}</p>
          {summary && !onNews && <Lines title={t('updateWindowWhatsNew')} lines={[summary]} />}
        </>
      )}
      {state.kind === 'unverified' && <p>{t('updateWindowUnverified')}</p>}
      {state.kind === 'downloading' && (
        <Progress value={(state.fraction ?? 0) * 100} label={title} size="md" />
      )}
      {state.kind === 'installing' && (
        <p>{t(state.waiting ? 'updateWindowWaitingBody' : 'updateWindowInstallingBody')}</p>
      )}
      {state.kind === 'ready' && state.how === 'native' && <p>{t('updateWindowReadyBody')}</p>}
      {state.kind === 'ready' && state.how === 'installer' && (
        <ol className="update-dialog-steps">
          {os === 'macos' && <li>{t('updateWindowMacQuit')}</li>}
          {os === 'windows' && state.quitFirst && <li>{t('updateWindowWindowsQuit')}</li>}
          <li>
            {beforeFile}
            <b>{file}</b>
            {afterFile}
          </li>
          {os === 'macos' ? (
            <li>{t('updateWindowMacReplace')}</li>
          ) : (
            <li>
              {t('updateWindowWindowsRun')}
              <img
                className="update-dialog-figure"
                src={`/install/windows-smartscreen-${language === 'uk' ? 'uk' : 'en'}.svg`}
                alt={t('installWindowsImageAlt')}
              />
            </li>
          )}
        </ol>
      )}
      {state.kind === 'failed' && <p>{failure()}</p>}
      {state.kind === 'offline' && (
        <>
          <p>{t(os === 'macos' ? 'updateWindowOpenMac' : 'updateWindowOpenWindows')}</p>
          {state.version && (
            <p className="update-dialog-version">
              {t('updateWindowWas', { version: state.version })}
            </p>
          )}
        </>
      )}
    </Modal>
  );
}

function Lines({
  title,
  lines,
  lost = false
}: {
  title?: string;
  lines: readonly string[];
  /** What the app lacks rather than what it brings. */
  lost?: boolean;
}) {
  const Icon = lost ? X : Check;
  return (
    <div className="update-dialog-lines" data-lost={lost || undefined}>
      {title && <h3>{title}</h3>}
      <ul>
        {lines.map(line => (
          <li key={line}>
            <Icon size={ICON_SIZE} strokeWidth={ICON_STROKE} aria-hidden="true" />
            <span>{line}</span>
          </li>
        ))}
      </ul>
    </div>
  );
}
