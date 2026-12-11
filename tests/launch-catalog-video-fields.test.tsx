// @vitest-environment jsdom
import React, { useState } from 'react';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import { LaunchCatalogVideoFields } from '../apps/web/src/team/launches/LaunchCatalogVideoFields';
import type { LaunchCatalogConfig } from '../packages/shared/src/team/launches';
afterEach(() => {
  cleanup();
  vi.unstubAllEnvs();
});
const catalog: LaunchCatalogConfig = {
  productCount: 3,
  restitchEnabled: true,
  finalDurationMode: 'custom',
  customFinalDurationSeconds: 120
};
it('limits N to products and retains incomplete calendar choices in the draft', () => {
  const change = vi.fn();
  function Example() {
    const [value, setValue] = useState(catalog);
    return (
      <LaunchCatalogVideoFields
        value={value}
        disabled={false}
        onChange={next => {
          change(next);
          setValue(next);
        }}
      />
    );
  }
  render(<Example />);
  fireEvent.change(screen.getByRole('textbox', { name: 'Video variations' }), {
    target: { value: '4' }
  });
  expect(screen.getByText('Enter 1 to 3 variations, up to the number of products.')).toBeTruthy();
  expect(change).toHaveBeenLastCalledWith(
    expect.objectContaining({
      catalogVideoProtocolVersion: 1,
      videoVariationCount: 4,
      videoPublication: { mode: 'immediate' }
    })
  );
  fireEvent.click(screen.getByRole('switch', { name: 'Schedule the video link' }));
  expect(change).toHaveBeenLastCalledWith(
    expect.objectContaining({
      videoPublication: expect.objectContaining({
        mode: 'scheduled',
        resolvedOffset: expect.stringMatching(/^[+-]\d{2}:\d{2}$/),
        dueAt: expect.stringContaining('T')
      })
    })
  );
  expect(screen.getByRole('button', { name: /Time zone/ })).toBeTruthy();
  expect(screen.queryByRole('grid')).toBeNull();
  fireEvent.click(screen.getByRole('button', { name: /publication date/i }));
  expect(screen.getByRole('grid')).toBeTruthy();
});

// 1.8.2: switching «later» on in a launch starts from the time this person used last.
it('switches «later» on at the remembered time, today or tomorrow', () => {
  const change = vi.fn();
  render(
    <LaunchCatalogVideoFields
      value={catalog}
      remembered={{ delayed: false, time: '23:59', zone: 'UTC' }}
      disabled={false}
      onChange={change}
    />
  );
  fireEvent.click(screen.getByRole('switch', { name: 'Schedule the video link' }));
  const now = new Date();
  const day = (offset: number) =>
    new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate() + offset))
      .toISOString()
      .slice(0, 10);
  const passed = now.getUTCHours() === 23 && now.getUTCMinutes() === 59;
  expect(change).toHaveBeenLastCalledWith(
    expect.objectContaining({
      videoPublication: expect.objectContaining({
        mode: 'scheduled',
        localDateTime: `${day(passed ? 1 : 0)}T23:59`,
        timeZone: 'UTC'
      })
    })
  );
});
