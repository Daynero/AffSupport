// @vitest-environment jsdom
import React, { useState } from 'react';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { useBackCloses } from '../apps/web/src/lib/back-closes';
import {
  navigateTo,
  overEntry,
  spaceHistoryPosition,
  useBrowserRoute
} from '../apps/web/src/lib/navigation';

/** Back puts away a surface that has no address of its own before it leaves the screen. */

function Surface({
  startsOpen = false,
  covered = false
}: {
  startsOpen?: boolean;
  covered?: boolean;
}) {
  const [open, setOpen] = useState(startsOpen);
  useBackCloses(open, () => setOpen(false), covered);
  return (
    <button type="button" onClick={() => setOpen(value => !value)}>
      {open ? 'open' : 'closed'}
    </button>
  );
}

/** Somebody who reads the route and draws nothing. */
function Router() {
  useBrowserRoute();
  return null;
}

const press = () => fireEvent.click(screen.getByRole('button'));
const settled = () => act(() => new Promise(resolve => setTimeout(resolve, 60)));
const back = async () => {
  act(() => window.history.back());
  await settled();
};

beforeEach(() => {
  sessionStorage.clear();
  window.history.pushState(null, '', '/before');
  window.history.pushState(null, '', '/here');
});
afterEach(cleanup);

describe('Back and an opened surface', () => {
  it('closes it and stays, then leaves', async () => {
    render(<Surface />);
    press();
    await settled();
    await back();
    expect(screen.getByText('closed')).toBeTruthy();
    expect(window.location.pathname).toBe('/here');
    await back();
    expect(window.location.pathname).toBe('/before');
  });

  it('is never pressed for nothing after the surface was closed by hand', async () => {
    render(<Surface />);
    press();
    await settled();
    press();
    await settled();
    expect(overEntry()).toBeNull();
    await back();
    expect(window.location.pathname).toBe('/before');
  });

  it('passes by the entry of a surface that is gone when coming back from another address', async () => {
    render(<Surface />);
    press();
    await settled();
    act(() => {
      press();
      navigateTo('/there');
    });
    await settled();
    expect(window.location.pathname).toBe('/there');
    await back();
    expect(window.location.pathname).toBe('/here');
    expect(overEntry()).toBeNull();
    await waitFor(() => expect(screen.getByText('closed')).toBeTruthy());
  });

  const at = () => window.location.pathname + window.location.search;

  it('keeps what was changed in place while it was open, however it is closed', async () => {
    render(<Surface />);
    press();
    await settled();
    act(() => navigateTo('/here?q=body', { replace: true }));
    await back();
    expect(screen.getByText('closed')).toBeTruthy();
    expect(at()).toBe('/here?q=body');

    press();
    await settled();
    act(() => navigateTo('/here?q=bodies', { replace: true }));
    press();
    await settled();
    expect(at()).toBe('/here?q=bodies');
    expect(overEntry()).toBeNull();
    await back();
    expect(at()).toBe('/before');
  });

  it('shows no screen the address of before, in a browser that ignores `capture`', async () => {
    // Chrome's order for `popstate`: as added.
    const add = window.addEventListener.bind(window);
    const spy = vi
      .spyOn(window, 'addEventListener')
      .mockImplementation((type: string, listener: EventListenerOrEventListenerObject | null) =>
        listener ? add(type, listener) : undefined
      );
    const seen: string[] = [];
    function Screen() {
      const route = useBrowserRoute();
      if (seen.at(-1) !== route) seen.push(route);
      return <Surface />;
    }
    // The router is there first, as in the app.
    const router = render(<Router />);
    render(<Screen />, { container: document.body.appendChild(document.createElement('div')) });
    press();
    await settled();
    act(() => navigateTo('/here?q=body', { replace: true }));
    await back();
    expect(screen.getByText('closed')).toBeTruthy();
    expect(at()).toBe('/here?q=body');
    expect(seen).toEqual(['/here', '/here?q=body']);
    router.unmount();
    spy.mockRestore();
  });

  it('waits for what is open over it, which Back closes first', async () => {
    window.history.pushState(null, '', '/here?open=1');
    const { rerender } = render(<Surface startsOpen covered />);
    await settled();
    expect(overEntry()).toBeNull();
    await back();
    rerender(<Surface startsOpen />);
    await settled();
    expect(at()).toBe('/here');
    expect(screen.getByText('open')).toBeTruthy();
    expect(overEntry()).toBe('/here');
    await back();
    expect(screen.getByText('closed')).toBeTruthy();
    expect(at()).toBe('/here');
  });

  it('is no step for the arrows of the space, and leads nowhere ahead', async () => {
    window.history.pushState(null, '', '/team/a/explorer');
    render(<Surface />);
    press();
    await settled();
    expect(spaceHistoryPosition('a')).toEqual({ canGoBack: false, canGoForward: false });
    await back();
    expect(spaceHistoryPosition('a')).toEqual({ canGoBack: false, canGoForward: false });
    // The browser's own Forward still finds the entry; it does not keep the person there.
    act(() => window.history.forward());
    await settled();
    expect(overEntry()).toBeNull();
    expect(at()).toBe('/team/a/explorer');
  });
});
