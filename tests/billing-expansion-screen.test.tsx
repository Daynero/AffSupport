// @vitest-environment jsdom
import React from 'react';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { TeamApiError } from '../apps/web/src/api/team';
import BillingPage from '../apps/web/src/billing/BillingPage';
import type { ExpansionClient, ExpansionSettings } from '../apps/web/src/billing/expansion/api';
import Expansion from '../apps/web/src/billing/expansion/Expansion';
import {
  parseExpansionPeople,
  parseExpansionRenewal,
  parseTeamExpansion
} from '../apps/web/src/billing/expansion/replies';
import { billingRoute } from '../apps/web/src/billing/route';
import { uk } from '../apps/web/src/locales/uk';
import {
  BILLING_SPACE,
  billingOverview,
  billingSubscription,
  fakeBilling
} from './fixtures/billing';

/** The server the plan's own screen asks; the cards alone are handed one. */
const server = vi.hoisted(() => ({ client: null as unknown }));
vi.mock('../apps/web/src/billing/expansion/api', () => {
  const ask =
    (name: string) =>
    (...args: unknown[]) =>
      (server.client as Record<string, (...args: unknown[]) => unknown>)[name]!(...args);
  return {
    expansionApi: Object.fromEntries(
      ['read', 'save', 'renewal', 'people', 'limit', 'group'].map(name => [name, ask(name)])
    )
  };
});
vi.mock('../apps/web/src/team/tariffs/PromoCodeRow', () => ({ PromoCodeRow: () => null }));

type Reply = Record<string, unknown>;
const GB = 1_000_000_000;

/** `team_expansion` as the database answers it (20270324120000). */
const reply = (rest: Reply = {}): Reply => ({
  available: true,
  enabled: true,
  budgetCents: 50_000,
  seats: true,
  storage: true,
  storageSold: true,
  shrink: false,
  revision: 7,
  endsOn: '2027-01-14',
  monthCents: 36_500,
  heldMonthCents: 38_500,
  next: { buyerCents: 1500, helperCents: 400, storageCents: 150 },
  buyers: { total: 8, used: 7, held: 1 },
  helpers: { total: 4, used: 4, held: 0 },
  space: { capacityBytes: `${500 * GB}`, usedBytes: `${420 * GB}`, heldBytes: `${20 * GB}` },
  due: null,
  asked: null,
  needs: [],
  log: [],
  ...rest
});
const order = (rest: Reply = {}): Reply => ({
  buyers: 9,
  helpers: 4,
  storageGb: 20,
  addBuyers: 1,
  addHelpers: 0,
  addStorageGb: 20,
  monthCents: 38_500,
  budgetCents: 38_500,
  amountCents: 1400,
  reason: null,
  over: null,
  ...rest
});
const need = (rest: Reply = {}): Reply => ({
  id: 'need-1',
  resource: 'seat',
  state: 'waiting',
  reason: null,
  due: true,
  seatKind: 'buyer',
  bytes: '0',
  who: 'Олена',
  at: '2026-12-20T10:00:00Z',
  ...rest
});
/** Over the budget: one more buyer than it takes. */
const beyond = {
  // The budget it needs is above its own month: an invitation nobody came by is in it too.
  asked: order({
    buyers: 10,
    monthCents: 51_500,
    budgetCents: 53_000,
    amountCents: 2200,
    over: 'over_budget'
  }),
  needs: [need({ state: 'refused', reason: 'over_budget' })]
};
const group = (rest: Reply = {}): Reply => ({
  id: 'anna',
  name: 'Анна',
  member: true,
  buyer: true,
  bytes: `${150 * GB}`,
  ownBytes: `${100 * GB}`,
  changeBytes: `${12 * GB}`,
  limitGb: 200,
  helpers: [{ id: 'ihor', name: 'Ігор', member: true, bytes: `${50 * GB}` }],
  ...rest
});
const crowd = (rest: Reply = {}) =>
  parseExpansionPeople({
    days: 7,
    sharedBytes: `${30 * GB}`,
    groups: [
      group(),
      group({ id: 'borys', name: 'Борис', limitGb: null, helpers: [], changeBytes: '0' }),
      group({ id: 'gone', name: 'Віра', member: false, limitGb: null, helpers: [] })
    ],
    ...rest
  })!;

