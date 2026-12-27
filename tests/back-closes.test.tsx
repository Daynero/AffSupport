// @vitest-environment jsdom
import React, { useState } from 'react';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { useBackCloses } from '../apps/web/src/lib/back-closes';
import { navigateTo, overEntry } from '../apps/web/src/lib/navigation';

/** Back puts away a surface that has no address of its own before it leaves the screen. */

function Surface({ startsOpen = false }: { startsOpen?: boolean }) {
  const [open, setOpen] = useState(startsOpen);
  useBackCloses(open, () => setOpen(false));
  return (
    <button type="button" onClick={() => setOpen(value => !value)}>
      {open ? 'open' : 'closed'}
    </button>
  );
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
});
