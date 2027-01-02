// @vitest-environment jsdom
import React from 'react';
import { cleanup, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, expect, it, vi } from 'vitest';
import { loadLanguage } from '../apps/web/src/i18n';

vi.mock('../apps/web/src/team/workspace/RestitchDefaultsSection', () => ({
  RestitchDefaultsSection: ({
    onDraftChange
  }: {
    onDraftChange?: (state: { dirty: boolean; saving: boolean }) => void;
  }) => (
    <>
      <button onClick={() => onDraftChange?.({ dirty: true, saving: false })}>change</button>
      <button onClick={() => onDraftChange?.({ dirty: false, saving: true })}>save</button>
    </>
  )
}));
vi.mock('../apps/web/src/team/TeamContext', () => ({ useTeam: () => ({ activeTeam: null }) }));
vi.mock('../apps/web/src/components/toast', () => ({ useToasts: () => ({ push: () => {} }) }));
vi.mock('../apps/web/src/team/workspace/restitch/useRestitchLevels', () => ({
  useRestitchLevels: () => ({ levels: undefined, failed: false })
}));
vi.mock('../apps/web/src/team/workspace/restitch/restitch-settings-cache', () => ({
  cachedRestitchSettings: () => null,
  loadRestitchSettings: () => new Promise(() => {}),
  restitchSettingsKey: () => 'key'
}));

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

it('asks before the stitching settings are closed with a change not saved', async () => {
  await loadLanguage('en');
  const { StitchPlan } = await import('../apps/web/src/studio/stitch/StitchPlan');
  const confirm = vi.spyOn(window, 'confirm').mockReturnValue(false);
  const onSettings = vi.fn();
  render(
    <StitchPlan
      teamId="t"
      ask={{ duration: null } as never}
      onAsk={() => {}}
      onReady={() => {}}
      settings
      onSettings={onSettings}
    />
  );
  await userEvent.click(screen.getByRole('button', { name: 'change' }));
  await userEvent.keyboard('{Escape}');
  expect(confirm).toHaveBeenCalledTimes(1);
  expect(onSettings).not.toHaveBeenCalled();
  // While it is being saved there is nothing to choose: the window waits.
  await userEvent.click(screen.getByRole('button', { name: 'save' }));
  await userEvent.keyboard('{Escape}');
  expect(confirm).toHaveBeenCalledTimes(1);
  expect(onSettings).not.toHaveBeenCalled();
  await userEvent.click(screen.getByRole('button', { name: 'change' }));
  confirm.mockReturnValue(true);
  await userEvent.keyboard('{Escape}');
  expect(onSettings).toHaveBeenCalledWith(false);
});
