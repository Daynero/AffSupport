// @vitest-environment jsdom
import React from 'react';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import { CatalogBackgroundStalledNote } from '../apps/web/src/team/catalog-updater/CatalogBackgroundStalledNote.js';
import {
  BackgroundRecoveryNotice,
  forgetSelfHealAttempts,
  RETIRING_STUCK_MS,
  SELF_HEAL_BACKOFF_MS
} from '../apps/web/src/team/catalog-updater/BackgroundRecoveryNotice.js';
const seam = vi.hoisted(() => ({
  connection: 'connected',
  capabilities: [] as string[],
  toolContracts: { teamWorkspace: 3 } as Record<string, number>,
  agentVersion: '1.8.5' as string | null,
  platform: 'macos' as string
}));
const recovery = vi.hoisted(() => ({
  disable: vi.fn(async () => ({})),
  retry: vi.fn(async () => ({}))
}));
vi.mock('../apps/web/src/api/recovery.js', () => ({
  disableBackgroundRecovery: recovery.disable,
  retryBackgroundRecovery: recovery.retry
}));
vi.mock('../apps/web/src/components/InstallerDownload.js', () => ({
  InstallerDownload: ({ children }: { children: React.ReactNode }) => (
    <button type="button">{children}</button>
  )
}));
vi.mock('../apps/web/src/AgentContext.js', () => ({
  useOptionalAgent: () => ({
    connection: seam.connection,
    capabilities: seam.capabilities,
    toolContracts: seam.toolContracts,
    agentVersion: seam.agentVersion,
    agentRuntime: { platform: seam.platform },
    releaseManifest: { status: 'ready', manifest: { version: '1.8.2' } }
  })
}));
afterEach(() => {
  cleanup();
  seam.connection = 'connected';
  seam.capabilities = [];
  seam.toolContracts = { teamWorkspace: 3 };
  seam.agentVersion = '1.8.5';
  seam.platform = 'macos';
  recovery.disable.mockClear();
  recovery.retry.mockClear();
  forgetSelfHealAttempts();
  localStorage.clear();
  vi.useRealTimers();
});
it('tells a stalled round to restart Soty instead of promising an automatic recovery', () => {
  render(<CatalogBackgroundStalledNote teamId="team" />);
  expect(screen.getByRole('status').textContent).toContain('Restart Soty');
  expect(screen.queryByRole('button')).toBeNull();
});
// Production 2026-11-24: «Перезапустіть Soty» did not help a computer whose stored handle no
// longer read back. An agent that reports that cleanly gets a way out on the stalled round.
it('offers to set a stalled round up again where the agent reports a lost handle cleanly', async () => {
  seam.capabilities = ['team-background-recovery-lost-handle'];
  const reloaded = vi.fn();
  render(<CatalogBackgroundStalledNote teamId="team-2" onRetried={reloaded} />);
  expect(screen.getByRole('status').textContent).toContain('has stopped');
  expect(screen.getByRole('status').textContent).not.toContain('Restart Soty');
  fireEvent.click(screen.getByRole('button', { name: 'Set up again' }));
  await waitFor(() => expect(recovery.disable).toHaveBeenCalledWith('team-2'));
  await waitFor(() => expect(reloaded).toHaveBeenCalled());
});
it('reports connection dependency honestly instead of claiming a successful retry', () => {
  seam.connection = 'disconnected';
  render(<CatalogBackgroundStalledNote teamId="team" />);
  expect(screen.getByRole('status').textContent).toContain('Waiting for the computer agent');
});
it('keeps ordinary setup quiet and exposes blocked ownership without an opt-in', () => {
  const status = {
    enabled: false,
    installationId: 'installation',
    state: 'pending',
    reason: null,
    automaticSetup: 'eligible' as const
  };
  const view = render(<BackgroundRecoveryNotice teamId="team" status={status} errorCode={null} />);
  expect(screen.queryByRole('alert')).toBeNull();
  view.rerender(
    <BackgroundRecoveryNotice
      teamId="team"
      status={{ ...status, automaticSetup: 'blocked' }}
      errorCode={null}
    />
  );
  expect(screen.getByRole('status').textContent).toContain('Background work is waiting');
  expect(screen.queryByRole('button')).toBeNull();
});

const lost = {
  enabled: true,
  installationId: 'installation',
  state: 'blocked',
  reason: 'needs_agent_setup',
  automaticSetup: 'blocked' as const
};
const ready = { ...lost, state: 'idle', reason: null, automaticSetup: 'ready' as const };

