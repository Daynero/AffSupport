// @vitest-environment jsdom
import React from 'react';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

// The suite's setup hides the holiday season from every test; this file switches it by hand.
const season = vi.hoisted(() => ({ on: null as 'winter' | null }));
vi.mock('../apps/web/src/lib/holiday-gate', async importOriginal => ({
  ...(await importOriginal<typeof import('../apps/web/src/lib/holiday-gate')>()),
  holidayOn: () => season.on,
  useActiveHoliday: () => season.on
}));

const person = vi.hoisted(() => ({ id: 'person-1' }));
const listEntries = vi.hoisted(() => vi.fn(async (): Promise<unknown[]> => []));
vi.mock('../apps/web/src/api/two-factor.js', () => ({ twoFactorApi: { listEntries } }));
// The referral surfaces follow the payment switch on the server; each case picks its state.
const referral = vi.hoisted(() => ({ on: true }));
vi.mock('../apps/web/src/lib/referral-flag', () => ({
  referralUiEnabled: () => referral.on,
  useReferralUi: () => referral.on
}));

// The atlas and the guides are off in the product (no videos yet).
const guides = vi.hoisted(() => ({ on: false }));
vi.mock('../apps/web/src/lib/knowledge-flag', () => ({
  get KNOWLEDGE_UI_ENABLED() {
    return guides.on;
  }
}));

vi.mock('../apps/web/src/auth/AuthContext.js', () => ({
  useAuth: () => ({
    user: { id: person.id, email: 'owner@example.test' },
    profile: {
      display_name: 'Owner',
      email: 'owner@example.test',
      avatar_url: null
    },
    isAdmin: false,
    signOut: vi.fn(),
    status: 'authenticated'
  })
}));

vi.mock('../apps/web/src/analytics/service.js', () => ({
  analytics: { track: vi.fn(), setLocale: vi.fn() }
}));

import { UserMenu } from '../apps/web/src/components/UserMenu';
import { AgentContextOverride } from '../apps/web/src/AgentContext';
import { OPEN_NATIVE_APP_UPDATE } from '../apps/web/src/updates/openNativeAppUpdate';
import { translate } from '../apps/web/src/i18n';
import { fakeAgentValue } from './support/fake-agent';
import { primeCellsVisible } from '../apps/web/src/credits/access';

beforeEach(() => {
  localStorage.clear();
  localStorage.setItem('language', 'en');
  history.replaceState(null, '', '/');
});

afterEach(() => {
  cleanup();
  referral.on = true;
  guides.on = false;
  vi.restoreAllMocks();
});

// A person with a paid space, who is shown чарунки.
beforeEach(() => primeCellsVisible(true));

describe('the way to the keys saved before', () => {
  const entry = () => screen.queryByText(translate('en', 'twoFactorNotebook'));

  it('is shown to somebody who has some, and asked for once', async () => {
    person.id = 'with-keys';
    listEntries.mockClear();
    listEntries.mockResolvedValue([{ id: 'a' }]);
    render(<UserMenu />);
    expect(listEntries).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: translate('en', 'userMenu') }));
    await waitFor(() => expect(entry()).toBeTruthy());
    expect(listEntries).toHaveBeenCalledTimes(1);
  });

  it('is not shown to anybody else', async () => {
    person.id = 'without-keys';
    listEntries.mockClear();
    listEntries.mockResolvedValue([]);
    render(<UserMenu />);
    fireEvent.click(screen.getByRole('button', { name: translate('en', 'userMenu') }));
    await waitFor(() => expect(listEntries).toHaveBeenCalled());
    await act(async () => {});
    expect(entry()).toBeNull();
  });
});

