// @vitest-environment jsdom
import React from 'react';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { parseAdminTariffRow, parseTariffPlan } from '../packages/shared/src/types';

const rpc = vi.hoisted(() => vi.fn());
vi.mock('../apps/web/src/lib/supabase', async original => ({
  ...(await original<typeof import('../apps/web/src/lib/supabase')>()),
  withFreshSession: <T,>(run: () => PromiseLike<T>) => run(),
  requireSupabaseClient: () => ({ rpc })
}));
// Calendar selection itself has its own real-component tests; the day and its first choice show here.
vi.mock('../apps/web/src/pages/admin/TariffDateField', () => ({
  TariffDateField: (props: {
    value: string | null;
    onChange: (value: string) => void;
    minDay?: string | null;
    label: string;
  }) => (
    <input
      type="date"
      aria-label={props.label}
      min={props.minDay ?? undefined}
      value={props.value ?? ''}
      onChange={event => props.onChange(event.target.value)}
    />
  )
}));

import { ToastProvider } from '../apps/web/src/components/toast';
import { adminTariffApi } from '../apps/web/src/api/team';
import { TariffEditDialog } from '../apps/web/src/pages/admin/TariffEditDialog';
import { TariffEndDialog } from '../apps/web/src/pages/admin/TariffEndDialog';
import { TariffGrantDialog } from '../apps/web/src/pages/admin/TariffGrantDialog';

/** 099: a payment written by hand is for the days from … to …; the server offers them. */

const row = parseAdminTariffRow({
  id: 'tariff',
  ownerEmail: 'owner@test.invalid',
  planCode: 'lead',
  endsOn: '2030-12-31',
  tariffToday: '2030-06-15',
  state: 'active',
  updatedAt: '2030-01-01T00:00:00Z'
})!;
const plans = [
  parseTariffPlan({ code: 'lead', nameUk: 'Команда', nameEn: 'Team', baseSeats: 2 })!,
  parseTariffPlan({ code: 'solo', nameUk: 'Соло', nameEn: 'Solo', baseSeats: 1 })!
];
const PAID = { amountUsd: 200, from: '2030-01-01', until: '2030-12-31' };

type Args = { p_ends_on: string; p_changed: boolean };
let offer: (args: Args) => unknown;
let kept: Record<string, unknown>[];
beforeEach(() => {
  kept = [];
  localStorage.setItem('language', 'en');
  offer = args => ({
    days: { from: args.p_changed ? '2030-06-15' : '2030-12-31', until: args.p_ends_on },
    paid: []
  });
  rpc.mockReset().mockImplementation(async (name: string, args: Args) => {
    if (name === 'admin_tariff_payment_days') return { data: offer(args), error: null };
    if (name === 'admin_tariff_payments') return { data: kept, error: null };
    return { data: { payment: { id: 'p' } }, error: null };
  });
});
afterEach(() => {
  cleanup();
  localStorage.clear();
});

const field = (label: string) => screen.getByLabelText(label) as HTMLInputElement;
const put = (label: string, value: string) => fireEvent.change(field(label), { target: { value } });
const button = (name: string | RegExp) => screen.getByRole('button', { name }) as HTMLButtonElement;
const recorded = () => rpc.mock.calls.filter(([name]) => name === 'admin_record_tariff_payment');

function edit() {
  const update = vi.fn().mockResolvedValue(row);
  render(
    <ToastProvider>
      <TariffEditDialog
        row={row}
        plans={plans}
        client={{ ...adminTariffApi, update }}
        onClose={vi.fn()}
        onSaved={vi.fn()}
        onShowSeats={vi.fn()}
      />
    </ToastProvider>
  );
  return update;
}

