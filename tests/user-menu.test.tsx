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

// The referral surfaces follow the payment switch on the server; each case picks its state.
const referral = vi.hoisted(() => ({ on: true }));
vi.mock('../apps/web/src/lib/referral-flag', () => ({
  referralUiEnabled: () => referral.on,
  useReferralUi: () => referral.on
}));

// Paying itself is a switch of its own: on the trial it is open and the friend programme is not.
const billing = vi.hoisted(() => ({ on: true }));
vi.mock('../apps/web/src/lib/billing-open', async importOriginal => ({
  ...(await importOriginal<typeof import('../apps/web/src/lib/billing-open')>()),
  useBillingOpen: () => billing.on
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
    user: { id: 'person-1', email: 'owner@example.test' },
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
import { answerNews } from '../apps/web/src/updates/whats-new/open';
import { fakeAgentValue } from './support/fake-agent';
import { primeCellsVisible } from '../apps/web/src/credits/access';

beforeEach(() => {
  localStorage.clear();
  localStorage.setItem('language', 'en');
  history.replaceState(null, '', '/');
});

afterEach(() => {
  cleanup();
  answerNews(null);
  vi.unstubAllEnvs();
  referral.on = true;
  billing.on = true;
  guides.on = false;
  vi.restoreAllMocks();
});

// A person with a paid space, who is shown чарунки.
beforeEach(() => primeCellsVisible(true));

describe('user menu', () => {
  it('opens the news of the release, only in a build that has them', () => {
    vi.stubEnv('VITE_WHATS_NEW', 'off');
    render(<UserMenu />);
    fireEvent.click(screen.getByRole('button', { name: 'Open user menu' }));
    expect(screen.queryByRole('menuitem', { name: 'What’s new' })).toBeNull();
    cleanup();

    vi.stubEnv('VITE_WHATS_NEW', 'on');
    const pressed = vi.fn();
    answerNews(pressed);
    render(<UserMenu />);
    const trigger = screen.getByRole('button', { name: 'Open user menu' });
    fireEvent.click(trigger);
    fireEvent.click(screen.getByRole('menuitem', { name: 'What’s new' }));
    expect(pressed).toHaveBeenCalledWith({ source: 'menu', from: trigger });
  });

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

  it('offers «Bring a friend» with its share and leads to the referral page', () => {
    render(<UserMenu />);

    fireEvent.click(screen.getByRole('button', { name: 'Open user menu' }));
    const item = screen.getByRole('menuitem', { name: /Bring a friend/ });
    expect(item.textContent).toContain('15%');
    fireEvent.click(item);

    expect(location.pathname).toBe('/referral');
  });

  it('has no «Bring a friend» row while the referral program is switched off', () => {
    referral.on = false;
    render(<UserMenu />);

    fireEvent.click(screen.getByRole('button', { name: 'Open user menu' }));

    expect(screen.queryByRole('menuitem', { name: /Bring a friend/ })).toBeNull();
    expect(screen.getByRole('menuitem', { name: 'Spaces' })).toBeTruthy();
  });

  it('leads to the plan while paying is open, with the friend programme off (the trial)', () => {
    referral.on = false;
    render(<UserMenu />);

    fireEvent.click(screen.getByRole('button', { name: 'Open user menu' }));
    fireEvent.click(screen.getByRole('menuitem', { name: 'Plan' }));

    expect(location.pathname).toBe('/billing');
  });

  it('has no plan row while paying is closed', () => {
    referral.on = false;
    billing.on = false;
    render(<UserMenu />);

    fireEvent.click(screen.getByRole('button', { name: 'Open user menu' }));

    expect(screen.queryByRole('menuitem', { name: 'Plan' })).toBeNull();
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
