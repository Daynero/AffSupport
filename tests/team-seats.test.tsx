// @vitest-environment jsdom
import React from 'react';
import { cleanup, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { SeatKind, TeamSeats } from '@video-compressor/shared';
import { ToastProvider } from '../apps/web/src/components/toast';
import { setBillingOpenForTests } from '../apps/web/src/lib/billing-open';
import { seatItem, useSeats, type SeatsClient } from '../apps/web/src/team/members/seats';
import { useI18n } from '../apps/web/src/i18n';
import { TeamApiError } from '../apps/web/src/api/team';
import { BILLING_CATALOG } from './fixtures/billing';

const SPACE = '21000000-0000-4000-8000-000000000001';
const ANNA = '11000000-0000-4000-8000-000000000002';

const seats = (buyers: number, held: SeatKind): TeamSeats => ({
  buyers: { total: 1, used: buyers },
  helpers: { total: 3, used: held === 'helper' ? 1 : 0 },
  members: { [ANNA]: held },
  invitations: {},
  expands: false,
  awaiting: []
});

function Row({ client, manages = true }: { client: SeatsClient; manages?: boolean }) {
  const { t } = useI18n();
  const controls = useSeats(SPACE, 0, manages, client);
  if (!controls) return <p>one kind</p>;
  const held = controls.seats.members[ANNA]!;
  const item = seatItem(controls, held, { user: ANNA }, t);
  return (
    <>
      <p>{held}</p>
      <button type="button" disabled={item.disabled} onClick={item.onSelect}>
        {item.label}
      </button>
      {item.note && <p>{item.note}</p>}
    </>
  );
}
const show = (client: SeatsClient, manages?: boolean) =>
  render(
    <ToastProvider>
      <Row client={client} manages={manages} />
    </ToastProvider>
  );
const open = () => setBillingOpenForTests({ enabled: true, catalog: BILLING_CATALOG });

afterEach(() => {
  cleanup();
  setBillingOpenForTests(null);
});

describe('buyers and helpers in the list of people', () => {
  it('asks nothing while paying is closed, or of a person who cannot manage people', () => {
    const client = { read: vi.fn(), move: vi.fn() };
    setBillingOpenForTests(null);
    show(client);
    expect(screen.getByText('one kind')).toBeTruthy();
    cleanup();
    open();
    show(client, false);
    expect(screen.getByText('one kind')).toBeTruthy();
    expect(client.read).not.toHaveBeenCalled();
  });

  it('moves a helper to a free buyer’s seat', async () => {
    open();
    const client = {
      read: vi.fn(async () => seats(0, 'helper')),
      move: vi.fn(async () => seats(1, 'buyer'))
    };
    show(client);
    await userEvent.click(await screen.findByRole('button'));
    expect(client.move).toHaveBeenCalledWith(SPACE, 'buyer', { user: ANNA });
    await waitFor(() => expect(screen.getByText('buyer')).toBeTruthy());
  });

  it('closes the step and says why while every buyer’s seat is taken', async () => {
    open();
    show({ read: async () => seats(1, 'helper'), move: vi.fn() });
    expect(((await screen.findByRole('button')) as HTMLButtonElement).disabled).toBe(true);
    expect(screen.getByText(/All buyers|Усі місця баєрів/u)).toBeTruthy();
  });

  it('keeps the seat and says so when the server refuses', async () => {
    open();
    show({
      read: async () => seats(0, 'helper'),
      move: async () => {
        throw new TeamApiError('SEATS_FULL', false);
      }
    });
    await userEvent.click(await screen.findByRole('button'));
    await waitFor(() => expect(document.querySelector('[class*="toast"]')).toBeTruthy());
    expect(screen.getByText('helper')).toBeTruthy();
  });
});
