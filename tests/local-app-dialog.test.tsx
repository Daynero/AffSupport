// @vitest-environment jsdom
import React from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { RELEASE_DOWNLOAD_URL, type StableReleaseManifest } from '../packages/shared/src/release';
import { AgentContextOverride, type AgentContextValue } from '../apps/web/src/AgentContext';
import LocalAppDialog from '../apps/web/src/components/LocalAppDialog';
import { markAgentSeen } from '../apps/web/src/api/client';
import { emptyQueueState } from './web-auth-helpers';
import { fakeAgentValue } from './support/fake-agent';
import { expectPrimaryAction, expectSecondaryAction } from './support/design-system';

const WINDOWS_ARTIFACT_URL =
  'https://github.com/Daynero/AffSupport/releases/download/v0.9.0/Soty-Agent-v0.9.0-Windows-x64.exe';
const MAC_ARTIFACT_URL =
  'https://github.com/Daynero/AffSupport/releases/download/v0.9.0/Soty-Agent-v0.9.0-macOS-arm64.dmg';

function manifestWith(artifacts: StableReleaseManifest['artifacts']): StableReleaseManifest {
  return {
    schemaVersion: 1,
    channel: 'stable',
    version: '0.9.0',
    buildNumber: '30',
    buildId: '0.9.0+30',
    apiVersion: 5,
    minimumSupportedVersion: '0.4.0',
    publishedAt: '2026-07-29T00:00:00.000Z',
    artifacts,
    toolRequirements: {
      compressor: {},
      landingOptimizer: {},
      landingPreview: {},
      transcription: {},
      teamWorkspace: {},
      stitcher: {}
    }
  };
}

function mockNavigator(platform: string, userAgent: string) {
  vi.spyOn(window.navigator, 'platform', 'get').mockReturnValue(platform);
  vi.spyOn(window.navigator, 'userAgent', 'get').mockReturnValue(userAgent);
}

function agentValue(): AgentContextValue {
  return fakeAgentValue({
    connection: 'not_installed_or_not_running',
    state: emptyQueueState,
    connectedOnce: false,
    agentVersion: null,
    agentBuildId: null,
    agentChannel: null,
    agentApiVersion: null,
    toolAvailable: () => false,
    toolAvailability: () => 'disconnected',
    teamWorkspaceAvailable: false,
    teamWorkspaceAvailability: 'disconnected'
  });
}

beforeEach(() => {
  localStorage.clear();
  sessionStorage.clear();
  localStorage.setItem('language', 'uk');
});

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

describe('local app platform choices', () => {
  it('always offers Apple Silicon and explains that Windows is still in development', async () => {
    mockNavigator('Win32', 'Mozilla/5.0 (Windows NT 10.0; Win64; x64)');

    render(
      <AgentContextOverride value={agentValue()}>
        <LocalAppDialog tool="compressor" connection="not_installed_or_not_running" />
      </AgentContextOverride>
    );

    // With no Windows installer the Mac one is the single main button, even for a Windows visitor.
    const macLink = screen.getByRole('link', { name: 'Завантажити для Mac' });
    expect(macLink.getAttribute('href')).toBe(RELEASE_DOWNLOAD_URL);

    await userEvent.click(screen.getByRole('button', { name: 'Windows' }));
    expect(screen.getByRole('heading', { name: 'Soty для Windows' })).toBeTruthy();
    expect(
      screen.getByText(
        'Файл установки для Windows зараз недоступний. Сповістимо, щойно він з’явиться.'
      )
    ).toBeTruthy();

    // The close control is an icon button: "Закрити" is its accessible name,
    // not its text content, so it has to be queried by role.
    await userEvent.click(screen.getByRole('button', { name: 'Закрити' }));
    expect(
      screen.queryByText(
        'Файл установки для Windows зараз недоступний. Сповістимо, щойно він з’явиться.'
      )
    ).toBeNull();
  });

  it('keeps both platform downloads equally prominent for Windows visitors once shipped', () => {
    mockNavigator('Win32', 'Mozilla/5.0 (Windows NT 10.0; Win64; x64)');
    const value = agentValue();
    value.releaseManifest = {
      status: 'ready',
      manifest: manifestWith({
        'macos-arm64': { url: MAC_ARTIFACT_URL, sha256: 'a'.repeat(64) },
        'windows-x64': { url: WINDOWS_ARTIFACT_URL, sha256: 'b'.repeat(64) }
      })
    };

    render(
      <AgentContextOverride value={value}>
        <LocalAppDialog tool="compressor" connection="not_installed_or_not_running" />
      </AgentContextOverride>
    );

    // One main button for the detected system; the other one waits under "Other system".
    const windowsLink = screen.getByRole('link', { name: 'Завантажити для Windows' });
    expect(windowsLink.getAttribute('href')).toBe(WINDOWS_ARTIFACT_URL);
    const macLink = screen.getByRole('link', { name: 'Mac' });
    expect(macLink.getAttribute('href')).toBe(MAC_ARTIFACT_URL);
    // The coming-soon trigger is gone once the artifact exists.
    expect(screen.queryByRole('button', { name: 'Windows' })).toBeNull();
  });

  it('keeps both platform downloads equally prominent for Mac visitors', () => {
    mockNavigator('MacIntel', 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7)');
    const value = agentValue();
    value.releaseManifest = {
      status: 'ready',
      manifest: manifestWith({
        'macos-arm64': { url: MAC_ARTIFACT_URL, sha256: 'a'.repeat(64) },
        'windows-x64': { url: WINDOWS_ARTIFACT_URL, sha256: 'b'.repeat(64) }
      })
    };

    render(
      <AgentContextOverride value={value}>
        <LocalAppDialog tool="compressor" connection="not_installed_or_not_running" />
      </AgentContextOverride>
    );

    const macLink = screen.getByRole('link', { name: 'Завантажити для Mac' });
    expect(macLink.getAttribute('href')).toBe(MAC_ARTIFACT_URL);
    const windowsLink = screen.getByRole('link', { name: 'Windows' });
    expect(windowsLink.getAttribute('href')).toBe(WINDOWS_ARTIFACT_URL);
  });
});