const view = (rest: Reply = {}) => parseTeamExpansion(reply(rest))!;
const fake = (now: Reply = {}, rest: Partial<ExpansionClient> = {}) =>
  ({
    read: vi.fn(async () => view(now)),
    save: vi.fn(async (_space: string, revision: number, settings: ExpansionSettings) =>
      view({ ...now, ...settings, revision: revision + 1 })
    ),
    renewal: vi.fn(async () => null),
    people: vi.fn(async () => crowd({ groups: [] })),
    limit: vi.fn(async () => crowd()),
    group: vi.fn(async () => crowd()),
    ...rest
  }) satisfies ExpansionClient;

const PLAN = billingSubscription({
  planCode: 'lead',
  buyers: 8,
  helpers: 4,
  storageGb: 20,
  monthCents: 36_500,
  daysLeft: 20
});
function show(client: ExpansionClient) {
  const onGo = vi.fn();
  const { container } = render(
    <Expansion
      space={BILLING_SPACE}
      plan={PLAN}
      onGo={onGo}
      onRenewal={() => undefined}
      client={client}
    />
  );
  const said = () => (container.textContent ?? '').replace(/\s/gu, ' ');
  return { onGo, container, said };
}
const press = (name: RegExp | string) => fireEvent.click(screen.getByRole('button', { name }));
/** The product's number field takes what was typed when it is left. */
const type = (field: HTMLElement, value: string) => {
  fireEvent.change(field, { target: { value } });
  fireEvent.blur(field);
};
const settled = () => new Promise(resolve => setTimeout(resolve, 0));

beforeEach(() => {
  localStorage.setItem('language', 'uk');
  sessionStorage.clear();
});
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

describe('a space it is not for', () => {
  it('shows nothing, and asks nothing more', async () => {
    const client = fake({}, { read: vi.fn(async () => null) });
    const { container } = show(client);
    await waitFor(() => expect(client.read).toHaveBeenCalledWith(BILLING_SPACE));
    await settled();
    expect(container.textContent).toBe('');
    expect(client.people).not.toHaveBeenCalled();
    expect(client.renewal).not.toHaveBeenCalled();
  });

  it('shows nothing where the server could not be asked', async () => {
    const read = vi.fn(async () => {
      throw new TeamApiError('TEAM_TRANSPORT_UNAVAILABLE', true);
    });
    const { container } = show(fake({}, { read }));
    await waitFor(() => expect(read).toHaveBeenCalled());
    await settled();
    expect(container.textContent).toBe('');
  });
});

describe('how much is taken', () => {
  it('says the budget, the storage and the seats, and asks for no money', async () => {
    const { said } = show(fake());
    await screen.findByRole('heading', { name: 'Авторозширення' });
    expect(said()).toContain('$365 із $500 на місяць');
    expect(said()).toContain('зарезервовано $20 · залишилося $115');
    expect(said()).toContain('420 ГБ із 500 ГБ');
    expect(said()).toContain('зарезервовано 20 ГБ · вільно 60 ГБ');
    expect(said()).toContain('7 із 8 · 1 зарезервовано');
    expect(said()).toContain('4 із 4');
    expect(screen.queryByRole('button', { name: /Оплатити/u })).toBeNull();
  });

  it('counts a seat nobody let through as asked, not as reserved', async () => {
    const { said } = show(fake({ ...beyond, buyers: { total: 8, used: 8, held: 0 } }));
    await screen.findByRole('heading', { name: 'Потрібне ваше рішення' });
    expect(said()).toContain('8 із 8 · 1 чекає рішення');
    expect(said()).toContain('+$30 понад межу');
  });

  it('reads again on coming back to the tab', async () => {
    const client = fake();
    show(client);
    await screen.findByRole('heading', { name: 'Авторозширення' });
    fireEvent(document, new Event('visibilitychange'));
    await waitFor(() => expect(client.read).toHaveBeenCalledTimes(2));
  });
});

