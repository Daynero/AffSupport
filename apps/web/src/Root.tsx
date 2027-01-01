import { lazy, Suspense, useEffect, useRef, useState } from 'react';
import { I18nProvider } from 'react-aria-components/I18nProvider';
import { UNSAFE_PortalProvider } from 'react-aria/PortalProvider';
import { AuthProvider, useAuth } from './auth/AuthContext';
import { EnvironmentBadge } from './components/EnvironmentBadge';
import {
  AuthCallbackPage,
  AuthHandoffPage,
  AuthLoadingScreen,
  AuthRecoveryScreen,
  BlockedAccountScreen,
  ConfigErrorScreen,
  LoginPage
} from './auth/AuthScreens';
import {
  HANDOFF_PATH,
  claimHandoffAttempt,
  handoffRequestUrl,
  leaveForWebsite,
  sessionHandoffOrigin
} from './auth/session-handoff';
import { DRIVE_OAUTH_CALLBACK_PATH, DriveOAuthForwardPage } from './auth/DriveOAuthForward';
import { META_CONNECT_PATH } from './team/uploads/connect-fragment';
import { CREW_PLACE_PATH, loginUrl } from './lib/redirects';
import { navigateTo, useBrowserRoute } from './lib/navigation';
import { installAutoCrossfade } from './lib/auto-crossfade';
import { popupHost } from './lib/layerHost';
import { installPointerGlow } from './lib/pointer-glow';
import { useI18n } from './i18n';
import { afterSignIn } from './auth/promo-after-sign-in';

const ProtectedSoty = lazy(() => import('./ProtectedSoty'));

/*
 * A space opened by its address (092, FR-004): its code levels load side by side, not one after
 * another (team/directEntryCode.ts). Dynamic only: nothing joins this chunk.
 */
if (typeof window !== 'undefined' && /^\/team\/[^/]/u.test(window.location.pathname))
  void import('./team/directEntryCode')
    .then(module => module.loadSpaceCode(window.location.pathname))
    .catch(() => {
      /* The lazy components ask again, and own the recovery when a chunk will not load. */
    });

/*
 * The open pages (093, W2): each is a chunk of its own, so a signed-in visitor never loads them.
 * The home page starts loading here, at module level and before the first render, when the
 * address is `/` and no session is stored: it is shown only once the session check has answered,
 * and waiting for that would add a round trip to what a guest sees first. The two pages beside
 * it are asked for by the first render itself.
 */
const PublicHomePage = lazy(() => import('./PublicHomePage'));
const PricingPage = lazy(() => import('./public/PricingPage'));
const InstallPage = lazy(() => import('./public/InstallPage'));

/** The auth library keeps a session under `sb-<project>-auth-token` (lib/supabase.ts). */
function sessionStored(): boolean {
  try {
    return Object.keys(localStorage).some(key => key.endsWith('-auth-token'));
  } catch {
    return false;
  }
}

if (typeof window !== 'undefined' && window.location.pathname === '/' && !sessionStored())
  void import('./PublicHomePage');

/**
 * The inventory's demo surface (021). Development only: `import.meta.env.DEV`
 * is a compile-time constant, so the whole branch — and the module behind it —
 * is dropped from a production bundle rather than merely unreachable in it.
 */
const DesignSystemPage = import.meta.env.DEV ? lazy(() => import('./dev/DesignSystemPage')) : null;
/**
 * Navigation prototypes on mock data. Development only, by the same compile-time
 * constant: a production bundle carries neither the route nor the module.
 */
const NavPrototypesPage = import.meta.env.DEV
  ? lazy(() => import('./dev/nav/NavPrototypesPage'))
  : null;
/** The update button's clickable mock (098): dev only, for the same reason. */
const UpdateMockPage = import.meta.env.DEV
  ? lazy(() => import('./dev/update/UpdateMockPage'))
  : null;
/** The clickable mock of a space opened as a folder: dev only, for the same reason. */
const SpaceFolderMockPage = import.meta.env.DEV
  ? lazy(() => import('./dev/space-folder/SpaceFolderMockPage'))
  : null;
/** The release's news without a session: dev only, for the same reason. */
const WhatsNewDemoPage = import.meta.env.DEV
  ? lazy(() => import('./dev/whats-new/WhatsNewDemoPage'))
  : null;
