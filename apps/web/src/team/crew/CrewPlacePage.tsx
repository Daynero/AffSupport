import '../../styles/crew-people.lazy.css';
import { useEffect, useState } from 'react';
import { readCrewPlaceHint } from '../../api/crew-people';
import { askForAccountChoice } from '../../auth/account-choice';
import { useAuth } from '../../auth/AuthContext';
import { Card } from '../../components/Card';
import { LanguageSwitch } from '../../components/LanguageSwitch';
import { SotyLoader } from '../../components/SotyLoader';
import { SotyLogo } from '../../components/SotyLogo';
import { ToastProvider } from '../../components/toast';
import { Alert, Button } from '../../components/ui/index';
import { useI18n } from '../../i18n';
import { navigateTo } from '../../lib/navigation';
import { CREW_PLACE_PATH } from '../../lib/redirects';
import { crewAsks } from '../inserts/givenStore';
import { CrewAskAnswer } from './CrewAskAnswer';
import { crewPlaceOf } from './place-link';

/** Google refuses a sign-in inside the browser an app opens its links in. */
const IN_APP_BROWSER = /Telegram|Instagram|FBAN|FBAV|FB_IAB/u;

/** The page a lead's link opens (101): whose it is before the sign-in, yes or no after it. */
export default function CrewPlacePage({ signedIn }: { signedIn: boolean }) {
  return (
    <ToastProvider>
      <CrewPlace signedIn={signedIn} />
    </ToastProvider>
  );
}

function CrewPlace({ signedIn }: { signedIn: boolean }) {
  const { t } = useI18n();
  const { user, error, signInWithGoogle, signInWithBetaFixture, signOut } = useAuth();
  const id = crewPlaceOf(location.search);
  /** undefined: not read yet; null: the link asks nobody any more. */
  const [hint, setHint] = useState<string | null | undefined>(id ? undefined : null);
  const [failed, setFailed] = useState(false);
  const [attempt, setAttempt] = useState(0);
  const [leaving, setLeaving] = useState(false);
  const asks = crewAsks.use(signedIn ? 'mine' : '').value;
  const ask = signedIn ? asks?.find(one => one.id === id) : undefined;

  useEffect(() => {
    document.title = `${t('crewPlaceInvited')} — Soty`;
  }, [t]);

  useEffect(() => {
    if (!id) return;
    const controller = new AbortController();
    setFailed(false);
    readCrewPlaceHint(id, controller.signal)
      .then(setHint)
      .catch(() => {
        if (!controller.signal.aborted) setFailed(true);
      });
    return () => controller.abort();
  }, [attempt, id]);

  const returnPath = `${CREW_PLACE_PATH}?place=${id ?? ''}`;
  const beta = import.meta.env.VITE_APP_ENVIRONMENT === 'beta';

  const body = () => {
    if (failed)
      return (
        <Alert
          color="error"
          live="alert"
          action={
            <Button size="sm" variant="secondary" onClick={() => setAttempt(n => n + 1)}>
              {t('retry')}
            </Button>
          }
        >
          {t('teamInvitationLoadFailed')}
        </Alert>
      );
    if (ask) return <CrewAskAnswer ask={ask} title="h1" onAnswered={() => navigateTo('/team')} />;
    if (hint === undefined || (signedIn && asks === undefined)) return <SotyLoader size={26} />;
    if (hint === null)
      return (
        <>
          <h1>{t('teamInvitationLinkClosed')}</h1>
          <Button variant="secondary" onClick={() => navigateTo('/')}>
            Soty
          </Button>
        </>
      );
    if (signedIn)
      return (
        <>
          <h1>{t('crewPlaceFor', { email: hint })}</h1>
          <p>{t('teamInvitationOtherAccount', { email: user?.email ?? '' })}</p>
          <Button
            loading={leaving}
            onClick={() => {
              setLeaving(true);
              askForAccountChoice();
              // The address keeps the place, so the sign-in comes back to it.
              void signOut().finally(() => setLeaving(false));
            }}
          >
            {t('teamInvitationChangeAccount')}
          </Button>
        </>
      );
    return (
      <>
        <h1>{t('crewPlaceInvited')}</h1>
        <p>{t('crewPlaceFor', { email: hint })}</p>
        {error && (
          <Alert color="error" live="alert">
            {t(error === 'network' ? 'authNetworkError' : 'oauthError')}
          </Alert>
        )}
        {IN_APP_BROWSER.test(navigator.userAgent) ? (
          <Alert color="neutral" variant="subtle" live="status">
            {t('crewPlaceBrowser')}
          </Alert>
        ) : beta ? (
          (['owner', 'member', 'visitor'] as const).map(fixture => (
            <Button
              key={fixture}
              variant="secondary"
              onClick={() => void signInWithBetaFixture(fixture)}
            >
              {fixture}
            </Button>
          ))
        ) : (
          // Raw on purpose, as on the sign-in page: the button is drawn to Google's brand rules.
          <button
            type="button"
            className="google-sign-in"
            onClick={() => void signInWithGoogle(returnPath)}
          >
            <span className="google-logo" aria-hidden="true">
              <img src="/google-g-logo.svg" alt="" width="20" height="20" />
            </span>
            <span>{t('continueGoogle')}</span>
          </button>
        )}
      </>
    );
  };

  return (
    <main className="login-page crew-place">
      <header className="login-topbar">
        <div className="login-brand">
          <SotyLogo name="Soty" />
        </div>
        <div className="topbar-cluster">
          <LanguageSwitch />
        </div>
      </header>
      <Card className="login-card">{body()}</Card>
    </main>
  );
}
