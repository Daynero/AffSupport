// @vitest-environment jsdom
import React from 'react';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const rpc = vi.hoisted(() => vi.fn());
vi.mock('../apps/web/src/lib/supabase', async original => ({
  ...(await original<typeof import('../apps/web/src/lib/supabase')>()),
  withFreshSession: <T,>(run: () => PromiseLike<T>) => run(),
  requireSupabaseClient: () => ({ rpc })
}));

import {
  AdminReferralError,
  adminReferralsApi,
  parseAdminReferralPartners,
  parseAdminReferralRequests,
  parseAdminReferrals,
  type AdminReferralsClient
} from '../apps/web/src/api/referrals';
import { ReferralsAdmin } from '../apps/web/src/pages/admin/ReferralsAdmin';

const HASH = '3f7a91c04b2e4d5f8a6b7c8d9e0f1a2b3c4d5e6f708192a3b4c5d6e7f8099be2';
const WALLET = 'TQ5rNn8VfXbK2mPzL7wYcD4sHjA9uE3k7M';

const requestRow = (rest: Record<string, unknown> = {}) => ({
  id: 'r1',
  name: 'Олена Коваль',
  email: 'olena@example.com',
  kind: 'usdt',
  number: 3,
  amountUsd: 43.4,
  feeUsd: 1.5,
  sentUsd: null,
  wallet: WALLET,
  txHash: null,
  telegram: 'sent',
  covered: true,
  userNote: null,
  status: 'requested',
  requestedAt: '2026-12-24T09:00:00Z',
  decidedAt: null,
  ...rest
});
const partnerRow = (rest: Record<string, unknown> = {}) => ({
  userId: 'u1',
  name: 'Школа баїнгу',
  email: 'school@example.com',
  active: true,
  percent: 20,
  months: 12,
  publicCode: 'ШКОЛА',
  publicCodes: [
    { code: 'ШКОЛА', current: true, active: true, people: 12 },
    { code: 'SCHOOL', current: false, active: true, people: 3 }
  ],
  studentLimit: 30,
  issued30: 24,
  activated: 18,
  people: 15,
  paying: 9,
  accruedUsd: 212.4,
  ...rest
});

/** A server that keeps what it is told; what it answers with goes through the real parsers. */
function server({ requests = [requestRow()], partners = [partnerRow()] } = {}) {
  const state = { requests, partners, payoutFeeUsd: 1.5 };
  const client = {
    list: vi.fn(async () =>
      parseAdminReferrals({
        referrers: [
          {
            referrerId: 'u1',
            name: 'Школа баїнгу',
            email: 'school@example.com',
            code: 'K7MNP4QR',
            people: 15,
            pending: 62.4,
            confirmed: 150
          }
        ],
        people: [
          {
            referredId: 'p1',
            referredEmail: 'student@example.com',
            referrerName: 'Школа баїнгу',
            payments: [
              {
                id: 'm1',
                amountUsd: 20,
                paidOn: '2026-12-03',
                voidedAt: null,
                accrual: { amountUsd: 4, state: 'pending' }
              }
            ]
          }
        ],
        byOwner: []
      })
    ),
    voidPayment: vi.fn(async () => undefined),
    listRequests: vi.fn(async () => parseAdminReferralRequests(state.requests)),
    listPartners: vi.fn(async () => parseAdminReferralPartners(state)),
    decideRequest: vi.fn<AdminReferralsClient['decideRequest']>(async () => undefined),
    setPartner: vi.fn<AdminReferralsClient['setPartner']>(async input => {
      state.partners = [
        ...state.partners,
        partnerRow({ userId: 'u2', name: 'Новий', email: input.email, publicCodes: [] })
      ];
      return 'u2';
    }),
    setPublicCodeActive: vi.fn<AdminReferralsClient['setPublicCodeActive']>(async (code, active) =>
      partnerRow().publicCodes.map(row => (row.code === code ? { ...row, active } : row))
    ),
    setPayoutFee: vi.fn<AdminReferralsClient['setPayoutFee']>(async fee => fee)
  } satisfies AdminReferralsClient;
  return client;
}

const show = (client: AdminReferralsClient) =>
  render(
    <ReferralsAdmin client={client}>
      <p>Промокоди</p>
    </ReferralsAdmin>
  );
const openRow = async (name: RegExp) =>
  fireEvent.click(await screen.findByRole('button', { name }));
