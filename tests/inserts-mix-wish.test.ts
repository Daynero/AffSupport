import { describe, expect, it } from 'vitest';
import { readMixWish, readWish } from '../apps/web/src/inserts/mix-wish';

const FOLDERS = [
  { name: 'Місто', description: 'city, город' },
  { name: 'Природа', description: 'nature' },
  { name: 'Їжа', description: 'еда, food' },
  { name: 'Гроші', description: 'деньги, money' }
];
/** «Місто 50, Природа + Їжа більше»: the shares as one line. */
const said = (wish: string, folders: readonly { name: string; description?: string }[] = FOLDERS) =>
  readWish(wish, folders)
    .shares.map(
      ({ folders: names, share }) =>
        `${names.join(' + ')} ${share === null ? 'більше' : Math.round(share * 100)}`
    )
    .join(', ');
const rest = (wish: string) => readWish(wish, FOLDERS).rest;

describe('a share in the words of the wish', () => {
  it.each([
    // The wish as it was written, with another folder in the place of the person's own.
    ['50% міста з блюром 15%', 'Місто 50'],
    ['50% всіх вставок зроби місто з блюром 15%', 'Місто 50'],
    ['50% міста', 'Місто 50'],
    ['місто 50%', 'Місто 50'],
    ['Місто — 50 %.', 'Місто 50'],
    ['місто: 50 відсотків', 'Місто 50'],
    ['зроби 50% вставок з теки місто', 'Місто 50'],
    ['хай буде приблизно 40% міста, будь ласка', 'Місто 40'],
    ['40-50% міста', 'Місто 45'],
    ['половина міста', 'Місто 50'],
    ['третина вставок — природа', 'Природа 33'],
    ['дві третини місто', 'Місто 67'],
    ['чверть їжі', 'Їжа 25'],
    ['0,5 міста', 'Місто 50'],
    ['0% міста', 'Місто 0'],
    ['більше міста', 'Місто більше'],
    ['частіше показуй місто', 'Місто більше'],
    ['збільш кількість міста', 'Місто більше'],
    ['більше міста, 70%', 'Місто 70'],
    ['лише місто', 'Місто 100'],
    ['місто 70%, природа 30%', 'Місто 70, Природа 30'],
    ['місто 70% природа 30%', ''],
    ['50% міста і 30% природи', 'Місто 50, Природа 30'],
    ['50% міста і природи', 'Місто + Природа 50'],
    ['місто і природа 50%', 'Місто + Природа 50'],
    ['місто і природа по 30%', 'Місто 30, Природа 30'],
    ['по 30% міста і природи', 'Місто 30, Природа 30'],
    ['більше міста, природи та їжі', 'Місто + Природа + Їжа більше'],
    ['50% міста, решта природа', 'Місто 50, Природа 50'],
    ['50% міста, решта за контекстом', 'Місто 50'],
    ['50% міста, а решта під слова', 'Місто 50'],
    ['місто 50%, місто 30%', 'Місто 30']
  ])('in Ukrainian: %s', (wish, expected) => {
    expect(said(wish)).toBe(expected);
    if (expected) expect(rest(wish)).toBe('');
  });

  it.each([
    ['50% города с блюром 15%', 'Місто 50'],
    ['сделай 50% вставок город', 'Місто 50'],
    ['половина — город, остальное природа', 'Місто 50, Природа 50'],
    ['больше города', 'Місто більше'],
    ['почаще деньги', 'Гроші більше'],
    ['треть еды, остальное по контексту', 'Їжа 33'],
    ['50% of the city with 15% blur', 'Місто 50'],
    ['make half of the inserts city', 'Місто 50'],
    ['two thirds nature', 'Природа 67'],
    ['more city', 'Місто більше'],
    ['show city more often', 'Місто більше'],
    ['60% city, 20% food, the rest by context', 'Місто 60, Їжа 20'],
    ['30 percent money', 'Гроші 30']
  ])('in other languages: %s', (wish, expected) => {
    expect(said(wish)).toBe(expected);
    expect(rest(wish)).toBe('');
  });

  it.each([
    '50% міста на початку',
    'на початку місто',
    'місто 50% перші 10 секунд',
    'більше міста, коли каже про гроші',
    'коли каже про роботу, 50% міста',
    '50% міста, але тільки в кінці',
    'без природи',
    'не більше 50% міста',
    'менше міста',
    '50% котів',
    'місто 70, природа 30',
    '50% міста і на початку природа',
    'динамічний монтаж',
    '50% всіх вставок',
    'решта природа',
    '50% міста на початку, решта природа',
    'нічне місто 50%'
  ])('is left to the AI, whole, where a word is not understood: %s', wish => {
    expect(readMixWish(wish, FOLDERS)).toEqual({ rest: wish, shares: [] });
  });

  it('is taken out, and what is left goes on as it was written', () => {
    expect(rest('50% міста, без природи')).toBe('без природи');
    expect(rest('динамічний монтаж, 50% міста з блюром 15%')).toBe('динамічний монтаж');
    expect(rest('Більше міста. На початку гроші')).toBe('На початку гроші');
    expect(said('50% міста, на початку гроші')).toBe('Місто 50');
  });

  it('reads the same when what is left is read again', () => {
    for (const wish of ['50% міста, без природи', '50% міста на початку, решта природа', 'місто'])
      expect(rest(rest(wish))).toBe(rest(wish));
  });

  it('finds the folder by its name, by its path and by what was written of it', () => {
    const nested = [
      { name: 'Відео / Місто / День' },
      { name: 'Відео / Місто / Ніч' },
      { name: 'Відео / Море', description: 'хвилі та пляжі' }
    ];
    expect(said('50% міста', nested)).toBe('Відео / Місто / День + Відео / Місто / Ніч 50');
    expect(said('50% міста, місто ніч 20%', nested)).toBe(
      'Відео / Місто / День 50, Відео / Місто / Ніч 20'
    );
    expect(said('30% пляжів', nested)).toBe('Відео / Море 30');
    // Every folder is under it: it names none of them.
    expect(said('50% відео', nested)).toBe('');
  });

  it('knows one word for a folder that is called by another', () => {
    const folders = [{ name: '18+ нове' }, { name: 'Місто' }];
    expect(said('50% адалту з блюром 15%', folders)).toBe('18+ нове 50');
    expect(readWish('50% адалту з блюром 15%', folders).rules).toHaveLength(1);
  });

  it('is the same text when there is nothing to read, and with no folders', () => {
    expect(readMixWish(' 50% міста ', [])).toEqual({ rest: ' 50% міста ', shares: [] });
    expect(readWish('', FOLDERS)).toEqual({
      rules: [],
      rest: '',
      shares: [],
      undone: ''
    });
  });

  it('reads any text without falling, and a long one at once', () => {
    const long = '50% міста і природи, решта їжа коли більше '.repeat(400);
    const started = performance.now();
    readWish(long, FOLDERS);
    expect(performance.now() - started).toBeLessThan(1500);
    for (const odd of ['%', '50%', ',,,', '1/0', '🙂 50%', '50% %', 'і і і', '-'])
      expect(() => readWish(odd, FOLDERS)).not.toThrow();
  });
});
