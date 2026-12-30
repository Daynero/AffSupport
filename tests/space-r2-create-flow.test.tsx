// @vitest-environment jsdom
import React from 'react';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const address = vi.hoisted(() => ({
  channel: 'next' as 'next' | 'production' | 'other',
  environment: 'production' as 'production' | 'beta'
}));
vi.mock('../apps/web/src/lib/config', async importOriginal => ({
  ...(await importOriginal<typeof import('../apps/web/src/lib/config')>()),
  siteChannel: () => address.channel,
  configuredEnvironment: () => address.environment
}));
const rpc = vi.hoisted(() => vi.fn());
vi.mock('../apps/web/src/lib/supabase', async importOriginal => ({
  ...(await importOriginal<typeof import('../apps/web/src/lib/supabase')>()),
  withFreshSession: <T,>(run: () => PromiseLike<T>) => run(),
  requireSupabaseClient: () => ({ rpc })
}));

import { TeamApiError, type TeamContextSnapshot } from '../apps/web/src/api/team';
import { AuthContextOverride } from '../apps/web/src/auth/AuthContext';
import { TeamProvider } from '../apps/web/src/team/TeamContext';
import { CreateSpaceWizard } from '../apps/web/src/team/create/CreateSpaceWizard';
import { spaceReadiness } from '../apps/web/src/team/lobby/SpaceCard';
import { makeClient } from './team-space-fixtures';
import { adminAuthStub } from './support/auth-stub';

/**
 * 057 T017 — creating a space on Soty storage (R2) from the web (T018). The choice is offered
 * on the `next` address to a pilot only and never on the production address; an R2 space is
 * ready without a Drive folder; the team list asks v2 away from production and falls back to
 * the old list on a database without it.
 */

const ALL = {
  view: true,
  download: true,
  upload: true,
  edit: true,
  delete: true,
  process: true,
  manage_members: true,
  manage_metadata: true
};
const R2_SPACE: TeamContextSnapshot = {
  id: '05713000-0000-4000-8000-000000000011',
  name: 'My space',
  role: 'owner',
  permissions: ALL,
  connectionState: 'none',
  storageBackend: 'r2'
};

beforeEach(() => {
  localStorage.setItem('language', 'en');
  address.channel = 'next';
  address.environment = 'production';
});
afterEach(() => {
  cleanup();
  rpc.mockReset();
});

function wizard(client: ReturnType<typeof makeClient>, onCreated = vi.fn()) {
  return render(
    <AuthContextOverride value={adminAuthStub()}>
      <TeamProvider realtime={false}>
        <CreateSpaceWizard
          client={client}
          resumeTeamId={null}
          onCancel={() => {}}
          onCreated={onCreated}
        />
      </TeamProvider>
    </AuthContextOverride>
  );
}

