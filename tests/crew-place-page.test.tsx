// @vitest-environment jsdom
/** `/join` — the page a lead's link opens (101): before a sign-in, after it, and when it is over. */
import React from 'react';
import { cleanup, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { analytics } from '../apps/web/src/analytics/service';
import * as teamModule from '../apps/web/src/api/team';
import { takeAccountChoice } from '../apps/web/src/auth/account-choice';
import type { AuthContextValue } from '../apps/web/src/auth/AuthContext';
import { AuthContextOverride } from '../apps/web/src/auth/AuthContext';
import CrewPlacePage from '../apps/web/src/team/crew/CrewPlacePage';
import { crewPlaceLink, crewPlaceOf } from '../apps/web/src/team/crew/place-link';
import { crewAsks } from '../apps/web/src/team/inserts/givenStore';
import { adminAuthStub } from './support/auth-stub';

const PLACE = '10000000-0000-4000-8000-0000000000f1';
const MINE = '10000000-0000-4000-8000-0000000000f2';
const HINT = 'm•••@example.com';
const ask = {
  id: PLACE,
  head: 'Roman',
  gb: 30,
  held: true,
  wants: null,
  stands: true,
  spaces: [{ id: MINE, name: 'Mine', usedGb: 4, empty: false }],
  busy: []
};

let hint: string | null = HINT;
let asks: unknown[] = [];
let offline = false;
const accepted = vi.fn();
beforeEach(() => {
  hint = HINT;
  asks = [];
  offline = false;
  accepted.mockReset();
  localStorage.setItem('language', 'en');
  history.replaceState(null, '', `/join?place=${PLACE}`);
  vi.spyOn(teamModule, 'untypedTeamRpcIfPresent').mockImplementation(async (name, args) => {
    if (offline) throw new teamModule.TeamApiError('BACKEND_UNREACHABLE', true);
    if (name === 'crew_place_hint') return { present: true, data: hint };
    if (name === 'my_crew_asks') return { present: true, data: asks };
    if (name === 'crew_accept') {
      accepted(args);
      asks = [];
      return { present: true, data: { state: 'in', team: MINE } };
    }
    if (name === 'crew_decline') asks = [];
    return { present: true, data: null };
  });
});
afterEach(async () => {
  cleanup();
  offline = false;
  asks = [];
  await crewAsks.refresh('mine');
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  sessionStorage.clear();
  localStorage.clear();
});
const show = (signedIn: boolean, over: Partial<AuthContextValue> = {}) => {
  const auth = adminAuthStub({
    isAdmin: false,
    user: signedIn ? ({ email: 'other@example.com' } as never) : null,
    ...over
  });
  render(
    <AuthContextOverride value={auth}>
      <CrewPlacePage signedIn={signedIn} />
    </AuthContextOverride>
  );
  return auth;
};

describe('the link of an invitation into a team', () => {
  it('names the place and nothing else in the address', () => {
    const link = new URL(crewPlaceLink(PLACE));
    expect(link.pathname).toBe('/join');
    expect(crewPlaceOf(link.search)).toBe(PLACE);
    expect(crewPlaceOf('?place=../team')).toBeNull();
    expect(crewPlaceOf('')).toBeNull();
  });

  it('says whose it is before the sign-in, and comes back after it', async () => {
    const { signInWithGoogle } = show(false);
    expect(await screen.findByText(`Invitation for ${HINT}`)).toBeTruthy();
    expect(screen.getByRole('heading', { name: 'You are invited to a team in Soty' })).toBeTruthy();
    // Who leads the team is not told to whoever has the link.
    expect(screen.queryByText(/Roman/u)).toBeNull();
    await userEvent.click(screen.getByRole('button', { name: /Google/u }));
    expect(signInWithGoogle).toHaveBeenCalledWith(`/join?place=${PLACE}`);
  });

  it('asks for another browser where Google lets nobody in', async () => {
    vi.spyOn(navigator, 'userAgent', 'get').mockReturnValue('Mozilla/5.0 (iPhone) Telegram 11');
    show(false);
    expect(await screen.findByText(/Chrome or Safari/u)).toBeTruthy();
    expect(screen.queryByRole('button', { name: /Google/u })).toBeNull();
  });

  it('is answered on the same page by whom it is for', async () => {
    asks = [ask];
    show(true);
    expect(
      await screen.findByRole('heading', { name: 'Roman invites you to a team' })
    ).toBeTruthy();
    await userEvent.click(screen.getByRole('button', { name: 'Join' }));
    await waitFor(() => expect(accepted).toHaveBeenCalledWith({ p_ask: PLACE, p_team: MINE }));
    await waitFor(() => expect(location.pathname).toContain(MINE));
  });

  it('joins with the empty space a new person was given, and offers no choice of it', async () => {
    asks = [{ ...ask, spaces: [{ id: MINE, name: 'Guest space', usedGb: 0, empty: true }] }];
    show(true);
    await userEvent.click(await screen.findByRole('button', { name: 'Join' }));
    await waitFor(() => expect(accepted).toHaveBeenCalledWith({ p_ask: PLACE, p_team: MINE }));
    expect(screen.queryByText('Guest space')).toBeNull();
  });

  it('leaves a record of what the link showed and of the answer, with nobody in it', async () => {
    const track = vi.spyOn(analytics, 'track').mockImplementation(() => undefined as never);
    show(false);
    await screen.findByText(`Invitation for ${HINT}`);
    cleanup();
    asks = [ask];
    await crewAsks.refresh('mine');
    show(true);
    vi.mocked(teamModule.untypedTeamRpcIfPresent).mockRejectedValueOnce(
      new teamModule.TeamApiError('WRONG_STATE', false)
    );
    await userEvent.click(await screen.findByRole('button', { name: 'Join' }));
    await waitFor(() => expect(track).toHaveBeenCalledTimes(3));
    await userEvent.click(await screen.findByRole('button', { name: 'Join' }));
    await waitFor(() => expect(location.pathname).toContain(MINE));
    const place = { screen_identifier: 'crew_place' };
    // The move into the space is measured as every other one.
    expect(track.mock.calls.filter(([name]) => name !== 'navigation_attempt_finished')).toEqual([
      ['screen_viewed', { ...place, action_identifier: 'sign-in' }],
      ['screen_viewed', { ...place, action_identifier: 'ask' }],
      [
        'blocked_action_attempted',
        { action_identifier: 'crew_join', outcome: 'failure', error_code: 'WRONG_STATE' }
      ],
      ['setting_changed', { setting_name: 'crew_invitation', setting_value: 'in' }]
    ]);
  });

  it('leads home whoever declined', async () => {
    asks = [ask];
    show(true);
    await userEvent.click(await screen.findByRole('button', { name: 'Decline' }));
    await waitFor(() => expect(location.pathname).toBe('/team'));
    expect(accepted).not.toHaveBeenCalled();
  });

  it('lets another account out, and the address keeps the place', async () => {
    const { signOut } = show(true);
    expect(await screen.findByText(/other@example\.com/u)).toBeTruthy();
    expect(screen.getByRole('heading', { name: `Invitation for ${HINT}` })).toBeTruthy();
    await userEvent.click(screen.getByRole('button', { name: 'Change account' }));
    expect(signOut).toHaveBeenCalledOnce();
    expect(takeAccountChoice()).toBe(true);
    expect(location.search).toBe(`?place=${PLACE}`);
    // Or it is not for them at all, and their own Soty is a press away.
    await userEvent.click(screen.getByRole('button', { name: 'To my Soty' }));
    expect(location.pathname).toBe('/team');
  });

  it.each([false, true])('says that it is over (signed in: %s)', async signedIn => {
    hint = null;
    show(signedIn);
    expect(
      await screen.findByRole('heading', { name: /^This invitation no longer works/u })
    ).toBeTruthy();
    cleanup();
    history.replaceState(null, '', '/join?place=nonsense');
    show(signedIn);
    expect(
      await screen.findByRole('heading', { name: /^This invitation no longer works/u })
    ).toBeTruthy();
  });

  it.each([false, true])(
    'is read again by a press when it did not come (signed in: %s)',
    async signedIn => {
      offline = true;
      asks = [ask];
      show(signedIn);
      const again = await screen.findByRole('button', { name: 'Repeat' });
      offline = false;
      await userEvent.click(again);
      expect(
        await screen.findByRole('heading', {
          name: signedIn ? 'Roman invites you to a team' : 'You are invited to a team in Soty'
        })
      ).toBeTruthy();
    }
  );
});