const press = (name: string) => fireEvent.click(screen.getByRole('button', { name }));
const fill = (label: string, value: string) =>
  fireEvent.change(screen.getByLabelText(label), { target: { value } });

beforeEach(() => {
  localStorage.clear();
  localStorage.setItem('language', 'uk');
  rpc.mockReset();
});
afterEach(cleanup);

describe('a request for money', () => {
  it('is not closed without the hash of the transfer', async () => {
    const client = server();
    show(client);
    await openRow(/Олена Коваль/u);
    expect(screen.getByText('Промокоди').parentElement!.hidden).toBe(true);
    expect(screen.getByText(WALLET)).toBeTruthy();
    expect(screen.getByText('Telegram: надіслано')).toBeTruthy();

    press('Виплачено');
    expect((await screen.findByRole('alert')).textContent).toBe('Хеш має 64 символи');
    const field = screen.getByLabelText('Хеш переказу');
    expect(field.getAttribute('aria-invalid')).toBe('true');
    expect(document.activeElement).toBe(field);
    fill('Хеш переказу', HASH.slice(1));
    expect(screen.queryByRole('alert')).toBeNull();
    press('Виплачено');
    expect(await screen.findByRole('alert')).toBeTruthy();
    expect(client.decideRequest).not.toHaveBeenCalled();
  });

  it('is closed with the hash and with what really left: the sum less the real fee', async () => {
    const client = server();
    show(client);
    await openRow(/Олена Коваль/u);
    fill('Хеш переказу', ` ${HASH.toUpperCase()} `);
    fill('Справжня комісія, $', '2,15');
    press('Виплачено');
    await waitFor(() =>
      expect(client.decideRequest).toHaveBeenCalledExactlyOnceWith('r1', 'done', {
        txHash: HASH,
        sentUsd: 41.25
      })
    );
    expect(await screen.findByText(/^Виплачено \d\d\.\d\d$/u)).toBeTruthy();
    expect(screen.getByRole('link', { name: 'Відкрити переказ' }).getAttribute('href')).toBe(
      `https://tronscan.org/#/transaction/${HASH}`
    );
    expect(screen.queryByLabelText('Хеш переказу')?.closest('[inert]')).toBeTruthy();
  });

  it('refuses a fee that eats the whole sum', async () => {
    const client = server();
    show(client);
    await openRow(/Олена Коваль/u);
    fill('Хеш переказу', HASH);
    fill('Справжня комісія, $', '43,40');
    press('Виплачено');
    expect((await screen.findByRole('alert')).textContent).toBe('Комісія має бути меншою за суму');
    expect(client.decideRequest).not.toHaveBeenCalled();
  });

  it('says beside the hash that it already stands in another request', async () => {
    const client = server();
    client.decideRequest.mockRejectedValue(new AdminReferralError('REFERRAL_HASH_USED'));
    show(client);
    await openRow(/Олена Коваль/u);
    fill('Хеш переказу', HASH);
    press('Виплачено');
    expect((await screen.findByRole('alert')).textContent).toBe('Цей хеш уже є в іншій заявці');
    expect(screen.getByRole('button', { name: 'Виплачено' })).toBeTruthy();
  });

  it('is rejected without a transfer, and the sum goes back', async () => {
    const client = server();
    show(client);
    await openRow(/Олена Коваль/u);
    press('Відхилити');
    await waitFor(() =>
      expect(client.decideRequest).toHaveBeenCalledExactlyOnceWith('r1', 'rejected', null)
    );
    expect(await screen.findByRole('heading', { name: 'Повернуто на рахунок' })).toBeTruthy();
    press('До списку');
    const row = await screen.findByRole('button', { name: /Олена Коваль/u });
    expect(row.textContent).toContain('Відхилено');
    expect(document.activeElement).toBe(row);
    expect(screen.getByText('Промокоди').parentElement!.hidden).toBe(false);
  });

  it('warns when a refund has taken the money away since', async () => {
    show(server({ requests: [requestRow({ covered: false })] }));
    await openRow(/Олена Коваль/u);
    expect(
      screen.getByText('Платіж повернули: на рахунку вже менше. Відхиліть заявку.')
    ).toBeTruthy();
  });

  it('for a payment inside Soty asks for no transfer', async () => {
    const client = server({
      requests: [requestRow({ kind: 'soty', wallet: null, feeUsd: 0, userNote: 'Solo на місяць' })]
    });
    show(client);
    await openRow(/Олена Коваль/u);
    expect(screen.getByText('Solo на місяць')).toBeTruthy();
    expect(screen.queryByLabelText('Хеш переказу')).toBeNull();
    press('Виконано');
    await waitFor(() =>
      expect(client.decideRequest).toHaveBeenCalledExactlyOnceWith('r1', 'done', null)
    );
  });

  it('takes the network’s fee from a setting, which is kept within its limits', async () => {
    const client = server();
    show(client);
    const field = (await screen.findByLabelText('Комісія мережі, $')) as HTMLInputElement;
    expect(field.value).toBe('1,50');
    const form = within(field.closest('form')!);
    fireEvent.change(field, { target: { value: '51' } });
    fireEvent.click(form.getByRole('button', { name: 'Зберегти' }));
    expect((await form.findByRole('alert')).textContent).toBe('Вкажіть суму від 0 до 50');
    fireEvent.change(field, { target: { value: '2,5' } });
    fireEvent.click(form.getByRole('button', { name: 'Зберегти' }));
    await waitFor(() => expect(client.setPayoutFee).toHaveBeenCalledExactlyOnceWith(2.5));
    await waitFor(() => expect(field.value).toBe('2,50'));
  });
});

