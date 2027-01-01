// @vitest-environment jsdom
import React from 'react';
import { cleanup, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { SpaceAccess } from '@video-compressor/shared';
import * as teamModule from '../apps/web/src/api/team';
import { AuthContextOverride } from '../apps/web/src/auth/AuthContext';
import { TeamProvider } from '../apps/web/src/team/TeamContext';
import { TeamSpace } from '../apps/web/src/team/TeamSpace';
import { makeClient } from './team-space-fixtures';
import { adminAuthStub } from './support/auth-stub';
import './support/preload-workspace';

afterEach(() => {
  cleanup();
  localStorage.clear();
  vi.restoreAllMocks();
});

const paused = {
  mode: 'blocked',
  teams: [
    {
      teamId: '20000000-0000-4000-8000-000000000001',
      name: 'Paused space',
      role: 'editor',
      accessState: 'blocked',
      ownerName: 'Olena',
      tariff: { isOwner: false, plan: null, endsOn: null, tariffToday: '2026-12-24' }
    }
  ]
} as unknown as SpaceAccess;

describe('every space of this account is paused', () => {
  it('still shows the waiting invitation, so it can be answered', async () => {
    window.history.replaceState(null, '', '/team?all=1');
    const client = makeClient({
      listTeams: vi.fn().mockResolvedValue([]),
      listMyInvitations: vi.fn().mockResolvedValue([
        {
          id: 'invitation-1',
          teamId: '20000000-0000-4000-8000-000000000002',
          teamName: 'Media buyers',
          inviterName: 'Ihor',
          targetEmail: 'me@example.test',
          initialRole: 'editor',
          state: 'pending',
          deliveryState: 'sent',
          deliveryErrorCode: null,
          expiresAt: '2099-01-01T00:00:00.000Z'
        }
      ])
    });
    render(
      <AuthContextOverride value={adminAuthStub({ isAdmin: false })}>
        <TeamProvider realtime={false}>
          <TeamSpace
            client={client}
            accessClient={{ getMySpaceAccess: async () => paused }}
            directAddMode="disabled"
          />
        </TeamProvider>
      </AuthContextOverride>
    );

    expect(await screen.findByText('Media buyers')).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Accept' })).toBeTruthy();
  });

  it('shows a team that asks the paused space to join it', async () => {
    window.history.replaceState(null, '', '/team?all=1');
    vi.spyOn(teamModule, 'untypedTeamRpcIfPresent').mockImplementation(async name => ({
      present: true,
      data:
        name === 'my_crew_asks'
          ? [
              {
                id: 'ask-1',
                home: 'Head space',
                head: 'Roman',
                gb: 30,
                held: true,
                wants: null,
                stands: true,
                spaces: [
                  { id: paused.teams[0]!.teamId, name: 'Paused space', usedGb: 1, empty: false }
                ],
                busy: []
              }
            ]
          : null
    }));
    render(
      <AuthContextOverride value={adminAuthStub({ isAdmin: false })}>
        <TeamProvider realtime={false}>
          <TeamSpace
            client={makeClient({ listTeams: vi.fn().mockResolvedValue([]) })}
            accessClient={{ getMySpaceAccess: async () => paused }}
            directAddMode="disabled"
          />
        </TeamProvider>
      </AuthContextOverride>
    );

    expect(await screen.findByText(/^Roman (invites you|кличе вас)/u)).toBeTruthy();
    expect(screen.getByRole('button', { name: /^(Join|Приєднатися)$/u })).toBeTruthy();
  });

  it('names each paused space to its owner, who may have two', async () => {
    window.history.replaceState(null, '', '/team?all=1');
    const [space] = paused.teams;
    const mine = ['First space', 'Second space'].map((name, index) => ({
      ...space,
      teamId: `20000000-0000-4000-8000-00000000001${index}`,
      name,
      role: 'owner',
      tariff: { ...space!.tariff, isOwner: true, endsOn: '2026-12-14' }
    }));
    render(
      <AuthContextOverride value={adminAuthStub({ isAdmin: false })}>
        <TeamProvider realtime={false}>
          <TeamSpace
            client={makeClient({ listTeams: vi.fn().mockResolvedValue([]) })}
            accessClient={{
              getMySpaceAccess: async () => ({ ...paused, teams: mine }) as unknown as SpaceAccess
            }}
            directAddMode="disabled"
          />
        </TeamProvider>
      </AuthContextOverride>
    );

    expect(await screen.findByRole('heading', { name: /First space/ })).toBeTruthy();
    expect(screen.getByRole('heading', { name: /Second space/ })).toBeTruthy();
  });
});