describe('paying for it', () => {
  it('leads what is inside the budget straight to its order', async () => {
    const client = fake({ due: order(), needs: [need()] });
    const { onGo, said } = show(client);
    await screen.findByRole('heading', { name: 'Чекає на оплату' });
    expect(said()).toContain('$365 → $385 на місяць');
    press(/^Оплатити \$14 до 14\sсіч/u);
    expect(onGo).toHaveBeenCalledWith({
      screen: 'order',
      space: BILLING_SPACE,
      order: { kind: 'adjust', buyers: 9, helpers: 4, storageGb: 20 }
    });
    expect(client.save).not.toHaveBeenCalled();
  });

  it('raises the budget first, and only then goes to the order', async () => {
    let saved!: () => void;
    const save = vi.fn(
      () =>
        new Promise<ReturnType<typeof view>>(resolve => {
          saved = () => resolve(view({ budgetCents: 53_000, revision: 8 }));
        })
    );
    const { onGo } = show(fake(beyond, { save }));
    const raise = await screen.findByRole('button', {
      name: 'Підняти межу до $530 і оплатити $22'
    });
    fireEvent.click(raise);
    fireEvent.click(raise);
    await settled();
    expect(save).toHaveBeenCalledTimes(1);
    expect(save).toHaveBeenCalledWith(BILLING_SPACE, 7, {
      enabled: true,
      budgetCents: 53_000,
      seats: true,
      storage: true,
      shrink: false
    });
    expect((raise as HTMLButtonElement).disabled).toBe(true);
    expect(onGo).not.toHaveBeenCalled();
    saved();
    await waitFor(() =>
      expect(onGo).toHaveBeenCalledWith({
        screen: 'order',
        space: BILLING_SPACE,
        order: { kind: 'adjust', buyers: 10, helpers: 4, storageGb: 20 }
      })
    );
  });

  it('offers no second payment while the first one is on its way', async () => {
    const { onGo } = show(
      fake({
        ...beyond,
        paying: true,
        due: order(),
        needs: [
          need({ who: 'Вадим' }),
          need({ id: 'need-2', state: 'refused', reason: 'over_budget' }),
          // Nobody came by this invitation yet: it is not in the sum, so it is not in the list.
          need({ id: 'need-3', due: false, who: 'Ніхто' })
        ]
      })
    );
    expect(await screen.findAllByText('Гроші йдуть')).toHaveLength(2);
    expect(screen.queryByRole('button', { name: /платити/ })).toBeNull();
    expect(screen.getByText(/Вадим/)).toBeTruthy();
    expect(screen.queryByText(/Ніхто/)).toBeNull();
    expect(onGo).not.toHaveBeenCalled();
  });

  it('only raises the budget for a seat nobody was invited to yet', async () => {
    const client = fake({
      ...beyond,
      asked: order({ buyers: 8, budgetCents: 53_000, amountCents: 0, over: 'over_budget' })
    });
    const { onGo } = show(client);
    fireEvent.click(await screen.findByRole('button', { name: 'Підняти межу до $530' }));
    await waitFor(() => expect(client.save).toHaveBeenCalledTimes(1));
    await settled();
    expect(onGo).not.toHaveBeenCalled();
  });

  it('goes nowhere when the budget was not raised', async () => {
    const save = vi.fn(async () => {
      throw new TeamApiError('EDIT_CONFLICT', false);
    });
    const client = fake(beyond, { save });
    const { onGo } = show(client);
    fireEvent.click(await screen.findByRole('button', { name: /^Підняти межу/u }));
    expect(await screen.findByText('Налаштування вже змінено. Перевірте ще раз.')).toBeTruthy();
    expect(client.read).toHaveBeenCalledTimes(2);
    expect(onGo).not.toHaveBeenCalled();
  });

  it('raises the budget for what is due over it as well', async () => {
    const client = fake({ due: order({ over: 'over_budget' }), needs: [need()] });
    const { onGo } = show(client);
    fireEvent.click(await screen.findByRole('button', { name: /^Підняти межу до \$385/u }));
    await waitFor(() => expect(onGo).toHaveBeenCalledTimes(1));
    expect(client.save).toHaveBeenCalledTimes(1);
  });

  it('names the reason in place of a button', async () => {
    show(fake({ due: order({ reason: 'SEATS_IN_USE', amountCents: null }), needs: [need()] }));
    expect(await screen.findByText(uk.billingRefusedSeatsInUse)).toBeTruthy();
    expect(screen.queryByRole('button', { name: /[Оо]платити/u })).toBeNull();
    cleanup();
    show(
      fake({
        asked: order({ over: 'plan_limit' }),
        needs: [need({ state: 'refused', reason: 'plan_limit' })]
      })
    );
    expect(await screen.findByText('Тариф більше не розширюється')).toBeTruthy();
    expect(screen.queryByRole('button', { name: /[Оо]платити/u })).toBeNull();
  });
});