describe('a browser that cannot see an Agent it has met before', () => {
  // Safari, Firefox's tracking protection and a declined Chrome local-network
  // prompt all fail the loopback probe the same way an absent Agent does. The
  // dialog cannot tell them apart, so what it remembers decides the wording.
  it('leads with the download when nothing suggests Soty is installed', () => {
    mockNavigator('MacIntel', 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7)');

    render(
      <AgentContextOverride value={agentValue()}>
        <LocalAppDialog tool="compressor" connection="not_installed_or_not_running" />
      </AgentContextOverride>
    );

    expect(screen.getByRole('heading', { name: 'Встановіть застосунок Soty' })).toBeTruthy();
    expectSecondaryAction(screen.getByRole('link', { name: 'Відкрити Soty' }));
  });

  it('leads with opening Soty, on the tool that was asked for, once it has answered once', () => {
    mockNavigator('MacIntel', 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7)');
    history.replaceState(null, '', '/tools/transcription');
    markAgentSeen();

    render(
      <AgentContextOverride value={agentValue()}>
        <LocalAppDialog tool="transcription" connection="not_installed_or_not_running" />
      </AgentContextOverride>
    );

    expect(screen.getByRole('heading', { name: 'Відкрийте Soty, щоб продовжити' })).toBeTruthy();
    const open = screen.getByRole('link', { name: 'Відкрити Soty' });
    expectPrimaryAction(open);
    expect(open.getAttribute('href')).toBe(
      'http://127.0.0.1:43120/local?to=%2Ftools%2Ftranscription'
    );
    // The installers stay on screen: this is a guess, and someone who really
    // has uninstalled Soty must not be cornered by it.
    expect(screen.getByRole('link', { name: 'Завантажити для Mac' })).toBeTruthy();
  });

  it('still asks for a download when the installed build is too old for the tool', () => {
    mockNavigator('MacIntel', 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7)');
    markAgentSeen();

    render(
      <AgentContextOverride value={agentValue()}>
        <LocalAppDialog tool="compressor" connection="agent_update_required" />
      </AgentContextOverride>
    );

    // Opening an Agent that cannot run this tool would just bounce the user
    // back, so the update copy wins over what we remember.
    expect(screen.getByRole('heading', { name: 'Потрібно оновити Soty' })).toBeTruthy();
    expect(screen.queryByRole('link', { name: 'Відкрити Soty' })).toBeNull();
  });
});

describe('local app download analytics (049)', () => {
  it('records which installer was requested, keeping the tool', async () => {
    mockNavigator('MacIntel', 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7)');
    const intelUrl =
      'https://github.com/Daynero/AffSupport/releases/download/v0.9.0/Soty-v0.9.0-macOS-x64.dmg';
    const { analytics } = await import('../apps/web/src/analytics/service');
    const track = vi.spyOn(analytics, 'track').mockImplementation(() => {});
    render(
      <AgentContextOverride
        value={{
          ...agentValue(),
          releaseManifest: {
            status: 'ready',
            manifest: manifestWith({
              'macos-arm64': { url: MAC_ARTIFACT_URL, sha256: 'a'.repeat(64) },
              'macos-x64': { url: intelUrl, sha256: 'b'.repeat(64) }
            })
          }
        }}
      >
        <LocalAppDialog tool="transcription" connection="not_installed_or_not_running" />
      </AgentContextOverride>
    );
    const intel = screen.getByRole('link', { name: 'Mac з Intel' });
    expect(intel.getAttribute('href')).toBe(intelUrl);
    intel.addEventListener('click', event => event.preventDefault());
    await userEvent.click(intel);
    expect(track).toHaveBeenCalledWith('install_download_clicked', {
      tool_identifier: 'transcription',
      installer_target: 'macos-x64'
    });
  });
});
