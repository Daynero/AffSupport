import { describe, expect, it } from 'vitest';
import {
  INSERT_BLUR_DEFAULT,
  insertBlur,
  insertBlurShare,
  withBlurOf
} from '../packages/shared/src/inserts-blur';
import { readBlurWish, wishedBlurs, wishedHookBlur } from '../apps/web/src/inserts/blur-wish';

const FOLDERS = [
  { name: 'Адалт' },
  { name: 'Місто' },
  { name: 'Природа' },
  { name: 'B3', description: 'кухня і посуд' }
];
/** Six inserts of four seconds; the folders go round: Адалт, Місто, Природа. */
const SIX = Array.from({ length: 6 }, (_, index) => ({
  startMs: 2_000 + index * 5_000,
  endMs: 6_000 + index * 5_000,
  folder: FOLDERS[index % 3]!.name
}));
const TOTAL = 32_000;
const blurs = (wish: string, items = SIX) =>
  wishedBlurs(items, readBlurWish(wish).rules, { folders: FOLDERS, totalMs: TOTAL }).map(
    blur => blur ?? 0
  );
const all = (percent: number) => SIX.map(() => percent);

describe('how strong a percent is', () => {
  it('is a whole percent from 1 to 100, and nothing else', () => {
    expect(insertBlur(0)).toBeUndefined();
    expect(insertBlur(-5)).toBeUndefined();
    expect(insertBlur(0.4)).toBeUndefined();
    expect(insertBlur(49.6)).toBe(50);
    expect(insertBlur(900)).toBe(100);
    expect(insertBlur(Number.NaN)).toBeUndefined();
    expect(insertBlur('50')).toBeUndefined();
  });

  it('grows from nothing to a quarter of the short side, each step stronger than the last', () => {
    expect(insertBlurShare(undefined)).toBe(0);
    expect(insertBlurShare(100)).toBeCloseTo(0.25, 6);
    const shares = Array.from({ length: 101 }, (_, percent) => insertBlurShare(percent));
    for (let percent = 1; percent <= 100; percent += 1)
      expect(shares[percent]!).toBeGreaterThan(shares[percent - 1]!);
    // The first step can hardly be seen on a 1080 px picture: there is no jump at the start.
    expect(shares[1]! * 1080).toBeLessThan(0.5);
  });

  it('takes the field away with 0, and keeps the same object when nothing changes', () => {
    const item = { blur: 40, name: 'x' };
    expect(withBlurOf(item, 40)).toBe(item);
    expect(withBlurOf(item, 0)).toEqual({ name: 'x' });
    expect('blur' in withBlurOf(item, 0)).toBe(false);
    const sharp: { blur?: number; name: string } = { name: 'x' };
    expect(withBlurOf(sharp, 12)).toEqual({ name: 'x', blur: 12 });
  });
});

describe('the number', () => {
  it.each([
    ['блюр 50%', 50],
    ['Блюр 50 %', 50],
    ['50% блюр', 50],
    ['50% блюру на всіх', 50],
    ['розмий усі на 30', 30],
    ['розмий усі на 30%', 30],
    ['розмий всі вставки 30', 30],
    ['розмий усі вставки, на 40%', 40],
    ['blur 50%', 50],
    ['blur everything at 35 percent', 35],
    ['blur all to 80', 80],
    ['blur: 25', 25],
    ['blur=25%', 25],
    ['размой все на 45 процентов', 45],
    ['размыть все вставки на 60%', 60],
    ['сделай размытие 20%', 20],
    ['зроби розмиття 70 відсотків', 70],
    ['заблюри все на 90%', 90],
    ['замиль усе на 15%', 15],
    ['блюр 12,5%', 13],
    ['блюр 150%', 100],
    ['блюр 999', 100],
    ['сильний блюр', 75],
    ['легкий блюр', 25],
    ['повне розмиття', 100],
    ['strong blur', 75],
    ['блюр', INSERT_BLUR_DEFAULT],
    ['розмий усі', INSERT_BLUR_DEFAULT],
    ['with blur', INSERT_BLUR_DEFAULT],
    ['блюр50%', 50],
    ['блюр 50-60%', 60],
    ['блюр 50 - 60%', 60],
    ['блюр від 40 до 60%', 60],
    ['blur between 40 and 60%', 60],
    ['блюр сто відсотків', 100],
    ['розмивання 40%', 40]
  ])('%s → %i', (wish, percent) => {
    expect(blurs(wish)).toEqual(all(percent));
  });

  it('is not taken from the share of a folder', () => {
    expect(readBlurWish('місто 70%, адалт 30% з блюром').rules[0]!.percent).toBe(50);
    expect(readBlurWish('місто 70%, адалт 30% з блюром 60%').rules[0]!.percent).toBe(60);
    expect(readBlurWish('місто 70%, природа 30%, блюр').rules[0]!.percent).toBe(50);
  });

  it('is not taken from seconds or from the count of the inserts', () => {
    expect(readBlurWish('розмий перші 5 секунд').rules[0]!.percent).toBe(50);
    expect(readBlurWish('розмий перші 3 вставки').rules[0]!.percent).toBe(50);
    expect(readBlurWish('розмий перші 3 вставки на 20').rules[0]!.percent).toBe(20);
  });
});

