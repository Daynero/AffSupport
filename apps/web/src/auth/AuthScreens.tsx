import { useCallback, useEffect, useId, useRef, useState } from 'react';
import type { Session } from '@supabase/supabase-js';
import { useAuth } from './AuthContext';
import { publicConfig } from '../lib/config';
import { clearReturnPath, loginUrl, safeReturnPath, takeReturnPath } from '../lib/redirects';
import {
  HANDOFF_PATH,
  allowedHandoffReturn,
  asksForOwnSession,
  asksToChooseAccount,
  handoffDeliveryUrl,
  handoffSearchAfterChoice,
  handoffTicketUrl,
  safeNext,
  sessionHandoffOrigin,
  takeDeliveredSession
} from './session-handoff';
import { forgetGoogleSignIn } from './google-sign-in';
import { confirmSessionAlive } from './session-liveness';
import { requestHandoffTicket } from './session-handoff-ticket';
import { internalLink, navigateTo } from '../lib/navigation';
import { useI18n, type Language } from '../i18n';
import { Card } from '../components/Card';
import { Modal } from '../components/Modal';
import { SotyLoader } from '../components/SotyLoader';
// Migrated screen: the inventory's button, reached past the legacy shim (021).
import { Button, Checkbox, SegmentedControl } from '../components/ui/index';
import { Alert, Empty } from '../components/ui/index';
import { SotyLogo, SotyMark } from '../components/SotyLogo';
import { LanguageSwitch } from '../components/LanguageSwitch';
import { EnvironmentBadge } from '../components/EnvironmentBadge';
import { analytics } from '../analytics/service';
import { LoginPromoField } from './LoginPromoField';

export function AuthLoadingScreen({ callback = false }: { callback?: boolean }) {
  const { t } = useI18n();
  return (
    <main className="auth-state-screen" role="status" aria-live="polite">
      <div className="auth-state-brand">
        <SotyMark size={34} />
        <SotyLoader size={26} />
      </div>
      <p>{t(callback ? 'callbackWorking' : 'authChecking')}</p>
    </main>
  );
}

export function ConfigErrorScreen() {
  const { t } = useI18n();
  return (
    <main className="auth-state-screen auth-error-screen" role="status" aria-live="polite">
      <Empty
        size="lg"
        icon={<SotyMark size={42} />}
        title={t('authConfigTitle')}
        description={t('authConfigBody')}
        action={<small>{t('authConfigHint')}</small>}
      />
    </main>
  );
}

function queryErrorMessage(t: ReturnType<typeof useI18n>['t']) {
  const code = new URLSearchParams(location.search).get('error');
  if (!code) return null;
  return t(code === 'access_denied' || code === 'cancelled' ? 'oauthCancelled' : 'callbackError');
}

