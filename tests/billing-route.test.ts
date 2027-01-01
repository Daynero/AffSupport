import { describe, expect, it } from 'vitest';
import { billingRoute, parseBillingRoute, type BillingRoute } from '../apps/web/src/billing/route';
import { bonusPart } from '../apps/web/src/billing/OrderScreen';
import { additions, graceDays } from '../apps/web/src/billing/SpaceScreen';
import { counted, money, storageText } from '../apps/web/src/billing/format';

const SPACE = '11111111-1111-4111-8111-111111111111';

describe('billing addresses', () => {
  const places: BillingRoute[] = [
    { screen: 'home', space: null },
    { screen: 'home', space: SPACE },
    { screen: 'plans', space: null },
    { screen: 'plans', space: SPACE },
    { screen: 'plans', space: null, plan: 'lead' },
    {
      screen: 'plans',
      space: SPACE,
      plan: 'lead',
      terms: { buyers: 3, helpers: 2, storageGb: 50, period: 'year' }
    },
    { screen: 'invoice', invoice: SPACE, transaction: null },
    { screen: 'order', space: SPACE, order: { kind: 'cells', cells: 500 } },
    {
      screen: 'order',
      space: SPACE,
      order: { kind: 'adjust', buyers: 1, helpers: 0, storageGb: 50 }
    },
    // A plan that is paid for and waits for its space takes additions already.
    { screen: 'order', space: null, order: { kind: 'cells', cells: 100 } },
    {
      screen: 'order',
      space: null,
      order: { kind: 'adjust', buyers: 2, helpers: 0, storageGb: 50 }
    },
    {
      screen: 'order',
      space: null,
      order: {
        kind: 'plan',
        planCode: 'lead',
        buyers: 3,
        helpers: 2,
        storageGb: 50,
        period: 'year'
      }
    },
    // Made on the pricing page: no space yet, then the one that was chosen, or a new one.
    ...([undefined, SPACE, null] as const).map(space => ({
      screen: 'order' as const,
      space,
      order: {
        kind: 'plan' as const,
        planCode: 'solo',
        buyers: 1,
        helpers: 0,
        storageGb: 0,
        period: 'month' as const
      },
      pick: true as const
    }))
  ];
  it.each(places)('comes back to the same place: %j', place => {
    expect(parseBillingRoute(billingRoute(place))).toEqual(place);
  });
  it('opens the first screen for an address nobody could have pressed', () => {
    expect(parseBillingRoute('/billing')).toEqual({ screen: 'home', space: null });
    expect(parseBillingRoute('/billing?invoice=1&space=x')).toEqual({
      screen: 'home',
      space: null
    });
    expect(parseBillingRoute('/billing?new=1&order=cells').screen).toBe('plans');
    expect(parseBillingRoute('/billing?order=cells&cells=100').screen).toBe('home');
    expect(parseBillingRoute('/billing?pick=1&order=cells&cells=100').screen).toBe('home');
  });
});

describe('billing numbers', () => {
  it('prints money, storage and counts in both languages', () => {
    expect(money('uk', 6950)).toBe('$69,50');
    expect(money('en', 7000)).toBe('$70');
    expect(storageText('uk', 1500)).toBe('1,5\u00a0ТБ');
    expect(['1', '3', '5'].map(n => counted('uk', 'person', Number(n)))).toEqual([
      '1 людина',
      '3 людини',
      '5 людей'
    ]);
  });
  it('leaves the provider a sum it takes', () => {
    expect(bonusPart(5000, 9000, 1000)).toBe(5000);
    expect(bonusPart(5000, 4500, 1000)).toBe(4000);
    expect(bonusPart(1050, 1000, 1000)).toBe(0);
  });
  it('asks for what the plan will have, not for what is added', () => {
    const has = { buyers: 3, helpers: 2, storageGb: 50 };
    const offers = additions(has, { storage: true, team: true });
    expect(offers[0]!.order).toEqual({ kind: 'adjust', buyers: 4, helpers: 2, storageGb: 50 });
    expect(offers[1]!.order).toEqual({ kind: 'adjust', buyers: 3, helpers: 2, storageGb: 60 });
    // One more person of a plan for one is not a place of a team.
    const alone = additions({ ...has, buyers: 1 }, { storage: false, team: false });
    expect(alone.map(offer => offer.order)).toEqual([
      { kind: 'adjust', buyers: 1, helpers: 3, storageGb: 50 }
    ]);
  });
  it('counts the open days after a plan', () => {
    const at = (day: string) => new Date(`${day}T10:00:00Z`);
    expect(
      ['2026-12-21', '2026-12-23', '2026-12-24'].map(day => graceDays('2026-12-20', at(day)))
    ).toEqual([3, 1, 0]);
  });
});
