// @vitest-environment jsdom
import React from 'react';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { DEFAULT_ROLE_PERMISSIONS } from '@video-compressor/shared';
import {
  TeamProvider,
  TeamContextOverride,
  type TeamContextValue
} from '../apps/web/src/team/TeamContext';
import { TeamSpace } from '../apps/web/src/team/TeamSpace';
import { AuthContextOverride } from '../apps/web/src/auth/AuthContext';
import { AgentContextOverride } from '../apps/web/src/AgentContext';
import AccountPage from '../apps/web/src/pages/AccountPage';
import { analytics } from '../apps/web/src/analytics/service';
import { isSheetQuestion, sectionSequence } from '../apps/web/src/team/palette/keys';
import { ShortcutSheet } from '../apps/web/src/team/palette/ShortcutSheet';
import { WORKSPACE_SHORTCUTS } from '../apps/web/src/team/palette/shortcuts';
import { makeClient, makeTeam } from './team-space-fixtures';
import { adminAuthStub } from './support/auth-stub.js';
import { agentContextStub } from './support/agent-stub.js';
import './support/preload-workspace';

/**
 * The doors between the two settings (092): from «My settings» into a space's, from a space's
 * back, and `G C` / `G ,` for the space's two windows.
 */

const STORAGE_KEY = 'wishly.active-team.v1';

afterEach(() => {
  cleanup();
  localStorage.clear();
  vi.restoreAllMocks();
});

function renderEnteredSpace(client: ReturnType<typeof makeClient>, teamId: string) {
  localStorage.setItem(STORAGE_KEY, teamId);
  return render(
    <TeamProvider realtime={false}>
      <TeamSpace client={client} directAddMode="disabled" />
    </TeamProvider>
  );
}

const key = (code: string, init: Partial<KeyboardEventInit> = {}) =>
  new KeyboardEvent('keydown', { code, key: code.slice(3).toLowerCase(), ...init });

function press(target: Element, ...codes: string[]) {
  for (const code of codes) fireEvent.keyDown(target, { code, key: code.slice(3).toLowerCase() });
}

describe('from «My settings» into a space’s settings', () => {
  const me = {
    id: '11111111-1111-4111-8111-111111111111',
    email: 'owner@example.com'
  };
  const profile = {
    id: me.id,
    email: me.email,
    display_name: 'Soty Owner',
    avatar_url: null,
    language: 'en',
    plan: 'free',
    account_status: 'active',
    marketing_consent: false,
    marketing_consent_at: null,
    created_at: '2026-07-18T00:00:00.000Z',
    updated_at: '2026-07-18T00:00:00.000Z',
    last_seen_at: '2026-07-18T00:00:00.000Z',
    onboarding_completed: true,
    knowledge_guides_enabled: true
  };

  function renderAccount(teams: ReturnType<typeof makeTeam>[]) {
    return render(
      <AuthContextOverride
        value={adminAuthStub({
          status: 'authenticated',
          isAdmin: false,
          user: me as never,
          session: { user: me } as never,
          profile: profile as never
        })}
      >
        <AgentContextOverride value={agentContextStub()}>
          <TeamContextOverride value={{ teams, loading: false } as unknown as TeamContextValue}>
            <AccountPage />
          </TeamContextOverride>
        </AgentContextOverride>
      </AuthContextOverride>
    );
  }

  it('puts a gear before «Open» in every space’s row, and it leads to that space’s open settings', async () => {
    const owned = makeTeam({ id: 'space-own', name: 'Owned', role: 'owner' });
    const joined = makeTeam({
      id: 'space-joined',
      name: 'Joined',
      role: 'viewer',
      permissions: DEFAULT_ROLE_PERMISSIONS.viewer
    });
    const track = vi.spyOn(analytics, 'track');
    window.history.replaceState(null, '', '/account');
    renderAccount([owned, joined]);
    // The space's header shows its gear to every role (the dialog holds «Leave space» for a
    // member), so the door shows it for every row too.
    const gears = screen.getAllByRole('button', { name: /^Space settings: / });
    expect(gears).toHaveLength(2);
    const row = gears[0]!.closest('li')!;
    const order = Array.from(row.querySelectorAll('button, a')).map(node => node.tagName);
    expect(order).toEqual(['BUTTON', 'A']);
    const user = userEvent.setup();
    await user.click(screen.getByRole('button', { name: 'Space settings: Owned' }));
    await waitFor(() => expect(window.location.pathname).toBe('/team/space-own'));
    expect(window.location.search).toContain('settings=1');
    expect(
      track.mock.calls.filter(
        ([name, props]) =>
          name === 'settings_section_opened' &&
          (props as { screen_identifier?: string }).screen_identifier === 'me'
      )
    ).toHaveLength(1);
  });
});