describe('changing a plan', () => {
  it('offers the days the change adds, and writes them down with the sum', async () => {
    const update = edit();
    put('Last day', '2031-12-31');
    await waitFor(() => expect(field('Paid until').value).toBe('2031-12-31'));
    expect(field('Paid from').value).toBe('2030-12-31');
    // A term may have begun before today, and it ends after it begins.
    expect(field('Paid from').min).toBe('');
    expect(field('Paid until').min).toBe('2031-01-01');

    put('Payment amount, $', '200');
    fireEvent.click(button('Save'));
    await waitFor(() => expect(recorded()).toHaveLength(1));
    expect(update).toHaveBeenCalledWith(expect.objectContaining({ endsOn: '2031-12-31' }));
    expect(recorded()[0]![1]).toEqual({
      p_tariff: 'tariff',
      p_amount: 200,
      p_paid_on: '2030-06-15',
      p_note: null,
      p_from: '2030-12-31',
      p_until: '2031-12-31'
    });
  });

  it('does not take the money before the days for what is chosen now are known', async () => {
    edit();
    await waitFor(() => expect(field('Paid until').value).toBe('2030-12-31'));
    put('Payment amount, $', '200');
    expect(button('Save').disabled).toBe(true); // from and until are one day here
    put('Last day', '2031-12-31');
    expect(button('Save').disabled).toBe(true);
    await waitFor(() => expect(button('Save').disabled).toBe(false));
  });

  it('says that a payment which is already there was not written down again', async () => {
    edit();
    put('Last day', '2031-12-31');
    await waitFor(() => expect(field('Paid until').value).toBe('2031-12-31'));
    put('Payment amount, $', '200');
    rpc.mockResolvedValue({ data: { duplicate: true, payment: { id: 'p' } }, error: null });
    fireEvent.click(button('Save'));
    expect(
      await screen.findByText('The plan is saved. This payment is already recorded')
    ).toBeTruthy();
  });

  it.each([
    ['is this payment, when the second answer says it is there', false],
    ['is not a payment for sure, when there is no second answer', true]
  ])('a lost answer is asked for again with the same days: it %s', async (_name, lost) => {
    edit();
    put('Last day', '2031-12-31');
    await waitFor(() => expect(field('Paid until').value).toBe('2031-12-31'));
    put('Payment amount, $', '200');
    let times = 0;
    rpc.mockImplementation(async () => {
      times += 1;
      if (times === 1 || lost) throw new Error('offline');
      return { data: { duplicate: true, payment: { id: 'p' } }, error: null };
    });
    fireEvent.click(button('Save'));
    await waitFor(() => expect(recorded()).toHaveLength(2));
    expect(recorded()[1]).toEqual(recorded()[0]);
    const text = 'The plan is saved, but the payment is not confirmed. Check the payments';
    if (lost) expect(await screen.findByText(text)).toBeTruthy();
    else {
      await waitFor(() => expect(button('Save').disabled).toBe(false));
      expect(screen.queryByText(/The plan is saved/u)).toBeNull();
    }
  });

  it('keeps the day the administrator put, and asks again for the other one', async () => {
    edit();
    await waitFor(() => expect(field('Paid from').value).toBe('2030-12-31'));
    put('Paid from', '2030-07-01');
    put('Last day', '2031-03-31');
    await waitFor(() => expect(field('Paid until').value).toBe('2031-03-31'));
    expect(field('Paid from').value).toBe('2030-07-01');
  });

  it('asks about another plan as a change', async () => {
    edit();
    await waitFor(() => expect(field('Paid from').value).toBe('2030-12-31'));
    expect(rpc).toHaveBeenLastCalledWith('admin_tariff_payment_days', {
      p_tariff: 'tariff',
      p_ends_on: '2030-12-31',
      p_changed: false
    });
    fireEvent.click(screen.getByRole('button', { name: /^Plan|Team/u }));
    fireEvent.click(await screen.findByRole('option', { name: /Solo/u }));
    await waitFor(() => expect(field('Paid from').value).toBe('2030-06-15'));
  });

  it('without an answer saves the plan, and the money only with two days put by hand', async () => {
    offer = () => {
      throw new Error('offline');
    };
    edit();
    await waitFor(() => expect(rpc).toHaveBeenCalled());
    expect(button('Save').disabled).toBe(false);
    put('Payment amount, $', '20');
    expect(button('Save').disabled).toBe(true);
    put('Paid from', '2030-07-01');
    put('Paid until', '2030-08-01');
    expect(button('Save').disabled).toBe(false);
  });

  it('says that the days which go are paid for, and only when they go', async () => {
    offer = args => ({ days: null, paid: args.p_ends_on < '2030-12-31' ? [PAID] : [] });
    edit();
    await waitFor(() => expect(button('Save').disabled).toBe(false));
    put('Last day', '2030-09-30');
    // Not before it is known what goes.
    expect(button('Save').disabled).toBe(true);
    const text = 'A payment of $200 is recorded for 1 January – 31 December';
    const warning = await screen.findByText(text);
    expect(warning.closest('[inert]')).toBeNull();
    expect(button('Save').disabled).toBe(false);
    put('Last day', '2031-01-31');
    await waitFor(() => expect(screen.getByText(text).closest('[inert]')).not.toBeNull());
  });
});

