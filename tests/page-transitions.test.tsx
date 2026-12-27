// @vitest-environment jsdom
import React from 'react';
import { act, cleanup, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

// The persistent shell renders the real HomePage and tool registry; stub the
// heavy tool pages, agent connection and analytics so the shell mounts alone.
vi.mock('../apps/web/src/App.js', async () => {
  const ReactModule = await import('react');
  return {
    default: () => ReactModule.createElement('main', { 'data-testid': 'compressor-page' }),
    Header: () => ReactModule.createElement('header', { className: 'topbar' }),
    Onboarding: () => null
  };
});
vi.mock('../apps/web/src/landing/LandingOptimizerPage.js', () => ({ default: () => null }));
vi.mock('../apps/web/src/transcription/TranscriptionPage.js', () => ({ default: () => null }));
vi.mock('../apps/web/src/pages/AccountPage.js', async () => {
  const ReactModule = await import('react');
  return {
    default: () => ReactModule.createElement('main', { 'data-testid': 'account-page' })
  };
});
vi.mock('../apps/web/src/pages/AdminPage.js', () => ({ default: () => null }));
vi.mock('../apps/web/src/auth/AuthScreens.js', () => ({ ProfileOnboarding: () => null }));
vi.mock('../apps/web/src/components/ReleaseUpdateNotice.js', () => ({ default: () => null }));
vi.mock('../apps/web/src/components/LocalAppDialog.js', () => ({ default: () => null }));
// The news are in every build now. Their code comes on its own time and reads who is signed in, and
// nobody is here: it arrived in the middle of a test on a slow machine, or after the last one.
vi.mock('../apps/web/src/updates/whats-new/WhatsNewBoot.js', () => ({ WhatsNewBoot: () => null }));
vi.mock('../apps/web/src/AgentContext.js', async () => {
  const ReactModule = await import('react');
  const status = {
    connection: 'connected',
    connectedOnce: true,
    reconnect: vi.fn(),
    capabilities: ['landing'],
    toolAvailable: () => true,
    toolAvailability: () => 'ready',
    // The header's update button (098) is in every build, and its engine reads these.
    releaseManifest: { status: 'unavailable', manifest: null },
    toolContracts: {},
    attempt: null
  };
  return {
    AgentProvider: ({ children }: { children: React.ReactNode }) =>
      ReactModule.createElement(ReactModule.Fragment, null, children),
    useAgent: () => ({ ...status, state: { jobs: [], running: false } }),
    // The status-only context, for components that do not want the queue
    // snapshot — the route guard and the header both take it now.
    useAgentStatus: () => status,
    // The header's power throttle reads the agent optionally, so it can render
    // its "not connected" state instead of throwing outside a provider.
    useOptionalAgent: () => null,
    useOptionalAgentStatus: () => null
  };
});
vi.mock('../apps/web/src/analytics/service.js', () => ({
  analytics: { track: vi.fn(), setLocale: vi.fn() }
}));

import ProtectedSoty from '../apps/web/src/ProtectedSoty';
import { featureFlags } from '../apps/web/src/lib/feature-flags';
import {
  navigateTo,
  resetNavigationForTests,
  useBrowserRoute,
  usePageEntrance
} from '../apps/web/src/lib/navigation';

function installViewTransitionStub() {
  let finish!: () => void;
  const finished = new Promise<void>(resolve => {
    finish = resolve;
  });
  const startViewTransition = vi.fn((update: () => void) => {
    update();
    return {
      finished,
      ready: Promise.resolve(),
      updateCallbackDone: Promise.resolve(),
      skipTransition: vi.fn()
    };
  });
  Object.defineProperty(document, 'startViewTransition', {
    configurable: true,
    value: startViewTransition
  });
  return { finish, startViewTransition };
}

function RouteProbe() {
  const route = useBrowserRoute();
  const path = new URL(route, location.origin).pathname;
  return (
    <div>
      <span data-testid="path">{path}</span>
      <EntranceProbe key={path} />
    </div>
  );
}

function EntranceProbe() {
  const entering = usePageEntrance();
  return <span data-testid="entrance">{entering ? 'enter' : 'silent'}</span>;
}

beforeEach(() => {
  resetNavigationForTests();
  localStorage.clear();
  sessionStorage.clear();
  localStorage.setItem('language', 'en');
  history.replaceState(null, '', '/');
});

afterEach(() => {
  cleanup();
  document.documentElement.classList.remove('wishly-page-transition', 'is-theming');
  Reflect.deleteProperty(document, 'startViewTransition');
  vi.restoreAllMocks();
});

describe('persistent shell', () => {
  it('keeps the same header DOM node across page navigations', async () => {
    const { rerender } = render(<ProtectedSoty path="/" />);
    const header = document.querySelector('header.topbar');
    expect(header).not.toBeNull();
    expect(screen.getByRole('heading', { name: 'Spaces' })).toBeTruthy();

    rerender(<ProtectedSoty path="/compressor" />);
    // Tool pages are loaded on demand now, so the page arrives a tick after the
    // shell around it.
    expect(await screen.findByTestId('compressor-page')).toBeTruthy();
    expect(screen.queryByRole('heading', { name: 'Spaces' })).toBeNull();
    expect(document.querySelector('header.topbar')).toBe(header);

    rerender(<ProtectedSoty path="/account" />);
    expect(screen.getByTestId('account-page')).toBeTruthy();
    expect(document.querySelector('header.topbar')).toBe(header);
  });

  it('renders exactly one header inside the shell around the page viewport', async () => {
    render(<ProtectedSoty path="/compressor" />);
    expect(document.querySelectorAll('header').length).toBe(1);
    const viewport = document.querySelector('.app-shell > .page-viewport');
    await screen.findByTestId('compressor-page');
    expect(viewport?.querySelector('[data-testid="compressor-page"]')).toBeTruthy();
    expect(viewport?.querySelector('header')).toBeNull();
  });
});

describe('route changes without the View Transitions API', () => {
  it('falls back to a plain swap in browsers without startViewTransition', () => {
    // jsdom has no document.startViewTransition — this is the natural fallback.
    render(<RouteProbe />);
    expect(screen.getByTestId('path').textContent).toBe('/');

    act(() => navigateTo('/account'));

    expect(screen.getByTestId('path').textContent).toBe('/account');
    expect(location.pathname).toBe('/account');
    expect(document.documentElement.classList.contains('wishly-page-transition')).toBe(false);
    // Without a view transition the page arrives as it is (058): fading it in
    // from nothing showed the honeycomb. The fallback rise comes from
    // data-nav-enter, which moves without touching opacity.
    expect(screen.getByTestId('entrance').textContent).toBe('silent');
    expect(document.documentElement.dataset.navEnter).toBe('page');
  });

  it('skips the view transition while a theme transition is running', () => {
    const { startViewTransition } = installViewTransitionStub();
    document.documentElement.classList.add('is-theming');
    render(<RouteProbe />);

    act(() => navigateTo('/compressor'));

    expect(startViewTransition).not.toHaveBeenCalled();
    expect(screen.getByTestId('path').textContent).toBe('/compressor');
  });

  it('skips the view transition when the user prefers reduced motion', () => {
    const { startViewTransition } = installViewTransitionStub();
    vi.stubGlobal(
      'matchMedia',
      vi.fn(() => ({ matches: true, addEventListener: vi.fn(), removeEventListener: vi.fn() }))
    );
    render(<RouteProbe />);

    act(() => navigateTo('/compressor'));

    expect(startViewTransition).not.toHaveBeenCalled();
    expect(screen.getByTestId('path').textContent).toBe('/compressor');
    vi.unstubAllGlobals();
  });
});

describe('route view transitions', () => {
  it('wraps the route swap in a view transition and suppresses the page entrance', async () => {
    const { finish, startViewTransition } = installViewTransitionStub();
    render(<RouteProbe />);
    expect(screen.getByTestId('entrance').textContent).toBe('enter');

    act(() => navigateTo('/compressor'));

    expect(startViewTransition).toHaveBeenCalledOnce();
    // flushSync commits the new page inside the transition callback...
    expect(screen.getByTestId('path').textContent).toBe('/compressor');
    // ...the wishly-page group is active while the transition runs...
    expect(document.documentElement.classList.contains('wishly-page-transition')).toBe(true);
    // ...and the page skips .page-enter — the transition animates it instead.
    expect(screen.getByTestId('entrance').textContent).toBe('silent');

    finish();
    await act(() => Promise.resolve());
    expect(document.documentElement.classList.contains('wishly-page-transition')).toBe(false);

    // A page mounted by an instant swap does not fade in from nothing either.
    Reflect.deleteProperty(document, 'startViewTransition');
    act(() => navigateTo('/account'));
    expect(screen.getByTestId('entrance').textContent).toBe('silent');
  });
});

describe('the studio, if it is ever closed again', () => {
  beforeEach(() => {
    featureFlags.studio.protected = true;
  });
  afterEach(() => {
    featureFlags.studio.protected = false;
  });

  it('asks first on its address, as a locked tool does, and goes home on a no', async () => {
    const route = '/team/20000000-0000-4000-8000-000000000001/studio/inserts';
    history.replaceState(null, '', route);
    render(
      <ProtectedSoty
        path="/team/20000000-0000-4000-8000-000000000001/studio/inserts"
        route={route}
      />
    );
    expect(await screen.findByRole('heading', { name: 'Still under construction' })).toBeTruthy();
    await act(async () => {
      screen.getByRole('button', { name: 'Not now' }).click();
    });
    expect(location.pathname).toBe('/');
  });
});

describe('the address of the landing editor, which is a tab of a space', () => {
  afterEach(() => {
    vi.unstubAllEnvs();
  });

  it('leads into a space in a build that has the editor', () => {
    history.replaceState(null, '', '/landing-editor');
    render(<ProtectedSoty path="/landing-editor" />);
    // The team entry picks the space, as it does for `/team`, and remembers where to open it.
    expect(location.pathname + location.search).toBe('/team?to=landing-editor');
  });

  it('leads home everywhere else, and asks nobody whether to open it', () => {
    vi.stubEnv('VITE_LANDING_EDITOR', 'off');
    // What a browser that unlocked it before would still hold.
    localStorage.setItem('wishly.feature-unlock.landingEditor', 'true');
    history.replaceState(null, '', '/landing-editor');
    render(<ProtectedSoty path="/landing-editor" />);
    expect(location.pathname).toBe('/');
    expect(screen.queryByRole('dialog')).toBeNull();
  });
});
