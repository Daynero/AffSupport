// @vitest-environment jsdom
import React from 'react';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { setPrivateCacheScope } from '../apps/web/src/team/private-cache-scope';
import { TEAM_ERROR_CODES } from '@video-compressor/shared';
import { ToastProvider } from '../apps/web/src/components/toast';
import { ProvenancePanel } from '../apps/web/src/team/catalog/ProvenancePanel';
import { teamErrorMessage, teamErrorMessageFor } from '../apps/web/src/team/errors';
import { translate } from '../apps/web/src/i18n';
import { translationKeys } from './support/translation-keys';
import type { MaterialActionsClient } from '../apps/web/src/team/catalog/material-actions-client';
import { clickMaterialAction, openMaterialActions } from './support/material-surface';
import { RealtimeChip } from '../apps/web/src/team/workspace/RealtimeChip';
import { MembershipLostNotice } from '../apps/web/src/team/TeamSpace';
import { TeamContextOverride, type TeamContextValue } from '../apps/web/src/team/TeamContext';
import type { TeamRealtimeState } from '../apps/web/src/team/useTeamRealtime';

/**
 * US3 — every action has a visible result.
 *
 * The findings behind these: raw machine codes rendered into the page (S1),
 * silent no-ops (S2), a sync banner that could contradict itself and never
 * showed failure (S4), and a channel that could drop without a word (S5).
 */

const TEAM_ID = '20000000-0000-4000-8000-000000000001';
beforeEach(() => setPrivateCacheScope('47000000-0000-4000-8000-000000000081', 'feedback-owner'));

afterEach(() => {
  vi.restoreAllMocks();
  setPrivateCacheScope(null, 'feedback-ended');
});

/** The slice of team context these two components actually read. */
function teamContext(realtimeState: TeamRealtimeState): TeamContextValue {
  return {
    teams: [],
    activeTeamId: TEAM_ID,
    activeTeam: null,
    permissions: null,
    loading: false,
    error: null,
    revision: 0,
    realtimeState,
    realtimeConnectionState: realtimeState,
    membershipLostTeamId: null,
    acknowledgeMembershipLoss: vi.fn(),
    hasEnteredSpace: true,
    setActiveTeamId: vi.fn(),
    enterSpace: vi.fn(),
    leaveSpace: vi.fn(),
    replaceTeams: vi.fn(),
    refreshTeams: vi.fn().mockResolvedValue(undefined),
    notifyStateChanged: vi.fn(),
    retryRealtime: vi.fn(),
    can: () => false
  };
}

const permissions = {
  view: true,
  download: true,
  upload: true,
  edit: true,
  delete: true,
  process: true,
  manage_members: false,
  manage_metadata: false
};

const material = {
  id: 'material-1',
  teamId: TEAM_ID,
  name: 'launch.mp4',
  kind: 'file' as const,
  fileExtension: 'mp4',
  sizeBytes: 1024
};

function actionsClient(): MaterialActionsClient {
  return {
    uploadFile: vi.fn(),
    requestDownload: vi.fn(),
    downloadWithAgent: vi.fn(),
    renameMaterial: vi.fn().mockResolvedValue({ operationId: 'op', state: 'succeeded' }),
    moveMaterial: vi.fn(),
    trashMaterial: vi.fn().mockResolvedValue({
      operationId: 'op',
      state: 'succeeded',
      materialId: material.id,
      reused: false
    }),
    restoreMaterial: vi.fn()
  };
}

async function openMenu(client: MaterialActionsClient) {
  await openMaterialActions({
    teamId: TEAM_ID,
    material,
    permissions,
    client,
    browseClient: { listMaterials: vi.fn().mockResolvedValue([]) },
    onChanged: vi.fn()
  });
}

