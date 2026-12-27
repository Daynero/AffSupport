// @vitest-environment jsdom
import React from 'react';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, expect, it, vi } from 'vitest';
import { Modal } from '../apps/web/src/components/ui/Overlay';
import { navigateTo } from '../apps/web/src/lib/navigation';
import { spaceRouteFor } from '../apps/web/src/team/SpaceSettingsLink';
import { TeamProvider } from '../apps/web/src/team/TeamContext';
import { TeamSpace } from '../apps/web/src/team/TeamSpace';
import { buildTeamRoute, type TeamRouteQuery } from '../apps/web/src/team/routes';
import { makeClient, makeTeam } from './team-space-fixtures';
import '../apps/web/src/team/workspace/WorkspaceShell';

// The launches, stood in for: the quick window is open while the address says so.
vi.mock('../apps/web/src/team/launches/LaunchSpace', () => ({
  LaunchSpace: ({ query }: { query: TeamRouteQuery }) =>
    query.quick ? (
      <Modal title="Quick launch" onClose={() => window.history.back()}>
        <input aria-label="kept draft" />
      </Modal>
    ) : (
      <p>launches list</p>
    )
}));
vi.mock('../apps/web/src/studio/landings', () => ({ useRecentLandings: () => [] }));

afterEach(() => {
  cleanup();
  localStorage.clear();
  window.history.replaceState(null, '', '/');
});

it('closes only the settings opened over the quick launch, and keeps it through their tabs', async () => {
  const team = makeTeam();
  const client = makeClient({
    listTeams: vi.fn().mockResolvedValue([team]),
    listMaterials: vi.fn().mockResolvedValue([])
  });
  localStorage.setItem('wishly.active-team.v1', team.id);
  window.history.replaceState(
    null,
    '',
    buildTeamRoute({ spaceId: team.id, section: 'launches', query: { quick: true } })
  );
  render(
    <TeamProvider realtime={false}>
      <TeamSpace client={client} directAddMode="disabled" />
    </TeamProvider>
  );
  const draft = await screen.findByLabelText('kept draft', undefined, { timeout: 10_000 });
  fireEvent.change(draft, { target: { value: 'typed' } });
  act(() => navigateTo(spaceRouteFor(team.id, { kind: 'settings', tab: 'restitch' })));
  const settings = await screen.findByRole('dialog', { name: 'Space settings' });
  const other = [...settings.querySelectorAll<HTMLElement>('[role="tab"]')].find(
    tab => tab.getAttribute('aria-selected') !== 'true'
  );
  expect(other).toBeTruthy();
  await userEvent.setup().click(other!);
  await waitFor(() =>
    expect(new URLSearchParams(window.location.search).get('tab')).not.toBe('restitch')
  );
  expect(new URLSearchParams(window.location.search).get('quick')).toBe('1');

  fireEvent.keyDown(document, { key: 'Escape' });
  await waitFor(() => expect(screen.queryByRole('dialog', { name: 'Space settings' })).toBeNull());
  expect(new URLSearchParams(window.location.search).get('quick')).toBe('1');
  expect(new URLSearchParams(window.location.search).has('settings')).toBe(false);
  expect(screen.getByLabelText('kept draft')).toBe(draft);
  expect((draft as HTMLInputElement).value).toBe('typed');
}, 20_000);