describe('user menu', () => {
  it('has no atlas entry while the guides are hidden, and has it once they are on', () => {
    render(<UserMenu />);
    fireEvent.click(screen.getByRole('button', { name: 'Open user menu' }));
    expect(screen.queryByRole('menuitem', { name: 'Atlas' })).toBeNull();
    cleanup();

    guides.on = true;
    render(<UserMenu />);
    fireEvent.click(screen.getByRole('button', { name: 'Open user menu' }));
    expect(screen.getByRole('menuitem', { name: 'Atlas' })).toBeTruthy();
  });

  it('keeps Team Workspace reachable from every authenticated page', () => {
    render(<UserMenu />);

    fireEvent.click(screen.getByRole('button', { name: 'Open user menu' }));
    fireEvent.click(screen.getByRole('menuitem', { name: 'Spaces' }));

    expect(location.pathname).toBe('/team');
  });

  it('opens a technical-support message dialog without donation options', () => {
    render(<UserMenu />);

    fireEvent.click(screen.getByRole('button', { name: 'Open user menu' }));
    fireEvent.click(screen.getByRole('menuitem', { name: 'Technical support' }));

    expect(screen.getByRole('dialog')).toBeTruthy();
    expect(screen.getByRole('heading', { name: 'Technical support' })).toBeTruthy();
    expect(screen.getByRole('textbox', { name: 'Your message' })).toBeTruthy();
    expect(screen.queryByText('Donate to development')).toBeNull();
  });

  it('offers «Bring a friend» with its share and opens the rules window (093)', async () => {
    render(<UserMenu />);

    fireEvent.click(screen.getByRole('button', { name: 'Open user menu' }));
    const item = screen.getByRole('menuitem', { name: /Bring a friend/ });
    expect(item.textContent).toContain('15%');
    fireEvent.click(item);

    const dialog = await screen.findByRole('dialog');
    expect(dialog.querySelectorAll('.referral-rules li')).toHaveLength(6);
    expect(dialog.textContent).toContain('15%');
  });

  it('has no «Bring a friend» row while the referral program is switched off', () => {
    referral.on = false;
    render(<UserMenu />);

    fireEvent.click(screen.getByRole('button', { name: 'Open user menu' }));

    expect(screen.queryByRole('menuitem', { name: /Bring a friend/ })).toBeNull();
    expect(screen.getByRole('menuitem', { name: 'Spaces' })).toBeTruthy();
  });

  it('reopens Soty updates from the menu, even after an update was cancelled', () => {
    const opened = vi.fn();
    window.addEventListener(OPEN_NATIVE_APP_UPDATE, opened);
    render(
      <AgentContextOverride
        value={fakeAgentValue({ capabilities: ['event-stream', 'native-app-updates-v1'] })}
      >
        <UserMenu />
      </AgentContextOverride>
    );
    fireEvent.click(screen.getByRole('button', { name: 'Open user menu' }));
    fireEvent.click(screen.getByRole('menuitem', { name: 'Soty updates' }));
    expect(opened).toHaveBeenCalledOnce();
    window.removeEventListener(OPEN_NATIVE_APP_UPDATE, opened);
  });

  it('offers no updates entry without an agent that updates itself', () => {
    render(
      <AgentContextOverride value={fakeAgentValue({ capabilities: ['event-stream'] })}>
        <UserMenu />
      </AgentContextOverride>
    );
    fireEvent.click(screen.getByRole('button', { name: 'Open user menu' }));
    expect(screen.queryByRole('menuitem', { name: 'Soty updates' })).toBeNull();
  });

  it('has no theme row, only the language one saying its value now (dark only)', () => {
    render(<UserMenu />);
    fireEvent.click(screen.getByRole('button', { name: 'Open user menu' }));
    expect(screen.queryByRole('menuitem', { name: /^Theme/u })).toBeNull();
    expect(screen.getByRole('menuitem', { name: 'Language: English' })).toBeTruthy();
  });

  it('switches the language from its row and writes no theme', () => {
    localStorage.setItem('theme', 'light');
    render(<UserMenu />);
    fireEvent.click(screen.getByRole('button', { name: 'Open user menu' }));
    fireEvent.click(screen.getByRole('menuitem', { name: 'Language: English' }));
    expect(localStorage.getItem('language')).toBe('uk');
    expect(localStorage.getItem('theme')).toBe('light');
  });

  it('offers the holiday switch in a season only, and one event per press (092, W5)', async () => {
    const { analytics } = await import('../apps/web/src/analytics/service');
    try {
      season.on = null;
      const off = render(<UserMenu />);
      fireEvent.click(screen.getByRole('button', { name: 'Open user menu' }));
      expect(screen.queryByRole('menuitemcheckbox', { name: 'Holiday decorations' })).toBeNull();
      off.unmount();

      season.on = 'winter';
      vi.mocked(analytics.track).mockClear();
      render(<UserMenu />);
      fireEvent.click(screen.getByRole('button', { name: 'Open user menu' }));
      const row = screen.getByRole('menuitemcheckbox', { name: 'Holiday decorations' });
      expect(row.getAttribute('aria-checked')).toBe('true');
      fireEvent.click(row);
      expect(localStorage.getItem('holiday-decorations')).toBe('off');
      expect(
        vi.mocked(analytics.track).mock.calls.filter(c => c[0] === 'setting_changed')
      ).toHaveLength(1);
      expect(
        screen
          .getByRole('menuitemcheckbox', { name: 'Holiday decorations' })
          .getAttribute('aria-checked')
      ).toBe('false');
    } finally {
      season.on = null;
    }
  });
});