describe('every action reports its outcome', () => {
  it('confirms a success out loud', async () => {
    const client = actionsClient();
    await openMenu(client);

    await clickMaterialAction('Delete');
    expect(await screen.findByText('Deleted')).toBeTruthy();
  });

  it('turns a failure code into a sentence, and never shows the code itself', async () => {
    const client = actionsClient();
    vi.mocked(client.trashMaterial).mockRejectedValue(new Error('PERMISSION_DENIED'));
    await openMenu(client);

    await clickMaterialAction('Delete');
    expect(await screen.findByText('You do not have permission for this.')).toBeTruthy();
    expect(document.body.textContent).not.toContain('PERMISSION_DENIED');
  });

  it('says something human even for a code it has never met', async () => {
    const client = actionsClient();
    vi.mocked(client.trashMaterial).mockRejectedValue(new Error('SOMETHING_NEW_FROM_A_MIGRATION'));
    await openMenu(client);

    await clickMaterialAction('Delete');
    expect(await screen.findByText('Something went wrong. Try again in a moment.')).toBeTruthy();
    expect(document.body.textContent).not.toContain('SOMETHING_NEW');
  });
});

describe('the code→copy mapper', () => {
  it('explains missing re-stitch setup instead of claiming an unnamed value is out of range', () => {
    const t = (key: (typeof translationKeys)[number]) => translate('en', key);
    expect(teamErrorMessage('RESTITCH_INVALID', t)).toContain('workspace settings');
  });
  it('has a sentence for every code in the shared contract', () => {
    const t = (key: (typeof translationKeys)[number]) => translate('en', key);
    const generic = t('teamErrorUnknown');
    for (const code of TEAM_ERROR_CODES) {
      expect(teamErrorMessage(code, t), code).not.toBe(generic);
    }
  });

  it('falls back rather than leaking an unknown code', () => {
    const t = (key: (typeof translationKeys)[number]) => translate('en', key);
    expect(teamErrorMessage('NOT_A_REAL_CODE', t)).toBe(t('teamErrorUnknown'));
    expect(teamErrorMessage(null, t)).toBe(t('teamErrorUnknown'));
  });

  it('reads a code carried in a thrown error’s message as well as its property', () => {
    const t = (key: (typeof translationKeys)[number]) => translate('en', key);
    const generic = t('teamErrorUnknown');
    // The resumable uploader raises `new Error('DRIVE_UNAVAILABLE')` — the code
    // is the message. Read only from `code`, every failed upload said only
    // "something went wrong, try again in a moment".
    expect(teamErrorMessageFor(new Error('DRIVE_UNAVAILABLE'), t)).toBe(
      teamErrorMessage('DRIVE_UNAVAILABLE', t)
    );
    expect(teamErrorMessageFor(Object.assign(new Error('x'), { code: 'TOO_LARGE' }), t)).toBe(
      teamErrorMessage('TOO_LARGE', t)
    );
    // And a message that is not a registered code stays generic: no raw text
    // from a thrown error ever reaches the page.
    expect(teamErrorMessageFor(new Error('ECONNRESET at 0x1f'), t)).toBe(generic);
    expect(teamErrorMessageFor(Object.assign(new Error('x'), { code: 'NOPE' }), t)).toBe(generic);
  });

  it('tells the person to restart Soty when the local app waits for an installed update', () => {
    // Production 2026-11-12 (Windows): a catalog restitch refused with UPDATE_PENDING said only
    // «something went wrong»; nothing told the person the app waited for a restart.
    const t = (key: (typeof translationKeys)[number]) => translate('en', key);
    expect(teamErrorMessageFor(new Error('UPDATE_PENDING'), t)).toBe(
      t('teamErrorAgentUpdatePending')
    );
    expect(t('teamErrorAgentUpdatePending')).toMatch(/restart/u);
  });
});

describe('provenance', () => {
  it('says the history is empty rather than rendering nothing', () => {
    render(<ProvenancePanel materialId="material-1" entries={[]} onNavigate={vi.fn()} />);
    expect(screen.getByText('No history was recorded for this file.')).toBeTruthy();
  });
});

describe('toasts', () => {
  it('can be dismissed by the reader', async () => {
    const client = actionsClient();
    vi.mocked(client.trashMaterial).mockRejectedValue(new Error('RATE_LIMITED'));
    await openMenu(client);
    await clickMaterialAction('Delete');

    expect(await screen.findByText('Too many requests. Wait a moment and try again.')).toBeTruthy();
    await userEvent.click(screen.getByRole('button', { name: 'Dismiss notification' }));
    await waitFor(() =>
      expect(screen.queryByText('Too many requests. Wait a moment and try again.')).toBeNull()
    );
  });
});

