// @vitest-environment jsdom
import React, { act } from 'react';
import { cleanup, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

/** What of the start page was fetched, and who is looking. */
const seen = vi.hoisted(() => ({ scenes: 0, showcase: 0, signedIn: false }));

vi.mock('../apps/web/src/auth/AuthContext', () => ({
  AuthProvider: ({ children }: { children: React.ReactNode }) => children,
  useAuth: () =>
    seen.signedIn
      ? {
          status: 'authenticated',
          session: { user: { id: 'someone' } },
          profile: { account_status: 'active' }
        }
      : { status: 'unauthenticated', session: null, profile: null }
}));
vi.mock('../apps/web/src/auth/promo-after-sign-in', () => ({ afterSignIn: async () => undefined }));
vi.mock('../apps/web/src/components/HoneycombField', () => ({ HoneycombField: () => null }));
vi.mock('../apps/web/src/ProtectedSoty', () => ({
  default: () => <p>the app</p>,
  ProtectedSoty: () => <p>the app</p>
}));
vi.mock('../apps/web/src/start/SpaceScenes', () => {
  seen.scenes += 1;
  return { default: () => <p>a scene</p> };
});
vi.mock('../apps/web/src/start/Showcase', () => {
  seen.showcase += 1;
  return { default: () => <p>the tools at work</p> };
});

/** The one watcher of the space block, driven by hand. */
let arrive: ((visible: boolean) => void) | null = null;

beforeEach(() => {
  vi.resetModules();
  Object.assign(seen, { scenes: 0, showcase: 0, signedIn: false });
  arrive = null;
  vi.stubGlobal(
    'IntersectionObserver',
    class {
      constructor(
        private tell: (entries: Array<{ isIntersecting: boolean }>) => void,
        options?: IntersectionObserverInit
      ) {
        // The scenes wait for the block itself, not for a margin below the window.
        expect(options?.rootMargin).toBeUndefined();
      }
      observe(element: Element) {
        if (element.id === 'space') arrive = visible => this.tell([{ isIntersecting: visible }]);
      }
      disconnect() {}
    }
  );
  window.history.replaceState(null, '', '/');
  localStorage.clear();
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe('who downloads the start page’s demos', () => {
  it('fetches nothing of them for a person who is signed in', async () => {
    seen.signedIn = true;
    localStorage.setItem('sb-project-auth-token', '{}');
    const { default: Root } = await import('../apps/web/src/Root');
    render(<Root />);
    await screen.findByText('the app');
    expect(seen).toMatchObject({ scenes: 0, showcase: 0 });
  }, 30_000);

  it('fetches a space’s scenes for a guest only once the block is on screen', async () => {
    const { default: Home } = await import('../apps/web/src/PublicHomePage');
    render(<Home />);
    await screen.findByText('the tools at work');
    expect(arrive).not.toBeNull();
    act(() => arrive?.(false));
    expect(seen.scenes).toBe(0);
    act(() => arrive?.(true));
    await screen.findByText('a scene');
    expect(seen.scenes).toBe(1);
  }, 30_000);
});

describe('a demo whose code did not come', () => {
  it('is asked for again at a new address: the browser keeps the first failure', async () => {
    const { livePart } = await import('../apps/web/src/start/Arrive');
    const { setChunkImporter } = await import('../apps/web/src/lib/recoverable-lazy');
    const address = `${location.origin}/assets/Showcase-1a2b3c4d.js`;
    const again = vi.fn(async () => ({ default: () => <p>came at last</p> }));
    setChunkImporter(again);
    const Part = livePart<object>(() =>
      Promise.reject(new TypeError(`Failed to fetch dynamically imported module: ${address}`))
    );
    render(<Part />);
    const [retry] = await screen.findAllByRole('button');
    act(() => retry!.click());
    await screen.findByText('came at last');
    expect(again).toHaveBeenCalledWith(`${address}?retry=1`);
  }, 30_000);

  it('offers to reload the page when a new address would not help', async () => {
    const { livePart } = await import('../apps/web/src/start/Arrive');
    const Part = livePart<object>(() => Promise.reject(new Error('offline')));
    render(<Part />);
    expect(await screen.findAllByRole('button')).toHaveLength(1);
  }, 30_000);
});
