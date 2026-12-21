// @vitest-environment jsdom
import React from 'react';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

// The suite's setup hides the holiday season from every test; this file switches it by hand.
const season = vi.hoisted(() => ({ on: null as 'winter' | null }));
vi.mock('../apps/web/src/lib/holiday-gate', async importOriginal => ({
  ...(await importOriginal<typeof import('../apps/web/src/lib/holiday-gate')>()),
  holidayOn: () => season.on,
  useActiveHoliday: () => season.on
}));

vi.mock('../apps/web/src/auth/AuthContext.js', () => ({
  useAuth: () => ({
    user: { email: 'owner@example.test' },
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
import { fakeAgentValue } from './support/fake-agent';

beforeEach(() => {
  localStorage.clear();
  localStorage.setItem('language', 'en');
  history.replaceState(null, '', '/');
});

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

describe('user menu', () => {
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

  it('holds theme and language as two rows, each saying its value now (092, W4)', () => {
    document.documentElement.dataset.theme = 'dark';
    render(<UserMenu />);
    fireEvent.click(screen.getByRole('button', { name: 'Open user menu' }));
    expect(screen.getByRole('menuitem', { name: 'Theme: Dark' })).toBeTruthy();
    expect(screen.getByRole('menuitem', { name: 'Language: English' })).toBeTruthy();
  });

  it('switches the theme and the language from their rows', () => {
    document.documentElement.dataset.theme = 'dark';
    render(<UserMenu />);
    fireEvent.click(screen.getByRole('button', { name: 'Open user menu' }));
    fireEvent.click(screen.getByRole('menuitem', { name: 'Theme: Dark' }));
    expect(localStorage.getItem('theme')).toBe('light');

    fireEvent.click(screen.getByRole('button', { name: 'Open user menu' }));
    fireEvent.click(screen.getByRole('menuitem', { name: 'Language: English' }));
    expect(localStorage.getItem('language')).toBe('uk');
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
