// @vitest-environment jsdom
import React from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, render, renderHook, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { AgentContextOverride, type AgentContextValue } from '../apps/web/src/AgentContext';
import { SotyPill } from '../apps/web/src/components/SotyPill';
import { AgentLockedState } from '../apps/web/src/agent-lock/AgentLockedState';
import { AgentLockProvider } from '../apps/web/src/agent-lock/AgentLockProvider';
import { teamApi } from '../apps/web/src/api/team';
import { translate } from '../apps/web/src/i18n';
import { MATERIAL_ACTIONS, type ActionContext } from '../apps/web/src/team/materials/actions';
import { materialMenuEntries } from '../apps/web/src/team/materials/MaterialActionMenu';
import {
  resolveMaterialActions,
  type ActionHandlers
} from '../apps/web/src/team/materials/useMaterialActionList';
import { useRestitchExecutor } from '../apps/web/src/team/launches/useRestitchExecutor';
import { AgentLinkChip } from '../apps/web/src/team/workspace/AgentLinkChip';
import { emptyQueueState } from './web-auth-helpers';
import { fakeAgentValue } from './support/fake-agent';

/**
 * 077 — Soty without the app on the computer is a way of working, and what the computer
 * does is locked where it is shown.
 *
 * A lock is not a refusal: the control stays in its place, says who does the work, and its
 * press opens the one explanation instead of the act. These cases hold the three halves of
 * that together — the menu row, the one badge that says "no Soty here", and the question a
 * re-stitching form asks before its start.
 */

const t = (key: Parameters<typeof translate>[1]) => translate('uk', key);

function without(overrides: Partial<AgentContextValue> = {}): AgentContextValue {
  return fakeAgentValue({
    connection: 'not_installed_or_not_running',
    settledConnection: 'not_installed_or_not_running',
    state: emptyQueueState,
    connectedOnce: false,
    agentVersion: null,
    toolAvailable: () => false,
    toolAvailability: () => 'disconnected',
    teamWorkspaceAvailable: false,
    teamWorkspaceAvailability: 'disconnected',
    ...overrides
  });
}

function shell(agent: AgentContextValue) {
  return ({ children }: { children: React.ReactNode }) => (
    <AgentContextOverride value={agent}>
      <AgentLockProvider>{children}</AgentLockProvider>
    </AgentContextOverride>
  );
}

beforeEach(() => {
  localStorage.clear();
  localStorage.setItem('language', 'uk');
});
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

describe('a file menu without Soty', () => {
  const context: ActionContext = {
    host: 'explorer-row',
    permissions: {
      view: true,
      download: true,
      upload: true,
      edit: true,
      delete: true,
      process: true,
      manage_members: true,
      manage_metadata: true
    },
    isOwner: true,
    agentAvailability: 'disconnected',
    storageBackend: 'r2',
    storageConnected: true,
    restitchConfigured: true,
    catalogSettingsReady: true
  };
  const video = {
    id: 'm1',
    teamId: 't1',
    name: 'clip.mp4',
    kind: 'file' as const,
    category: 'video' as const,
    sizeBytes: 10 * 1024 * 1024,
    availability: 'ready' as const
  };

  it('keeps what the computer does choosable, and answers the choice with the explanation', () => {
    const ran = vi.fn();
    const handlers = Object.fromEntries(
      MATERIAL_ACTIONS.map(action => [action.id, () => ran(action.id)])
    ) as ActionHandlers;
    const explain = vi.fn();
    const rows = materialMenuEntries(
      resolveMaterialActions(video, context, handlers),
      t,
      explain
    ).filter(
      (entry): entry is Extract<typeof entry, { id: string }> =>
        typeof entry === 'object' && 'id' in entry
    );

    const processRow = rows.find(row => row.id === 'process')!;
    expect(processRow.locked).toBe(true);
    // Not disabled: a disabled row answers nothing, and this one has an answer.
    expect(processRow.disabled).toBe(false);
    expect(processRow.note).toBe(t('agentLockNote'));
    processRow.onSelect?.();
    expect(explain).toHaveBeenCalledWith(
      t(MATERIAL_ACTIONS.find(a => a.id === 'process')!.labelKey)
    );
    expect(ran).not.toHaveBeenCalled();

    // What the browser does in an R2 space is not locked, and still runs.
    // Since 090 the downloads are folded into one row; the real one is inside its submenu.
    const folded = rows.find(row => row.id === 'fold:download')!;
    expect(folded.disabled).toBe(false);
    const download = folded.submenu!.find(
      (row): row is Extract<typeof row, { onSelect?: unknown }> =>
        typeof row === 'object' && 'id' in row && row.id === 'download'
    )! as Extract<(typeof rows)[number], { id: string }>;
    expect(download.locked).toBe(false);
    expect(download.disabled).toBe(false);
    download.onSelect?.();
    expect(ran).toHaveBeenCalledWith('download');
  });
});