describe('a partner', () => {
  it('is made from an address, with the rate, the limit and the code that were set', async () => {
    const client = server({ partners: [] });
    show(client);
    await openRow(/Додати партнера/u);
    fill('Пошта', ' new@example.com ');
    const rate = within(screen.getByRole('group', { name: 'Ставка' }));
    for (let press = 0; press < 5; press += 1)
      fireEvent.click(rate.getByRole('button', { name: 'Більше' }));
    const limit = within(screen.getByRole('group', { name: 'Кодів за 30 днів' }));
    fireEvent.click(limit.getByRole('button', { name: 'Більше' }));
    fill('Публічний код', 'моя школа');
    press('Зберегти');
    await waitFor(() =>
      expect(client.setPartner).toHaveBeenCalledExactlyOnceWith({
        email: 'new@example.com',
        active: true,
        percent: 25,
        months: 12,
        publicCode: 'МОЯШКОЛА',
        studentLimit: 35
      })
    );
    // The form becomes the partner it has made.
    expect(await screen.findByRole('switch', { name: 'Партнер' })).toBeTruthy();
    expect(client.listPartners).toHaveBeenCalledTimes(2);
  });

  it('keeps the rate between 15 and 50', async () => {
    show(server({ partners: [partnerRow({ percent: 50 })] }));
    await openRow(/Школа баїнгу/u);
    const rate = within(screen.getByRole('group', { name: 'Ставка' }));
    const more = rate.getByRole('button', { name: 'Більше' }) as HTMLButtonElement;
    const less = rate.getByRole('button', { name: 'Менше' }) as HTMLButtonElement;
    expect(more.disabled).toBe(true);
    for (let press = 0; press < 40; press += 1) fireEvent.click(less);
    expect(rate.getByText(/^15\s?%$/u)).toBeTruthy();
    expect(less.disabled).toBe(true);
  });

  it.each([
    ['NOT_FOUND', 'Пошта', 'Акаунта з такою поштою немає'],
    ['PUBLIC_CODE_TAKEN', 'Публічний код', 'Такий код уже є']
  ] as const)('refused with %s is told so beside the field', async (code, label, words) => {
    const client = server({ partners: [] });
    client.setPartner.mockRejectedValue(new AdminReferralError(code));
    show(client);
    await openRow(/Додати партнера/u);
    fill('Пошта', 'new@example.com');
    fill('Публічний код', 'SCHOOL');
    press('Зберегти');
    expect((await screen.findByRole('alert')).textContent).toBe(words);
    expect(screen.getByLabelText(label).getAttribute('aria-invalid')).toBe('true');
    expect(document.activeElement).toBe(screen.getByLabelText(label));
  });

  it('shows every public code with its people, and one is switched off apart from the rest', async () => {
    const client = server();
    show(client);
    await openRow(/Школа баїнгу/u);
    const codes = within(screen.getByRole('list', { name: 'Публічні коди' }));
    expect(codes.getAllByRole('listitem').map(item => item.textContent)).toEqual([
      expect.stringContaining('Людей: 12'),
      expect.stringContaining('Людей: 3')
    ]);
    fireEvent.click(codes.getByRole('switch', { name: 'Код SCHOOL діє' }));
    await waitFor(() =>
      expect(client.setPublicCodeActive).toHaveBeenCalledExactlyOnceWith('SCHOOL', false)
    );
    const works = (code: string) =>
      (codes.getByRole('switch', { name: `Код ${code} діє` }) as HTMLInputElement).checked;
    await waitFor(() => expect(works('SCHOOL')).toBe(false));
    expect(works('ШКОЛА')).toBe(true);
    expect(client.setPartner).not.toHaveBeenCalled();
  });

  it('has the switch back where it was when the server did not take it', async () => {
    const client = server();
    client.setPublicCodeActive.mockRejectedValue(new Error('network'));
    show(client);
    await openRow(/Школа баїнгу/u);
    const toggle = screen.getByRole('switch', { name: 'Код ШКОЛА діє' }) as HTMLInputElement;
    fireEvent.click(toggle);
    expect(await screen.findByRole('alert')).toBeTruthy();
    expect(toggle.checked).toBe(true);
  });

  it('shows the money and how far the codes went', async () => {
    show(server());
    await openRow(/Школа баїнгу/u);
    for (const text of ['$212,40', '$150,00', '$62,40', '24', '18', '9'])
      expect(screen.getByText(text)).toBeTruthy();
  });
});

