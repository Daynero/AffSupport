// @vitest-environment jsdom
import React from 'react';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const rpc = vi.hoisted(() => ({ one: vi.fn(), ifPresent: vi.fn(), teams: [] as unknown[] }));
vi.mock('../apps/web/src/api/team', async original => ({
  ...(await original<typeof import('../apps/web/src/api/team')>()),
  untypedTeamRpc: rpc.one,
  untypedTeamRpcIfPresent: rpc.ifPresent
}));
vi.mock('../apps/web/src/team/TeamContext', async original => ({
  ...(await original<typeof import('../apps/web/src/team/TeamContext')>()),
  useOptionalTeam: () => ({ teams: rpc.teams, loading: false })
}));
import { agentSetup } from '../apps/web/src/api/agent-access';
import { TeamApiError } from '../apps/web/src/api/team';
import AgentAccessSection from '../apps/web/src/pages/account/AgentAccessSection';

const KEY = `soty_${'ab'.repeat(32)}`;
const row = (over: Record<string, unknown> = {}) => ({
  id: 'a1',
  name: 'Claude',
  tail: 'abab',
  level: 'write',
  createdAt: '2026-12-01T10:00:00Z',
  expiresAt: null,
  lastUsedAt: null,
  expired: false,
  spaces: [{ id: 's1', name: 'North' }],
  ...over
});

let clipboard: ReturnType<typeof vi.fn>;
beforeEach(() => {
  localStorage.setItem('language', 'en');
  rpc.one.mockReset();
  rpc.ifPresent.mockReset().mockResolvedValue({ present: true, data: [] });
  rpc.teams = [
    { id: 's1', name: 'North' },
    { id: 's2', name: 'South' }
  ];
});
afterEach(() => {
  cleanup();
  localStorage.clear();
});
const person = () => {
  const user = userEvent.setup();
  clipboard = vi.fn().mockResolvedValue(undefined);
  Object.defineProperty(navigator, 'clipboard', {
    configurable: true,
    value: { writeText: clipboard }
  });
  return user;
};

describe('a person gives their own agent access to Soty', () => {
  it('makes a key for the chosen spaces, shows it once and copies what each client needs', async () => {
    const user = person();
    rpc.one.mockResolvedValue({ ...row(), key: KEY });
    render(<AgentAccessSection />);
    await user.click(screen.getByRole('button', { name: 'Create access' }));
    const form = screen.getByRole('dialog', { name: 'Access for an agent' });
    const submit = within(form).getByRole('button', { name: 'Create access' });
    // No space is chosen for the person when there is more than one.
    expect(submit).toHaveProperty('disabled', true);
    await user.click(within(form).getByRole('checkbox', { name: 'North' }));
    await user.click(submit);
    expect(rpc.one).toHaveBeenCalledWith('create_agent_access', {
      p_name: 'Claude',
      p_level: 'write',
      p_teams: ['s1'],
      p_days: 90
    });

    const shown = await screen.findByRole('dialog', { name: 'Connect your agent' });
    expect(shown.textContent).toContain(`--header "Authorization: Bearer ${KEY}"`);
    await user.click(within(shown).getByRole('button', { name: 'Copy' }));
    expect(clipboard).toHaveBeenLastCalledWith(agentSetup('claude', KEY));
    await user.click(within(shown).getByRole('radio', { name: 'Codex' }));
    await user.click(within(shown).getByRole('button', { name: /Cop/u }));
    expect(clipboard).toHaveBeenLastCalledWith(agentSetup('codex', KEY));

    await user.click(within(shown).getByRole('button', { name: 'Done' }));
    await waitFor(() => expect(document.body.textContent).not.toContain(KEY));
    expect(screen.getByText('North · not used yet')).toBeTruthy();
  });

  it('says why a key was not made and keeps what was filled in', async () => {
    const user = person();
    rpc.teams = [{ id: 's1', name: 'North' }];
    rpc.one.mockRejectedValue(new TeamApiError('RATE_LIMITED', true));
    render(<AgentAccessSection />);
    await user.click(screen.getByRole('button', { name: 'Create access' }));
    const form = screen.getByRole('dialog');
    // The only space needs no question.
    expect(within(form).queryByRole('checkbox')).toBeNull();
    const name = within(form).getByLabelText('Name');
    fireEvent.change(name, { target: { value: 'Codex' } });
    await user.click(within(form).getByRole('button', { name: 'Create access' }));
    expect((await within(form).findByRole('alert')).textContent).toContain('already 20');
    expect(name).toHaveProperty('value', 'Codex');
  });

  it('revokes after a question, and reads the list again when that fails', async () => {
    const user = person();
    rpc.ifPresent.mockResolvedValue({ present: true, data: [row()] });
    rpc.one.mockRejectedValueOnce(new Error('offline')).mockResolvedValue(true);
    render(<AgentAccessSection />);
    const press = async () => {
      await user.click(await screen.findByRole('button', { name: 'Revoke: Claude' }));
      const dialog = await screen.findByRole('dialog', { name: 'Revoke “Claude”?' });
      await user.click(within(dialog).getByRole('button', { name: 'Revoke' }));
    };
    await press();
    await waitFor(() => expect(rpc.ifPresent).toHaveBeenCalledTimes(2));
    expect(screen.getByText('Claude')).toBeTruthy();
    // The question stays and says so: a key thought dead still opens the door.
    const dialog = screen.getByRole('dialog', { name: 'Revoke “Claude”?' });
    expect(within(dialog).getByRole('alert').textContent).toContain('still works');
    await user.click(within(dialog).getByRole('button', { name: 'Revoke' }));
    await waitFor(() => expect(screen.queryByText('Claude')).toBeNull());
    expect(rpc.one).toHaveBeenLastCalledWith('revoke_agent_access', { p_access: 'a1' });
  });

  it('is not drawn on a server without agent access, and marks an access that is over', async () => {
    rpc.ifPresent.mockResolvedValueOnce({ present: false });
    const first = render(<AgentAccessSection />);
    await waitFor(() => expect(first.container.textContent).toBe(''));
    first.unmount();
    rpc.ifPresent.mockResolvedValue({
      present: true,
      data: [row({ expired: true, expiresAt: '2026-12-02T10:00:00Z' })]
    });
    render(<AgentAccessSection />);
    expect(await screen.findByText('Expired')).toBeTruthy();
  });
});
