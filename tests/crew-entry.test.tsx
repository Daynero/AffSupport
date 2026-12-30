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

/** A team of spaces outside the settings (100): the ask, the word about Soty, the history. */

const MINE = '10000000-0000-4000-8000-0000000000a1';
const OTHER = '10000000-0000-4000-8000-0000000000a2';
const ask = (spaces: { id: string; name: string }[]) => ({
  id: 'ask-1',
  home: 'Head space',
  head: 'Roman',
  spaces
});

let asks: unknown[] = [];
let crew: unknown = { role: 'none' };
let refuse: Error | null = null;
const told: [string, unknown][] = [];

beforeEach(() => {
  asks = [];
  crew = { role: 'none' };
  refuse = null;
  told.length = 0;
  localStorage.setItem('language', 'en');
  vi.spyOn(teamModule, 'untypedTeamRpcIfPresent').mockImplementation(async (name, args) => {
    if (name === 'my_crew_asks') return { present: true, data: asks };
    if (name === 'crew_overview') return { present: true, data: crew };
    if (name === 'crew_join' || name === 'crew_decline') {
      told.push([name, args]);
      if (refuse) throw refuse;
      asks = [];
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

describe('the ask to join a team', () => {
  it('draws nothing while there is none', async () => {
    const { container } = show(<CrewAskList />);
    await waitFor(() => expect(teamModule.untypedTeamRpcIfPresent).toHaveBeenCalled());
    expect(container.querySelector('section')).toBeNull();
  });

  it('joins the only space without asking which', async () => {
    asks = [ask([{ id: MINE, name: 'Mine' }])];
    const onAnswered = vi.fn();
    show(<CrewAskList onAnswered={onAnswered} />);
    expect(await screen.findByText('Roman invites your space to the team')).toBeTruthy();
    expect(screen.queryByRole('button', { name: /Your space/ })).toBeNull();
    await userEvent.click(screen.getByRole('button', { name: 'Join' }));
    await waitFor(() => expect(screen.queryByText('Head space')).toBeNull());
    expect(told).toEqual([['crew_join', { p_ask: 'ask-1', p_team: MINE }]]);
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
    const chooser = await screen.findByRole('button', { name: /Your space/ });
    expect(chooser.textContent).toContain('Second');
    await user.click(chooser);
    await user.click(await screen.findByRole('option', { name: 'Mine' }));
    await user.click(screen.getByRole('button', { name: 'Join' }));
    await waitFor(() => expect(told).toEqual([['crew_join', { p_ask: 'ask-1', p_team: MINE }]]));
  });

  it('declines', async () => {
    asks = [ask([{ id: MINE, name: 'Mine' }])];
    show(<CrewAskList />);
    await userEvent.click(await screen.findByRole('button', { name: 'Decline' }));
    await waitFor(() => expect(screen.queryByText('Head space')).toBeNull());
    expect(told).toEqual([['crew_decline', { p_ask: 'ask-1' }]]);
  });

  it('says before the answer what becomes of the plan of the space', async () => {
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
    expect(await screen.findByText(/^The days of your plan will wait: 12 days\./u)).toBeTruthy();
    rerender(at({ daysLeft: null }));
    expect(await screen.findByText(/^The space will run on the plan of the team\./u)).toBeTruthy();
  });

  it('keeps the row and says what the server refused', async () => {
    asks = [ask([{ id: MINE, name: 'Mine' }])];
    refuse = new TeamApiError('PERMISSION_DENIED', false);
    show(<CrewAskList />);
    await userEvent.click(await screen.findByRole('button', { name: 'Join' }));
    expect(await screen.findByRole('alert')).toBeTruthy();
    expect(screen.getByText('Head space')).toBeTruthy();
  });
});

describe('the word that Soty added a space', () => {
  const joined = (bySoty: boolean, home = 'Head space', since = '2026-12-30T10:00:00Z') => ({
    role: 'joined',
    head: 'Roman',
    home,
    since,
    gives: 'off',
    clips: 0,
    spaces: 2,
    bySoty
  });
  const words = 'Soty added your space to the team “Roman”';

  it('is said until closed, and never again', async () => {
    crew = joined(true);
    const first = show(<CrewNotices teamId={MINE} onSoty />);
    expect(await screen.findByText(words)).toBeTruthy();
    await userEvent.click(screen.getByRole('button', { name: 'Close' }));
    first.unmount();
    show(<CrewNotices teamId={MINE} onSoty />);
    await crewStore.refresh(MINE);
    expect(screen.queryByText(words)).toBeNull();
    // Nor when the head's space is renamed; a space put in anew is told of again.
    crew = joined(true, 'Renamed space');
    await crewStore.refresh(MINE);
    expect(screen.queryByText(words)).toBeNull();
    crew = joined(true, 'Renamed space', '2027-01-05T10:00:00Z');
    await crewStore.refresh(MINE);
    expect(await screen.findByText(words)).toBeTruthy();
  });

  it('is not said to who joined by their own word, and asks nothing of a Drive space', async () => {
    crew = joined(false);
    show(<CrewNotices teamId={MINE} onSoty />);
    await crewStore.refresh(MINE);
    expect(screen.queryByText(words)).toBeNull();
    cleanup();
    const spy = vi.mocked(teamModule.untypedTeamRpcIfPresent);
    spy.mockClear();
    show(<CrewNotices teamId={MINE} onSoty={false} />);
    await waitFor(() => expect(spy).toHaveBeenCalled());
    expect(spy.mock.calls.map(([name]) => name)).not.toContain('crew_overview');
  });
});

describe('the head asks for the inserts', () => {
  const asked = {
    role: 'joined',
    head: 'Roman',
    home: 'Head space',
    since: '2026-12-30T10:00:00Z',
    gives: 'asked',
    clips: 5,
    spaces: 3,
    bySoty: false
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