describe('a payment of a person who came by a code', () => {
  it('is given back after the question, and the lists are read again', async () => {
    const client = server();
    show(client);
    const row = (await screen.findByText('$20,00 → $4,00')).closest('li')!;
    expect(row.textContent).toContain('student@example.com');
    const button = within(row).getByRole('button', { name: 'Повернути' });
    fireEvent.click(button);
    let question = await screen.findByRole('dialog', { name: 'Повернути $20,00?' });
    fireEvent.click(within(question).getByRole('button', { name: 'Скасувати' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(client.voidPayment).not.toHaveBeenCalled();

    fireEvent.click(button);
    question = await screen.findByRole('dialog', { name: 'Повернути $20,00?' });
    fireEvent.click(within(question).getByRole('button', { name: 'Повернути' }));
    await waitFor(() => expect(client.voidPayment).toHaveBeenCalledExactlyOnceWith('m1'));
    await waitFor(() => expect(client.list).toHaveBeenCalledTimes(2));
  });

  it('says what goes with it, and why it could not be given back', async () => {
    const client = server();
    vi.mocked(client.voidPayment).mockRejectedValue(new AdminReferralError('PAYMENT_IN_PURCHASE'));
    show(client);
    const row = (await screen.findByText('$20,00 → $4,00')).closest('li')!;
    fireEvent.click(within(row).getByRole('button', { name: 'Повернути' }));
    const question = await screen.findByRole('dialog', { name: 'Повернути $20,00?' });
    expect(question.textContent).toContain('втратить $4,00 нарахувань');
    fireEvent.click(within(question).getByRole('button', { name: 'Повернути' }));
    expect(await screen.findByText(/вже увійшла в покупку карткою/u)).toBeTruthy();
    expect(within(row).getByRole('button', { name: 'Повернути' })).toBeTruthy();
  });
});

describe('what the server is told', () => {
  it('has the hash and the sent sum, and a refusal comes back as its code', async () => {
    rpc.mockResolvedValue({ data: null, error: null });
    await adminReferralsApi.decideRequest('r1', 'done', { txHash: HASH, sentUsd: 41.25 });
    expect(rpc).toHaveBeenCalledWith('admin_decide_referral_request', {
      p_id: 'r1',
      p_decision: 'done',
      p_note: null,
      p_tx_hash: HASH,
      p_sent_usd: 41.25
    });
    rpc.mockResolvedValue({ data: null, error: { message: 'REFERRAL_HASH_USED' } });
    await expect(adminReferralsApi.decideRequest('r1', 'done')).rejects.toMatchObject({
      code: 'REFERRAL_HASH_USED'
    });
    rpc.mockResolvedValue({ data: null, error: { message: 'boom' } });
    await expect(adminReferralsApi.setPublicCodeActive('SCHOOL', false)).rejects.toThrow(
      'ADMIN_REFERRAL_FAILED'
    );
  });
});
