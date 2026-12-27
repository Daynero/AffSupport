// @vitest-environment jsdom
import React from 'react';
import { act, cleanup, render, screen } from '@testing-library/react';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import type { AiCreditsStatus } from '@video-compressor/shared';
import { RewardStage, playReward } from '../apps/web/src/credits/reward-scene';
import { setPrivateCacheScope } from '../apps/web/src/team/private-cache-scope';
import { setCredits, useCredits } from '../apps/web/src/credits/store';
import { loadLanguage } from '../apps/web/src/i18n';

/* 094: чарунки fly into the balance after the database gave them; the number is always right. */

const status = (bonus: number): AiCreditsStatus => ({
  daily: 10,
  bonus,
  available: 10 + bonus,
  grant: 10,
  day: '2027-04-01',
  resetsAt: '2099-01-01T00:00:00Z',
  paidOpen: true,
  recent: []
});
const calm = vi.hoisted(() => ({ on: false }));
vi.mock('../apps/web/src/lib/navigation', async importOriginal => ({
  ...(await importOriginal<typeof import('../apps/web/src/lib/navigation')>()),
  prefersReducedMotion: () => calm.on
}));

const numbers: number[] = [];
function Balance() {
  const available = useCredits(false).status?.available ?? 0;
  if (numbers.at(-1) !== available) numbers.push(available);
  return null;
}
const flights = vi.fn();
const box = { left: 10, top: 10, right: 60, bottom: 30, width: 50, height: 20, x: 10, y: 10 };

beforeAll(() => loadLanguage('uk'));
beforeEach(() => {
  window.localStorage.setItem('language', 'uk');
  calm.on = false;
  flights.mockReset();
  vi.spyOn(Element.prototype, 'getBoundingClientRect').mockReturnValue(box as DOMRect);
  document.elementFromPoint = () => document.querySelector('#badge');
  Element.prototype.animate = function (this: Element) {
    if (this.classList.contains('reward-cell')) flights();
    return { finished: Promise.resolve() } as unknown as Animation;
  };
  setCredits(status(0));
  numbers.length = 0;
});
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  Reflect.deleteProperty(Element.prototype, 'animate');
});

const stage = () =>
  render(
    <>
      <span id="badge" />
      <Balance />
      <RewardStage />
    </>
  );
const pay = (given: number, after: number) =>
  act(() => playReward(status(after), given, () => document.querySelector('#badge')));

describe('чарунки on their way into the balance', () => {
  it('count up as they arrive and leave nothing behind', async () => {
    stage();
    await pay(20, 20);
    expect(flights).toHaveBeenCalledTimes(8);
    expect(numbers[0]).toBe(10);
    expect(numbers.at(-1)).toBe(30);
    expect(numbers).toEqual([...numbers].sort((a, b) => a - b));
    expect(document.querySelector('.reward-cell')).toBeNull();
    expect(document.querySelector('.reward-counter.is-shown')).toBeNull();
    expect(screen.getAllByText('+20 чарунок. Чарунки: 30')).toHaveLength(1);
  });

  it('one after another when two videos pay at once', async () => {
    stage();
    await act(async () => {
      await Promise.all([
        playReward(status(20), 20, () => null),
        playReward(status(40), 20, () => null)
      ]);
    });
    expect(numbers).toEqual([10, 30, 50]);
  });

  it('keeps what was spent or read while they were on their way', async () => {
    stage();
    const seenBy = vi.spyOn(document, 'visibilityState', 'get').mockReturnValue('hidden');
    const paid = playReward(status(20), 20, () => document.querySelector('#badge'));
    await act(async () => {});
    expect(numbers).toEqual([10]);
    // The tab is back: the header reads the balance again, and 5 were spent elsewhere.
    await act(async () => setCredits(status(15)));
    expect(numbers.at(-1)).toBe(5);
    seenBy.mockReturnValue('visible');
    await act(async () => {
      document.dispatchEvent(new Event('visibilitychange'));
      await paid;
    });
    expect(numbers.at(-1)).toBe(25);
    expect(Math.max(...numbers)).toBe(25);
  });

  it('does not play for the person who signed in meanwhile', async () => {
    setPrivateCacheScope('user-1', 'a');
    setCredits(status(0));
    stage();
    const seenBy = vi.spyOn(document, 'visibilityState', 'get').mockReturnValue('hidden');
    const paid = playReward(status(20), 20, () => document.querySelector('#badge'));
    await act(async () => {});
    await act(async () => {
      setPrivateCacheScope('user-2', 'a');
      setCredits(status(3));
      seenBy.mockReturnValue('visible');
      document.dispatchEvent(new Event('visibilitychange'));
      await paid;
    });
    expect(flights).not.toHaveBeenCalled();
    expect(numbers.at(-1)).toBe(13);
    expect(screen.queryByText(/\+20/u)).toBeNull();
  });

  it('with reduced motion only the number changes', async () => {
    calm.on = true;
    stage();
    await pay(20, 20);
    expect(flights).not.toHaveBeenCalled();
    expect(numbers).toEqual([10, 30]);
    expect(screen.getByText('+20 чарунок. Чарунки: 30')).toBeTruthy();
  });

  it('without anywhere to fly the balance is still right', async () => {
    render(<Balance />);
    await pay(20, 20);
    expect(numbers.at(-1)).toBe(30);
  });
});
