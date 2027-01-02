import { lazy, Suspense, type ComponentType, useEffect, useLayoutEffect, useState } from 'react';
import { AgentProvider, useAgent, useAgentStatus } from './AgentContext';
import { AgentLockProvider } from './agent-lock/AgentLockProvider';
import { Header } from './App';
import { ProfileOnboarding } from './auth/AuthScreens';
import HomePage from './HomePage';
import FeatureLockDialog, { FeatureLockQuestion } from './components/FeatureLockDialog';
import { behaviourFlag, isInBuild, useFeatureLock, type FeatureId } from './lib/feature-flags';
import { useBillingSettled } from './lib/billing-open';
import { useReferralUi } from './lib/referral-flag';
import { isOffered, toolByPath, type WebTool } from './lib/tool-registry';
import { toolTabIndex } from './lib/motion-registry';
import { ToolDeck } from './tools/ToolDeck';
import { useToolActive } from './tools/tool-active';
import { useI18n } from './i18n';
import { navigateTo, registerRoutePreparer } from './lib/navigation';
import { windowInAddress } from './lib/window-in-address';
import { useInstallHandoff } from './lib/install-handoff';
import { recoverableLazy } from './lib/recoverable-lazy';
import { HintLayer, RouteSkeleton } from './components/ui/index';
import { KnowledgeBoot } from './knowledge/KnowledgeBoot';
import AccountPage from './pages/AccountPage';
import { ToolSetupState } from './components/ToolSetupState';
import { NextChannelBadge } from './components/NextChannelBadge';
import { ReleaseTesterGate } from './components/ReleaseTesterGate';
import { teamApi } from './api/team';
import { PowerProvider } from './lib/power';
import { AutoReload } from './updates/AutoReload';
import { UpdateCenter } from './updates/UpdateCenter';
import { TeamProvider } from './team/TeamContext';
import { buildTeamRoute, LANDING_TOOL, parseTeamRoute } from './team/routes';
import { FolderSignOut } from './team/space-folder/FolderSignOut';
import { useActiveHoliday } from './lib/holiday-gate';

const teamSpace = recoverableLazy(
  () => import('./team/TeamSpace'),
  module => module.default
);
const TeamSpace = teamSpace.Component;

const adminPage = recoverableLazy(
  () => import('./pages/AdminPage'),
  module => module.default
);
const AdminPage = adminPage.Component;

/*
 * Every navigation into a tool or a space waits for that screen's code (up to
 * the skeleton delay) before the route changes (058, FR-007). For a space that
 * is the space screen and the workspace shell behind it — the shell is what
 * fills the screen, and arriving without it would crossfade into a skeleton.
 */
const billingPage = recoverableLazy(
  () => import('./billing/BillingPage'),
  module => module.default
);
const BillingPage = billingPage.Component;

const referralPage = recoverableLazy(
  () => import('./referral/ReferralPage'),
  module => module.default
);
const ReferralPage = referralPage.Component;

