// @vitest-environment jsdom
import React from 'react';
import { act, cleanup, render, screen } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import { CatalogVideoWaitingNote } from '../apps/web/src/team/catalog-updater/CatalogVideoWaitingNote.js';
import {
  RETIRING_STUCK_MS,
  SotyUpdateNotice
} from '../apps/web/src/team/catalog-updater/SotyUpdateNotice.js';
import {
  forgetSelfHealAttempts,
  healRefusedBackground,
  SELF_HEAL_FIRST_PAUSE_MS,
  SELF_HEAL_MAX_PAUSE_MS,
  selfHealWait
} from '../apps/web/src/team/catalog-updater/backgroundSelfHeal.js';
const seam = vi.hoisted(() => ({
  connection: 'connected',
  toolContracts: { teamWorkspace: 3 } as Record<string, number>,
  agentVersion: '1.8.5' as string | null,
  platform: 'macos' as string
}));
const recovery = vi.hoisted(() => ({ reset: vi.fn(async () => ({})) }));
vi.mock('../apps/web/src/api/recovery.js', () => ({
  resetRefusedBackgroundCredential: recovery.reset
}));
vi.mock('../apps/web/src/components/InstallerDownload.js', () => ({
  InstallerDownload: ({ children }: { children: React.ReactNode }) => (
    <button type="button">{children}</button>
  )
}));
vi.mock('../apps/web/src/AgentContext.js', () => ({
  useOptionalAgent: () => ({
    connection: seam.connection,
    toolContracts: seam.toolContracts,
    agentVersion: seam.agentVersion,
    agentRuntime: { platform: seam.platform },
    releaseManifest: { status: 'ready', manifest: { version: '1.8.2' } }
  })
}));
afterEach(() => {
  cleanup();
  seam.connection = 'connected';
  seam.toolContracts = { teamWorkspace: 3 };
  seam.agentVersion = '1.8.5';
  seam.platform = 'macos';
  recovery.reset.mockReset();
  recovery.reset.mockImplementation(async () => ({}));
  forgetSelfHealAttempts();
  localStorage.clear();
  vi.useRealTimers();
});

const ready = {
  enabled: true,
  installationId: 'installation',
  state: 'idle',
  reason: null,
  automaticSetup: 'ready' as const
};
const lost = {
  ...ready,
  state: 'blocked',
  reason: 'needs_agent_setup',
  automaticSetup: 'blocked' as const
};

// Owner, 2026-12-23: the person enables, confirms and retries nothing, and reads nothing about it.
it.each([
  ['a lost permission', lost],
  ['a setup that has not happened yet', { ...ready, enabled: false, automaticSetup: 'eligible' }],
  ['a setup under way', { ...ready, enabled: false, automaticSetup: 'pending' }],
  ['a withdrawn permission', { ...lost, reason: 'permission_revoked' }],
  ['a pause after failures', { ...ready, state: 'blocked', reason: 'retry_exhausted' }],
  ['a server limit', { ...ready, state: 'blocked', errorCode: 'RATE_LIMITED' }],
  ['work that goes on', ready]
] as const)('says nothing about %s', (_name, status) => {
  const view = render(<SotyUpdateNotice teamId="team" status={status} errorCode={null} />);
  expect(view.container.textContent).toBe('');
  expect(screen.queryByRole('button')).toBeNull();
});

it.each(['AUTH_REQUIRED', 'PERMISSION_DENIED', 'WRONG_STATE', 'BACKEND_UNREACHABLE', 'UNKNOWN'])(
  'says nothing about a setup refused with %s',
  errorCode => {
    const view = render(<SotyUpdateNotice teamId="team" status={null} errorCode={errorCode} />);
    expect(view.container.textContent).toBe('');
  }
);

it('tells a waiting video what to do only when there is something to do', () => {
  const view = render(<CatalogVideoWaitingNote teamId="team" />);
  expect(screen.getByRole('status').textContent).toContain('Preparing');
  expect(screen.queryByRole('button')).toBeNull();
  seam.connection = 'disconnected';
  view.rerender(<CatalogVideoWaitingNote teamId="team" />);
  expect(screen.getByRole('status').textContent).toMatch(/Soty/u);
  expect(screen.queryByRole('button')).toBeNull();
});

it('repairs a refused credential again and again, each pause longer, up to an hour', async () => {
  vi.useFakeTimers({ toFake: ['Date'] });
  let pause = SELF_HEAL_FIRST_PAUSE_MS;
  for (let attempt = 1; attempt <= 12; attempt += 1) {
    recovery.reset.mockRejectedValueOnce(new Error('AGENT_REQUIRED'));
    expect(selfHealWait('team-1')).toBe(0);
    await healRefusedBackground('team-1');
    expect(recovery.reset).toHaveBeenCalledTimes(attempt);
    expect(selfHealWait('team-1')).toBe(pause);
    vi.setSystemTime(Date.now() + pause - 1);
    await healRefusedBackground('team-1');
    expect(recovery.reset).toHaveBeenCalledTimes(attempt);
    vi.setSystemTime(Date.now() + 1);
    pause = Math.min(SELF_HEAL_MAX_PAUSE_MS, pause * 2);
  }
});

