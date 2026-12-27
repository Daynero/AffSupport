// @vitest-environment jsdom
import React from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import {
  RELEASE_DOWNLOAD_URL_WINDOWS,
  type StableReleaseManifest
} from '../packages/shared/src/release';
import { AgentContextOverride, type AgentContextValue } from '../apps/web/src/AgentContext';
import LocalAppDialog from '../apps/web/src/components/LocalAppDialog';
import { emptyQueueState } from './web-auth-helpers';
import { fakeAgentValue } from './support/fake-agent';

const WINDOWS_ARTIFACT_URL =
  'https://github.com/Daynero/AffSupport/releases/download/v1.0.0/Soty-v1.0.0-Windows-x64.exe';
const MAC_ARTIFACT_URL =
  'https://github.com/Daynero/AffSupport/releases/download/v1.0.0/Soty-v1.0.0-macOS-arm64.dmg';

const WINDOWS_X64_UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64)';
const WINDOWS_32BIT_UA = 'Mozilla/5.0 (Windows NT 10.0)';
const MAC_UA = 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7)';

function manifestWith(artifacts: StableReleaseManifest['artifacts']): StableReleaseManifest {
  return {
    schemaVersion: 1,
    channel: 'stable',
    version: '1.0.0',
    buildNumber: '58',
    buildId: '1.0.0+58',
    apiVersion: 5,
    minimumSupportedVersion: '0.4.0',
    publishedAt: '2026-08-19T00:00:00.000Z',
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

function bothPlatformsPublished(): AgentContextValue {
  const value = agentValue();
  value.releaseManifest = {
    status: 'ready',
    manifest: manifestWith({
      'macos-arm64': { url: MAC_ARTIFACT_URL, sha256: 'a'.repeat(64) },
      'windows-x64': { url: WINDOWS_ARTIFACT_URL, sha256: 'b'.repeat(64) }
    })
  };
  return value;
}

function renderDialog(value: AgentContextValue) {
  render(
    <AgentContextOverride value={value}>
      <LocalAppDialog tool="compressor" connection="not_installed_or_not_running" />
    </AgentContextOverride>
  );
}

beforeEach(() => {
  localStorage.clear();
  sessionStorage.clear();
  localStorage.setItem('language', 'en');
});

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

describe('platform installation guidance', () => {
  it('tells a Windows visitor exactly which SmartScreen button to press', async () => {
    mockNavigator('Win32', WINDOWS_X64_UA);
    renderDialog(bothPlatformsPublished());

    // Two calm lines and a small picture: which two clicks, and why Windows asks.
    const note = await screen.findByText(/Windows may show a blue window/u);
    expect(note.textContent).toMatch(/Click “More info”, then “Run anyway”/u);
    expect(note.textContent).toMatch(/no digital signature for Windows yet/u);
    expect(note.textContent).not.toMatch(/danger|virus|risk|unsafe/iu);
    expect(screen.getByRole('img').getAttribute('src')).toBe('/install/windows-smartscreen-en.svg');
    expect(screen.getByText(/Requires 64-bit Windows 10 or 11/u)).toBeTruthy();
    // The numbered steps live on the open /install page, not in this window.
    expect(screen.queryByText(/Unknown publisher/u)).toBeNull();
  });

  it('shows the guidance in Ukrainian too', async () => {
    localStorage.setItem('language', 'uk');
    mockNavigator('Win32', WINDOWS_X64_UA);
    renderDialog(bothPlatformsPublished());

    expect(
      await screen.findByText(/«Докладніше», потім «Виконати в будь-якому разі»/u)
    ).toBeTruthy();
  });

  it('says the file is downloading after the Windows click, with the note, until "I\'ve installed it"', async () => {
    mockNavigator('Win32', WINDOWS_X64_UA);
    renderDialog(bothPlatformsPublished());

    const download = screen.getByRole('link', { name: 'Download for Windows' });
    download.addEventListener('click', event => event.preventDefault());
    await userEvent.click(download);

    expect(screen.getByRole('heading', { name: 'The file is downloading' })).toBeTruthy();
    expect(screen.queryByText(/already installed/iu)).toBeNull();
    expect(await screen.findByText(/Windows may show a blue window/u)).toBeTruthy();
    expect(screen.getAllByRole('dialog')).toHaveLength(1);

    await userEvent.click(screen.getByRole('button', { name: "I've installed it" }));
    expect(screen.getByRole('heading', { name: 'Open Soty to continue' })).toBeTruthy();
    expect(screen.getByRole('link', { name: 'Open Soty' })).toBeTruthy();
  });

  it('guides normal Mac installation without asking users to bypass Gatekeeper', () => {
    mockNavigator('MacIntel', MAC_UA);
    renderDialog(bothPlatformsPublished());

    expect(screen.getByRole('link', { name: 'Download for Mac' })).toBeTruthy();
    expect(screen.queryByText(/Open Anyway/u)).toBeNull();
    expect(screen.queryByText(/blue window/u)).toBeNull();
  });

  it('warns a 32-bit Windows visitor instead of promising the download works', () => {
    mockNavigator('Win32', WINDOWS_32BIT_UA);
    renderDialog(bothPlatformsPublished());

    expect(screen.getByText(/64-bit \(x64\) version of Windows/u)).toBeTruthy();
    expect(screen.queryByText(/blue window/u)).toBeNull();
  });

  it('offers the Windows download first once the artifact is published', () => {
    mockNavigator('Win32', WINDOWS_X64_UA);
    renderDialog(bothPlatformsPublished());

    const downloads = screen.getAllByRole('link');
    expect(downloads[0].getAttribute('href')).toBe(WINDOWS_ARTIFACT_URL);
    expect(screen.queryByRole('button', { name: 'Windows' })).toBeNull();
  });

  it('offers the same download and note when the channel published nothing', async () => {
    mockNavigator('Win32', WINDOWS_X64_UA);
    renderDialog(agentValue());

    // No waitlist and no second window: the build's own release is the installer.
    expect(screen.getByRole('link', { name: 'Download for Windows' }).getAttribute('href')).toBe(
      RELEASE_DOWNLOAD_URL_WINDOWS
    );
    expect(await screen.findByText(/Windows may show a blue window/u)).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Windows' })).toBeNull();
    expect(screen.queryByRole('button', { name: /Notify/u })).toBeNull();
    expect(screen.getAllByRole('dialog')).toHaveLength(1);
  });
});
