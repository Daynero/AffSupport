// @vitest-environment jsdom
import React from 'react';
import { cleanup, render, screen } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import { HelperField, PoolNews } from '../apps/web/src/team/pool/LazyPool';

vi.mock('../apps/web/src/team/pool/pieces', () => {
  throw new Error('the chunk will not load');
});
afterEach(cleanup);

it('the choice of whose helper is invited says that it did not load', async () => {
  render(
    <HelperField
      teamId="t"
      me="me"
      role="editor"
      seats={null}
      members={[]}
      disabled={false}
      onPick={() => {}}
    />
  );
  expect((await screen.findByRole('alert')).textContent).not.toBe('');
  expect(screen.getByText('Whose helper')).toBeTruthy();
  expect(screen.getByRole('button', { name: 'Reload page' })).toBeTruthy();
});

it('the other pieces leave their screen as it is', async () => {
  const { container } = render(<PoolNews teamId="t" settingsOpen={false} onAsking={() => {}} />);
  await vi.dynamicImportSettled();
  expect(container.textContent).toBe('');
});