export function LoginPage() {
  const { status, error, signInWithGoogle, signInWithBetaFixture } = useAuth();
  const [betaFixture, setBetaFixture] = useState<'owner' | 'member' | 'visitor' | null>(null);
  const { t } = useI18n();
  const returnPath = safeReturnPath(new URLSearchParams(location.search).get('returnTo'));
  const queryError = queryErrorMessage(t);

  useEffect(() => {
    document.title = `${t('loginHeading')} — Soty`;
  }, [t]);

  useEffect(() => {
    if (status === 'authenticated') navigateTo(returnPath, true);
  }, [returnPath, status]);

  if (status === 'initializing' || status === 'signing-out' || status === 'authenticated')
    return <AuthLoadingScreen />;
  if (!publicConfig.ok || error === 'configuration') return <ConfigErrorScreen />;

  const message =
    queryError ||
    (error === 'beta_auth'
      ? t('loginBetaError')
      : error === 'oauth'
        ? t('oauthError')
        : error === 'network'
          ? t('authNetworkError')
          : error === 'callback'
            ? t('callbackError')
            : null);
  const authenticating = status === 'authenticating';
  const beta = import.meta.env.VITE_APP_ENVIRONMENT === 'beta';

  return (
    <main className="login-page">
      <div className="login-accent accent-one" aria-hidden="true" />
      <div className="login-accent accent-two" aria-hidden="true" />
      <header className="login-topbar">
        {/* The build's badge beside the mark it qualifies, as the app's bar has it (070, 9k):
            the floating copy stood alone at the top centre of a wide window. */}
        <div className="login-brand">
          <SotyLogo name="Soty" />
          <EnvironmentBadge placement="bar" />
        </div>
        <div className="topbar-cluster">
          <LanguageSwitch />
        </div>
      </header>
      <Card className="login-card" aria-labelledby="login-heading">
        <div className="login-copy">
          <h1 id="login-heading">{t('loginHeading')}</h1>
          <p>{t('loginDescription')}</p>
        </div>
        <p className="login-pitch">{t('loginSupportPitch')}</p>
        {message && (
          <Alert color="error" live="alert">
            {message}
          </Alert>
        )}
        {/* Raw on purpose (070 T038): Google's sign-in button is drawn to Google's brand rules —
            its white plate, its "G", its type — not to this product's buttons. */}
        <button
          type="button"
          className={`google-sign-in ${authenticating ? 'is-loading' : ''}`}
          disabled={authenticating}
          onClick={() => void signInWithGoogle(returnPath)}
        >
          <span className="google-logo" aria-hidden="true">
            <img src="/google-g-logo.svg" alt="" width="20" height="20" />
          </span>
          <span>{authenticating && !betaFixture ? t('oauthLoading') : t('continueGoogle')}</span>
          {authenticating && !betaFixture && (
            <span className="google-button-loader" aria-hidden="true">
              <SotyLoader size={20} />
            </span>
          )}
        </button>
        <LoginPromoField />
        {beta && (
          <div className="login-fixtures">
            {(['owner', 'member', 'visitor'] as const).map(fixture => (
              <Button
                key={fixture}
                color="neutral"
                variant="outline"
                size="lg"
                block
                disabled={authenticating}
                loading={authenticating && betaFixture === fixture}
                onClick={() => {
                  setBetaFixture(fixture);
                  void signInWithBetaFixture(fixture);
                }}
              >
                {t(
                  fixture === 'visitor'
                    ? 'loginBetaVisitor'
                    : fixture === 'owner'
                      ? 'loginBetaOwner'
                      : 'loginBetaMember'
                )}
              </Button>
            ))}
          </div>
        )}
        <p className="login-legal">
          {t('loginFooterPrefix')}
          <a href="/terms" onClick={event => internalLink(event, '/terms')}>
            {t('termsAgreementLink')}
          </a>
          {t('loginFooterJoin')}
          <a href="/privacy" onClick={event => internalLink(event, '/privacy')}>
            {t('privacyAgreementLink')}
          </a>
          .
        </p>
        <p className="login-about">
          <a href="/" onClick={event => internalLink(event, '/')}>
            {t('publicLoginAbout')}
          </a>
        </p>
      </Card>
    </main>
  );
}

const callbackExchanges = new Map<string, Promise<void>>();

export function exchangeOAuthCodeOnce(code: string, exchange: (code: string) => Promise<void>) {
  const existing = callbackExchanges.get(code);
  if (existing) return existing;
  const pending = exchange(code);
  callbackExchanges.set(code, pending);
  return pending;
}

export function AuthCallbackPage() {
  const { completeOAuthCallback } = useAuth();
  const started = useRef(false);

  useEffect(() => {
    if (started.current) return;
    started.current = true;
    const params = new URLSearchParams(location.search);
    const providerError = params.get('error');
    const code = params.get('code');
    if (providerError || !code) {
      clearReturnPath();
      forgetGoogleSignIn();
      navigateTo(
        `/login?error=${providerError === 'access_denied' ? 'access_denied' : 'callback'}`,
        true
      );
      return;
    }
    const state = params.get('state');
    void exchangeOAuthCodeOnce(code, value => completeOAuthCallback(value, state))
      .then(() => navigateTo(takeReturnPath(), true))
      .catch(() => {
        clearReturnPath();
        navigateTo('/login?error=callback', true);
      });
  }, [completeOAuthCallback]);

  return <AuthLoadingScreen callback />;
}

/**
 * `/auth/handoff` — the same path on both origins, playing whichever half of the
 * exchange belongs to the origin it is loaded on (see auth/session-handoff).
 */
export function AuthHandoffPage() {
  return sessionHandoffOrigin() ? <HandoffArrival /> : <HandoffDeparture />;
}

/** The Agent's copy of the app, installing the session the website sent back. */
function HandoffArrival() {
  const { adoptHandedOverSession, adoptHandoffTicket } = useAuth();
  const started = useRef(false);

  useEffect(() => {
    if (started.current) return;
    started.current = true;
    const delivered = takeDeliveredSession();
    // No session in the fragment means the website had none to give. The sign-in
    // screen here sends the user back to sign in there, deliberately this time.
    if (!delivered) {
      navigateTo(loginUrl('/'), true);
      return;
    }
    // A ticket becomes this app's own session; a pair is the website's session,
    // copied — what a website older than the ticket still sends.
    void (
      'ticket' in delivered
        ? adoptHandoffTicket(delivered.ticket)
        : adoptHandedOverSession(delivered.accessToken, delivered.refreshToken)
    )
      .then(() => navigateTo(delivered.next, true))
      .catch(() => navigateTo('/login?error=callback', true));
  }, [adoptHandedOverSession, adoptHandoffTicket]);

  return <AuthLoadingScreen callback />;
}

