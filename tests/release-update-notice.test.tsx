// @vitest-environment jsdom
import React from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import type { StableReleaseManifest } from '../packages/shared/src/release';
import { AgentContextOverride, type AgentContextValue } from '../apps/web/src/AgentContext';
import { fakeAgentValue } from './support/fake-agent.js';
import ReleaseUpdateNotice from '../apps/web/src/components/ReleaseUpdateNotice';
import { emptyQueueState } from './web-auth-helpers';
import { nativeCandidate } from './support/native-app-updates.js';

const DISMISSED_RELEASE_KEY = 'wishly.release-notice.dismissed.v1';

function releaseManifest(
  version = '0.6.2',
  buildNumber = '14',
  summary: StableReleaseManifest['summary'] = {
    en: 'A new transcription tool is available.',
    uk: 'Додано новий інструмент транскрипції.'
  }
): StableReleaseManifest {
  return {
    schemaVersion: 1,
    channel: 'stable',
    version,
    buildNumber,
    buildId: `${version}+${buildNumber}`,
    apiVersion: 5,
    minimumSupportedVersion: '0.4.0',
    publishedAt: '2026-07-21T12:00:00.000Z',
    summary,
    artifacts: {
      'macos-arm64': {
        url: `https://github.com/Daynero/AffSupport/releases/download/v${version}/Soty-v${version}.dmg`,
        sha256: 'a'.repeat(64)
      }
    },
    toolRequirements: {
      compressor: { compressor: 2 },
      landingOptimizer: { landingOptimizer: 2 },
      landingPreview: { landingPreview: 1 },
      transcription: { transcription: 5 },
      teamWorkspace: {},
      stitcher: {}
    }
  };
}

function agentValue(manifest = releaseManifest()): AgentContextValue {
  return fakeAgentValue({
    connection: 'connected',
    state: emptyQueueState,
    setState: vi.fn(),
    connectedOnce: true,
    releaseBlocked: false,
    agentRuntime: { platform: 'macos', architecture: 'arm64' },
    agentVersion: '0.6.1',
    agentBuildId: '0.6.1+13',
    agentChannel: 'stable',
    agentApiVersion: 5,
    capabilities: [],
    toolContracts: { compressor: 2 },
    releaseManifest: { status: 'ready', manifest },
    toolAvailable: () => true,
    reconnect: vi.fn()
  });
}