describe('the create wizard', () => {
  it.each(['next', 'production'] as const)(
    'makes every new space on Soty storage, with no folder step (%s address)',
    async channel => {
      address.channel = channel;
      const createR2Space = vi.fn(async () => R2_SPACE);
      const client = makeClient({ createR2Space });
      const onCreated = vi.fn();
      wizard(client, onCreated);
      expect(await screen.findByText(/ready as soon as it has a name/u)).toBeTruthy();
      // One step is not counted, and its button says what it does.
      expect(screen.queryByText(/Step \d+ of \d+/u)).toBeNull();
      expect(screen.queryByText(/On Soty storage|Google Drive/u)).toBeNull();
      fireEvent.click(screen.getByRole('button', { name: 'Create' }));
      await waitFor(() => expect(onCreated).toHaveBeenCalledWith(R2_SPACE.id));
      expect(createR2Space).toHaveBeenCalledWith(
        'My space',
        expect.stringMatching(/^[0-9a-f-]{36}$/u)
      );
    }
  );

  it('at the limit says why before Create (20261229400000)', async () => {
    const r2SpaceAllowance = vi.fn(async () => ({ maxSpaces: 1, ownedSpaces: 1 }));
    const client = makeClient({ r2SpaceAllowance, createR2Space: vi.fn() });
    wizard(client);
    expect(await screen.findByText('You may have at most 1 space on Soty storage.')).toBeTruthy();
    const proceed = screen.getByRole('button', { name: 'Create' }) as HTMLButtonElement;
    expect(proceed.disabled).toBe(true);
    fireEvent.submit(proceed.closest('form')!);
    expect(client.createR2Space).not.toHaveBeenCalled();
  });

  it('without a tariff, a pilot seat or an admin says why before the name is typed', async () => {
    const r2SpaceAllowance = vi.fn(async () => ({
      maxSpaces: 1,
      ownedSpaces: 0,
      canCreate: false
    }));
    const createR2Space = vi.fn();
    wizard(makeClient({ r2SpaceAllowance, createR2Space }));
    expect(await screen.findByText(/A space needs a plan/u)).toBeTruthy();
    expect(screen.queryByText(/at most/u)).toBeNull();
    const proceed = screen.getByRole('button', { name: 'Create' }) as HTMLButtonElement;
    expect(proceed.disabled).toBe(true);
    fireEvent.submit(proceed.closest('form')!);
    expect(createR2Space).not.toHaveBeenCalled();
  });

  it('a database that does not say who may create leaves creation to its own refusal', async () => {
    const r2SpaceAllowance = vi.fn(async () => ({ maxSpaces: 1, ownedSpaces: 0 }));
    const createR2Space = vi.fn(async () => R2_SPACE);
    const onCreated = vi.fn();
    wizard(makeClient({ r2SpaceAllowance, createR2Space }), onCreated);
    await waitFor(() => expect(r2SpaceAllowance).toHaveBeenCalled());
    expect(screen.queryByText(/comes with a plan/u)).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Create' }));
    await waitFor(() => expect(onCreated).toHaveBeenCalledWith(R2_SPACE.id));
  });

  it('a creation refused for the permit asks again, so the step says why', async () => {
    let canCreate = true;
    const r2SpaceAllowance = vi.fn(async () => ({ maxSpaces: 1, ownedSpaces: 0, canCreate }));
    const createR2Space = vi.fn(async () => {
      canCreate = false;
      throw new TeamApiError('PERMISSION_DENIED', false);
    });
    wizard(makeClient({ r2SpaceAllowance, createR2Space }));
    await waitFor(() => expect(r2SpaceAllowance).toHaveBeenCalledTimes(1));
    fireEvent.click(screen.getByRole('button', { name: 'Create' }));
    expect(await screen.findByText(/A space needs a plan/u)).toBeTruthy();
    expect(r2SpaceAllowance).toHaveBeenCalledTimes(2);
  });

  it('below the limit says nothing and creates', async () => {
    const r2SpaceAllowance = vi.fn(async () => ({ maxSpaces: 5, ownedSpaces: 4 }));
    const createR2Space = vi.fn(async () => R2_SPACE);
    const onCreated = vi.fn();
    wizard(makeClient({ r2SpaceAllowance, createR2Space }), onCreated);
    await waitFor(() => expect(r2SpaceAllowance).toHaveBeenCalled());
    expect(screen.queryByText(/at most/u)).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Create' }));
    await waitFor(() => expect(onCreated).toHaveBeenCalledWith(R2_SPACE.id));
  });

  it('a creation refused at the limit says so, then shows the limit', async () => {
    let owned = 1;
    const r2SpaceAllowance = vi.fn(async () => ({ maxSpaces: 2, ownedSpaces: owned }));
    const createR2Space = vi.fn(async () => {
      owned = 2;
      throw new TeamApiError('SPACE_LIMIT_REACHED', false);
    });
    wizard(makeClient({ r2SpaceAllowance, createR2Space }));
    await waitFor(() => expect(r2SpaceAllowance).toHaveBeenCalledTimes(1));
    fireEvent.click(screen.getByRole('button', { name: 'Create' }));
    expect(await screen.findByText(/as many spaces on Soty storage as you may/u)).toBeTruthy();
    expect(await screen.findByText('You may have at most 2 spaces on Soty storage.')).toBeTruthy();
    expect(r2SpaceAllowance).toHaveBeenCalledTimes(2);
    expect((screen.getByRole('button', { name: 'Create' }) as HTMLButtonElement).disabled).toBe(
      true
    );
  });
});

