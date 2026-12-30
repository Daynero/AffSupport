// @vitest-environment jsdom
import React, { act } from 'react';
import { cleanup, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

/** What of the start page was fetched, and who is looking. */
const seen = vi.hoisted(() => ({ wall: 0, tools: 0, space: 0, signedIn: false }));

vi.mock('../apps/web/src/auth/AuthContext', () => {
  const auth = () =>
    seen.signedIn
      ? {
          status: 'authenticated',
          session: { user: { id: 'someone' } },
          profile: { account_status: 'active' }
        }
      : { status: 'unauthenticated', session: null, profile: null };
  return {
    AuthProvider: ({ children }: { children: React.ReactNode }) => children,
    useAuth: auth,
    useOptionalAuth: auth
  };
});
vi.mock('../apps/web/src/auth/promo-after-sign-in', () => ({ afterSignIn: async () => undefined }));
vi.mock('../apps/web/src/components/HoneycombField', () => ({ HoneycombField: () => null }));
vi.mock('../apps/web/src/ProtectedSoty', () => ({
  default: () => <p>the app</p>,
  ProtectedSoty: () => <p>the app</p>
}));
vi.mock('../apps/web/src/hive/wall-scene', () => {
  seen.wall += 1;
  return { createScene: () => null };
});
vi.mock('../apps/web/src/hive/show/HiveStage', () => {
  seen.tools += 1;
  return { default: () => <p>the tools at work</p> };
});
vi.mock('../apps/web/src/hive/show/HiveSpace', () => {
  seen.space += 1;
  return { default: () => <p>a space at work</p> };
});

/** The watchers of the two places the shows stand in, driven by hand. */
const arrive = new Map<string, (visible: boolean) => void>();

beforeEach(() => {
  vi.resetModules();
  Object.assign(seen, { wall: 0, tools: 0, space: 0, signedIn: false });
  arrive.clear();
  vi.stubGlobal('WebGL2RenderingContext', class {});
  vi.stubGlobal(
    'IntersectionObserver',
    class {
      constructor(private tell: (entries: Array<{ isIntersecting: boolean }>) => void) {}
      observe(element: Element) {
        if (element.id) arrive.set(element.id, on => this.tell([{ isIntersecting: on }]));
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
    expect(seen).toMatchObject({ wall: 0, tools: 0, space: 0 });
  }, 30_000);

  it('fetches each part for a guest only once its place is near', async () => {
    const { default: Home } = await import('../apps/web/src/PublicHomePage');
    render(<Home />);
    act(() => {
      arrive.get('tools')?.(false);
      arrive.get('space')?.(false);
    });
    expect(seen).toMatchObject({ tools: 0, space: 0 });
    act(() => arrive.get('tools')!(true));
    await screen.findByText('the tools at work');
    expect(seen).toMatchObject({ tools: 1, space: 0 });
    act(() => arrive.get('space')!(true));
    await screen.findByText('a space at work');
    expect(seen.space).toBe(1);
  }, 30_000);
});

describe('a demo whose code did not come', () => {
  it('is asked for again at a new address: the browser keeps the first failure', async () => {
    const { livePart } = await import('../apps/web/src/start/Arrive');
    const { setChunkImporter } = await import('../apps/web/src/lib/recoverable-lazy');
    const address = `${location.origin}/assets/HiveStage-1a2b3c4d.js`;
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