describe('from a space’s settings into «My settings»', () => {
  it('shows the row in the window, and leaving does not let Back open the window again', async () => {
    const team = makeTeam();
    const client = makeClient({ listTeams: vi.fn().mockResolvedValue([team]) });
    window.history.replaceState(null, '', `/team/${team.id}`);
    const user = userEvent.setup();
    renderEnteredSpace(client, team.id);
    await screen.findByRole('heading', { name: 'Media buyers' });
    await user.click(screen.getByRole('button', { name: 'Space settings' }));
    const dialog = await screen.findByRole('dialog', { name: 'Space settings' });
    // The test has no router, so the shell stays mounted and may write its own address back;
    // what proves Back is safe is how the address was written: replaced, never pushed.
    const replace = vi.spyOn(window.history, 'replaceState');
    const push = vi.spyOn(window.history, 'pushState');
    await user.click(within(dialog).getByRole('link', { name: 'My settings' }));
    await waitFor(() => expect(replace).toHaveBeenCalledWith(expect.anything(), '', '/account'), {
      timeout: 15_000
    });
    expect(push.mock.calls.some(call => String(call[2]).startsWith('/account'))).toBe(false);
  }, 30_000);
});

describe('the question mark', () => {
  it('asks for the shortcut sheet by the character and by the key’s place, where a key is free', () => {
    const question = (init: KeyboardEventInit) => new KeyboardEvent('keydown', init);
    expect(isSheetQuestion(question({ key: '?', code: 'Slash', shiftKey: true }))).toBe(true);
    // A layout that types something else on Shift + slash still has the key.
    expect(isSheetQuestion(question({ key: ',', code: 'Slash', shiftKey: true }))).toBe(true);
    expect(isSheetQuestion(question({ key: '/', code: 'Slash' }))).toBe(false);
    expect(
      isSheetQuestion(question({ key: '?', code: 'Slash', shiftKey: true, metaKey: true }))
    ).toBe(false);

    const field = document.createElement('input');
    document.body.append(field);
    const typed = new KeyboardEvent('keydown', {
      key: '?',
      code: 'Slash',
      shiftKey: true,
      bubbles: true
    });
    field.dispatchEvent(typed);
    expect(isSheetQuestion(typed)).toBe(false);
    field.remove();

    const dialog = document.createElement('div');
    dialog.setAttribute('role', 'dialog');
    document.body.append(dialog);
    expect(isSheetQuestion(question({ key: '?', code: 'Slash', shiftKey: true }))).toBe(false);
    dialog.remove();
  });
});

describe('G, then C or the comma', () => {
  it('reads both by the key’s place, and stays silent in a field, under a dialog and with a modifier', () => {
    const read = sectionSequence();
    expect(read(key('KeyG'))).toBeNull();
    expect(read(key('KeyC'))).toBe('catalogs');
    read(key('KeyG'));
    expect(read(key('Comma', { key: 'ю' }))).toBe('settings');
    read(key('KeyG'));
    expect(read(key('KeyC', { metaKey: true }))).toBeNull();

    const field = document.createElement('input');
    document.body.append(field);
    const inField = (code: string) => {
      const event = new KeyboardEvent('keydown', { code, bubbles: true });
      field.dispatchEvent(event);
      return event;
    };
    read(inField('KeyG'));
    expect(read(inField('KeyC'))).toBeNull();
    field.remove();

    const dialog = document.createElement('div');
    dialog.setAttribute('role', 'dialog');
    document.body.append(dialog);
    read(key('KeyG'));
    expect(read(key('Comma'))).toBeNull();
    dialog.remove();
  });

  it('opens the catalog manager and the space’s settings in the space, and not from a field', async () => {
    const team = makeTeam();
    const client = makeClient({ listTeams: vi.fn().mockResolvedValue([team]) });
    window.history.replaceState(null, '', `/team/${team.id}`);
    renderEnteredSpace(client, team.id);
    await screen.findByRole('heading', { name: 'Media buyers' });

    const field = document.createElement('input');
    document.body.append(field);
    press(field, 'KeyG', 'KeyC');
    expect(window.location.search).not.toContain('updater=1');
    field.remove();

    press(document.body, 'KeyG', 'KeyC');
    await waitFor(() => expect(window.location.search).toContain('updater=1'));
    // The window owns the keyboard now; Escape closes it.
    await screen.findByRole('dialog');
    await userEvent.setup().keyboard('{Escape}');
    await waitFor(() => expect(window.location.search).not.toContain('updater=1'));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());

    press(document.body, 'KeyG', 'Comma');
    await waitFor(() => expect(window.location.search).toContain('settings=1'));
  }, 30_000);

  it('lists both in the sheet with the words the header already uses', () => {
    const ids = WORKSPACE_SHORTCUTS.map(shortcut => shortcut.id);
    expect(ids).toContain('go-catalogs');
    expect(ids).toContain('go-settings');
    render(<ShortcutSheet onClose={() => undefined} />);
    const rows = Array.from(document.querySelectorAll('.workspace-shortcuts dl > div')).map(
      row => row.textContent
    );
    expect(rows).toContain('CatalogsGC');
    expect(rows).toContain('Space settingsG,');
  });
});