describe('which inserts', () => {
  it.each([
    ['блюр на першій', [50, 0, 0, 0, 0, 0]],
    ['блюр 30% на першій вставці', [30, 0, 0, 0, 0, 0]],
    ['розмий першу вставку', [50, 0, 0, 0, 0, 0]],
    ['першу вставку розмий на 40', [40, 0, 0, 0, 0, 0]],
    ['розмий першу і останню на 40%', [40, 0, 0, 0, 0, 40]],
    ['розмий першу, другу і третю на 40%', [40, 40, 40, 0, 0, 0]],
    ['розмий вставки 1, 3 і 5 на 40', [40, 0, 40, 0, 40, 0]],
    ['перші 2 вставки з блюром 30%', [30, 30, 0, 0, 0, 0]],
    ['розмий перші три', [50, 50, 50, 0, 0, 0]],
    ['розмий останні дві на 10%', [0, 0, 0, 0, 10, 10]],
    ['розмий кожну другу', [0, 50, 0, 50, 0, 50]],
    ['blur the first two inserts at 20%', [20, 20, 0, 0, 0, 0]],
    ['blur the last one', [0, 0, 0, 0, 0, 50]],
    ['blur every second insert 30%', [0, 30, 0, 30, 0, 30]],
    ['размой первую на 30', [30, 0, 0, 0, 0, 0]],
    ['размой последние 2', [0, 0, 0, 0, 50, 50]],
    ['розмий усі, крім першої', [0, 50, 50, 50, 50, 50]],
    ['blur all except the first', [0, 50, 50, 50, 50, 50]],
    ['blur all inserts, but not the first', [0, 50, 50, 50, 50, 50]],
    ['размой все на 30, кроме последней', [30, 30, 30, 30, 30, 0]],
    ['blur all but the last at 20%', [20, 20, 20, 20, 20, 0]],
    ['розмий перші 8 секунд', [50, 50, 0, 0, 0, 0]],
    ['розмий з 10 по 13 секунду', [0, 50, 50, 0, 0, 0]],
    ['blur the first 5 seconds at 70%', [70, 0, 0, 0, 0, 0]],
    ['розмий останні 7 секунд', [0, 0, 0, 0, 50, 50]],
    ['розмий усі на 30, першу без блюру', [0, 30, 30, 30, 30, 30]],
    ['розмий усі на 30, а другу на 80 розмий', [30, 80, 30, 30, 30, 30]],
    ['розмий вставки 1-3', [50, 50, 50, 0, 0, 0]],
    ['розмий вставки 1 - 3 на 40', [40, 40, 40, 0, 0, 0]],
    ['розмий вставки від 2 до 4', [0, 50, 50, 50, 0, 0]],
    ['розмий з другої по четверту', [0, 50, 50, 50, 0, 0]],
    ['blur inserts 1 to 3', [50, 50, 50, 0, 0, 0]],
    ['blur 1, 2 and 3', [50, 50, 50, 0, 0, 0]],
    ['розмий перші 2, 4-6', [50, 50, 0, 50, 50, 50]],
    ['2 вставки з блюром', [50, 50, 0, 0, 0, 0]],
    ['розмий вставку 2 на 40 і 5 на 80', [0, 40, 0, 0, 80, 0]],
    ['першу розмий на 20, другу на 60, решту на 90', [20, 60, 90, 90, 90, 90]],
    ['першу розмий на 20, другу і третю на 60', [20, 60, 60, 0, 0, 0]],
    ['blur the first and blur the rest at 90', [50, 90, 90, 90, 90, 90]]
  ])('%s', (wish, expected) => {
    expect(blurs(wish as string)).toEqual(expected);
  });

  it.each([
    ['адалт вставки з блюром 50%', [50, 0, 0, 50, 0, 0]],
    ['adult inserts with 50% blur', [50, 0, 0, 50, 0, 0]],
    ['адалт вставки з блюром', [50, 0, 0, 50, 0, 0]],
    ['розмий місто на 30', [0, 30, 0, 0, 30, 0]],
    ['місто 70%, адалт 30% з блюром 80%', [80, 0, 0, 80, 0, 0]],
    ['розмий вставки з папки Місто', [0, 50, 0, 0, 50, 0]],
    ['блюр на кадрах міста 20%, на природі блюр 60%', [0, 20, 60, 0, 20, 60]],
    ['розмий усі, крім природи', [50, 50, 0, 50, 50, 0]],
    ['розмий перше місто', [0, 50, 0, 0, 0, 0]],
    ['18+ з блюром 50%', [50, 0, 0, 50, 0, 0]],
    ['розмий 18+', [50, 0, 0, 50, 0, 0]],
    ['розмий адалт 80', [80, 0, 0, 80, 0, 0]],
    ['5 адалт вставок з блюром 80%', [80, 0, 0, 80, 0, 0]],
    ['адалт з блюром 90%, інші без блюру', [90, 0, 0, 90, 0, 0]],
    ['адалт з блюром 90%, всі інші з блюром 30%', [90, 30, 30, 90, 30, 30]],
    ['розмий усі, не додавай блюр на місто', [50, 0, 50, 50, 0, 50]]
  ])('by the folder: %s', (wish, expected) => {
    expect(blurs(wish as string)).toEqual(expected);
  });

  it('by what the person wrote of the folder', () => {
    const items = [
      { startMs: 0, endMs: 2_000, folder: 'B3' },
      { startMs: 3_000, endMs: 5_000, folder: 'Місто' }
    ];
    expect(blurs('розмий кухню', items)).toEqual([50, 0]);
  });

  it('is all of them when what was named is nowhere: rather hidden than shown', () => {
    expect(blurs('розмий обличчя на 40')).toEqual(all(40));
  });

  it('the hook only when it is meant', () => {
    const hook = (wish: string) => wishedHookBlur(readBlurWish(wish).rules, 3_000);
    expect(hook('розмий усі вставки на 30')).toBeUndefined();
    expect(hook('адалт вставки з блюром 50%')).toBeUndefined();
    expect(hook('розмий хук на 30')).toBe(30);
    expect(hook('blur the hook')).toBe(50);
    expect(hook('розмий усе на 30')).toBe(30);
    expect(hook('blur everything')).toBe(50);
    expect(hook('розмий перші 2 секунди')).toBe(50);
    expect(blurs('розмий хук на 30')).toEqual(all(0));
    expect(hook('розмий хук на 50, усе інше без блюру')).toBe(50);
  });
});

