// @vitest-environment jsdom
import React from 'react';
import { act, cleanup, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { NativeUpdateSnapshot } from '../packages/shared/src/native-app-updates';
import { AgentContextOverride, type AgentContextValue } from '../apps/web/src/AgentContext';
import { AgentLockProvider, useAgentLock } from '../apps/web/src/agent-lock/AgentLockProvider';
import { translateUpdate } from '../apps/web/src/updates/update-words';
import { behaviourFlag } from '../apps/web/src/lib/feature-flags';
import { SotyPill } from '../apps/web/src/components/SotyPill';
import { useAgentStatus } from '../apps/web/src/AgentContext';
import { UpdateCenter } from '../apps/web/src/updates/UpdateCenter';
import UpdateEngine, { REMINDER_LOOK_MS } from '../apps/web/src/updates/UpdateEngine';
import { openNativeAppUpdate } from '../apps/web/src/updates/openNativeAppUpdate';
import { newsVersion } from '../apps/web/src/updates/whats-new/news-version';
import { answerNews } from '../apps/web/src/updates/whats-new/open';
import { localDay } from '../apps/web/src/updates/update-reminder';
import { fakeAgentValue } from './support/fake-agent';
import { nativeCandidate, nativeSnapshot } from './support/native-app-updates';

/**
 * 098 — the one voice about updates: the button in the header and its window with the flag on,
 * the old notices with it off, and never the two together.
 */

const h = vi.hoisted(() => ({
  updater: {
    state: null as unknown,
    act: vi.fn(),
    refresh: vi.fn()
  },
  busy: false
}));
vi.mock('../apps/web/src/updates/useNativeAppUpdate', () => ({
  useNativeAppUpdate: () => ({
    state: h.updater.state,
    error: false,
    pending: false,
    act: h.updater.act,
    refresh: h.updater.refresh,
    peek: () => h.updater.state
  })
}));
vi.mock('../apps/web/src/updates/webAutoReload', async original => ({
  ...(await original<object>()),
  pageBusy: () => h.busy
}));

const t = (key: Parameters<typeof translateUpdate>[1], params?: Record<string, string | number>) =>
  translateUpdate('uk', key, params);
const DAY = 24 * 60 * 60_000;

function manifest(version = '9.0.0', native = false) {
  const artifact = (name: string) => ({
    url: `https://github.com/Daynero/AffSupport/releases/download/v${version}/${name}`,
    sha256: 'a'.repeat(64)
  });
  return {
    schemaVersion: 1,
    channel: 'stable',
    version,
    buildNumber: '999',
    buildId: `${version}+999`,
    apiVersion: 5,
    minimumSupportedVersion: '0.4.0',
    publishedAt: new Date(Date.now() - DAY).toISOString(),
    summary: { en: 'New things.', uk: 'Нові речі.' },
    artifacts: {
      'macos-arm64': artifact(`Soty-v${version}-macOS-arm64.dmg`),
      'windows-x64': artifact(`Soty-v${version}-Windows-x64.exe`)
    },
    ...(native ? { nativeUpdates: { 'macos-arm64': nativeCandidate() } } : {}),
    toolRequirements: {
      compressor: {},
      landingOptimizer: {},
      landingPreview: {},
      transcription: {},
      teamWorkspace: {},
      stitcher: {}
    }
  } as unknown as NonNullable<AgentContextValue['releaseManifest']['manifest']>;
}

const MAC = { platform: 'macos', architecture: 'arm64', packageTarget: 'macos-arm64' };
const WINDOWS = { platform: 'windows', architecture: 'x64', packageTarget: 'windows-x64' };

function app(overrides: Partial<AgentContextValue> = {}): AgentContextValue {
  return fakeAgentValue({
    agentVersion: '8.0.0',
    agentBuildId: '8.0.0+1',
    agentRuntime: WINDOWS,
    toolContracts: {
      teamWorkspace: 99,
      teamUploadTrim: 1,
      teamFolderDelivery: 1,
      teamRestitchParallel: 1,
      teamCleanDelivery: 9
    },
    releaseManifest: { status: 'ready', manifest: manifest() },
    ...overrides
  });
}
const nativeApp = (snapshot: Partial<NativeUpdateSnapshot> | null) => {
  h.updater.state = snapshot && { ...nativeSnapshot(), ...snapshot };
  return app({
    agentRuntime: MAC,
    capabilities: ['native-app-updates-v1', 'finder-compression'],
    releaseManifest: { status: 'ready', manifest: manifest('9.0.0', true) }
  });
};

function Page() {
  const lock = useAgentLock();
  const { connection, settledConnection } = useAgentStatus();
  return (
    <>
      <header>
        <SotyPill connection={settledConnection ?? connection} />
      </header>
      <button
        type="button"
        onClick={() => lock.explain({ subject: 'Скачати теку', ability: 'folder-delivery' })}
      >
        тека
      </button>
      <button type="button" onClick={() => lock.explain({ subject: 'Стиснути' })}>
        стиснути
      </button>
    </>
  );
}

const tree = (agent: AgentContextValue) => (
  <AgentContextOverride value={agent}>
    <UpdateCenter>
      <AgentLockProvider>
        <Page />
      </AgentLockProvider>
    </UpdateCenter>
  </AgentContextOverride>
);

/** The engine's chunk is a real import: it settles outside of the fake clock. */
const drawn = (agent: AgentContextValue) => render(tree(agent));
const button = (name: string | RegExp) =>
  // An open window hides the page from assistive tech; the button is still what it says.
  within(screen.getByRole('banner', { hidden: true })).findByRole('button', { name, hidden: true });
const oldNotice = () =>
  document.querySelector('.release-update-notice, .native-update-notice, .native-update-dialog');

beforeEach(() => {
  localStorage.clear();
  sessionStorage.clear();
  localStorage.setItem('language', 'uk');
  localStorage.setItem('soty.flag.updateButton', 'on');
  // Today's window was already shown: only the reminder's own cases want it.
  localStorage.setItem('soty.update.shown.v1', localDay(Date.now()));
  h.updater.state = null;
  h.updater.act.mockReset().mockResolvedValue(true);
  h.updater.refresh.mockReset().mockResolvedValue(undefined);
  h.busy = false;
});
afterEach(() => {
  cleanup();
  vi.unstubAllEnvs();
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe('one voice about updates', () => {
  it('keeps the old notice and draws no button while the flag is off', async () => {
    localStorage.setItem('soty.flag.updateButton', 'off');
    drawn(app());
    expect(await screen.findByText(t('releaseNoticeTitle', { version: '9.0.0' }))).toBeTruthy();
    expect(oldNotice()).not.toBeNull();
    expect(within(screen.getByRole('banner')).getByRole('button').textContent).toBe(
      t('sotyPillVersion', { version: '8.0.0' })
    );
  });

  it('is off in a build that says so, and on in the one people get', () => {
    localStorage.removeItem('soty.flag.updateButton');
    vi.stubEnv('VITE_UPDATE_BUTTON', 'off');
    expect(behaviourFlag('updateButton')).toBe(false);
    vi.unstubAllEnvs();
    expect(behaviourFlag('updateButton')).toBe(true);
  });

  it('draws the button and no notice while it is on', async () => {
    drawn(app());
    expect(await button(t('updateHintAvailable', { version: '9.0.0' }))).toBeTruthy();
    expect(oldNotice()).toBeNull();
  });

  it('says «not running» and names the app this computer had', async () => {
    localStorage.setItem(
      'soty.update.seen.v1',
      JSON.stringify({ version: '8.0.0', os: 'windows' })
    );
    const reconnect = vi.fn();
    drawn(
      app({
        connection: 'not_installed_or_not_running',
        settledConnection: 'not_installed_or_not_running',
        agentVersion: null,
        agentRuntime: undefined,
        reconnect
      })
    );
    await userEvent.click(await button(t('updateButtonOffline')));
    const dialog = await screen.findByRole('dialog');
    expect(within(dialog).getByText(t('updateWindowOpenWindows'))).toBeTruthy();
    await userEvent.click(within(dialog).getByRole('button', { name: t('updateActCheck') }));
    expect(reconnect).toHaveBeenCalledWith('header_badge');
  });

  it('says «no Soty here» on a computer that never had Soty', async () => {
    drawn(
      app({
        connection: 'not_installed_or_not_running',
        settledConnection: 'not_installed_or_not_running',
        agentVersion: null,
        agentRuntime: undefined
      })
    );
    await act(async () => void (await import('../apps/web/src/updates/UpdateEngine')));
    expect(await button(t('agentChipNoneLabel'))).toBeTruthy();
  });
});

describe('an update by a downloaded file', () => {
  it('turns to the steps after the download and remembers the file', async () => {
    drawn(app());
    await userEvent.click(await button(t('updateHintAvailable', { version: '9.0.0' })));
    const link = await screen.findByRole('link', { name: t('updateButtonDownload') });
    link.addEventListener('click', event => event.preventDefault());
    await userEvent.click(link);
    expect(await screen.findByText('Soty-v9.0.0-Windows-x64.exe')).toBeTruthy();
    expect(
      screen.getByRole('heading', { name: t('updateWindowInstall', { version: '9.0.0' }) })
    ).toBeTruthy();
    expect(await button(t('updateHintInstall', { version: '9.0.0' }))).toBeTruthy();
    expect(JSON.parse(localStorage.getItem('soty.update.installer.v1')!)).toMatchObject({
      version: '9.0.0',
      file: 'Soty-v9.0.0-Windows-x64.exe'
    });
  });

  it('is what is left when the updater gave up and the file is already here', async () => {
    localStorage.setItem(
      'soty.update.installer.v1',
      JSON.stringify({ version: '9.0.0', day: '2026-12-01', file: 'Soty.dmg' })
    );
    drawn(nativeApp({ stage: 'failed', availableActions: [] }));
    expect(await button(t('updateHintInstall', { version: '9.0.0' }))).toBeTruthy();
  });
});

describe('an update by the app itself', () => {
  it('restarts with one press, without a window', async () => {
    drawn(nativeApp({}));
    await userEvent.click(await button(t('updateHintRestart')));
    expect(h.updater.act).toHaveBeenCalledExactlyOnceWith('accept');
    expect(screen.queryByRole('dialog')).toBeNull();
  });

  it('looks first and then downloads when the app has not heard of the version yet', async () => {
    const agent = nativeApp({ stage: 'idle', candidate: null, availableActions: ['check'] });
    h.updater.act.mockImplementation(async action => {
      if (action === 'check')
        h.updater.state = {
          ...nativeSnapshot(),
          stage: 'offered',
          availableActions: ['check', 'prepare']
        };
      return true;
    });
    drawn(agent);
    await userEvent.click(await button(t('updateHintAvailable', { version: '9.0.0' })));
    await userEvent.click(await screen.findByRole('button', { name: t('updateButtonUpdate') }));
    await waitFor(() => expect(h.updater.act.mock.calls).toEqual([['check'], ['prepare']]));
  });

  it('offers the file after the updater refused twice', async () => {
    h.updater.act.mockResolvedValue(false);
    drawn(nativeApp({ stage: 'idle', candidate: null, availableActions: ['check'] }));
    await userEvent.click(await button(t('updateHintAvailable', { version: '9.0.0' })));
    await userEvent.click(await screen.findByRole('button', { name: t('updateButtonUpdate') }));
    await userEvent.click(await button(t('updateButtonFailed')));
    await userEvent.click(await screen.findByRole('button', { name: t('appUpdateRetry') }));
    await userEvent.click(await button(t('updateButtonFailed')));
    expect(await screen.findByRole('link', { name: t('updateActDownloadApp') })).toBeTruthy();
  });

  it('opens the same window for the menu', async () => {
    drawn(nativeApp({ stage: 'offered', availableActions: ['check', 'prepare'] }));
    await button(t('updateHintAvailable', { version: '9.0.0' }));
    act(() => openNativeAppUpdate());
    expect(await screen.findByRole('dialog')).toBeTruthy();
    expect(document.querySelectorAll('[role="dialog"]')).toHaveLength(1);
  });
});

describe('the news of the version on offer', () => {
  const offers = (version: string) =>
    app({
      agentVersion: '1.0.0',
      releaseManifest: { status: 'ready', manifest: manifest(version) }
    });
  const openWindow = async (version: string) => {
    drawn(offers(version));
    await userEvent.click(await button(t('updateHintAvailable', { version })));
    return within(await screen.findByRole('dialog'));
  };
  const name = t('updateWindowWhatsNew');

  it('are a press away in the update window, which gives them its place', async () => {
    localStorage.setItem('soty.flag.whatsNew', 'on');
    const pressed = vi.fn();
    answerNews(pressed);
    const dialog = await openWindow(newsVersion());
    await userEvent.click(dialog.getByRole('button', { name }));
    expect(pressed).toHaveBeenCalledWith({ source: 'window', from: undefined });
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    answerNews(null);
  });

  it('are not offered with another version, nor by a build without them', async () => {
    localStorage.setItem('soty.flag.whatsNew', 'on');
    expect((await openWindow('9.0.0')).queryByRole('button', { name })).toBeNull();
    cleanup();
    localStorage.removeItem('soty.flag.whatsNew');
    vi.stubEnv('VITE_WHATS_NEW', 'off');
    expect((await openWindow(newsVersion())).queryByRole('button', { name })).toBeNull();
  });
});

describe('an act the installed app cannot do', () => {
  it('names the act when the offered version brings it', async () => {
    drawn(app({ agentVersion: '1.7.2', toolContracts: { teamWorkspace: 2 } }));
    await button(t('updateHintAvailable', { version: '9.0.0' }));
    await userEvent.click(screen.getByRole('button', { name: 'тека' }));
    expect(
      await screen.findByRole('heading', {
        name: t('updateWindowAsked', { action: 'Скачати теку', version: '9.0.0' })
      })
    ).toBeTruthy();
  });

  it('answers an app too old for the space with the update, not with an install', async () => {
    drawn(app({ toolAvailability: () => 'too_old' }));
    await button(t('updateHintAvailable', { version: '9.0.0' }));
    await userEvent.click(screen.getByRole('button', { name: 'стиснути' }));
    await screen.findByRole('heading', {
      name: t('updateWindowAsked', { action: 'Стиснути', version: '9.0.0' })
    });
    expect(document.querySelector('.local-app-modal')).toBeNull();
  });
});

describe('the daily window', () => {
  // A removed key falls back to what the page itself remembers from the test before.
  const EARLIER = '2000-01-01';
  const old = () => app({ agentVersion: '1.7.2', toolContracts: { teamWorkspace: 2 } });
  const mounted = async (agent: AgentContextValue, shownToday = false) => {
    if (!shownToday) localStorage.setItem('soty.update.shown.v1', EARLIER);
    vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] });
    const publish = vi.fn();
    render(
      <AgentContextOverride value={agent}>
        <UpdateEngine publish={publish} />
      </AgentContextOverride>
    );
    // The policy is asked for and falls back to the defaults.
    await act(async () => void (await Promise.resolve()));
    return publish;
  };
  const look = () => act(async () => void (await vi.advanceTimersByTimeAsync(REMINDER_LOOK_MS)));

  it('opens by itself once a day for an app that lacks everyday work', async () => {
    await mounted(old());
    await look();
    expect(screen.getByRole('dialog')).toBeTruthy();
    expect(localStorage.getItem('soty.update.shown.v1')).toBe(localDay(Date.now()));
    cleanup();
    // Another tab of the same browser, the same day.
    await mounted(old(), true);
    await look();
    await look();
    expect(screen.queryByRole('dialog')).toBeNull();
  });

  it('waits while the person is busy and opens when they are not', async () => {
    h.busy = true;
    await mounted(old());
    await look();
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(localStorage.getItem('soty.update.shown.v1')).toBe(EARLIER);
    h.busy = false;
    await look();
    expect(screen.getByRole('dialog')).toBeTruthy();
  });

  it('does not come back the same day after the person opened it and said «later»', async () => {
    localStorage.setItem('soty.update.shown.v1', EARLIER);
    h.busy = true;
    drawn(old());
    await userEvent.click(await button(t('updateHintAvailable', { version: '9.0.0' })));
    await userEvent.click(await screen.findByRole('button', { name: t('releaseNoticeLater') }));
    await waitFor(() =>
      expect(localStorage.getItem('soty.update.shown.v1')).toBe(localDay(Date.now()))
    );
  });

  it('leaves an app one release behind to the button alone', async () => {
    await mounted(app());
    await look();
    expect(screen.queryByRole('dialog')).toBeNull();
  });

  it('opens for the same app after fourteen days', async () => {
    localStorage.setItem(
      'soty.update.behind.v1',
      JSON.stringify({ version: '8.0.0', since: Date.now() - 14 * DAY })
    );
    await mounted(app());
    await look();
    expect(screen.getByRole('dialog')).toBeTruthy();
  });

  it('stays silent on the day the installer was downloaded', async () => {
    localStorage.setItem(
      'soty.update.installer.v1',
      JSON.stringify({ version: '9.0.0', day: localDay(Date.now()) })
    );
    await mounted(old());
    await look();
    expect(screen.queryByRole('dialog')).toBeNull();
  });
});
