// @vitest-environment jsdom
import React from 'react';
import { cleanup, render, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { Tween } from '../apps/web/src/billing/Tween';

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

describe('the running number', () => {
  it('arrives although the frames count from another zero than the clock', async () => {
    const clock = performance.now.bind(performance);
    // A frame's stamp a minute behind `performance.now()`, as jsdom in a busy worker gives it.
    vi.spyOn(performance, 'now').mockImplementation(() => clock() + 60_000);
    const view = render(<Tween value={0} format={String} />);
    const seen = () => view.container.querySelector('[aria-hidden="true"]')!.textContent;
    view.rerender(<Tween value={10} format={String} />);
    await waitFor(() => expect(seen()).toBe('10'));
  });
});
