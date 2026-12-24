// @vitest-environment jsdom
import React from 'react';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { TeamApiError } from '../apps/web/src/api/team';
import BillingPage from '../apps/web/src/billing/BillingPage';
import type { ExpansionClient, ExpansionSettings } from '../apps/web/src/billing/expansion/api';
import Expansion from '../apps/web/src/billing/expansion/Expansion';
import { growthAt } from '../apps/web/src/billing/expansion/growth';
import {
  parseExpansionPeople,
  parseExpansionRenewal,
  parseTeamExpansion
} from '../apps/web/src/billing/expansion/replies';
import { billingRoute } from '../apps/web/src/billing/route';
import { uk } from '../apps/web/src/locales/uk';
import { billingMonthCents } from '../packages/shared/src/team/billing';
import {
  BILLING_CATALOG,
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
  yearly: false,
  paying: false,
  needs: [],
  lifts: [],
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
/** A buyer whose own limit stopped a file, and what letting it in takes. */
const lift = (rest: Reply = {}): Reply => ({
  id: 'zheka',
  name: 'Жека',
  limitGb: 100,
  bytes: `${58 * GB}`,
  files: 1,
  toGb: 170,
  room: false,
  order: order({ amountCents: 900 }),
  ...rest
});
/** The renewal without what was added and stands unused. */
const LESS = {
  buyers: 7,
  helpers: 4,
  storageGb: 0,
  fewerBuyers: 1,
  fewerHelpers: 0,
  fewerStorageGb: 20,
  monthCents: 34_000,
  beforeCents: 36_500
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
const unused = () => vi.fn(async () => parseExpansionRenewal(LESS));

const PLAN = billingSubscription({
  planCode: 'lead',
  buyers: 8,
  helpers: 4,
  storageGb: 20,
  monthCents: 36_500,
  daysLeft: 20
});
/** What is seen and heard: closed folds and the numbers on their way are left out. */
const spoken = (from: Element) => {
  const copy = from.cloneNode(true) as Element;
  for (const hidden of copy.querySelectorAll('[aria-hidden="true"]')) hidden.remove();
  return (copy.textContent ?? '').replace(/\s/gu, ' ');
};
function show(client: ExpansionClient, plan = PLAN) {
  const onGo = vi.fn();
  const { container } = render(
    <Expansion
      space={BILLING_SPACE}
      plan={plan}
      catalog={BILLING_CATALOG}
      fallback={<p>Картка плану</p>}
      onGo={onGo}
      client={client}
    />
  );
  return { onGo, container, said: () => spoken(container) };
}
/** Sums and sizes are written with unbreakable spaces, which a name keeps as they are. */
const named = (name: RegExp | string) =>
  typeof name === 'string'
    ? new RegExp(`^${name.replace(/[$.]/gu, '\\$&').replace(/ /gu, '\\s')}$`, 'u')
    : name;
const button = (name: RegExp | string) => screen.getByRole('button', { name: named(name) });
const noButton = (name: RegExp | string) =>
  expect(screen.queryByRole('button', { name: named(name) })).toBeNull();
const press = (name: RegExp | string) => fireEvent.click(button(name));
/** jsdom lays nothing out: the slider is driven by its keys. */
const slider = () => screen.getByRole('slider', { name: 'Команда може рости до' });
const key = (name: string) => fireEvent.keyDown(slider(), { key: name });
const at = () => Number(slider().getAttribute('aria-valuenow'));
const shown = () => screen.findByRole('heading', { name: 'Команда' });
const settled = () => new Promise(resolve => setTimeout(resolve, 0));
const adjust = (buyers: number, helpers = 4, storageGb = 20) => ({
  screen: 'order',
  space: BILLING_SPACE,
  order: { kind: 'adjust', buyers, helpers, storageGb }
});

beforeEach(() => {
  localStorage.setItem('language', 'uk');
  sessionStorage.clear();
});
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

describe('a space it is not for', () => {
  it('leaves the plan’s card, and asks nothing more', async () => {
    const client = fake({}, { read: vi.fn(async () => null) });
    const { said } = show(client);
    await waitFor(() => expect(client.read).toHaveBeenCalledWith(BILLING_SPACE));
    await settled();
    expect(said()).toBe('Картка плану');
    expect(client.people).not.toHaveBeenCalled();
    expect(client.renewal).not.toHaveBeenCalled();
  });

  it('leaves it where the server could not be asked', async () => {
    const read = vi.fn(async () => {
      throw new TeamApiError('TEAM_TRANSPORT_UNAVAILABLE', true);
    });
    const client = fake({}, { read });
    const { said } = show(client);
    await waitFor(() => expect(read).toHaveBeenCalled());
    await settled();
    expect(said()).toBe('Картка плану');
    expect(client.people).not.toHaveBeenCalled();
    expect(client.renewal).not.toHaveBeenCalled();
  });
});

describe('the plan and its people', () => {
  it('says the price, the end, the seats and the storage, and asks for no money', async () => {
    const { said } = show(fake());
    await shown();
    expect(said()).toContain('$365 / місяць');
    expect(said()).toContain('до 20 січня · ще 20 днів');
    expect(said()).toContain('Баєри7 із 8');
    expect(said()).toContain('Помічники4 із 4');
    expect(said()).toContain('Сховище420 із 500 ГБ');
    noButton(/платити/u);
    noButton('Історія');
  });

  it('shows beside them what is waited for', async () => {
    const { said } = show(fake(beyond));
    await shown();
    expect(said()).toContain('7 із 8 +1');
    expect(said()).toContain('420 із 500 ГБ +50');
  });

  it('reads again on coming back to the tab', async () => {
    const client = fake();
    show(client);
    await shown();
    fireEvent(document, new Event('visibilitychange'));
    await waitFor(() => expect(client.read).toHaveBeenCalledTimes(2));
  });
});

describe('paying for who waits', () => {
  it('names them, says the sum and the terms, and leads to the order', async () => {
    const client = fake({ due: order(), needs: [need()] });
    const { onGo, said } = show(client);
    await shown();
    expect(said()).toContain('Олена чекає місця в команді');
    expect(said()).toContain('$14 до 14 січня, далі $385 / місяць за 9 баєрів і 550 ГБ');
    press('Оплатити $14');
    expect(onGo).toHaveBeenCalledWith(adjust(9));
    expect(client.save).not.toHaveBeenCalled();
  });

  it('puts one person’s files into one line, and counts those past three', async () => {
    const files = (id: string, gb: number) =>
      need({ id, resource: 'storage', seatKind: null, who: 'Жека', bytes: `${gb * GB}` });
    const { said } = show(
      fake({
        due: order(),
        needs: [
          need(),
          need({ id: 'b', who: 'Ігор', seatKind: 'helper' }),
          need({ id: 'c', who: 'Марк' }),
          files('d', 40),
          files('e', 18)
        ]
      })
    );
    await shown();
    expect(said()).toContain(
      'Олена чекає місця в команді, Ігор чекає місця помічника, Марк чекає місця в команді, ще 1'
    );
    cleanup();
    const two = show(fake({ due: order(), needs: [files('d', 40), files('e', 18)] }));
    await shown();
    expect(two.said()).toContain('Жека просить ще 58 ГБ');
  });

  it('raises the budget first, and only then goes to the order', async () => {
    let saved!: () => void;
    const save = vi.fn(
      () =>
        new Promise<ReturnType<typeof view>>(resolve => {
          saved = () => resolve(view({ budgetCents: 53_000, revision: 8 }));
        })
    );
    const { onGo, said } = show(fake(beyond, { save }));
    await shown();
    expect(said()).toContain('Це $530, більше за ваші $500');
    const raise = button('Підняти до $530 і оплатити $22');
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
    await waitFor(() => expect(onGo).toHaveBeenCalledWith(adjust(10)));
  });

  it('raises the budget for what is due over it as well', async () => {
    const client = fake({ due: order({ over: 'over_budget' }), needs: [need()] });
    const { onGo } = show(client);
    await shown();
    press('Підняти до $385 і оплатити $14');
    await waitFor(() => expect(onGo).toHaveBeenCalledWith(adjust(9)));
    expect(client.save).toHaveBeenCalledTimes(1);
  });

  it('goes nowhere when the budget was not raised', async () => {
    const save = vi.fn(async () => {
      throw new TeamApiError('EDIT_CONFLICT', false);
    });
    const client = fake(beyond, { save });
    const { onGo } = show(client);
    await shown();
    press(/^Підняти до \$530/u);
    expect(await screen.findByText('Налаштування вже змінено. Перевірте ще раз.')).toBeTruthy();
    expect(client.read).toHaveBeenCalledTimes(2);
    expect(onGo).not.toHaveBeenCalled();
  });

  it('offers no second payment while the first one is on its way', async () => {
    const { onGo, said } = show(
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
    noButton(/платити/u);
    expect(said()).toContain('Вадим чекає місця в команді');
    expect(said()).not.toContain('Ніхто');
    expect(onGo).not.toHaveBeenCalled();
  });

  it('only lets through a seat nobody was invited to yet', async () => {
    const client = fake({
      ...beyond,
      asked: order({ buyers: 8, budgetCents: 53_000, amountCents: 0, over: 'over_budget' })
    });
    const { onGo } = show(client);
    await shown();
    press('Підняти до $530');
    await waitFor(() => expect(client.save).toHaveBeenCalledTimes(1));
    // What waits is read again instead of being paid for.
    await waitFor(() => expect(client.read).toHaveBeenCalledTimes(2));
    await settled();
    expect(onGo).not.toHaveBeenCalled();
  });

  it('names the reason in place of a button', async () => {
    show(fake({ due: order({ reason: 'SEATS_IN_USE', amountCents: null }), needs: [need()] }));
    expect(await screen.findByText(uk.billingRefusedSeatsInUse)).toBeTruthy();
    noButton(/[Оо]платити/u);
    cleanup();
    show(
      fake({
        asked: order({ over: 'plan_limit' }),
        needs: [need({ state: 'refused', reason: 'plan_limit' })]
      })
    );
    expect(await screen.findByText('Тариф більше не розширюється')).toBeTruthy();
    noButton(/[Оо]платити|Підняти/u);
  });

  it('says who came once the payment is in, and then folds it away', async () => {
    const needs = [
      need(),
      need({ id: 'b', resource: 'storage', who: 'Жека', bytes: `${58 * GB}` })
    ];
    const line = (id: number, kind: string, outcome: string): Reply => ({
      id,
      at: '2026-12-20T10:00:00Z',
      kind,
      outcome
    });
    const before = [line(3, 'due', 'came')];
    const first = show(fake({ due: order(), needs, log: before }));
    await shown();
    press('Оплатити $14');
    cleanup();
    // Back from the invoice without having paid: nobody came.
    const unpaid = show(fake({ due: order(), needs, log: before }));
    await shown();
    expect(unpaid.said()).not.toContain('Олена в команді');
    cleanup();
    const back = show(fake({ log: [line(4, 'granted', 'paid'), ...before] }));
    await shown();
    expect(back.said()).toContain('Олена в команді, Жека завантажує 58 ГБ');
    await waitFor(() => expect(back.said()).not.toContain('Олена в команді'), { timeout: 5_000 });
    expect(first.onGo).toHaveBeenCalledTimes(1);
  }, 15_000);
});

describe('a person at their limit', () => {
  const other = (id: string, who: string) => need({ id, who });

  it('sets the limit first, and then goes to the order', async () => {
    let done!: () => void;
    const limit = vi.fn(
      () =>
        new Promise<ReturnType<typeof crowd>>(resolve => {
          done = () => resolve(crowd());
        })
    );
    const { onGo, said } = show(fake({ lifts: [lift()] }, { limit }));
    await shown();
    expect(said()).toContain('Жека впирається в межу 100 ГБ, не влазить 58 ГБ');
    expect(said()).toContain('$9 до 14 січня, далі $385 / місяць');
    press('Підняти до 170 ГБ і оплатити $9');
    await settled();
    expect(limit).toHaveBeenCalledWith(BILLING_SPACE, 'zheka', 170);
    expect(onGo).not.toHaveBeenCalled();
    done();
    await waitFor(() => expect(onGo).toHaveBeenCalledWith(adjust(9)));
  });

  it('says that the one payment is for both, or for all', async () => {
    const { said } = show(fake({ lifts: [lift()], due: order(), needs: [need()] }));
    await shown();
    expect(button('Підняти межу і оплатити обох · $9')).toBeTruthy();
    expect(said()).toContain('Межа стане 170 ГБ, далі $385 / місяць');
    cleanup();
    show(fake({ lifts: [lift()], due: order(), needs: [need(), other('b', 'Марк')] }));
    await shown();
    expect(button('Підняти межу і оплатити всіх · $9')).toBeTruthy();
  });

  it('only raises the limit where the team has room', async () => {
    const client = fake({ lifts: [lift({ room: true, order: null })] });
    const { onGo, said } = show(client);
    await shown();
    expect(said()).toContain('Місце в команді є, платити не треба');
    press('Підняти до 170 ГБ');
    await waitFor(() => expect(client.limit).toHaveBeenCalledWith(BILLING_SPACE, 'zheka', 170));
    await settled();
    expect(onGo).not.toHaveBeenCalled();
  });

  it('is not asked about again after the owner set that limit', async () => {
    const people = vi.fn(async () =>
      crowd({ groups: [group({ id: 'zheka', name: 'Жека', limitGb: 100, helpers: [] })] })
    );
    const client = fake({ lifts: [lift()] }, { people });
    show(client);
    await shown();
    expect(button(/і оплатити/u)).toBeTruthy();
    press('Зняти межу');
    await waitFor(() => noButton(/і оплатити/u));
    expect(client.limit).toHaveBeenCalledWith(BILLING_SPACE, 'zheka', null);
  });
});

describe('how far the team may grow', () => {
  const draft = /^Приймати запити до/u;

  it('shows a moved slider as a draft, and puts it back', async () => {
    const client = fake();
    show(client);
    await shown();
    expect(at()).toBe(500);
    noButton(draft);
    key('ArrowRight');
    expect(at()).toBe(510);
    expect(slider().getAttribute('aria-valuetext')).toBe('$510 на місяць');
    expect(button('Приймати запити до $510')).toBeTruthy();
    press('Повернути $500');
    expect(at()).toBe(500);
    noButton(draft);
    expect(client.save).not.toHaveBeenCalled();
  });

  it('saves the sum that was accepted, and reads who waits again', async () => {
    const read = vi
      .fn()
      .mockResolvedValueOnce(view())
      .mockResolvedValue(view({ budgetCents: 51_000, revision: 8 }));
    const client = fake({}, { read });
    show(client);
    await shown();
    key('ArrowRight');
    press('Приймати запити до $510');
    await waitFor(() => expect(read).toHaveBeenCalledTimes(2));
    expect(client.save).toHaveBeenCalledWith(BILLING_SPACE, 7, {
      enabled: true,
      budgetCents: 51_000,
      seats: true,
      storage: true,
      shrink: false
    });
    await waitFor(() => noButton(draft));
    expect(at()).toBe(510);
  });

  it('starts from today’s price where the team does not grow yet', async () => {
    const client = fake({ enabled: false, budgetCents: 0 });
    const { said } = show(client);
    await shown();
    expect(said()).toContain('Команда не росте');
    expect(at()).toBe(365);
    key('ArrowRight');
    expect(at()).toBe(380);
    expect(said()).toContain('Сьогодні $0.');
    press('Скасувати');
    expect(at()).toBe(365);
    noButton(draft);
    key('ArrowRight');
    press('Приймати запити до $380');
    await waitFor(() =>
      expect(client.save).toHaveBeenCalledWith(
        BILLING_SPACE,
        7,
        expect.objectContaining({ enabled: true, budgetCents: 38_000 })
      )
    );
  });

  it('turns growing off at the left end', async () => {
    const client = fake();
    const { said } = show(client);
    await shown();
    key('Home');
    expect(slider().getAttribute('aria-valuetext')).toBe('Команда не росте');
    expect(said()).toContain('Рости можна буде лише через «Змінити тариф»');
    press('Вимкнути');
    await waitFor(() =>
      expect(client.save).toHaveBeenCalledWith(
        BILLING_SPACE,
        7,
        expect.objectContaining({ enabled: false, budgetCents: 50_000 })
      )
    );
  });

  it('takes a typed sum, and drops one that was escaped', async () => {
    show(fake());
    await shown();
    const typing = (value: string, end: string) => {
      fireEvent.click(screen.getByTitle('Увести суму'));
      const field = screen.getByRole('textbox', { name: 'Сума на місяць, $' });
      fireEvent.change(field, { target: { value } });
      fireEvent.keyDown(field, { key: end });
    };
    typing('900', 'Escape');
    expect(at()).toBe(500);
    typing('8 00$', 'Enter');
    expect(at()).toBe(800);
    expect(button('Приймати запити до $800')).toBeTruthy();
    // Less than the plan costs today is no growth at all.
    typing('100', 'Enter');
    expect(at()).toBe(365);
    expect(button('Вимкнути')).toBeTruthy();
  });

  it('warns of a conflict, shows what is true now, and saves over that', async () => {
    const read = vi
      .fn()
      .mockResolvedValueOnce(view())
      .mockResolvedValue(view({ budgetCents: 60_000, revision: 9 }));
    const save = vi
      .fn()
      .mockRejectedValueOnce(new TeamApiError('EDIT_CONFLICT', false))
      .mockResolvedValue(view({ budgetCents: 65_000, revision: 10 }));
    show(fake({}, { read, save }));
    await shown();
    key('ArrowRight');
    press('Приймати запити до $510');
    expect((await screen.findByRole('alert')).textContent).toContain(
      'Налаштування вже змінено. Перевірте ще раз.'
    );
    await waitFor(() => expect(at()).toBe(600));
    key('ArrowRight');
    await waitFor(() =>
      expect((button('Приймати запити до $650') as HTMLButtonElement).disabled).toBe(false)
    );
    press('Приймати запити до $650');
    await waitFor(() =>
      expect(save).toHaveBeenLastCalledWith(
        BILLING_SPACE,
        9,
        expect.objectContaining({ budgetCents: 65_000 })
      )
    );
    await waitFor(() => expect(screen.queryByRole('alert')).toBeNull());
  });

  it('says how much is short for who waits, until the slider reaches it', async () => {
    const { said } = show(fake(beyond));
    await shown();
    expect(said()).toContain('Бракує $30. Олена чекає');
    key('ArrowRight');
    key('ArrowRight');
    key('ArrowRight');
    expect(at()).toBe(530);
    expect(said()).not.toContain('Бракує');
  });

  it('pictures what the sum has room for by the price list', async () => {
    const { said } = show(fake({ monthCents: 20_380, budgetCents: 30_000 }));
    await shown();
    expect(said()).toContain('ще 5 баєрів9-й +$18, 13-й +$17');
    expect(said()).toContain('ще 1,27 ТБ10 ГБ +$1,20, останні +$0,64');
  });
});

describe('what a month has room for', () => {
  const month = (buyers: number, storageGb = 0) =>
    billingMonthCents(BILLING_CATALOG, {
      planCode: 'lead',
      buyers: PLAN.buyers + buyers,
      helpers: PLAN.helpers,
      storageGb: PLAN.storageGb + storageGb
    })!;

  it('is the most buyers, or gigabytes, that the sum pays for', () => {
    const growth = growthAt(BILLING_CATALOG, PLAN, false, 30_000)!;
    expect(growth).toEqual({
      buyers: 5,
      storageGb: 1270,
      nextBuyerCents: 1800,
      lastBuyerCents: 1700,
      nextStorageCents: 120,
      lastStorageCents: 64
    });
    expect(month(5)).toBeLessThanOrEqual(30_000);
    expect(month(6)).toBeGreaterThan(30_000);
    expect(month(0, 1270)).toBeLessThanOrEqual(30_000);
    expect(month(0, 1280)).toBeGreaterThan(30_000);
    expect(growth.nextBuyerCents).toBe(month(1) - month(0));
    expect(growth.lastStorageCents).toBe(month(0, 1270) - month(0, 1260));
  });

  it('counts a year’s month, which is cheaper', () => {
    const yearly = (buyers: number) => Math.ceil((month(buyers) * BILLING_CATALOG.yearMonths) / 12);
    const growth = growthAt(BILLING_CATALOG, PLAN, true, 30_000)!;
    expect(growth).toMatchObject({ buyers: 9, lastBuyerCents: 1400 });
    expect(yearly(9)).toBeLessThanOrEqual(30_000);
    expect(yearly(10)).toBeGreaterThan(30_000);
    expect(growth.nextBuyerCents).toBe(yearly(1) - yearly(0));
  });

  it('is nothing at today’s price, and no answer for a plan that is not sold', () => {
    expect(growthAt(BILLING_CATALOG, PLAN, false, month(0))).toMatchObject({
      buyers: 0,
      storageGb: 0
    });
    expect(growthAt(BILLING_CATALOG, { ...PLAN, planCode: 'gone' }, false, 30_000)).toBeNull();
  });
});

describe('who takes how much', () => {
  const withPeople = (groups?: Reply[]) =>
    fake({}, { people: vi.fn(async () => crowd(groups ? { groups } : {})) });
  const borys = (limitGb: number | null, rest: Reply = {}) =>
    group({ id: 'borys', name: 'Борис', limitGb, helpers: [], ...rest });
  const dash = async (client: ExpansionClient) => {
    const page = show(client);
    await screen.findByRole('heading', { name: 'Хто скільки займає' });
    return page;
  };

  it('keeps apart what is shared, and offers to stop who takes far more', async () => {
    const { said } = await dash(withPeople());
    expect(said()).toContain('порівну по 59 ГБ, крім спільного');
    expect(said()).toContain('Спільне30 ГБ');
    // Борис takes over twice an even part and has no limit; Анна has one; Віра has left.
    expect(screen.getAllByRole('button', { name: 'Обмежити' })).toHaveLength(1);
    expect(screen.getAllByRole('button', { name: 'Зупинити завантаження' })).toHaveLength(1);
    expect(said()).toContain('Не більше 200 ГБ');
    noButton('Віра');
  });

  it('picks a limit on the bar and saves it', async () => {
    const client = withPeople([borys(null)]);
    await dash(client);
    press('Обмежити');
    const range = screen.getByRole('slider', { name: 'Борис: межа, ГБ' });
    expect((range as HTMLInputElement).value).toBe('150');
    fireEvent.change(range, { target: { value: '180' } });
    press('Обмежити до 180 ГБ');
    await waitFor(() => expect(client.limit).toHaveBeenCalledWith(BILLING_SPACE, 'borys', 180));
    await waitFor(() =>
      expect(screen.queryByRole('slider', { name: 'Борис: межа, ГБ' })).toBeNull()
    );
  });

  it('opens a limit where it stands, with room to raise it further each time', async () => {
    const client = withPeople();
    await dash(client);
    press('Змінити');
    const range = screen.getByRole('slider', { name: 'Анна: межа, ГБ' }) as HTMLInputElement;
    // More than anybody takes, and still on the bar.
    expect(range.value).toBe('200');
    const top = Number(range.max);
    expect(top).toBeGreaterThan(200);
    // Under the finger the scale stands still; let go of, it makes room beyond.
    fireEvent.pointerDown(range);
    fireEvent.change(range, { target: { value: String(top) } });
    expect(range.max).toBe(String(top));
    fireEvent.pointerUp(document.body);
    expect(Number(range.max)).toBeGreaterThan(top);
    expect(range.value).toBe(String(top));
    // By the keys, too.
    const wider = Number(range.max);
    fireEvent.change(range, { target: { value: String(wider) } });
    expect(Number(range.max)).toBeGreaterThan(wider);
    press(`Підняти до ${wider} ГБ`);
    await waitFor(() => expect(client.limit).toHaveBeenCalledWith(BILLING_SPACE, 'anna', wider));
  });

  it('saves nothing when the picking is cancelled', async () => {
    const client = withPeople([borys(null)]);
    await dash(client);
    press('Обмежити');
    press('Скасувати');
    expect(screen.queryByRole('slider', { name: 'Борис: межа, ГБ' })).toBeNull();
    expect(client.limit).not.toHaveBeenCalled();
  });

  it('stops the uploads at once', async () => {
    const client = withPeople([borys(null)]);
    await dash(client);
    press('Зупинити завантаження');
    await waitFor(() => expect(client.limit).toHaveBeenCalledWith(BILLING_SPACE, 'borys', 0));
  });

  it('allows again who was stopped', async () => {
    const client = withPeople([borys(0)]);
    const { said } = await dash(client);
    expect(said()).toContain('Нових файлів не буде');
    noButton('Зупинити завантаження');
    press('Дозволити');
    await waitFor(() => expect(client.limit).toHaveBeenCalledWith(BILLING_SPACE, 'borys', null));
  });

  it('takes a limit away', async () => {
    const client = withPeople();
    await dash(client);
    press('Зняти межу');
    await waitFor(() => expect(client.limit).toHaveBeenCalledWith(BILLING_SPACE, 'anna', null));
  });

  it('opens a group into what each of its people takes', async () => {
    const { said } = await dash(withPeople());
    expect(said()).not.toContain('Власні файли');
    press('Анна');
    expect(button('Анна').getAttribute('aria-expanded')).toBe('true');
    expect(said()).toContain('Власні файли100 ГБ');
    expect(said()).toContain('Ігор50 ГБ');
  });

  it('shows the twelve who take the most, and the rest on request', async () => {
    const many = Array.from({ length: 14 }, (_, index) =>
      group({
        id: `p${index}`,
        name: `Людина ${index}`,
        limitGb: null,
        helpers: [],
        bytes: `${(index + 1) * GB}`
      })
    );
    await dash(withPeople(many));
    const rows = () => screen.queryAllByRole('button', { name: /^Людина/u });
    expect(rows()).toHaveLength(12);
    expect(rows()[0]!.getAttribute('aria-label')).toBe('Людина 13');
    press('Показати всіх');
    expect(rows()).toHaveLength(14);
    noButton('Показати всіх');
  });
});

describe('the last day', () => {
  const LAST = { ...PLAN, daysLeft: 0 };
  const renewing = (terms: { buyers: number; helpers: number; storageGb: number }) => ({
    screen: 'order',
    space: BILLING_SPACE,
    order: { kind: 'plan', planCode: 'lead', period: 'month', ...terms }
  });

  it('renews the plan as it is until the empty places are removed', async () => {
    const { onGo, said } = show(fake({}, { renewal: unused() }), LAST);
    await shown();
    expect(said()).toContain('Останній день');
    press('Продовжити за $365');
    expect(onGo).toHaveBeenLastCalledWith(renewing({ buyers: 8, helpers: 4, storageGb: 20 }));
    const chip = button(/1 порожнє місце і 50\sГБ.*−\$25.*Прибрати/u);
    expect(chip.getAttribute('aria-pressed')).toBe('false');
    fireEvent.click(chip);
    expect(said()).toContain('Баєри7 із 7');
    press('Продовжити за $340');
    expect(onGo).toHaveBeenLastCalledWith(renewing({ buyers: 7, helpers: 4, storageGb: 0 }));
    press(/Повернути$/u);
    expect(button('Продовжити за $365')).toBeTruthy();
  });

  it('offers to remove nothing while there are days left', async () => {
    show(fake({}, { renewal: unused() }));
    await shown();
    noButton(/порожнє місце/u);
  });
});

describe('the history', () => {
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

  it('is folded, says what happened, and shows the older lines on request', async () => {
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
    await shown();
    expect(said()).not.toContain('Команда виросла');
    press('Історія');
    expect(said()).toContain('Завантаження · межа людини · Ігор');
    expect(said()).toContain('Команда виросла');
    expect(said()).toContain('$365 → $385');
    expect(said()).toContain('Запити до $500');
    expect(said()).not.toContain('$400 → $500');
    expect(said()).toContain('Не більше 200 ГБ');
    expect(said()).toContain('Місце баєра · зарезервовано');
    expect(said()).not.toContain('unheard');
    expect(said()).not.toContain('Помічника додано до баєра');
    press('Показати ще');
    expect(said()).toContain('Помічника додано до баєра');
    noButton('Показати ще');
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

  it('stands in the place of the plan’s card: one card, not two', async () => {
    open(fake());
    await screen.findByRole('slider', { name: 'Команда може рости до' });
    expect(screen.getAllByRole('button', { name: 'Змінити тариф' })).toHaveLength(1);
    expect(screen.getAllByRole('button', { name: /^Продовжити/u })).toHaveLength(1);
    expect(screen.getByRole('heading', { name: 'Goor' })).toBeTruthy();
  });

  it('leads the renewal without the empty places to its order', async () => {
    open(fake({}, { renewal: unused() }), { ...PLAN, daysLeft: 0 });
    fireEvent.click(await screen.findByRole('button', { name: /Прибрати$/u }));
    press('Продовжити за $340');
    expect(address()).toBe(extended({ buyers: 7, helpers: 4, storageGb: 0 }));
  });

  it('keeps the page whole when the server does not answer, and asks for no other plan', async () => {
    const read = vi.fn(async () => {
      throw new Error('down');
    });
    open(fake({}, { read }));
    await waitFor(() => expect(read).toHaveBeenCalled());
    await settled();
    expect(screen.getByRole('heading', { name: 'Goor' })).toBeTruthy();
    expect(button('Продовжити')).toBeTruthy();
    expect(button('Змінити тариф')).toBeTruthy();
    expect(screen.queryByRole('slider')).toBeNull();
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
        lifts: [
          lift(),
          lift({ id: 'no-file', bytes: '0' }),
          lift({ id: 'no-limit', toGb: null }),
          lift({ id: 'no-order', order: { ...order(), helpers: -1 } }),
          null
        ],
        log: 'none'
      })
    )!;
    expect(parsed.due).toBeNull();
    // A word this page does not know stops the payment.
    expect(parsed.asked).toMatchObject({ over: 'plan_limit', monthCents: null });
    expect(parsed.needs.map(item => item.id)).toEqual(['need-1']);
    expect(parsed.log).toEqual([]);
    expect(parsed.lifts.map(item => item.id)).toEqual(['zheka', 'no-order']);
    expect(parsed.lifts[1]!.order).toBeNull();
  });

  it('takes a year and a payment on its way only when the server says so', () => {
    expect(view({ yearly: true, paying: true })).toMatchObject({ yearly: true, paying: true });
    expect(view({ yearly: 'yes', paying: 1 })).toMatchObject({ yearly: false, paying: false });
    expect(view({ yearly: undefined, paying: undefined, lifts: undefined })).toMatchObject({
      yearly: false,
      paying: false,
      lifts: []
    });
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
