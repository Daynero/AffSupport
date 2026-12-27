// @vitest-environment jsdom
import React from 'react';
import { act, cleanup, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { parseSpaceAccess, type SpaceAccess } from '@video-compressor/shared';
import {
  beginPaidAccess,
  cellsCopy,
  paidAccessState,
  paidFromAccess,
  primeCellsVisible,
  setPaidOwner,
  settlePaidAccess
} from '../apps/web/src/credits/access';
import { useCellsVisible } from '../apps/web/src/credits/useCellsVisible';

const auth = vi.hoisted(() => ({ user: { id: 'a' } as { id: string } | null }));
vi.mock('../apps/web/src/auth/AuthContext', () => ({ useOptionalAuth: () => auth }));
const read = vi.hoisted(() => vi.fn<() => Promise<unknown>>());
vi.mock('../apps/web/src/api/team', () => ({
  SPACE_ACCESS_RECHECK_EVENT: 'recheck',
  spaceTariffApi: { getMySpaceAccess: read }
}));

/** Owner, 2026-12-23: чарунки are seen only by someone a current tariff covers. */

function access(
  tariff: Record<string, unknown> | null,
  extra: Record<string, unknown> = {}
): SpaceAccess {
  return parseSpaceAccess({
    tariffToday: '2026-12-23',
    mode: 'workspace',
    canCreate: false,
    pendingTariff: null,
    teams: tariff ? [{ teamId: 't', accessState: 'allowed', tariff }] : [],
    invitations: [],
    ...extra
  })!;
}

describe('who has a paid space', () => {
  it('nobody without a space, or with a space that has no tariff', () => {
    expect(paidFromAccess(access(null))).toBe(false);
    expect(paidFromAccess(access({ state: 'none' }))).toBe(false);
    expect(paidFromAccess(access({ state: 'legacy', isOwner: false }))).toBe(false);
  });

  it('the owner and a member of a space with a tariff, grace days included', () => {
    for (const state of ['active', 'expiring', 'grace', 'internal'])
      for (const isOwner of [true, false])
        expect(paidFromAccess(access({ state, isOwner }))).toBe(true);
  });

  it('not after the tariff and its grace are over', () => {
    expect(paidFromAccess(access({ state: 'blocked', isOwner: true }))).toBe(false);
    const lapsed = { state: 'legacy', isOwner: true, planCode: 'solo' };
    expect(paidFromAccess(access({ ...lapsed, graceUntil: '2026-12-22' }))).toBe(false);
    expect(paidFromAccess(access({ ...lapsed, graceUntil: '2026-12-23' }))).toBe(true);
  });

  it('takes the server word for a member of a space under the legacy rule', () => {
    expect(paidFromAccess(access({ state: 'legacy', current: true }))).toBe(true);
    expect(paidFromAccess(access({ state: 'legacy', current: false }))).toBe(false);
  });

  it('a tariff bought and not yet turned into a space counts', () => {
    const pendingTariff = { planCode: 'solo', endsOn: '2027-01-01' };
    expect(paidFromAccess(access(null, { pendingTariff }))).toBe(true);
  });
});

function Probe() {
  return <p>{useCellsVisible() ? 'seen' : 'hidden'}</p>;
}

/** The api call as the real one does it: the reply settles the answer. */
function answers(reply: () => SpaceAccess) {
  read.mockImplementation(async () => {
    const ticket = beginPaidAccess();
    const value = reply();
    await Promise.resolve();
    settlePaidAccess(ticket, value);
    return value;
  });
}

describe('what the page shows', () => {
  beforeEach(() => {
    auth.user = { id: 'a' };
    primeCellsVisible(null);
    read.mockReset();
  });
  afterEach(cleanup);

  it('hidden while unknown, then shown; a sign-out and another account hide it', async () => {
    answers(() => access({ state: 'active' }));
    const view = render(<Probe />);
    expect(screen.getByText('hidden')).toBeTruthy();
    await waitFor(() => expect(screen.getByText('seen')).toBeTruthy());

    auth.user = null;
    view.rerender(<Probe />);
    expect(screen.getByText('hidden')).toBeTruthy();

    read.mockImplementation(() => new Promise(() => {}));
    auth.user = { id: 'b' };
    view.rerender(<Probe />);
    expect(screen.getByText('hidden')).toBeTruthy();
  });

  it('stays through a failed refresh and goes when the tariff ends', async () => {
    answers(() => access({ state: 'active' }));
    render(<Probe />);
    await waitFor(() => expect(screen.getByText('seen')).toBeTruthy());

    read.mockRejectedValue(new Error('offline'));
    await act(async () => {
      window.dispatchEvent(new Event('recheck'));
    });
    expect(screen.getByText('seen')).toBeTruthy();

    answers(() => access({ state: 'blocked' }));
    act(() => settlePaidAccess(beginPaidAccess(), access({ state: 'blocked' })));
    expect(screen.getByText('hidden')).toBeTruthy();
  });

  it('asks again when the header comes back after a first question that failed', async () => {
    auth.user = { id: 'retry' };
    read.mockRejectedValue(new Error('offline'));
    const first = render(<Probe />);
    await act(async () => {});
    first.unmount();

    answers(() => access({ state: 'active' }));
    render(<Probe />);
    await waitFor(() => expect(screen.getByText('seen')).toBeTruthy());
  });

  it('drops a reply asked for another account', () => {
    setPaidOwner('a');
    const ticket = beginPaidAccess();
    setPaidOwner('b');
    settlePaidAccess(ticket, access({ state: 'active' }));
    expect(paidAccessState()).toEqual({ owner: 'b', paid: null });
  });

  it('never names чарунки to a person without them', () => {
    primeCellsVisible(false);
    expect(cellsCopy('aiInsufficientCredits')).toBe('aiLimitToday');
    primeCellsVisible(true);
    expect(cellsCopy('aiInsufficientCredits')).toBe('aiInsufficientCredits');
  });
});