type DeliverableSession = Pick<Session, 'access_token' | 'refresh_token'>;

/** The website, answering this installation's Agent origin with a sign-in. */
function HandoffDeparture() {
  const { status, session, user, signOut } = useAuth();
  const { t } = useI18n();
  const sent = useRef(false);
  // The person chose another account; the sign-out that follows is theirs.
  const leaving = useRef(false);
  // The server said the session this page held is gone. The auth context learns
  // the same thing from the session library, a moment before or after.
  const [dropped, setDropped] = useState(false);
  // A live session waiting for the person to say it is the account they want.
  const [offered, setOffered] = useState<DeliverableSession | null>(null);
  const query = new URLSearchParams(location.search);
  const returnTo = allowedHandoffReturn(query.get('returnTo'));
  const next = safeNext(query.get('next'));
  const ownSession = asksForOwnSession(query);
  const chooseAccount = asksToChooseAccount(query);

  const deliver = useCallback(
    (live: DeliverableSession) => {
      if (!returnTo) return;
      const lendThisSession = () => location.assign(handoffDeliveryUrl(returnTo, live, next));
      // An app that can take a ticket gets a session of its own. Lending this
      // one is what is left when no ticket can be had — an older app, or the
      // ticket service out of reach — and is never worse than it was.
      if (!ownSession) {
        lendThisSession();
        return;
      }
      void requestHandoffTicket().then(ticket => {
        if (ticket) location.assign(handoffTicketUrl(returnTo, ticket, next));
        else lendThisSession();
      });
    },
    [next, ownSession, returnTo]
  );

  useEffect(() => {
    if (sent.current) return;
    // An unrecognised returnTo is never repaired into a working one: it decides
    // who receives a live session.
    if (!returnTo) {
      sent.current = true;
      navigateTo('/', true);
      return;
    }
    if (status === 'initializing' || status === 'authenticating' || status === 'signing-out')
      return;
    // The sign-out the person asked for did not happen; offer the choice again.
    if (status === 'error') leaving.current = false;
    // Still the session being left — dropped by the server, or by the person's
    // own choice — in a context that has not caught up yet: wait for it rather
    // than ask again or sign in over a page that looks signed in.
    if (session && (dropped || leaving.current)) return;
    sent.current = true;
    if (session) {
      // Asked first: a session the server has already forgotten cannot be
      // installed, and handing it over sent the app to "could not finish signing
      // you in" on every attempt, with this page ready to hand it over again.
      void confirmSessionAlive().then(liveness => {
        if (liveness.state === 'gone') {
          // Run again, whichever of the two — this answer or the auth context's
          // — arrives second, and take the sign-in path below.
          sent.current = false;
          setDropped(true);
          return;
        }
        // The check may have refreshed the pair; hand over the one that is current.
        const live = liveness.state === 'alive' ? liveness.session : session;
        if (chooseAccount) setOffered(live);
        else deliver(live);
      });
      return;
    }
    // Nothing to hand over yet: sign in here, then this page runs again and
    // does. Signing in is choosing the account, so the question is not repeated.
    navigateTo(loginUrl(`${HANDOFF_PATH}${handoffSearchAfterChoice(location.search)}`), true);
  }, [chooseAccount, deliver, dropped, returnTo, session, status]);

  if (offered) {
    const account = user?.email ?? '';
    return (
      <main className="auth-state-screen" role="status" aria-live="polite">
        <Empty
          size="lg"
          icon={<SotyMark size={42} />}
          title={t('handoffChooseTitle')}
          description={t('handoffChooseBody', { account })}
          action={
            <div className="inline-actions">
              <Button
                color="primary"
                onClick={() => {
                  setOffered(null);
                  deliver(offered);
                }}
              >
                {t('handoffContinue')}
              </Button>
              <Button
                color="neutral"
                variant="outline"
                onClick={() => {
                  // The effect signs in once the session is gone.
                  leaving.current = true;
                  sent.current = false;
                  setOffered(null);
                  void signOut();
                }}
              >
                {t('handoffOtherAccount')}
              </Button>
            </div>
          }
        />
      </main>
    );
  }
  return <AuthLoadingScreen callback />;
}

const RECOVERY_RETRY_MIN_MS = 10_000;
const RECOVERY_RETRY_MAX_MS = 2 * 60_000;

