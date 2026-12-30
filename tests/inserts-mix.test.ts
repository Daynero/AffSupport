import { describe, expect, it } from 'vitest';
import {
  aboutTrade,
  bodily,
  seatShares,
  shareCounts,
  type InsertShare,
  type MixRules,
  type MixSeat
} from '../packages/shared/src/index.js';

const said = (folder: string, kind: 'theme' | 'placed' | 'near' = 'theme'): MixSeat => ({
  folders: [folder],
  said: { folders: [folder], kind }
});
const free = (folder: string): MixSeat => ({ folders: [folder], said: null });
const city = (share: number | null): InsertShare => ({ folders: ['Місто'], share });
const rules: MixRules = { fits: () => true, capacity: () => 100, folders: 3 };
const given = (seats: MixSeat[], shares: InsertShare[], over: Partial<MixRules> = {}) =>
  seatShares(seats, shares, { ...rules, ...over });
const places = (result: number[], share = 0) =>
  result.flatMap((value, at) => (value === share ? [at] : []));

describe('shareCounts', () => {
  it('counts a share of all the inserts, to the nearest whole one', () => {
    expect(shareCounts([{ share: 0.5 }], 12)).toEqual([6]);
    expect(shareCounts([{ share: 0.5 }], 7)).toEqual([4]);
    expect(shareCounts([{ share: 0.3 }], 10)).toEqual([3]);
    expect(shareCounts([{ share: 0.4 }, { share: 0.2 }], 6)).toEqual([2, 1]);
    expect(shareCounts([{ share: 0 }], 10)).toEqual([0]);
  });

  it('adds several shares up to the whole, and brings more than a whole down to it', () => {
    expect(shareCounts([{ share: 0.7 }, { share: 0.3 }], 10)).toEqual([7, 3]);
    expect(shareCounts([{ share: 1 }, { share: 1 }], 10)).toEqual([5, 5]);
    expect(shareCounts([{ share: 0.5 }, { share: null }], 10)).toEqual([5, null]);
  });
});

describe('seatShares', () => {
  it('takes a half of ALL the inserts, evenly, where the words name nothing', () => {
    const taken = places(
      given(
        Array.from({ length: 12 }, () => free('Гори')),
        [city(0.5)]
      )
    );
    expect(taken).toHaveLength(6);
    for (let at = 1; at < taken.length; at += 1)
      expect(taken[at] - taken[at - 1]).toBeLessThanOrEqual(3);
  });

  it('begins with the words about it, then none, then near, and only then the very thing', () => {
    const seats = [said('Гори'), said('Море', 'near'), free('Гори'), said('Місто')];
    expect(places(given(seats, [city(0.25)]))).toEqual([3]);
    expect(places(given(seats, [city(0.5)]))).toEqual([2, 3]);
    expect(places(given(seats, [city(0.75)]))).toEqual([1, 2, 3]);
    expect(places(given(seats, [city(1)]))).toEqual([0, 1, 2, 3]);
  });

  it('counts the inserts of the person, and never gives their places away', () => {
    const seats = [
      { ...free('Місто'), own: true },
      { ...free('Гори'), own: true },
      free('Гори'),
      free('Гори')
    ];
    const taken = given(seats, [city(0.5)]);
    expect(taken[1]).toBe(-1);
    expect(places(taken).filter(at => at > 1)).toHaveLength(1);
  });

  it('leaves what the wish puts in its place', () => {
    const seats = [said('Гори', 'placed'), free('Гори')];
    expect(places(given(seats, [city(1)]))).toEqual([1]);
  });

  it('does as much as there is footage for', () => {
    const seats = Array.from({ length: 8 }, () => free('Гори'));
    expect(places(given(seats, [city(0.5)], { capacity: () => 2 }))).toHaveLength(2);
    expect(places(given(seats, [city(0.5)], { fits: () => false }))).toEqual([]);
  });

  it('gives more of a folder than the words would when no number is said', () => {
    const seats = Array.from({ length: 12 }, () => free('Гори'));
    // A third by turns, and a quarter of all over it.
    expect(places(given(seats, [city(null)]))).toHaveLength(7);
  });

  it('gives every share its own places', () => {
    const seats = Array.from({ length: 10 }, () => free('Гори'));
    const taken = given(seats, [city(0.7), { folders: ['Море'], share: 0.3 }]);
    expect(places(taken, 0)).toHaveLength(7);
    expect(places(taken, 1)).toHaveLength(3);
  });

  it('shares out a video of hours at once, and as evenly', () => {
    const seats = Array.from({ length: 3600 }, (_, at) => (at % 9 ? free('Гори') : said('Місто')));
    const started = performance.now();
    const taken = places(given(seats, [city(0.5)], { capacity: () => 5000 }));
    expect(performance.now() - started).toBeLessThan(500);
    expect(taken).toHaveLength(1800);
    expect(taken.filter(at => at % 9 === 0)).toHaveLength(400);
    expect(taken.filter(at => at < 1800).length).toBeGreaterThan(880);
  });

  it('puts what is bodily under a price only when no other place is left', () => {
    const seats = [{ ...free('Гори'), trade: true }, free('Гори')];
    const ill = (share: number): InsertShare => ({ folders: ['Геморой'], share });
    expect(places(given(seats, [ill(0.5)]))).toEqual([1]);
    expect(places(given(seats, [ill(1)]))).toEqual([0, 1]);
  });
});

describe('what does not go together', () => {
  it.each([
    'залиште свій телефон',
    'на нашому сайті',
    'закажите сейчас',
    'the price is low',
    '50 €',
    'Цей план є в застосунку',
    'завантажте його просто зараз',
    'скачайте приложение',
    'натисніть кнопку',
    'tap the button below',
    'get the app'
  ])('hears business in «%s»', text => expect(aboutTrade(text)).toBe(true));
  it.each([
    'він гуляв у горах',
    'an apple a day',
    'це додатково допомагає',
    'она проснулась рано',
    'they walked home'
  ])('hears none in «%s»', text => expect(aboutTrade(text)).toBe(false));
  it.each(['Геморой / побут', 'Лікар', 'Болезни', 'Blood test'])('sees a body in «%s»', name =>
    expect(bodily(name)).toBe(true)
  );
  it.each(['Запоріжжя', 'Кровати', 'Більярд', 'Больше природы', 'Painting', 'Ранок'])(
    'sees none in «%s»',
    name => expect(bodily(name)).toBe(false)
  );
});
