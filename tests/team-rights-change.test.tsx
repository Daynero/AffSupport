// @vitest-environment jsdom
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import React from 'react';
import { describe, expect, it, vi } from 'vitest';
import { ROLE_PERMISSIONS } from '@video-compressor/shared';
import { ToastProvider } from '../apps/web/src/components/toast';
import { RightsNarrowedNotice } from '../apps/web/src/team/TeamSpace';
import {
  TeamContextOverride,
  TeamProvider,
  useTeam,
  type TeamContextValue
} from '../apps/web/src/team/TeamContext';
import { CatalogRenameDialog } from '../apps/web/src/team/product-catalog/CatalogRenameDialog';

vi.mock('../apps/web/src/auth/AuthContext', () => ({
  useOptionalAuth: () => ({ user: { id: '73000000-0000-4000-8000-000000000001' } })
}));

const words = /Your rights in this space changed/;
const tree = (role: 'editor' | 'viewer') => (
  <TeamContextOverride
    value={{ activeTeam: { id: 'one', permissions: ROLE_PERMISSIONS[role] } } as TeamContextValue}
  >
    <ToastProvider>
      <RightsNarrowedNotice />
    </ToastProvider>
  </TeamContextOverride>
);

describe('rights narrowed while the person is in the space', () => {
  it('says so, and says nothing when they are widened', async () => {
    const view = render(tree('viewer'));
    view.rerender(tree('editor'));
    expect(screen.queryByText(words)).toBeNull();
    view.rerender(tree('viewer'));
    expect(await screen.findByText(words)).toBeTruthy();
  });
});

describe('a window open while the rights change', () => {
  const teamId = '73000000-0000-4000-8000-000000000002';
  const space = (role: 'editor' | 'viewer') =>
    ({ id: teamId, name: 'One', role, permissions: ROLE_PERMISSIONS[role] }) as never;
  const client = {
    context: vi.fn().mockResolvedValue({
      teamId,
      materialId: 'material',
      currentName: 'Old name',
      materialVersion: '1',
      impactVersion: 'proof',
      boundNames: [],
      requiresAcknowledgement: false
    }),
    submit: vi.fn(),
    status: vi.fn()
  };

  it('keeps what was typed in it', async () => {
    let team: TeamContextValue;
    const Probe = () => {
      team = useTeam();
      return null;
    };
    render(
      <TeamProvider initialTeams={[space('editor')]} realtime={false}>
        <Probe />
        <CatalogRenameDialog
          teamId={teamId}
          materialId="material"
          currentName="Old name"
          open
          onClose={vi.fn()}
          onRenamed={vi.fn()}
          client={client}
        />
      </TeamProvider>
    );
    const input = await screen.findByRole('textbox', { name: 'New name' });
    await waitFor(() => expect(input).toHaveProperty('disabled', false));
    fireEvent.change(input, { target: { value: 'Half a new na' } });
    await act(async () => team.replaceTeams([space('viewer')]));
    expect(screen.getByRole('textbox', { name: 'New name' })).toBe(input);
    expect(input).toHaveProperty('value', 'Half a new na');
  });
});