registerRoutePreparer(path => {
  const pathname = path.split(/[?#]/u, 1)[0] ?? path;
  if (pathname === '/billing') return billingPage.preload();
  if (pathname === '/referral') return referralPage.preload();
  const tool = toolByPath(pathname);
  if (tool) return tool.preload();
  if (pathname !== '/team' && !pathname.startsWith('/team/')) return;
  const pending = [
    teamSpace.preload(),
    import('./team/TeamSpace').then(module => module.preloadWorkspaceShell())
  ].filter(Boolean);
  return pending.length > 0 ? Promise.all(pending) : undefined;
});

/**
 * The holiday's decorations (lib/holiday-gate.ts): a chunk of their own, fetched
 * only inside a holiday's season with the decorations on. Signed-in screens only:
 * the public pages carry no bee to dress, and the entry chunk stays as it was.
 */
const HolidayLayer = lazy(() =>
  // Decoration only: a chunk that does not arrive leaves the page as it is, never an error.
  import('./holiday/HolidayLayer').catch(() => ({ default: () => null }))
);

/** The news of a release: a chunk of its own, and none at all while their flag is off. */
const WhatsNewBoot = lazy(() =>
  import('./updates/whats-new/WhatsNewBoot')
    // While the recovery in main.tsx reloads the page, the import answers with no module at all.
    .then(module => ({ default: module.WhatsNewBoot }))
    .catch(() => ({ default: () => null }))
);

/** Quiet and optional to this screen: a chunk that does not arrive is asked for by the next page. */
const BackgroundReach = lazy(() =>
  import('./team/catalog-updater/BackgroundReach').catch(() => ({ default: () => null }))
);

const listSpaces = (signal: AbortSignal) => teamApi.listTeams({ signal });

function HolidayDecorations() {
  const active = useActiveHoliday();
  return active ? (
    <Suspense fallback={null}>
      <HolidayLayer holiday={active} />
    </Suspense>
  ) : null;
}

export default function ProtectedSoty({ path, route = path }: { path: string; route?: string }) {
  return (
    <AgentProvider>
      <AutoReload />
      <HolidayDecorations />
      <PowerProvider>
        <ReleaseTesterGate>
          <UpdateCenter>
            <AgentLockProvider>
              <TeamProvider client={teamApi}>
                <Suspense fallback={null}>
                  <BackgroundReach listSpaces={listSpaces} />
                </Suspense>
                <FolderSignOut />
                <ApplicationShell path={path} route={route} />
              </TeamProvider>
            </AgentLockProvider>
          </UpdateCenter>
          {/* A person who came to pay pays first, and a window the address opened is closed
              first: the welcome waits for the next screen. */}
          {!path.startsWith('/billing') && !windowInAddress(route) && <ProfileOnboarding />}
        </ReleaseTesterGate>
        <NextChannelBadge />
      </PowerProvider>
    </AgentProvider>
  );
}

/**
 * Persistent shell: the topbar (and the .app-shell frame) mounts once and
 * stays mounted across every in-app route change — only the content inside
 * .page-viewport swaps. The viewport also forms the `wishly-page`
 * view-transition group while a route transition runs (navigation.ts +
 * styles.css), so the header never crossfades with the page content.
 */
function ApplicationShell({ path, route }: { path: string; route: string }) {
  const { t } = useI18n();
  // Status only: this sits above every page and has no interest in a
  // progress tick.
  // The bar stands on the last answer an attempt gave (077): the page asks again every few
  // seconds, and a badge that said "looking for Soty" each time read as a fault.
  const { connection, settledConnection } = useAgentStatus();
  // The tab the installer came from follows the app into the space once it connects (070).
  useInstallHandoff(connection, path);
  // A space's header carries its own reconnect (070 T031); while it is on screen the bar
  // keeps the fact and drops its copy of the button, so the screen has one (070 T069).
  // A space takes a wide screen, and the bar above it stands on the same axis.
  const inSpace = parseTeamRoute(route) !== null;
  // The honeycomb is drawn outside this shell, so the body carries the word for it.
  useLayoutEffect(() => {
    if (!import.meta.env.VITE_SIDE_PANEL || !inSpace) return;
    document.body.classList.add('is-space-ground');
    return () => document.body.classList.remove('is-space-ground');
  }, [inSpace]);
  return (
    <div className={inSpace ? 'app-shell is-space' : 'app-shell'}>
      <HintLayer />
      {/* 094: one read of the person's guide state, and the lazy guide it may open. */}
      <KnowledgeBoot />
      {behaviourFlag('whatsNew') && (
        <Suspense fallback={null}>
          <WhatsNewBoot />
        </Suspense>
      )}
      <Header connection={settledConnection ?? connection} t={t} />
      <div className="page-viewport">
        <ProtectedApplication path={path} route={route} />
      </div>
      <FeatureLockQuestion />
    </div>
  );
}

function ProtectedApplication({ path, route }: { path: string; route: string }) {
  const studioLocked = useFeatureLock('studio');
  const tool = toolByPath(path);
  if (tool && toolTabIndex(path) !== -1)
    return <ToolDeck path={path} render={opened => <ToolRoute tool={opened} />} />;
  if (tool) return <ToolRoute tool={tool} />;
  // The landing editor lives in a space (097). Its old address leads there — the resolver picks
  // the space as it does for `/team` — and home in a build that does not carry it.
  if (path === '/landing-editor')
    return isInBuild('landingEditor') ? <LeadsTo to="/team?to=landing-editor" /> : <RedirectHome />;
  if (path === '/account') return <AccountPage />;
  if (path === '/billing')
    return (
      <Suspense
        fallback={
          <main className="page-container">
            <RouteSkeleton variant="lobby" />
          </main>
        }
      >
        <BillingPage route={route} />
      </Suspense>
    );
  if (path === '/referral') return <ReferralRoute />;
  if (path === '/admin')
    return (
      <Suspense
        fallback={
          <main className="page-container">
            <RouteSkeleton variant="lobby" />
          </main>
        }
      >
        <AdminPage />
      </Suspense>
    );
  // Team mode owns everything under /team: the space id and section live in the
  // path, so an exact match would have made every addressable section a 404.
  // The full route (not just the pathname) is parsed because the query half —
  // search, filters, open task, folder position — is part of the address.
  const teamRoute = parseTeamRoute(route);
  // While a space's studio is closed, its tab and its address ask first until this browser has
  // said it knows (WorkspaceShell), as a locked tool's does.
  // The landing editor lives in the Studio and is not behind its question: nor is the home
  // that leads to it.
  const openToAll =
    isInBuild('landingEditor') &&
    teamRoute?.kind === 'space' &&
    (teamRoute.query.studioTool === undefined || teamRoute.query.studioTool === LANDING_TOOL);
  if (teamRoute?.kind === 'space' && teamRoute.section === 'studio' && studioLocked && !openToAll)
    return <FeatureLockScreen feature="studio" />;
  // The editor's old address in a space: the bar is left with the one it has now.
  if (
    isInBuild('landingEditor') &&
    teamRoute?.kind === 'space' &&
    /^\/team\/[^/]+\/landing-editor\/?$/u.test(path)
  )
    return <LeadsTo to={buildTeamRoute(teamRoute)} />;
  if (teamRoute)
    return (
      <Suspense
        fallback={
          <main className="page-container team-space-page">
            <RouteSkeleton variant={teamRoute.kind === 'space' ? 'workspace' : 'lobby'} />
          </main>
        }
      >
        <TeamSpace route={teamRoute} />
      </Suspense>
    );
  return <HomePage navigate={navigateTo} />;
}

/** An address that only points at another one. */
function LeadsTo({ to }: { to: string }) {
  useEffect(() => navigateTo(to, true), [to]);
  return null;
}

function ToolRoute({ tool }: { tool: WebTool }) {
  const { connection, capabilities, connectedOnce, releaseBlocked, toolAvailable } =
    useAgentStatus();
  // Web-only access gate — a protected tool must show the lock even on a
  // direct URL visit until this browser has acknowledged the warning.
  const locked = useToolLock(tool.featureFlag);
  const active = useToolActive();
  // A tool this build does not carry is an address that leads home, like any unknown one.
  if (!isOffered(tool)) return <RedirectHome />;
  if (locked && tool.featureFlag)
    return active ? <FeatureLockScreen feature={tool.featureFlag} /> : null;
  // Nothing below this line applies to a tool that runs in the browser: there is
  // no capability to check, no version to be compatible with, and no setup
  // screen that would tell the truth.
  if (tool.runtime === 'browser') return <ToolPage tool={tool} />;
  const served =
    !releaseBlocked &&
    !(tool.capability && connection === 'connected' && !capabilities.includes(tool.capability)) &&
    ((connection === 'connected' && toolAvailable(tool.id)) ||
      (connectedOnce && connection !== 'agent_update_required'));
  // A tool behind another tab keeps its page and nothing else: a lock, a setup dialog or a
  // trip home belongs to the tool on screen.
  if (!active && !served) return null;
  // A connected agent without the capability cannot serve this tool at all — a build for
  // another platform, say — and there is nothing to set up: send the user home.
  if (tool.capability && connection === 'connected' && !capabilities.includes(tool.capability))
    return <RedirectHome />;
  // An installation the signed manifest no longer supports does not get to open
  // a tool and find out the hard way. This is checked before every other path,
  // including the one that keeps a page mounted through a dropped connection:
  // "you have connected before" is not a reason to keep using a build that is
  // known broken.
  if (releaseBlocked) return <ToolSetupState tool={tool} connection="agent_update_required" />;
  if (connection === 'connected' && toolAvailable(tool.id)) return <ToolPage tool={tool} />;
  // D1/FR-039. The setup screen is for someone who has to *do* something —
  // install the app, or update it. It is not for someone whose wifi dropped
  // for two seconds: unmounting the tool page there throws away form input,
  // scroll position and any dialog they had open, and then offers to install
  // software they are already running. Anyone who has connected once keeps
  // their page.
  if (connectedOnce && connection !== 'agent_update_required') return <ToolPage tool={tool} />;
  // One way of standing without Soty, for every tool the app runs (077). A tool with a
  // capability used to mount its own page here "so it can pair": the stitcher then drew a
  // warning over a page of disabled controls, the landing tools an install panel, and the
  // gallery a spinner that never stopped — four answers to one question.
  return <ToolSetupGate tool={tool} connection={connection} />;
}

/**
 * How long the first connection check may take before the setup dialog is
 * shown (058, FR-008). The check usually answers in well under a second; the
 * dialog used to open for that moment and close again as the tool appeared.
 * Mirrors `--delay-patience` in tokens.css.
 */
const FIRST_CHECK_PATIENCE_MS = 1_200;

function ToolSetupGate({
  tool,
  connection
}: {
  tool: WebTool;
  connection: ReturnType<typeof useAgent>['connection'];
}) {
  const checking = connection === 'checking';
  const [patient, setPatient] = useState(checking);
  useEffect(() => {
    if (!checking) {
      setPatient(false);
      return;
    }
    const timer = window.setTimeout(() => setPatient(false), FIRST_CHECK_PATIENCE_MS);
    return () => window.clearTimeout(timer);
  }, [checking]);
  if (checking && patient)
    return (
      <main className="page-container">
        <RouteSkeleton variant="tool" />
      </main>
    );
  return <ToolSetupState tool={tool} connection={connection} />;
}

/**
 * Reactive lock for a tool's feature flag. Hooks must run unconditionally, so
 * flag-less tools evaluate an always-open flag and ignore the result.
 */
function useToolLock(feature: FeatureId | null): boolean {
  const locked = useFeatureLock(feature ?? 'videoCompressor');
  return feature !== null && locked;
}

/** The referral program is behind the paying switch; a link followed before it has answered waits. */
function ReferralRoute() {
  const open = useReferralUi();
  const settled = useBillingSettled();
  if (settled && !open) return <RedirectHome />;
  const waiting = (
    <main className="page-container">
      <RouteSkeleton variant="lobby" />
    </main>
  );
  return open ? (
    <Suspense fallback={waiting}>
      <ReferralPage />
    </Suspense>
  ) : (
    waiting
  );
}

function RedirectHome() {
  useEffect(() => navigateTo('/', true), []);
  return <HomePage navigate={navigateTo} />;
}

/**
 * Shown when a protected feature is opened by direct URL. The developer-pass
 * modal sits over the standard shell; unlocking flips the reactive lock so the
 * parent re-renders the real tool, and closing returns to the tools home.
 */
function FeatureLockScreen({ feature }: { feature: FeatureId }) {
  return (
    <>
      <main className="page-container" />
      <FeatureLockDialog
        feature={feature}
        onUnlocked={() => {
          /* Unlock event re-renders the parent, which mounts the tool. */
        }}
        onClose={() => navigateTo('/', true)}
      />
    </>
  );
}

/**
 * Renders a tool page behind a Suspense boundary.
 *
 * The pages are loaded on demand, so React needs somewhere to wait while the
 * chunk arrives. A navigation waits for the chunk first (058), so this is
 * rarely reached; when it is, the tool's skeleton fades in — after the
 * skeleton delay, so a chunk that is only a moment late shows nothing at all
 * rather than a flash.
 */
function ToolPage({ tool }: { tool: { page: ComponentType } }) {
  return (
    <Suspense
      fallback={
        <main className="page-container">
          <RouteSkeleton variant="tool" />
        </main>
      }
    >
      <tool.page />
    </Suspense>
  );
}