export function AuthRecoveryScreen() {
  const { error, refreshProfile, signOut } = useAuth();
  const { t } = useI18n();
  // The network or the server came back: the page the person was opening opens without a press.
  useEffect(() => {
    if (error === 'session' || error === 'signout') return;
    let active = true;
    let tries = 0;
    let timer: number | undefined;
    const next = () => {
      const pause = Math.min(RECOVERY_RETRY_MAX_MS, RECOVERY_RETRY_MIN_MS * 2 ** tries);
      tries += 1;
      // Spread, so pages that lost the server together do not return together.
      timer = window.setTimeout(() => void ask(), pause * (1 + Math.random() / 2));
    };
    const ask = async () => {
      window.clearTimeout(timer);
      if (document.visibilityState !== 'hidden') {
        try {
          await refreshProfile({ quiet: true });
        } catch {
          /* The screen already says so; ask again later. */
        }
      }
      if (active) next();
    };
    const online = () => {
      tries = 0;
      window.clearTimeout(timer);
      timer = window.setTimeout(() => void ask(), 500 + Math.random() * 1_500);
    };
    next();
    window.addEventListener('online', online);
    return () => {
      active = false;
      window.clearTimeout(timer);
      window.removeEventListener('online', online);
    };
  }, [error, refreshProfile]);
  const message =
    error === 'network'
      ? t('authNetworkError')
      : error === 'session'
        ? t('sessionExpired')
        : error === 'signout'
          ? t('signOutError')
          : t('profileError');
  return (
    <main className="auth-state-screen auth-error-screen">
      <Empty
        size="lg"
        icon={<SotyMark size={42} />}
        title={message}
        description={t('authRecoveryBody')}
        action={
          <div className="inline-actions">
            {error !== 'session' && (
              <Button color="primary" onClick={() => void refreshProfile()}>
                {t('retry')}
              </Button>
            )}
            <Button color="neutral" variant="outline" onClick={() => void signOut()}>
              {t('signOut')}
            </Button>
          </div>
        }
      />
    </main>
  );
}

export function BlockedAccountScreen({ deleted = false }: { deleted?: boolean }) {
  const { signOut, status } = useAuth();
  const { t } = useI18n();
  return (
    <main className="auth-state-screen auth-error-screen blocked-screen">
      <Empty
        size="lg"
        icon={<SotyMark size={42} />}
        title={t(deleted ? 'deletedAccountTitle' : 'blockedAccountTitle')}
        description={t(deleted ? 'deletedAccountBody' : 'blockedAccountBody')}
        action={
          <Button color="primary" loading={status === 'signing-out'} onClick={() => void signOut()}>
            {t('signOut')}
          </Button>
        }
      />
    </main>
  );
}

export function ProfileOnboarding() {
  const { profile, updateProfile } = useAuth();
  const { language, setLanguage, t } = useI18n();
  const [marketing, setMarketing] = useState(false);
  const [saving, setSaving] = useState(false);
  const [failed, setFailed] = useState(false);
  const titleId = useId();

  if (!profile || profile.onboarding_completed) return null;

  const save = async () => {
    if (saving) return;
    setSaving(true);
    setFailed(false);
    try {
      await updateProfile({
        language,
        marketing_consent: marketing,
        onboarding_completed: true
      });
      if (marketing !== profile.marketing_consent)
        analytics.track('marketing_consent_changed', { marketing_consent: marketing });
    } catch {
      setFailed(true);
    } finally {
      setSaving(false);
    }
  };

  return (
    <Modal className="onboarding-modal" labelledBy={titleId} initialFocus=".ui-color-primary">
      <SotyMark size={40} />
      <div>
        <h2 id={titleId}>{t('welcomeTitle')}</h2>
        <p>{t('welcomeLine')}</p>
      </div>
      {/* intro video (094 YouTubePlayer) mounts here when an id exists */}
      <ol className="onboarding-steps">
        <li>{t('welcomeStep1')}</li>
        <li>{t('welcomeStep2')}</li>
        <li>{t('welcomeStep3')}</li>
      </ol>
      <fieldset>
        <legend>{t('chooseLanguage')}</legend>
        {/* A choice of two where one is always chosen — the inventory's segmented
            control, as the header and the account page spell the same choice. */}
        <SegmentedControl<Language>
          className="onboarding-language"
          label={t('chooseLanguage')}
          value={language}
          onChange={setLanguage}
          options={[
            { value: 'uk', label: 'Українська' },
            { value: 'en', label: 'English' }
          ]}
        />
      </fieldset>
      <div className="onboarding-consent">
        <Checkbox checked={marketing} onChange={setMarketing} label={t('marketingConsent')} />
        <small>{t('marketingOptional')}</small>
      </div>
      {failed && (
        <Alert color="error" live="alert">
          {t('profileError')}
        </Alert>
      )}
      <Button variant="primary" loading={saving} onClick={() => void save()}>
        {saving ? t('saving') : t('welcomeStart')}
      </Button>
    </Modal>
  );
}