it('leaves the repair to the tab that made it', async () => {
  await healRefusedBackground('team-3');
  // Another tab: its own memory, the same browser storage.
  forgetSelfHealAttempts();
  await healRefusedBackground('team-3');
  expect(recovery.reset).toHaveBeenCalledOnce();
  expect(selfHealWait('team-4')).toBe(0);
});

// 06.12: a 1.7.2 app (team workspace contract 2) in an R2 space is refused on every claim; it
// was set up again five times in a day. It is told to update, and nothing is repaired.
it('tells a Soty too old for an R2 space to update, and repairs nothing', async () => {
  seam.toolContracts = { teamWorkspace: 2 };
  render(<SotyUpdateNotice teamId="team-4" status={lost} errorCode={null} onR2 />);
  expect(screen.getByRole('status').textContent).toContain('Update Soty to 1.8.2');
  expect(screen.getByRole('button', { name: 'Download latest version' })).toBeTruthy();
  expect(screen.queryByRole('button', { name: 'Try again' })).toBeNull();
  await new Promise(resolve => setTimeout(resolve, 20));
  expect(recovery.reset).not.toHaveBeenCalled();
});

it('says «update Soty» for AGENT_UPDATE_REQUIRED from the setup loop', () => {
  render(<SotyUpdateNotice teamId="team-5" status={null} errorCode="AGENT_UPDATE_REQUIRED" />);
  expect(screen.getByRole('status').textContent).toContain('Update Soty to 1.8.2');
  expect(recovery.reset).not.toHaveBeenCalled();
});

it('offers the update, not a set-up, on a stalled round of an R2 space', async () => {
  const { rememberSpaceBackend } = await import('../apps/web/src/api/space-storage.js');
  rememberSpaceBackend('team-r2', 'r2');
  seam.toolContracts = { teamWorkspace: 2 };
  render(<CatalogVideoWaitingNote teamId="team-r2" />);
  expect(screen.getByRole('status').textContent).toContain('Update Soty to 1.8.2');
  expect(screen.queryByRole('button', { name: 'Set up again' })).toBeNull();
});
// Production 2026-12-21 (Windows, Soty 1.8.1): after «Налаштувати заново» the space stayed
// «retiring» for an hour and the page said nothing. A Soty before 1.8.3 is told to update once
// «retiring» has lasted 30 s; the normal short hand-over shows nothing.
it('asks an old Soty held in «retiring» to update, only after 30 s and only while it lasts', async () => {
  vi.useFakeTimers();
  seam.agentVersion = '1.8.1+110';
  const retiring = { ...ready, automaticSetup: 'retiring' as const };
  const view = render(<SotyUpdateNotice teamId="team-r" status={retiring} errorCode={null} />);
  await act(async () => {
    await vi.advanceTimersByTimeAsync(RETIRING_STUCK_MS - 1_000);
  });
  expect(screen.queryByRole('status')).toBeNull();
  await act(async () => {
    await vi.advanceTimersByTimeAsync(2_000);
  });
  expect(screen.getByRole('status').textContent).toContain('Update Soty');
  expect(screen.getByRole('button', { name: 'Download latest version' })).toBeTruthy();
  view.rerender(<SotyUpdateNotice teamId="team-r" status={ready} errorCode={null} />);
  expect(screen.queryByRole('status')).toBeNull();
  // Back to «retiring»: the 30 s count again from the start.
  view.rerender(<SotyUpdateNotice teamId="team-r" status={retiring} errorCode={null} />);
  await act(async () => {
    await vi.advanceTimersByTimeAsync(RETIRING_STUCK_MS - 1_000);
  });
  expect(screen.queryByRole('status')).toBeNull();
  expect(recovery.reset).not.toHaveBeenCalled();
});

it('says nothing about «retiring» to a Soty that lets its credential go at once', async () => {
  vi.useFakeTimers();
  const retiring = { ...ready, automaticSetup: 'retiring' as const };
  render(<SotyUpdateNotice teamId="team-n" status={retiring} errorCode={null} />);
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
  render(<SotyUpdateNotice teamId="team-w" status={retiring} errorCode={null} />);
  await act(async () => {
    await vi.advanceTimersByTimeAsync(RETIRING_STUCK_MS + 1_000);
  });
  expect(screen.getByRole('status').textContent).toContain('tray');
  expect(screen.getByRole('button', { name: 'Download latest version' })).toBeTruthy();
});
