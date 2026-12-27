// @vitest-environment jsdom
import React from 'react';
import { cleanup, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { releaseArtifactName, type StableReleaseManifest } from '@video-compressor/shared';
import { AgentNote } from '../apps/web/src/inserts/AgentNote';
import { OPEN_NATIVE_APP_UPDATE } from '../apps/web/src/updates/openNativeAppUpdate';
import { renderWithAgent } from './support/fake-agent';

/*
 * An app older than the Studio. Only a Mac app that updates itself answers the event the update
 * button sends; every other one, Windows among them, had a button that did nothing.
 */
const OLD = 'Update Soty on this computer to make inserts.';
const WINDOWS = `https://github.com/Daynero/AffSupport/releases/download/v1.8.6/${releaseArtifactName('windows-x64', '1.8.6')}`;
const MANIFEST = {
  version: '1.8.6',
  artifacts: { 'windows-x64': { url: WINDOWS, sha256: 'c'.repeat(64) } }
} as StableReleaseManifest;
const asked = vi.fn();
const note = (agent: Parameters<typeof renderWithAgent>[1]) =>
  renderWithAgent(<AgentNote />, agent);

beforeEach(() => {
  localStorage.setItem('language', 'en');
  window.addEventListener(OPEN_NATIVE_APP_UPDATE, asked);
});
afterEach(() => {
  window.removeEventListener(OPEN_NATIVE_APP_UPDATE, asked);
  asked.mockClear();
  cleanup();
  localStorage.clear();
});

it('opens the app’s own update where it has one', async () => {
  note({ capabilities: ['native-app-updates-v1'] });
  expect(screen.getByText(OLD)).toBeTruthy();
  await userEvent.click(screen.getByRole('button', { name: 'Update Soty' }));
  expect(asked).toHaveBeenCalledOnce();
});

it.each(['connected', 'agent_update_required'] as const)(
  'gives the installer to an app that does not update itself (%s)',
  connection => {
    note({
      connection,
      capabilities: [],
      agentRuntime: { platform: 'windows', architecture: 'x64' },
      releaseManifest: { status: 'ready', manifest: MANIFEST }
    });
    expect(screen.getByText(OLD)).toBeTruthy();
    expect(screen.getByRole('link', { name: 'Update Soty' }).getAttribute('href')).toBe(WINDOWS);
    expect(screen.queryByRole('button', { name: 'Reconnect' })).toBeNull();
  }
);