describe('the one word for "no Soty here"', () => {
  it('is the badge in the bar: quiet, without a reconnect, and the way to the explanation', async () => {
    render(<SotyPill connection="not_installed_or_not_running" />, {
      wrapper: shell(without())
    });
    const badge = screen.getByRole('button', { name: t('agentChipNoneLabel') });
    expect(badge.textContent).toBe(t('agentChipNone'));
    // The page looks for the app by itself; a "reconnect" beside a fact is noise.
    expect(screen.queryByRole('button', { name: 'Перепідключити' })).toBeNull();
    expect(screen.queryByRole('dialog')).toBeNull();
    await userEvent.click(badge);
    const dialog = screen.getByRole('dialog');
    expect(dialog.textContent).toContain(t('agentLockDialogTitle'));
    // Asked from the bar, not from a tool: it says what works without the app, too.
    expect(dialog.textContent).toContain('працюють і без нього');
  });

  it('is not said a second time by the space', () => {
    const view = render(<AgentLinkChip />, { wrapper: shell(without()) });
    expect(view.container.textContent).toBe('');
  });

  it('stays a plain fact for every other state', () => {
    render(<SotyPill connection="connected" />, { wrapper: shell(fakeAgentValue()) });
    expect(screen.getByRole('button').getAttribute('aria-disabled')).toBe('true');
  });
});

describe('the place of a tool the computer runs', () => {
  const standing = (connection: AgentContextValue['connection']) =>
    render(<AgentLockedState title="Tool" tool="compressor" />, {
      wrapper: shell(without({ connection, settledConnection: connection }))
    });

  it('offers the installer where Soty has never answered', () => {
    standing('not_installed_or_not_running');
    expect(screen.getByRole('button', { name: t('agentLockInstall') })).toBeTruthy();
  });

  it('says "update" only for an app that is too old', () => {
    standing('agent_update_required');
    expect(screen.getByRole('button', { name: t('agentLockUpdate') })).toBeTruthy();
  });

  it('opens an app that is here and only has to pair, instead of updating it', () => {
    standing('pairing_required');
    expect(screen.getByRole('button', { name: t('openSoty') })).toBeTruthy();
    expect(screen.queryByRole('button', { name: t('agentLockUpdate') })).toBeNull();
  });
});

describe('who would re-stitch, asked before the start', () => {
  const preflight = (backgroundExecutor: boolean) =>
    vi
      .spyOn(teamApi, 'catalogCreationPreflight')
      .mockResolvedValue({ backgroundExecutor } as Awaited<
        ReturnType<typeof teamApi.catalogCreationPreflight>
      >);

  it('is nobody without Soty here and without a background computer', async () => {
    const asked = preflight(false);
    const { result } = renderHook(() => useRestitchExecutor('t1', true), {
      wrapper: shell(without())
    });
    expect(result.current).toBe('unknown');
    await waitFor(() => expect(result.current).toBe('none'));
    expect(asked).toHaveBeenCalledOnce();
  });

  it('is the background computer when the space has one', async () => {
    preflight(true);
    const { result } = renderHook(() => useRestitchExecutor('t1', true), {
      wrapper: shell(without())
    });
    await waitFor(() => expect(result.current).toBe('background'));
  });

  it('is Soty here when it is here, and then nothing is asked', () => {
    const asked = preflight(false);
    const { result } = renderHook(() => useRestitchExecutor('t1', true), {
      wrapper: shell(fakeAgentValue())
    });
    expect(result.current).toBe('agent');
    expect(asked).not.toHaveBeenCalled();
  });

  it('asks nothing while the re-stitch is off, and locks nothing when the server cannot say', async () => {
    const asked = vi.spyOn(teamApi, 'catalogCreationPreflight').mockRejectedValue(new Error('x'));
    const off = renderHook(() => useRestitchExecutor('t1', false), { wrapper: shell(without()) });
    expect(off.result.current).toBe('unknown');
    expect(asked).not.toHaveBeenCalled();
    const on = renderHook(() => useRestitchExecutor('t1', true), { wrapper: shell(without()) });
    await waitFor(() => expect(asked).toHaveBeenCalledOnce());
    expect(on.result.current).toBe('unknown');
  });
});