it('says so when it could not be checked, and does not stand in the way', async () => {
  offer = () => {
    throw new Error('offline');
  };
  const text = 'Could not check whether these days are paid for';
  edit();
  await waitFor(() => expect(rpc).toHaveBeenCalled());
  expect(screen.queryByText(text)).toBeNull();
  put('Last day', '2030-09-30');
  expect(await screen.findByText(text)).toBeTruthy();
  expect(button('Save').disabled).toBe(false);
  cleanup();
  render(<TariffEndDialog row={row} client={adminTariffApi} onClose={vi.fn()} onEnded={vi.fn()} />);
  expect(button('End today').disabled).toBe(true);
  expect(await screen.findByText(text)).toBeTruthy();
  expect(button('End today').disabled).toBe(false);
});

it('ending a plan says which payment is for the days that go', async () => {
  offer = () => ({ days: null, paid: [PAID] });
  const end = vi.fn().mockResolvedValue(row);
  render(
    <TariffEndDialog
      row={row}
      client={{ ...adminTariffApi, end }}
      onClose={vi.fn()}
      onEnded={vi.fn()}
    />
  );
  expect(await screen.findByText(/A payment of \$200 is recorded/u)).toBeTruthy();
  expect(rpc).toHaveBeenCalledExactlyOnceWith('admin_tariff_payment_days', {
    p_tariff: 'tariff',
    p_ends_on: '2030-06-15',
    p_changed: false
  });
  expect(recorded()).toHaveLength(0);
});

it('a new plan is paid from today to its last day', async () => {
  offer = args => ({ days: { from: '2030-01-31', until: args.p_ends_on }, paid: [] });
  render(
    <TariffGrantDialog
      plans={plans}
      tariffToday="2030-01-31"
      prefill={{ email: 'owner@test.invalid', source: 'manual' }}
      requests={[]}
      client={{
        ...adminTariffApi,
        grant: vi.fn().mockResolvedValue({ ...row, id: 'new' }),
        pendingGrant: vi.fn().mockResolvedValue(null),
        searchUsers: undefined,
        listOwnerSpaces: vi.fn().mockResolvedValue([]),
        preview: vi.fn().mockResolvedValue(null)
      }}
      onClose={vi.fn()}
      onGranted={vi.fn()}
    />
  );
  await waitFor(() => expect(field('Paid until').value).toBe('2030-03-07'));
  put('Payment amount, $', '20');
  fireEvent.click(button('Grant until 7 March'));
  await waitFor(() => expect(recorded()).toHaveLength(1));
  expect(rpc).toHaveBeenCalledWith(
    'admin_tariff_payment_days',
    expect.objectContaining({ p_tariff: null })
  );
  expect(recorded()[0]![1]).toMatchObject({
    p_tariff: 'new',
    p_from: '2030-01-31',
    p_until: '2030-03-07'
  });
});