const MetaConnectPage = lazy(() =>
  import('./team/uploads/MetaConnectPage').then(module => ({ default: module.MetaConnectPage }))
);
const CrewPlacePage = lazy(() => import('./team/crew/CrewPlacePage'));
const PrivacyPage = lazy(() =>
  import('./pages/LegalPages').then(module => ({ default: module.PrivacyPage }))
);
const TermsPage = lazy(() =>
  import('./pages/LegalPages').then(module => ({ default: module.TermsPage }))
);
const DataDeletionPage = lazy(() =>
  import('./pages/LegalPages').then(module => ({ default: module.DataDeletionPage }))
);

/**
 * The decorative backdrop, loaded after the application is usable.
 *
 * It is a full-viewport SVG field with a pointer-driven animation and it is
 * purely decoration: nothing about the product stops working without it. Having
 * it in the entry bundle meant every user waited for it before the first screen
 * could render, including a user who came to compress one file and leave.
 *
 * No Suspense fallback, because there is nothing to wait for — the page is
 * complete without it and it fades in when it arrives.
 */
const HoneycombField = lazy(() =>
  import('./components/HoneycombField').then(module => ({ default: module.HoneycombField }))
);

export default function Root() {
  /*
   * The library's locale, tied to the product's own (024).
   *
   * Dates, week starts, number formats and the words inside a calendar's
   * announcements all come from here. Without it React Aria reads the browser's
   * locale, which is how a Ukrainian interface came to draw a week that starts
   * on Sunday.
   */
  const { language } = useI18n();
  return (
    <I18nProvider locale={language === 'uk' ? 'uk-UA' : 'en-GB'}>
      {/* The library's own menus, lists and tips go where the product's layers go. */}
      <UNSAFE_PortalProvider getContainer={popupHost}>
        <AuthProvider>
          <Suspense fallback={null}>
            <HoneycombField />
          </Suspense>
          <EnvironmentBadge />
          <Routes />
        </AuthProvider>
      </UNSAFE_PortalProvider>
    </I18nProvider>
  );
}

function Routes() {
  const route = useBrowserRoute();
  useEffect(installPointerGlow, []);
  useEffect(installAutoCrossfade, []);
  const path = new URL(route, location.origin).pathname;
  const auth = useAuth();
  const signedInUser =
    auth.status === 'authenticated' && auth.profile?.account_status === 'active'
      ? (auth.session?.user.id ?? null)
      : null;
  // Once for each sign-in: the code the person brought is activated, the source is recorded.
  useEffect(() => {
    if (signedInUser) void afterSignIn();
  }, [signedInUser]);

  if (path === '/privacy')
    return (
      <Suspense fallback={<LegalLoadingScreen />}>
        <PrivacyPage />
      </Suspense>
    );
  if (path === '/terms')
    return (
      <Suspense fallback={<LegalLoadingScreen />}>
        <TermsPage />
      </Suspense>
    );
  if (path === '/data-deletion')
    return (
      <Suspense fallback={<LegalLoadingScreen />}>
        <DataDeletionPage />
      </Suspense>
    );
  if (path === '/pricing')
    return (
      <Suspense fallback={<PublicLoadingScreen />}>
        <PricingPage />
      </Suspense>
    );
  if (path === '/install')
    return (
      <Suspense fallback={<PublicLoadingScreen />}>
        <InstallPage />
      </Suspense>
    );
  if (path === '/design' && DesignSystemPage) {
    return (
      <Suspense fallback={<AuthLoadingScreen />}>
        <DesignSystemPage />
      </Suspense>
    );
  }
  if ((path === '/design/nav' || path.startsWith('/design/nav-')) && NavPrototypesPage) {
    return (
      <Suspense fallback={<AuthLoadingScreen />}>
        <NavPrototypesPage />
      </Suspense>
    );
  }
  if (path === '/design/update' && UpdateMockPage) {
    return (
      <Suspense fallback={<AuthLoadingScreen />}>
        <UpdateMockPage />
      </Suspense>
    );
  }
  if (path === '/design/space-folder' && SpaceFolderMockPage) {
    return (
      <Suspense fallback={<AuthLoadingScreen />}>
        <SpaceFolderMockPage />
      </Suspense>
    );
  }
  if (path === '/design/whats-new' && WhatsNewDemoPage) {
    return (
      <Suspense fallback={<AuthLoadingScreen />}>
        <WhatsNewDemoPage />
      </Suspense>
    );
  }
  // Opened in a social's own browser, without a Soty session.
  if (path === META_CONNECT_PATH)
    return (
      <Suspense fallback={<AuthLoadingScreen />}>
        <MetaConnectPage />
      </Suspense>
    );
  if (path === '/auth/callback') return <AuthCallbackPage />;
  if (path === DRIVE_OAUTH_CALLBACK_PATH) return <DriveOAuthForwardPage />;
  if (path === HANDOFF_PATH) return <AuthHandoffPage />;
  if (path === '/login') return <LoginPage />;

  const decision = protectedRouteDecision({
    status: auth.status,
    hasSession: Boolean(auth.session),
    hasProfile: Boolean(auth.profile),
    accountStatus: auth.profile?.account_status ?? null,
    configurationError: auth.error === 'configuration'
  });
  if (decision === 'loading') return <AuthLoadingScreen />;
  // The link into a team says whose it is before it asks to sign in.
  if (path === CREW_PLACE_PATH && (decision === 'login' || decision === 'allow'))
    return (
      <Suspense fallback={<AuthLoadingScreen />}>
        <CrewPlacePage signedIn={decision === 'allow'} />
      </Suspense>
    );
  // In the Agent's copy of the app, a missing session is usually a session that
  // simply lives on the other origin. Ask for it before showing anything that
  // looks like "sign in again"; the marketing page below is the website's job.
  if (decision === 'login' && sessionHandoffOrigin()) return <AskWebsiteForSession route={route} />;
  if (path === '/' && (decision === 'configuration-error' || decision === 'login'))
    return (
      <Suspense fallback={<PublicLoadingScreen />}>
        <PublicHomePage />
      </Suspense>
    );
  if (decision === 'configuration-error') return <ConfigErrorScreen />;
  if (decision === 'recovery') return <AuthRecoveryScreen />;
  if (decision === 'login') return <RedirectToLogin route={route} />;
  if (decision === 'blocked') return <BlockedAccountScreen />;
  if (decision === 'deleted') return <BlockedAccountScreen deleted />;

  return (
    <Suspense fallback={<AuthLoadingScreen />}>
      <ProtectedSoty path={path} route={route} />
    </Suspense>
  );
}