describe('readiness of an R2 space', () => {
  it('is ready without any Drive connection, for its owner and its members', () => {
    expect(spaceReadiness(R2_SPACE)).toBe('ready');
    expect(spaceReadiness({ ...R2_SPACE, role: 'viewer' })).toBe('ready');
    // A Drive space without a folder is still unfinished, as before.
    expect(spaceReadiness({ ...R2_SPACE, storageBackend: undefined })).toBe('setup_incomplete');
    expect(spaceReadiness({ ...R2_SPACE, storageBackend: 'drive', role: 'viewer' })).toBe(
      'preparing'
    );
  });
});

describe('teamApi.listTeams', () => {
  const row = (fields: Record<string, unknown> = {}) => ({
    id: R2_SPACE.id,
    name: 'Pilot',
    role: 'owner',
    permissions: ALL,
    connection_state: 'none',
    ...fields
  });

  async function freshApi() {
    vi.resetModules();
    return (await import('../apps/web/src/api/team')).teamApi;
  }

  it('away from production asks v2 and keeps the backend of each space', async () => {
    rpc.mockImplementation(async (name: string) =>
      name === 'list_my_teams_v2'
        ? {
            data: [row({ storage_backend: 'r2', storage_pilot: true, content_revision: 0 })],
            error: null
          }
        : { data: [], error: null }
    );
    const teams = await (await freshApi()).listTeams();
    expect(rpc).toHaveBeenCalledWith('list_my_teams_v2', {});
    expect(teams).toEqual([expect.objectContaining({ id: R2_SPACE.id, storageBackend: 'r2' })]);
  });

  it('on the production address lists R2 spaces too, since 1.8.1', async () => {
    address.channel = 'production';
    rpc.mockImplementation(async (name: string) =>
      name === 'list_my_teams_v2'
        ? {
            data: [row({ storage_backend: 'r2', storage_pilot: true, content_revision: 0 })],
            error: null
          }
        : { data: [], error: null }
    );
    const teams = await (await freshApi()).listTeams();
    expect(rpc).toHaveBeenCalledWith('list_my_teams_v2', {});
    expect(teams).toEqual([expect.objectContaining({ id: R2_SPACE.id, storageBackend: 'r2' })]);
  });

  it('falls back to list_my_teams on PGRST202, and stays there', async () => {
    rpc.mockImplementation(async (name: string) =>
      name === 'list_my_teams_v2'
        ? { data: null, error: { code: 'PGRST202', message: 'Could not find the function' } }
        : { data: [row()], error: null }
    );
    const api = await freshApi();
    expect(await api.listTeams()).toHaveLength(1);
    expect(await api.listTeams()).toHaveLength(1);
    expect(rpc.mock.calls.map(([name]) => name)).toEqual([
      'list_my_teams_v2',
      'list_my_teams',
      'list_my_teams'
    ]);
  });

  it('any other v2 failure is a failure, not a silent fallback', async () => {
    rpc.mockImplementation(async () => ({
      data: null,
      error: { code: '42501', message: 'PERMISSION_DENIED' }
    }));
    await expect((await freshApi()).listTeams()).rejects.toMatchObject({
      code: 'PERMISSION_DENIED'
    });
  });

  it('refuses a backend it does not know', async () => {
    rpc.mockImplementation(async () => ({ data: [row({ storage_backend: 's3' })], error: null }));
    await expect((await freshApi()).listTeams()).rejects.toMatchObject({
      code: 'INVALID_RESPONSE'
    });
  });
});