describe('the payments of the plan', () => {
  const PAYMENT = {
    id: 'p1',
    amountUsd: 200,
    paidOn: '2030-01-01',
    from: '2030-01-01',
    until: '2030-12-31',
    online: false,
    voided: false,
    purchase: null,
    share: null,
    welcome: false
  };
  const takenBack = () => rpc.mock.calls.filter(([name]) => name === 'admin_void_tariff_payment');
  /** The server, where taking back answers with `refusal`, or works. */
  const answering = (refusal: string | null, then: () => void = () => undefined) => {
    const before = rpc.getMockImplementation()!;
    rpc.mockImplementation(async (name: string, args: Args) => {
      if (name !== 'admin_void_tariff_payment') return before(name, args);
      then();
      return refusal
        ? { data: null, error: { message: refusal } }
        : { data: { id: 'p1' }, error: null };
    });
  };

  it('says what goes with a payment before it is taken back', async () => {
    kept = [
      {
        ...PAYMENT,
        share: { name: 'Olena', amountUsd: 30, paidOutUsd: 12.5 },
        welcome: true
      }
    ];
    answering(null, () => {
      kept = [{ ...PAYMENT, voided: true }];
    });
    edit();
    expect(await screen.findByText('For 1 January – 31 December, paid 1 January')).toBeTruthy();
    const ask = button(/^Take back/u);
    expect(ask.getAttribute('aria-expanded')).toBe('false');
    fireEvent.click(ask);
    expect(takenBack()).toHaveLength(0);
    for (const said of [
      'Olena loses $30.00 of accruals',
      '$12.50 of it is already paid out or requested: it becomes a debt',
      'The buyer’s unspent welcome cells go',
      'The last day of the plan does not change'
    ])
      expect(screen.getByText(said)).toBeTruthy();
    fireEvent.click(button('Yes, take back'));
    expect(await screen.findByText('Taken back')).toBeTruthy();
    expect(takenBack()).toEqual([['admin_void_tariff_payment', { p_payment: 'p1' }]]);
    expect(screen.queryByRole('button', { name: /^Take back/u })).toBeNull();
  });

  it('the days of a payment that was taken back are offered again', async () => {
    kept = [PAYMENT];
    edit();
    await waitFor(() => expect(field('Paid from').value).toBe('2030-12-31'));
    offer = () => ({ days: { from: '2030-01-01', until: '2030-12-31' }, paid: [] });
    answering(null, () => {
      kept = [{ ...PAYMENT, voided: true }];
    });
    fireEvent.click(await screen.findByRole('button', { name: /^Take back/u }));
    fireEvent.click(button('Yes, take back'));
    await waitFor(() => expect(field('Paid from').value).toBe('2030-01-01'));
  });

  it('only the answer was lost: the payment is taken back, and nothing is refused', async () => {
    kept = [PAYMENT];
    answering('boom', () => {
      kept = [{ ...PAYMENT, voided: true }];
    });
    edit();
    fireEvent.click(await screen.findByRole('button', { name: /^Take back/u }));
    fireEvent.click(button('Yes, take back'));
    expect(await screen.findByText('Taken back')).toBeTruthy();
    expect(screen.queryByText(/That did not work/u)).toBeNull();
  });

  it('the same sum as one in a purchase is warned about before it is written down', async () => {
    kept = [{ ...PAYMENT, purchase: { on: '2030-06-01', creditUsd: 190, days: 0 } }];
    edit();
    expect(await screen.findByText(/None of its days are left/u)).toBeTruthy();
    const warned = () => screen.queryByText(/already went into a purchase\. Record it only/u);
    put('Payment amount, $', '150');
    expect(warned()).toBeNull();
    put('Payment amount, $', '200');
    expect(warned()).not.toBeNull();
  });

  it('a payment that is a part of a purchase says so, and what to do instead', async () => {
    kept = [
      { ...PAYMENT, purchase: { on: '2030-06-01', creditUsd: 190, days: 97 } },
      { ...PAYMENT, id: 'p2', amountUsd: 690, online: true, paidOn: '2030-06-01' }
    ];
    edit();
    expect(await screen.findByText('Already credited')).toBeTruthy();
    expect(
      screen.getByText(
        /card purchase of 1 June as a credit of \$190\.00.*“Last day” 97 days earlier/u
      )
    ).toBeTruthy();
    expect(screen.getByText('By card')).toBeTruthy();
    expect(screen.queryByRole('button', { name: /^Take back/u })).toBeNull();
  });

  it.each([
    ['PAYMENT_IN_PURCHASE', /already went into a card purchase/u],
    ['boom', /That did not work/u]
  ])('a refusal is said (%s), and the payment stays', async (refusal, said) => {
    kept = [PAYMENT];
    answering(refusal);
    edit();
    fireEvent.click(await screen.findByRole('button', { name: /^Take back/u }));
    fireEvent.click(button('Yes, take back'));
    expect((await screen.findByRole('alert')).textContent).toMatch(said);
    expect(button(/^Take back/u)).toBeTruthy();
  });

  it('payments that could not be read are asked for again', async () => {
    const before = rpc.getMockImplementation()!;
    rpc.mockImplementation(async (name: string, args: Args) =>
      name === 'admin_tariff_payments'
        ? { data: null, error: { message: 'boom' } }
        : before(name, args)
    );
    edit();
    expect(await screen.findByText('The payments could not be shown')).toBeTruthy();
    kept = [PAYMENT];
    rpc.mockImplementation(before);
    fireEvent.click(button('Repeat'));
    expect(await screen.findByText('$200.00')).toBeTruthy();
    expect(screen.queryByText('The payments could not be shown')).toBeNull();
  });
});
