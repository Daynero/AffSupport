// @vitest-environment jsdom
import React from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import type { LoginItemState } from '../packages/shared/src/types';

const agent = vi.hoisted(() => ({
  value: { connection: 'connected', capabilities: ['login-item-v1'] as string[] }
}));
const client = vi.hoisted(() => ({ fetch: vi.fn(), set: vi.fn() }));

vi.mock('../apps/web/src/AgentContext', () => ({ useAgent: () => agent.value }));
vi.mock('../apps/web/src/api/client', () => ({
  fetchLoginItemState: client.fetch,
  setLoginItemEnabled: client.set
}));

const { default: StartAtSignIn } = await import('../apps/web/src/components/StartAtSignIn');

function state(overrides: Partial<LoginItemState> = {}): LoginItemState {
  return {
    supported: true,
    enabled: true,
    status: 'enabled',
    detail: null,
    pending: false,
    startReason: 'manual',
    ...overrides
  };
}

afterEach(() => {
  cleanup();
  vi.resetAllMocks();
  agent.value = { connection: 'connected', capabilities: ['login-item-v1'] };
});

describe('«Запускати Soty під час входу» on «На цьому комп’ютері»', () => {
  it('draws nothing for a local app that does not advertise it', async () => {
    agent.value = { connection: 'connected', capabilities: [] };
    const { container } = render(<StartAtSignIn />);
    await Promise.resolve();
    expect(container.innerHTML).toBe('');
    expect(client.fetch).not.toHaveBeenCalled();
  });

  it('stands where the system says and turns off through the local app', async () => {
    client.fetch.mockResolvedValue(state());
    client.set.mockResolvedValue(state({ enabled: false, status: 'disabled' }));
    render(<StartAtSignIn />);
    const toggle = await screen.findByRole<HTMLInputElement>('switch');
    expect(toggle.checked).toBe(true);
    await userEvent.click(toggle);
    expect(client.set).toHaveBeenCalledWith(false);
    await waitFor(() => expect(screen.getByRole<HTMLInputElement>('switch').checked).toBe(false));
  });

  it('says where to lift a block it cannot overrule', async () => {
    client.fetch.mockResolvedValue(
      state({ enabled: false, status: 'blocked', detail: 'task-manager' })
    );
    render(<StartAtSignIn />);
    const toggle = await screen.findByRole<HTMLInputElement>('switch');
    expect(toggle.checked).toBe(false);
    expect(toggle.disabled).toBe(true);
    expect(screen.getByText(/Task Manager|Диспетчері задач/u)).toBeTruthy();
  });

  it('says so when the change failed', async () => {
    client.fetch.mockResolvedValue(state({ enabled: false, status: 'disabled' }));
    client.set.mockRejectedValue(new Error('500'));
    render(<StartAtSignIn />);
    await userEvent.click(await screen.findByRole('switch'));
    expect(await screen.findByRole('alert')).toBeTruthy();
    expect(screen.getByRole<HTMLInputElement>('switch').checked).toBe(false);
  });
});