/** The open pages' stand-in while their chunk loads: the page's own height, no jump. */
function PublicLoadingScreen() {
  return (
    <div className="public-home">
      <AuthLoadingScreen />
    </div>
  );
}

function LegalLoadingScreen() {
  return (
    <div className="legal-page">
      <AuthLoadingScreen />
    </div>
  );
}

function RedirectToLogin({ route }: { route: string }) {
  useEffect(() => navigateTo(loginUrl(route), true), [route]);
  return <AuthLoadingScreen />;
}

/**
 * Leaves for the website to fetch a session, or gives up and shows sign-in.
 *
 * The claim is made in an effect rather than during render: it is a counter, and
 * a render may happen twice.
 */
function AskWebsiteForSession({ route }: { route: string }) {
  const [asking, setAsking] = useState(true);
  const started = useRef(false);
  useEffect(() => {
    if (started.current) return;
    started.current = true;
    const url = handoffRequestUrl(route);
    if (url && claimHandoffAttempt()) leaveForWebsite(url);
    else setAsking(false);
  }, [route]);
  return asking ? <AuthLoadingScreen /> : <RedirectToLogin route={route} />;
}

// Tool-path classification (routeKind) lives in lib/tool-registry.ts. Root must
// not import the registry: it would pull every tool page into the eager entry
// chunk, defeating the lazy ProtectedSoty split above.

export function protectedRouteDecision(input: {
  status: ReturnType<typeof useAuth>['status'];
  hasSession: boolean;
  hasProfile: boolean;
  accountStatus: 'active' | 'blocked' | 'deleted' | null;
  configurationError: boolean;
}): 'loading' | 'configuration-error' | 'recovery' | 'login' | 'blocked' | 'deleted' | 'allow' {
  if (['initializing', 'authenticating', 'signing-out'].includes(input.status)) return 'loading';
  if (input.configurationError) return 'configuration-error';
  if (input.status === 'error' && input.hasSession) return 'recovery';
  if (input.status !== 'authenticated' || !input.hasSession) return 'login';
  if (!input.hasProfile) return 'recovery';
  if (input.accountStatus === 'blocked') return 'blocked';
  if (input.accountStatus === 'deleted') return 'deleted';
  return 'allow';
}
