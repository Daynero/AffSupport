// @vitest-environment jsdom
import React from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { AgentContextOverride, type AgentContextValue } from '../apps/web/src/AgentContext';
import { AgentLockProvider } from '../apps/web/src/agent-lock/AgentLockProvider';
import { ToolSetupState } from '../apps/web/src/components/ToolSetupState';
import { toolByPath } from '../apps/web/src/lib/tool-registry';
import { emptyQueueState } from './web-auth-helpers';
import { fakeAgentValue } from './support/fake-agent';

/**
 * 070, T039 / FR-029: a tool opened with no Soty on this computer is not an
 * empty page. 077: its own page says what the tool is and what it needs, with the
 * way to get it; the setup dialog opens from the button, not by itself.
 */

function agentValue(overrides: Partial<AgentContextValue> = {}): AgentContextValue {
  return fakeAgentValue({
    connection: 'not_installed_or_not_running',
    state: emptyQueueState,
    connectedOnce: false,
    agentVersion: null,
    toolAvailable: () => false,
    toolAvailability: () => 'disconnected',
    ...overrides
  });
}

beforeEach(() => {
  localStorage.clear();
  localStorage.setItem('language', 'uk');
});

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

describe('a tool without the local app', () => {
  it('says what the tool is and that Soty on this computer runs it, without opening anything', async () => {
    const compressor = toolByPath('/compressor')!;
    render(
      <AgentContextOverride value={agentValue()}>
        <AgentLockProvider>
          <ToolSetupState tool={compressor} connection="not_installed_or_not_running" />
        </AgentLockProvider>
      </AgentContextOverride>
    );
    // 077: the page says it; a dialog over it saying the same thing no longer opens itself.
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(screen.getByRole('heading', { name: 'Відеокомпресор' })).toBeTruthy();
    expect(screen.getByText(/Працює в Soty на цьому комп’ютері/u)).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Перепідключити' })).toBeTruthy();
    // The download is the dialog's choice of platform, opened from the page.
    await userEvent.click(screen.getByRole('button', { name: 'Встановити Soty' }));
    expect(screen.getByRole('dialog')).toBeTruthy();
  });

  it('asks for an update, not an install, when the app is too old for the tool', () => {
    const compressor = toolByPath('/compressor')!;
    render(
      <AgentContextOverride value={agentValue({ connection: 'agent_update_required' })}>
        <AgentLockProvider>
          <ToolSetupState tool={compressor} connection="agent_update_required" />
        </AgentLockProvider>
      </AgentContextOverride>
    );
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(screen.getByText(/Потребує новішої версії Soty/u)).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Оновити Soty' })).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Перепідключити' })).toBeNull();
  });
});