it('offers the existing native retry for a parked worker and states the known rate limit', async () => {
  const status = {
    ...ready,
    state: 'blocked',
    reason: 'retry_exhausted',
    errorCode: 'RATE_LIMITED'
  };
  const view = render(<BackgroundRecoveryNotice teamId="team" status={status} errorCode={null} />);
  expect(screen.getByRole('status').textContent).toContain('server has limited requests');
  fireEvent.click(screen.getByRole('button', { name: 'Try again' }));
  await waitFor(() => expect(recovery.retry).toHaveBeenCalledWith('team', expect.any(String)));
  expect(recovery.disable).not.toHaveBeenCalled();
  view.rerender(
    <BackgroundRecoveryNotice
      teamId="team"
      status={{ ...ready, errorCode: 'RATE_LIMITED' }}
      errorCode={null}
    />
  );
  expect(screen.getByRole('status').textContent).toContain('server has limited requests');
  expect(screen.queryByRole('button')).toBeNull();
  view.rerender(<BackgroundRecoveryNotice teamId="team" status={ready} errorCode={null} />);
  expect(screen.queryByRole('status')).toBeNull();
});

// Owner, 2026-12-06: the «lost permission» banner kept confusing people. The page repairs it by
// itself first; a repair that holds leaves nothing on the screen.
it('repairs a lost credential quietly, and nothing is shown when the repair holds', async () => {
  const view = render(<BackgroundRecoveryNotice teamId="team-1" status={lost} errorCode={null} />);
  await waitFor(() => expect(recovery.disable).toHaveBeenCalledWith('team-1'));
  expect(screen.queryByRole('status')).toBeNull();
  view.rerender(<BackgroundRecoveryNotice teamId="team-1" status={ready} errorCode={null} />);
  expect(screen.queryByRole('status')).toBeNull();
  expect(recovery.disable).toHaveBeenCalledOnce();
});

it('tries twice, a minute apart, then says so calmly with the button', async () => {
  vi.useFakeTimers();
  let clock = 1_000_000;
  const now = () => clock;
  render(<BackgroundRecoveryNotice teamId="team-2" status={lost} errorCode={null} now={now} />);
  await act(async () => {
    await vi.advanceTimersByTimeAsync(10);
  });
  expect(recovery.disable).toHaveBeenCalledTimes(1);
  expect(screen.queryByRole('status')).toBeNull();
  clock += SELF_HEAL_BACKOFF_MS;
  await act(async () => {
    await vi.advanceTimersByTimeAsync(SELF_HEAL_BACKOFF_MS);
  });
  expect(recovery.disable).toHaveBeenCalledTimes(2);
  clock += SELF_HEAL_BACKOFF_MS;
  await act(async () => {
    await vi.advanceTimersByTimeAsync(SELF_HEAL_BACKOFF_MS);
  });
  // Two are the bound: no third, and the person is told.
  expect(recovery.disable).toHaveBeenCalledTimes(2);
  expect(screen.getByRole('status').textContent).toContain('did not start on this computer');
  expect(screen.getByRole('status').textContent).not.toContain('lost its permission');
  fireEvent.click(screen.getByRole('button', { name: 'Try again' }));
  await act(async () => {
    await vi.advanceTimersByTimeAsync(10);
  });
  expect(recovery.disable).toHaveBeenCalledTimes(3);
});

it('leaves the repair to the tab that holds it', async () => {
  localStorage.setItem(
    'soty.recovery.self-heal.v1:team-3',
    JSON.stringify({ owner: 'another-tab', until: Date.now() + 30_000 })
  );
  render(<BackgroundRecoveryNotice teamId="team-3" status={lost} errorCode={null} />);
  await new Promise(resolve => setTimeout(resolve, 20));
  expect(recovery.disable).not.toHaveBeenCalled();
  expect(screen.queryByRole('status')).toBeNull();
});

// 06.12: a 1.7.2 app (team workspace contract 2) in an R2 space is refused on every claim; it
// was set up again five times in a day. It is told to update, and nothing is repaired.
it('tells a Soty too old for an R2 space to update, and repairs nothing', async () => {
  seam.toolContracts = { teamWorkspace: 2 };
  render(<BackgroundRecoveryNotice teamId="team-4" status={lost} errorCode={null} onR2 />);
  expect(screen.getByRole('status').textContent).toContain('Update Soty to 1.8.2');
  expect(screen.getByRole('button', { name: 'Download latest version' })).toBeTruthy();
  expect(screen.queryByRole('button', { name: 'Try again' })).toBeNull();
  await new Promise(resolve => setTimeout(resolve, 20));
  expect(recovery.disable).not.toHaveBeenCalled();
});