describe('what is left of the wish', () => {
  it.each([
    ['адалт вставки з блюром 50%', 'адалт вставки'],
    ['адалт вставки з блюром', 'адалт вставки'],
    ['adult inserts with 50% blur', 'adult inserts'],
    ['місто 70%, природа 30%, блюр 50%', 'місто 70%, природа 30%'],
    ['місто 70%, адалт 30% з блюром 80%', 'місто 70%, адалт 30%'],
    ['блюр 50%, місто 70%', 'місто 70%'],
    ['покажи місто і розмий усі на 30', 'покажи місто'],
    ['розмий усі на 30 і покажи більше міста', 'покажи більше міста'],
    [
      'Перші 5 секунд природа. Розмий усі вставки на 40%. Далі місто.',
      'Перші 5 секунд природа. Далі місто.'
    ],
    ['розмиті кадри міста', 'кадри міста'],
    ['blurred city clips', 'city clips'],
    ['with 40% blur city clips', 'city clips'],
    ['розмий усі', ''],
    ['усі вставки з блюром 40%', ''],
    ['розмий першу, другу і третю на 40%, частіше природа', 'частіше природа'],
    ['частіше природа\nblur 50%', 'частіше природа'],
    ['більше кухні, без блюру', 'більше кухні'],
    ['місто з блюром 20%, але природа частіше', 'місто, але природа частіше'],
    ['розмий усі, крім першої. Більше міста', 'Більше міста'],
    ['адалт (блюр 70%)', 'адалт'],
    ['місто з блюром 50-60% частіше', 'місто частіше'],
    ['місто, не роби блюр', 'місто']
  ])('%s → %s', (wish, rest) => {
    expect(readBlurWish(wish).rest).toBe(rest);
  });

  it.each([
    'місто 70%, природа 30%',
    'покажи розмитнення авто на митниці',
    'розміри одягу, розмова, розминка',
    '  частіше   природа ',
    'кліпи з розмитим фоном',
    'city clips with blurred background',
    'розмите світло фар, нічне місто',
    'не використовуй розмиті відео',
    ''
  ])('is the very same text without a word of blur: %s', wish => {
    expect(readBlurWish(wish)).toEqual({ rest: wish, rules: [] });
  });

  it('asks for none where blur is refused', () => {
    for (const wish of [
      'без блюру',
      'no blur',
      'не розмивай',
      "don't blur",
      'прибери блюр',
      'блюр не потрібен',
      'не роби блюр',
      'не треба блюру',
      'turn the blur off'
    ])
      expect(blurs(wish), wish).toEqual(all(0));
  });

  it('reads any text without falling, and a long one at once', () => {
    const long = 'місто 70%, розмий перші 3 вставки і другу на 40, '.repeat(60);
    const began = performance.now();
    expect(readBlurWish(long).rules.length).toBeGreaterThan(59);
    expect(performance.now() - began).toBeLessThan(500);
    for (const odd of ['блюр блюр блюр', '%%% blur ,,, 5', 'blur\n\n\nblur 5', '🙂 блюр 🙂'])
      expect(() => readBlurWish(odd)).not.toThrow();
  });
});