describe('the settings', () => {
  const dialog = () => within(screen.getByRole('dialog'));
  const budget = () => dialog().getByRole('textbox', { name: 'Місячний бюджет' });

  it('turns on only with a budget', async () => {
    const client = fake({ enabled: false, budgetCents: 0, revision: 0 });
    show(client);
    fireEvent.click(await screen.findByRole('switch', { name: 'Авторозширення' }));
    fireEvent.click(dialog().getByRole('button', { name: 'Увімкнути' }));
    expect(dialog().getByText('Вкажіть бюджет')).toBeTruthy();
    expect(client.save).not.toHaveBeenCalled();
    type(budget(), '500');
    fireEvent.click(dialog().getByRole('button', { name: 'Увімкнути' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(client.save).toHaveBeenCalledWith(
      BILLING_SPACE,
      0,
      expect.objectContaining({ enabled: true, budgetCents: 50_000 })
    );
  });

  it('shows what is true now after a conflict, and saves over that', async () => {
    const read = vi
      .fn()
      .mockResolvedValueOnce(view())
      .mockResolvedValue(view({ budgetCents: 60_000, revision: 9 }));
    const save = vi
      .fn()
      .mockRejectedValueOnce(new TeamApiError('EDIT_CONFLICT', false))
      .mockResolvedValue(view({ budgetCents: 60_000, revision: 10 }));
    show(fake({}, { read, save }));
    fireEvent.click(await screen.findByRole('button', { name: 'Налаштування' }));
    type(budget(), '450');
    fireEvent.click(dialog().getByRole('button', { name: 'Зберегти' }));
    expect(await dialog().findByText('Налаштування вже змінено. Перевірте ще раз.')).toBeTruthy();
    expect(save).toHaveBeenLastCalledWith(
      BILLING_SPACE,
      7,
      expect.objectContaining({ budgetCents: 45_000 })
    );
    await waitFor(() => expect((budget() as HTMLInputElement).value).toBe('600'));
    fireEvent.click(dialog().getByRole('button', { name: 'Зберегти' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(save).toHaveBeenLastCalledWith(
      BILLING_SPACE,
      9,
      expect.objectContaining({ budgetCents: 60_000 })
    );
  });
});

describe('who takes how much', () => {
  const withPeople = () => fake({}, { people: vi.fn(async () => crowd()) });
  const opened = async (name: RegExp) => {
    fireEvent.click(await screen.findByRole('button', { name }));
  };

  it('keeps apart what is shared, and marks who left', async () => {
    const { said } = show(withPeople());
    await screen.findByRole('heading', { name: 'Хто скільки займає' });
    expect(said()).toContain('150 ГБ · +12 ГБ');
    expect(said()).toContain('Спільне30 ГБ');
    expect(screen.getByRole('button', { name: /Віра.*поза командою/u })).toBeTruthy();
    expect(screen.queryByRole('button', { name: /Анна.*поза командою/u })).toBeNull();
  });

  it('sets a group’s limit, and an empty field takes it away', async () => {
    const client = withPeople();
    show(client);
    await opened(/^Анна/u);
    const field = () => screen.getByRole('textbox', { name: 'Межа групи: Анна' });
    const save = () => fireEvent.submit(field().closest('form')!);
    type(field(), '300');
    save();
    await waitFor(() => expect(client.limit).toHaveBeenCalledWith(BILLING_SPACE, 'anna', 300));
    await waitFor(() => expect((field() as HTMLInputElement).disabled).toBe(false));
    type(field(), '');
    save();
    await waitFor(() => expect(client.limit).toHaveBeenLastCalledWith(BILLING_SPACE, 'anna', null));
  });

  it('gives a helper to another buyer', async () => {
    const user = userEvent.setup();
    const client = withPeople();
    show(client);
    await opened(/^Анна/u);
    await user.click(screen.getByRole('button', { name: /Група: Ігор/u }));
    // Who left the team can take nobody.
    expect((await screen.findAllByRole('option')).map(option => option.textContent)).toEqual([
      'Без групи',
      'Анна',
      'Борис'
    ]);
    await user.click(screen.getByRole('option', { name: 'Борис' }));
    await waitFor(() => expect(client.group).toHaveBeenCalledWith(BILLING_SPACE, 'ihor', 'borys'));
  });
});

describe('the journal', () => {
  const entry = (id: number, rest: Reply): Reply => ({
    id,
    at: '2026-12-20T10:00:00Z',
    kind: 'refused',
    outcome: 'group_limit',
    resource: 'storage',
    seatKind: null,
    amount: null,
    beforeCents: null,
    afterCents: null,
    who: 'Ігор',
    ...rest
  });

  it('says what happened and shows the older lines on request', async () => {
    const log = [
      entry(9, {}),
      entry(8, {
        kind: 'plan',
        outcome: 'grown',
        resource: null,
        beforeCents: 36_500,
        afterCents: 38_500
      }),
      entry(7, {
        kind: 'settings',
        outcome: 'on',
        resource: null,
        beforeCents: 40_000,
        afterCents: 50_000
      }),
      entry(6, { kind: 'limit', outcome: 'on', resource: null, amount: 200 }),
      entry(5, { kind: 'unheard', outcome: 'of' }),
      entry(4, { kind: 'reserved', outcome: 'budget', resource: 'seat', seatKind: 'buyer' }),
      entry(3, { kind: 'group', outcome: 'joined', resource: null })
    ];
    const { said } = show(fake({ log }));
    await screen.findByRole('heading', { name: 'Журнал' });
    expect(said()).toContain('межа групи · Ігор');
    expect(said()).toContain('$365 → $385');
    expect(said()).toContain('Бюджет $400 → $500');
    expect(said()).toContain('Межа групи 200 ГБ');
    expect(said()).toContain('+1 баєр');
    expect(said()).not.toContain('unheard');
    expect(said()).not.toContain('Помічника додано до групи');
    press('Показати ще');
    expect(said()).toContain('Помічника додано до групи');
    expect(screen.queryByRole('button', { name: 'Показати ще' })).toBeNull();
  });
});

describe('on the plan’s own screen', () => {
  let page = fakeBilling();
  function Page() {
    const [route, setRoute] = React.useState(location.pathname + location.search);
    React.useEffect(() => {
      const moved = () => setRoute(location.pathname + location.search);
      window.addEventListener('wishly-navigation', moved);
      return () => window.removeEventListener('wishly-navigation', moved);
    }, []);
    return <BillingPage route={route} client={page} />;
  }
  const open = (client: ExpansionClient, plan = PLAN) => {
    server.client = client;
    page = fakeBilling(
      billingOverview({
        spaces: [{ id: BILLING_SPACE, name: 'Goor', storage: true, subscription: plan }]
      })
    );
    history.replaceState(null, '', '/billing');
    render(<Page />);
  };
  const address = () => location.pathname + location.search;
  const extended = (terms: { buyers: number; helpers: number; storageGb: number }) =>
    billingRoute({
      screen: 'order',
      space: BILLING_SPACE,
      order: { kind: 'plan', planCode: 'lead', period: 'month', ...terms }
    });
  const shrinking = () =>
    fake(
      { shrink: true },
      {
        renewal: vi.fn(async () =>
          parseExpansionRenewal({
            buyers: 7,
            helpers: 4,
            storageGb: 0,
            fewerBuyers: 1,
            fewerHelpers: 0,
            fewerStorageGb: 20,
            monthCents: 34_000,
            beforeCents: 36_500
          })
        )
      }
    );

  it('renews without what stands unused, and says how much less it is', async () => {
    open(shrinking());
    const extend = await screen.findByRole('button', { name: 'Продовжити за $340' });
    expect(document.body.textContent!.replace(/\s/gu, ' ')).toContain(
      '−1 баєр, −20 ГБ · $365 → $340 на місяць'
    );
    fireEvent.click(extend);
    expect(address()).toBe(extended({ buyers: 7, helpers: 4, storageGb: 0 }));
  });

  it('still renews the plan as it is', async () => {
    open(shrinking());
    fireEvent.click(await screen.findByRole('button', { name: 'Продовжити без змін' }));
    expect(address()).toBe(extended({ buyers: 8, helpers: 4, storageGb: 20 }));
  });

  it('keeps the page whole when the server does not answer, and asks for no other plan', async () => {
    const read = vi.fn(async () => {
      throw new Error('down');
    });
    open(fake({}, { read }));
    await waitFor(() => expect(read).toHaveBeenCalled());
    expect(screen.getByRole('heading', { name: 'Goor' })).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Продовжити' })).toBeTruthy();
    cleanup();
    read.mockClear();
    open(fake({}, { read }), billingSubscription({ daysLeft: 20 }));
    expect(await screen.findByRole('heading', { name: 'Goor' })).toBeTruthy();
    await settled();
    expect(read).not.toHaveBeenCalled();
  });
});

describe('a reply that cannot be read', () => {
  it('is no reply, never a guess', () => {
    for (const broken of [
      null,
      'text',
      [],
      { available: false },
      reply({ available: 'yes' }),
      reply({ budgetCents: '50000' }),
      reply({ revision: -1 }),
      reply({ endsOn: 'soon' }),
      reply({ buyers: null }),
      reply({ space: { capacityBytes: 5, usedBytes: '1' } })
    ])
      expect(parseTeamExpansion(broken)).toBeNull();
  });

  it('loses the broken lines and keeps the rest', () => {
    const parsed = parseTeamExpansion(
      reply({
        due: { ...order(), buyers: null },
        asked: order({ over: 'something_new', monthCents: 'a lot' }),
        needs: [need(), need({ resource: 'cells' }), null],
        log: 'none'
      })
    )!;
    expect(parsed.due).toBeNull();
    // A word this page does not know stops the payment.
    expect(parsed.asked).toMatchObject({ over: 'plan_limit', monthCents: null });
    expect(parsed.needs.map(item => item.id)).toEqual(['need-1']);
    expect(parsed.log).toEqual([]);
  });

  it('reads the people and the renewal the same way', () => {
    expect(parseExpansionPeople({ days: 7 })).toBeNull();
    expect(
      parseExpansionPeople({ days: 7, groups: [group(), { id: 'x' }, 5] })!.groups
    ).toHaveLength(1);
    const less = { buyers: 7, helpers: 4, storageGb: 0, monthCents: 100, beforeCents: 200 };
    expect(parseExpansionRenewal(less)).toMatchObject({ buyers: 7, fewerBuyers: 0 });
    expect(parseExpansionRenewal(null)).toBeNull();
    expect(parseExpansionRenewal({ ...less, buyers: 0 })).toBeNull();
    // A renewal that saves nothing is no offer.
    expect(parseExpansionRenewal({ ...less, monthCents: 200 })).toBeNull();
  });
});