function renderNotice(value = agentValue()) {
  return render(
    <AgentContextOverride value={value}>
      <ReleaseUpdateNotice />
    </AgentContextOverride>
  );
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

describe('release update notice', () => {
  it('keeps the installer path when the connected host no longer supports native updates', () => {
    renderNotice({
      ...agentValue(),
      lastKnownAgent: {
        version: '0.6.0',
        buildId: 'old',
        instanceId: 'old',
        channel: 'stable',
        capabilities: ['native-app-updates-v1'],
        toolContracts: {},
        seenAt: Date.now()
      }
    });
    expect(screen.getByRole('link', { name: 'Завантажити оновлення' })).toBeTruthy();
  });
  it('tells an installer-only Mac to install once when the release publishes a native update', () => {
    renderNotice({
      ...agentValue({ ...releaseManifest(), nativeUpdates: { 'macos-arm64': nativeCandidate() } }),
      agentRuntime: { platform: 'macos', architecture: 'arm64', packageTarget: 'macos-arm64' }
    });
    expect(screen.getByText(/Установіть цю версію один раз/)).toBeTruthy();
    expect(screen.getByRole('link', { name: 'Завантажити оновлення' })).toBeTruthy();
  });
  it('keeps the usual instruction when the release has no native update for this Mac', () => {
    renderNotice({
      ...agentValue(),
      agentRuntime: { platform: 'macos', architecture: 'arm64', packageTarget: 'macos-arm64' }
    });
    expect(screen.queryByText(/Установіть цю версію один раз/)).toBeNull();
  });
  it('routes a disconnected agent last seen with native updates to the native window', () => {
    const view = renderNotice({
      ...agentValue(),
      connection: 'disconnected',
      lastKnownAgent: {
        version: '0.6.0',
        buildId: 'old',
        instanceId: 'old',
        channel: 'stable',
        capabilities: ['native-app-updates-v1'],
        toolContracts: {},
        seenAt: Date.now()
      }
    });
    // The native window owns this state; it never falls back to the installer copy unasked.
    expect(view.container.textContent).not.toContain('Установіть цю версію один раз');
  });
  it('shows a localized summary and the immutable release download', () => {
    const manifest = releaseManifest();
    renderNotice(agentValue(manifest));

    expect(screen.getByRole('region', { name: 'Вийшла Soty 0.6.2' })).toBeTruthy();
    expect(screen.getByText('Додано новий інструмент транскрипції.')).toBeTruthy();
    expect(screen.getByRole('link', { name: 'Завантажити оновлення' }).getAttribute('href')).toBe(
      manifest.artifacts['macos-arm64']?.url
    );
  });

  it('remembers Later for one build and shows the next release again', async () => {
    const view = renderNotice();
    await userEvent.click(screen.getByRole('button', { name: 'Пізніше' }));

    expect(screen.queryByRole('region')).toBeNull();
    expect(localStorage.getItem(DISMISSED_RELEASE_KEY)).toBe('0.6.2+14');

    view.unmount();
    renderNotice();
    expect(screen.queryByRole('region')).toBeNull();

    cleanup();
    renderNotice(agentValue(releaseManifest('0.6.3', '15')));
    expect(screen.getByRole('region', { name: 'Вийшла Soty 0.6.3' })).toBeTruthy();
  });

  it('uses the generic maintenance copy when a release has no summary', () => {
    renderNotice(agentValue({ ...releaseManifest('0.6.2', '14'), summary: undefined }));
    expect(screen.getByText('Виправлено деякі помилки.')).toBeTruthy();
  });

  it('stays hidden when the installed Agent is already current', () => {
    const manifest = releaseManifest('0.6.1', '13');
    renderNotice({ ...agentValue(manifest), agentVersion: '0.6.1' });
    expect(screen.queryByRole('region')).toBeNull();
  });
});

describe('update notice on Windows', () => {
  function mockNavigator(platform: string, userAgent: string) {
    vi.spyOn(window.navigator, 'platform', 'get').mockReturnValue(platform);
    vi.spyOn(window.navigator, 'userAgent', 'get').mockReturnValue(userAgent);
  }

  function withWindowsArtifact(version = '0.6.2') {
    const manifest = releaseManifest(version);
    manifest.artifacts['windows-x64'] = {
      url: `https://github.com/Daynero/AffSupport/releases/download/v${version}/Soty-v${version}-Windows-x64.exe`,
      sha256: 'b'.repeat(64)
    };
    return manifest;
  }

  it('offers a native Windows agent its Windows build despite browser identity', () => {
    mockNavigator('Win32', 'Mozilla/5.0 (Windows NT 10.0; Win64; x64)');
    const manifest = withWindowsArtifact();
    renderNotice({
      ...agentValue(manifest),
      agentRuntime: { platform: 'windows', architecture: 'x64' }
    });

    expect(screen.getByRole('link', { name: 'Завантажити оновлення' }).getAttribute('href')).toBe(
      manifest.artifacts['windows-x64']?.url
    );
  });

  it('still offers macOS to a Mac visitor when both builds are published', () => {
    mockNavigator('MacIntel', 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7)');
    const manifest = withWindowsArtifact();
    renderNotice(agentValue(manifest));

    expect(screen.getByRole('link', { name: 'Завантажити оновлення' }).getAttribute('href')).toBe(
      manifest.artifacts['macos-arm64']?.url
    );
  });

  it('does not substitute macOS when the native Windows artifact is absent', () => {
    const manifest = releaseManifest();
    renderNotice({
      ...agentValue(manifest),
      agentRuntime: { platform: 'windows', architecture: 'x64' }
    });
    expect(screen.queryByRole('link', { name: 'Завантажити оновлення' })).toBeNull();
    expect(screen.getByRole('button', { name: 'Завантажити оновлення' })).toHaveProperty(
      'disabled',
      true
    );
  });

  it('requires explicit Mac choice without native architecture, regardless of user-agent', () => {
    mockNavigator('MacIntel', 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7)');
    renderNotice({ ...agentValue(), agentRuntime: { platform: 'macos' } });
    expect(screen.getByRole('link', { name: 'Mac (Apple Silicon)' })).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Mac (Intel)' })).toHaveProperty('disabled', true);
  });

  it('never offers Windows to a connected legacy Mac agent', () => {
    mockNavigator('Win32', 'Mozilla/5.0 (Windows NT 10.0; Win64; x64)');
    renderNotice({ ...agentValue(withWindowsArtifact()), agentRuntime: { platform: 'macos' } });
    expect(screen.getByRole('link', { name: 'Mac (Apple Silicon)' })).toBeTruthy();
    expect(screen.queryByRole('link', { name: 'Windows' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Windows' })).toBeNull();
  });

  it('updates a legacy Windows agent without architecture to the Windows build', () => {
    const manifest = withWindowsArtifact();
    renderNotice({ ...agentValue(manifest), agentRuntime: { platform: 'windows' } });
    expect(screen.getByRole('link', { name: 'Завантажити оновлення' }).getAttribute('href')).toBe(
      manifest.artifacts['windows-x64']?.url
    );
  });
});

describe('a Windows Soty that cannot update itself (≤1.8.4)', () => {
  function stuckWindows(version = '1.8.2') {
    const manifest = releaseManifest('1.8.6', '120');
    manifest.artifacts['windows-x64'] = {
      url: 'https://github.com/Daynero/AffSupport/releases/download/v1.8.6/Soty-v1.8.6-Windows-x64.exe',
      sha256: 'b'.repeat(64)
    };
    return {
      ...agentValue(manifest),
      agentVersion: version,
      agentBuildId: `${version}+1`,
      agentRuntime: { platform: 'windows', architecture: 'x64' }
    };
  }

  it('tells the person to quit Soty in the tray and install from the site', () => {
    const { container } = renderNotice(stuckWindows());
    expect(screen.getByRole('heading', { name: 'Оновіть Soty вручну до 1.8.6' })).toBeTruthy();
    expect(screen.getByText(/Закрийте Soty в треї біля годинника → «Вийти»/u)).toBeTruthy();
    expect(container.querySelector('.release-update-notice.is-manual')).not.toBeNull();
    expect(
      screen.getByRole('link', { name: 'Завантажити оновлення' }).getAttribute('href')
    ).toContain('Windows-x64.exe');
  });

  it('comes back in the next session after «Пізніше», unlike the ordinary notice', async () => {
    renderNotice(stuckWindows('1.7.2'));
    await userEvent.click(screen.getByRole('button', { name: 'Пізніше' }));
    expect(screen.queryByRole('heading', { name: /Оновіть Soty вручну/u })).toBeNull();
    expect(localStorage.getItem(DISMISSED_RELEASE_KEY)).toBeNull();
    cleanup();
    sessionStorage.clear();
    renderNotice(stuckWindows('1.7.2'));
    expect(screen.getByRole('heading', { name: /Оновіть Soty вручну/u })).toBeTruthy();
  });

  it('keeps the ordinary notice for a Windows Soty that updates itself, and for a Mac', () => {
    renderNotice(stuckWindows('1.8.5'));
    expect(screen.getByRole('heading', { name: 'Вийшла Soty 1.8.6' })).toBeTruthy();
    cleanup();
    renderNotice({
      ...stuckWindows('1.8.2'),
      agentRuntime: { platform: 'macos', architecture: 'arm64' }
    });
    expect(screen.queryByRole('heading', { name: /Оновіть Soty вручну/u })).toBeNull();
  });
});