describe('the realtime chip', () => {
  it('stays quiet on a healthy channel and speaks on a degraded one', async () => {
    const healthy = render(
      <TeamContextOverride value={teamContext('connected')}>
        <RealtimeChip />
      </TeamContextOverride>
    );
    expect(healthy.container.textContent).toBe('');
    healthy.unmount();

    render(
      <TeamContextOverride value={teamContext('disabled')}>
        <RealtimeChip />
      </TeamContextOverride>
    );
    expect(await screen.findByText('Live updates off')).toBeTruthy();
  });

  /**
   * Found on the beta stack with the realtime container stopped: the header
   * said nothing for forty seconds. Kong keeps accepting the socket while its
   * upstream is dead, so the handshake hangs instead of failing, no subscribe
   * status is ever delivered, and the state never leaves `connecting` — which
   * the chip drew nothing for. The worse failure was the quieter one.
   */
  it('says so when the channel never comes up, not only when it drops', async () => {
    vi.useFakeTimers();
    try {
      const context = teamContext('connecting');
      render(
        <TeamContextOverride value={context}>
          <RealtimeChip />
        </TeamContextOverride>
      );
      // A slow first connect is ordinary and must stay quiet, exactly as a
      // brief drop does; the grace is the whole reason this is not a flicker.
      expect(screen.queryByRole('button')).toBeNull();

      await act(async () => {
        vi.advanceTimersByTime(8_000);
      });
      // A button now, not a bare status (024, FR-052): it says what is wrong,
      // offers the one thing a reader can do about it, and is still announced.
      const chip = screen.getByRole('button', {
        name: 'Live updates are not arriving — reconnect'
      });
      expect(chip.textContent).toContain('No live updates yet');
      // The words are the live region inside the button (070, phase 8б): a button is announced
      // by its name; what changes is what it says.
      expect(chip.querySelector('[aria-live="polite"]')?.textContent).toContain(
        'No live updates yet'
      );
      fireEvent.click(chip);
      expect(context.retryRealtime).toHaveBeenCalledOnce();
    } finally {
      vi.useRealTimers();
    }
  });

  it('waits out the same grace before announcing a drop', async () => {
    vi.useFakeTimers();
    try {
      render(
        <TeamContextOverride value={teamContext('reconnecting')}>
          <RealtimeChip />
        </TeamContextOverride>
      );
      expect(screen.queryByRole('button')).toBeNull();

      await act(async () => {
        vi.advanceTimersByTime(8_000);
      });
      // Distinct copy on purpose: a channel that never connected is not
      // reconnecting, and telling someone we are restoring something they
      // never had is a small lie the chip does not need to tell.
      expect(
        screen.getByRole('button', { name: 'Live updates are not arriving — reconnect' })
          .textContent
      ).toContain('Reconnecting');
    } finally {
      vi.useRealTimers();
    }
  });
});

describe('losing membership mid-session', () => {
  it('names the space the person was removed from', async () => {
    render(
      <TeamContextOverride
        value={{
          ...teamContext('connected'),
          membershipLostTeamId: TEAM_ID,
          membershipLostName: 'Rara',
          acknowledgeMembershipLoss: vi.fn()
        }}
      >
        <ToastProvider>
          <MembershipLostNotice />
        </ToastProvider>
      </TeamContextOverride>
    );
    expect(await screen.findByText('You were removed from “Rara”.')).toBeTruthy();
  });

  it('explains it, and the explanation does not dismiss itself', async () => {
    const acknowledge = vi.fn();
    render(
      <TeamContextOverride
        value={{
          ...teamContext('connected'),
          membershipLostTeamId: TEAM_ID,
          acknowledgeMembershipLoss: acknowledge
        }}
      >
        <ToastProvider>
          <MembershipLostNotice />
        </ToastProvider>
      </TeamContextOverride>
    );

    expect(
      await screen.findByText('You were removed from this space, so it is no longer open.')
    ).toBeTruthy();
    // Acknowledged so it cannot fire again; sticky so it outlives the screen
    // changing underneath it.
    expect(acknowledge).toHaveBeenCalledOnce();
    await new Promise(resolve => setTimeout(resolve, 50));
    expect(
      screen.getByText('You were removed from this space, so it is no longer open.')
    ).toBeTruthy();
  });
});