it('says «update Soty» for AGENT_UPDATE_REQUIRED from the setup loop', () => {
  render(
    <BackgroundRecoveryNotice teamId="team-5" status={null} errorCode="AGENT_UPDATE_REQUIRED" />
  );
  expect(screen.getByRole('status').textContent).toContain('Update Soty to 1.8.2');
  expect(recovery.disable).not.toHaveBeenCalled();
});

it('offers the update, not a set-up, on a stalled round of an R2 space', async () => {
  const { rememberSpaceBackend } = await import('../apps/web/src/api/space-storage.js');
  rememberSpaceBackend('team-r2', 'r2');
  seam.toolContracts = { teamWorkspace: 2 };
  seam.capabilities = ['team-background-recovery-lost-handle'];
  render(<CatalogBackgroundStalledNote teamId="team-r2" />);
  expect(screen.getByRole('status').textContent).toContain('Update Soty to 1.8.2');
  expect(screen.queryByRole('button', { name: 'Set up again' })).toBeNull();
});
it('keeps a revoked permission as it was: no repair button', () => {
  render(
    <BackgroundRecoveryNotice
      teamId="team-1"
      status={{
        enabled: true,
        installationId: 'installation',
        state: 'blocked',
        reason: 'permission_revoked',
        automaticSetup: 'blocked'
      }}
      errorCode={null}
    />
  );
  expect(screen.queryByRole('button')).toBeNull();
  expect(recovery.disable).not.toHaveBeenCalled();
});

// Production 2026-12-21 (Windows, Soty 1.8.1): after «Налаштувати заново» the space stayed
// «retiring» for an hour and the page said nothing. A Soty before 1.8.3 is told to update once
// «retiring» has lasted 30 s; the normal short hand-over shows nothing.
it('asks an old Soty held in «retiring» to update, only after 30 s and only while it lasts', async () => {
  vi.useFakeTimers();
  seam.agentVersion = '1.8.1+110';
  const retiring = { ...ready, automaticSetup: 'retiring' as const };
  const view = render(
    <BackgroundRecoveryNotice teamId="team-r" status={retiring} errorCode={null} />
  );
  await act(async () => {
    await vi.advanceTimersByTimeAsync(RETIRING_STUCK_MS - 1_000);
  });
  expect(screen.queryByRole('status')).toBeNull();
  await act(async () => {
    await vi.advanceTimersByTimeAsync(2_000);
  });
  expect(screen.getByRole('status').textContent).toContain('Update Soty');
  expect(screen.getByRole('button', { name: 'Download latest version' })).toBeTruthy();
  view.rerender(<BackgroundRecoveryNotice teamId="team-r" status={ready} errorCode={null} />);
  expect(screen.queryByRole('status')).toBeNull();
  // Back to «retiring»: the 30 s count again from the start.
  view.rerender(<BackgroundRecoveryNotice teamId="team-r" status={retiring} errorCode={null} />);
  await act(async () => {
    await vi.advanceTimersByTimeAsync(RETIRING_STUCK_MS - 1_000);
  });
  expect(screen.queryByRole('status')).toBeNull();
  expect(recovery.disable).not.toHaveBeenCalled();
});

it('says nothing about «retiring» to a Soty that lets its credential go at once', async () => {
  vi.useFakeTimers();
  const retiring = { ...ready, automaticSetup: 'retiring' as const };
  render(<BackgroundRecoveryNotice teamId="team-n" status={retiring} errorCode={null} />);
  await act(async () => {
    await vi.advanceTimersByTimeAsync(RETIRING_STUCK_MS * 3);
  });
  expect(screen.queryByRole('status')).toBeNull();
});

it('tells a Windows Soty before 1.8.5 held in «retiring» to quit it in the tray first', async () => {
  vi.useFakeTimers();
  seam.agentVersion = '1.8.1';
  seam.platform = 'windows';
  const retiring = { ...ready, automaticSetup: 'retiring' as const };
  render(<BackgroundRecoveryNotice teamId="team-w" status={retiring} errorCode={null} />);
  await act(async () => {
    await vi.advanceTimersByTimeAsync(RETIRING_STUCK_MS + 1_000);
  });
  expect(screen.getByRole('status').textContent).toContain('tray');
  expect(screen.getByRole('button', { name: 'Download latest version' })).toBeTruthy();
});
