// @vitest-environment jsdom
import React from 'react';
import { cleanup, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import * as teamModule from '../apps/web/src/api/team';
import { TeamApiError, type TeamAuditEventSummary } from '../apps/web/src/api/team';
import { AuthContextOverride } from '../apps/web/src/auth/AuthContext';
import { ToastProvider } from '../apps/web/src/components/toast';
import { CrewAskList, CrewNotices } from '../apps/web/src/team/inserts/CrewNotices';
import { crewAsks, crewStore } from '../apps/web/src/team/inserts/givenStore';
import { HistoryDialog } from '../apps/web/src/team/workspace/HistoryDialog';
import { crewApi } from '../apps/web/src/api/team-inserts';
import { SpaceAccessContext } from '../apps/web/src/team/tariffs/useSpaceAccess';
import { adminAuthStub } from './support/auth-stub';

/** A team outside the settings (101): the invitation, the word about a space put in, the history. */

const MINE = '10000000-0000-4000-8000-0000000000a1';
const OTHER = '10000000-0000-4000-8000-0000000000a2';
const ask = (spaces: { id: string; name: string; empty?: boolean }[], over = {}) => ({
  id: 'ask-1',
  home: 'Head space',
  head: 'Roman',
  gb: 30,
  held: true,
  wants: null,
  stands: true,
  spaces: spaces.map(space => ({ usedGb: 4, empty: false, ...space })),
  busy: [] as { id: string; name: string }[],
  ...over
});
const INVITES = 'Roman invites you to a team';

let asks: unknown[] = [];
let crew: unknown = { role: 'none' };
let refuse: Error | null = null;
/** What the server makes of a yes; null is a plain «in». */
let entry: unknown = null;
const told: [string, unknown][] = [];

beforeEach(() => {
  asks = [];
  crew = { role: 'none' };
  refuse = null;
  entry = null;
  told.length = 0;
  localStorage.setItem('language', 'en');
  vi.spyOn(teamModule, 'untypedTeamRpcIfPresent').mockImplementation(async (name, args) => {
    if (name === 'my_crew_asks') return { present: true, data: asks };
    if (name === 'crew_overview') return { present: true, data: crew };
    if (name === 'crew_accept' || name === 'crew_decline' || name === 'crew_told_seen') {
      told.push([name, args]);
      if (refuse) throw refuse;
      if (name === 'crew_accept') {
        if (!entry) asks = [];
        return { present: true, data: entry ?? { state: 'in', team: MINE } };
      }
      if (name === 'crew_decline') asks = [];
    }
    return { present: true, data: null };
  });
});
afterEach(async () => {
  cleanup();
  // The stores live as long as the page: the next test begins with nothing known.
  asks = [];
  crew = { role: 'none' };
  await Promise.all([crewAsks.refresh('mine'), crewStore.refresh(MINE)]);
  localStorage.clear();
  vi.restoreAllMocks();
});

const show = (node: React.ReactNode) => render(<ToastProvider>{node}</ToastProvider>);

describe('the invitation into a team', () => {
  it('draws nothing while there is none', async () => {
    const { container } = show(<CrewAskList />);
    await waitFor(() => expect(teamModule.untypedTeamRpcIfPresent).toHaveBeenCalled());
    expect(container.querySelector('section')).toBeNull();
  });

  it('joins the only space without asking which', async () => {
    asks = [ask([{ id: MINE, name: 'Mine' }])];
    const onAnswered = vi.fn();
    show(<CrewAskList teamId={MINE} onAnswered={onAnswered} />);
    expect(await screen.findByText(INVITES)).toBeTruthy();
    expect(screen.getByText(/^Your space: 30\sGB\. Nothing to pay\.$/u)).toBeTruthy();
    // The name of the lead's own space is nobody's business but theirs.
    expect(screen.queryByText(/Head space/u)).toBeNull();
    expect(screen.queryByRole('button', { name: /^Space/u })).toBeNull();
    await userEvent.click(screen.getByRole('button', { name: 'Join' }));
    await waitFor(() => expect(screen.queryByText(INVITES)).toBeNull());
    expect(told).toEqual([['crew_accept', { p_ask: 'ask-1', p_team: MINE }]]);
    expect(onAnswered).toHaveBeenCalledOnce();
  });

  it('lets the owner choose among several, starting with the one looked at', async () => {
    asks = [
      ask([
        { id: MINE, name: 'Mine' },
        { id: OTHER, name: 'Second' }
      ])
    ];
    show(<CrewAskList teamId={OTHER} />);
    const user = userEvent.setup();
    const chooser = await screen.findByRole('button', { name: /Space/u });
    expect(chooser.textContent).toContain('Second');
    await user.click(chooser);
    await user.click(await screen.findByRole('option', { name: 'Mine' }));
    await user.click(screen.getByRole('button', { name: 'Join' }));
    await waitFor(() => expect(told).toEqual([['crew_accept', { p_ask: 'ask-1', p_team: MINE }]]));
  });

  it('names no empty space: whoever has nothing else comes with it, and is not given a second', async () => {
    asks = [ask([{ id: MINE, name: 'Empty', empty: true }])];
    show(<CrewAskList teamId={MINE} />);
    await screen.findByText(INVITES);
    expect(screen.queryByText('Empty')).toBeNull();
    await userEvent.click(screen.getByRole('button', { name: 'Join' }));
    await waitFor(() => expect(told).toEqual([['crew_accept', { p_ask: 'ask-1', p_team: MINE }]]));
  });

  it('asks for a new space when there is none at all', async () => {
    asks = [ask([])];
    show(<CrewAskList />);
    await screen.findByText(INVITES);
    await userEvent.click(screen.getByRole('button', { name: 'Join' }));
    await waitFor(() => expect(told).toEqual([['crew_accept', { p_ask: 'ask-1' }]]));
  });

  it('shows a space of another team, and does not let it be taken', async () => {
    asks = [ask([], { busy: [{ id: OTHER, name: 'Second' }] })];
    show(<CrewAskList />);
    const user = userEvent.setup();
    const chooser = await screen.findByRole('button', { name: /Space/u });
    expect(chooser.textContent).toContain('New space');
    await user.click(chooser);
    const busy = await screen.findByRole('option', { name: 'Second · already in a team' });
    expect(busy.getAttribute('aria-disabled')).toBe('true');
  });

  it('stays, and says so, while the lead finds room for a space that has more', async () => {
    const waits = { wants: MINE, spaces: [{ id: MINE, name: 'Mine', usedGb: 44, empty: false }] };
    asks = [ask([{ id: MINE, name: 'Mine' }])];
    entry = { state: 'waits', team: MINE };
    const onAnswered = vi.fn();
    show(<CrewAskList onAnswered={onAnswered} />);
    await screen.findByText(INVITES);
    asks = [ask([], waits)];
    await userEvent.click(screen.getByRole('button', { name: 'Join' }));
    expect(await screen.findByText(/44\sGB/u)).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Join' })).toBeNull();
    expect(screen.getByRole('button', { name: 'Decline' })).toBeTruthy();
    expect(onAnswered).not.toHaveBeenCalled();
  });

  it('declines', async () => {
    asks = [ask([{ id: MINE, name: 'Mine' }])];
    show(<CrewAskList />);
    await userEvent.click(await screen.findByRole('button', { name: 'Decline' }));
    await waitFor(() => expect(screen.queryByText(INVITES)).toBeNull());
    expect(told).toEqual([['crew_decline', { p_ask: 'ask-1' }]]);
  });

  it('promises the days of the own plan only where they wait, and no room without a plan', async () => {
    asks = [ask([{ id: MINE, name: 'Mine' }])];
    const at = (tariff: object) => (
      <SpaceAccessContext.Provider
        value={{
          access: { teams: [{ teamId: MINE, tariff }] } as never,
          status: 'ready',
          recheck: async () => undefined
        }}
      >
        <ToastProvider>
          <CrewAskList />
        </ToastProvider>
      </SpaceAccessContext.Provider>
    );
    const { rerender } = render(at({ daysLeft: 12, current: true }));
    const days = /^The days of your plan will wait: 12 days\./u;
    expect(await screen.findByText(days)).toBeTruthy();
    rerender(at({ daysLeft: null }));
    expect(screen.queryByText(/^The days of your plan/u)).toBeNull();
    asks = [ask([{ id: MINE, name: 'Mine' }], { held: false, stands: false })];
    await crewAsks.refresh('mine');
    rerender(at({ daysLeft: 12, current: true }));
    expect(screen.getByText(INVITES)).toBeTruthy();
    expect(screen.queryByText(days)).toBeNull();
    expect(screen.queryByText(/^Your space:/u)).toBeNull();
  });

  it('keeps the row and says what the server refused', async () => {
    asks = [ask([{ id: MINE, name: 'Mine' }])];
    refuse = new TeamApiError('PERMISSION_DENIED', false);
    show(<CrewAskList />);
    await userEvent.click(await screen.findByRole('button', { name: 'Join' }));
    expect(await screen.findByRole('alert')).toBeTruthy();
    expect(screen.getByText(INVITES)).toBeTruthy();
  });
});

describe('the word that a space was put into a team', () => {
  const joined = (tell: boolean) => ({
    role: 'joined',
    head: 'Roman',
    gives: 'off',
    clips: 0,
    spaces: 2,
    tell
  });
  const words = /^Your space is now in a team\. The lead is Roman\./u;

  it('is said until closed, and the server is told that it was read', async () => {
    crew = joined(true);
    show(<CrewNotices teamId={MINE} onSoty />);
    const notice = await screen.findByText(words);
    await userEvent.click(screen.getByRole('button', { name: 'Close' }));
    await waitFor(() => expect(told).toEqual([['crew_told_seen', { p_team: MINE }]]));
    expect(notice.closest('.ui-collapse')?.classList.contains('is-open')).toBe(false);
    cleanup();
    crew = joined(false);
    await crewStore.refresh(MINE);
    show(<CrewNotices teamId={MINE} onSoty />);
    expect(screen.queryByText(words)).toBeNull();
  });

  it('asks nothing of a Drive space', async () => {
    const spy = vi.mocked(teamModule.untypedTeamRpcIfPresent);
    show(<CrewNotices teamId={MINE} onSoty={false} />);
    await waitFor(() => expect(spy).toHaveBeenCalled());
    expect(spy.mock.calls.map(([name]) => name)).not.toContain('crew_overview');
  });
});

describe('the head asks for the inserts', () => {
  const asked = {
    role: 'joined',
    head: 'Roman',
    gives: 'asked',
    clips: 5,
    spaces: 3,
    tell: false
  };

  it.each([
    ['Give the inserts', true, 'on'],
    ['Decline', false, 'off']
  ] as const)('is answered at the door of the space: %s', async (name, on, gives) => {
    crew = asked;
    const answer = vi.spyOn(crewApi, 'answerGives').mockImplementation(async () => {
      crew = { ...asked, gives };
    });
    show(<CrewNotices teamId={MINE} onSoty />);
    await crewStore.refresh(MINE);
    expect(await screen.findByText('Asks for your inserts')).toBeTruthy();
    expect(screen.getByText('Seen by 2 spaces · your clips: 5')).toBeTruthy();
    await userEvent.click(screen.getByRole('button', { name }));
    expect(answer).toHaveBeenCalledWith(MINE, on);
    await waitFor(() => expect(screen.queryByText('Asks for your inserts')).toBeNull());
  });
});

describe('the history of the head space', () => {
  it('names each space that joined or left', async () => {
    const event = (action: string, note: string): TeamAuditEventSummary => ({
      id: crypto.randomUUID(),
      actorLabel: 'Roman',
      actorId: 'someone',
      action,
      target: { note },
      result: 'succeeded',
      errorCode: null,
      occurredAt: new Date().toISOString(),
      subjectLabel: null
    });
    render(
      <AuthContextOverride value={adminAuthStub()}>
        <HistoryDialog
          teamId={MINE}
          client={{
            listAuditEvents: vi
              .fn()
              .mockResolvedValue([
                event('crew.joined', 'Alpha'),
                event('crew.joined', 'Beta'),
                event('crew.left', 'Gamma')
              ])
          }}
          onClose={vi.fn()}
        />
      </AuthContextOverride>
    );
    // Two spaces joining one after another are two lines: only the name tells them apart.
    expect(await screen.findByText('Alpha')).toBeTruthy();
    expect(screen.getByText('Beta')).toBeTruthy();
    expect(screen.getAllByText('Space joined the team')).toHaveLength(2);
    expect(screen.getByText('Gamma')).toBeTruthy();
    expect(screen.getByText('Space left the team')).toBeTruthy();
  });
});
