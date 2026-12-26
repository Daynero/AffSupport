/**
 * One promise over every phrase: a folder or an insert that was asked to be blurred is never left
 * open, whatever else the reading makes of the words.
 */
import { describe, expect, it } from 'vitest';
import { readBlurWish, wishedBlurs } from '../apps/web/src/inserts/blur-wish';

const FOLDERS = [
  { name: 'Адалт' },
  { name: 'Місто', description: 'city, город' },
  { name: 'Природа', description: 'nature' }
];
/** Six inserts of four seconds; the folders go round: Адалт, Місто, Природа. */
const SIX = Array.from({ length: 6 }, (_, index) => ({
  startMs: 2_000 + index * 5_000,
  endMs: 6_000 + index * 5_000,
  folder: FOLDERS[index % 3]!.name
}));
const blurs = (wish: string, folders: { name: string; description?: string }[] = FOLDERS) =>
  wishedBlurs(SIX, readBlurWish(wish).rules, { folders, totalMs: 32_000 }).map(blur => blur ?? 0);
const PLAIN = FOLDERS.map(({ name }) => ({ name }));

describe('the phrases the review found', () => {
  it.each([
    ['адалт з блюром 90%, текст без блюру', [90, 0, 0, 90, 0, 0]],
    ['адалт блюр 90%, текст без блюру', [90, 0, 0, 90, 0, 0]],
    ['розмий усі на 80, товар не розмивай', [80, 80, 80, 80, 80, 80]],
    ['адалт с блюром 80%, город без блюра', [80, 0, 0, 80, 0, 0]],
    ['adult with blur 80%, city without blur', [80, 0, 0, 80, 0, 0]],
    ['розмий усі, крім обличчя', [50, 50, 50, 50, 50, 50]],
    ['розмий усі на 80, місто з обличчям без блюру', [80, 80, 80, 80, 80, 80]]
  ])('nothing is taken off by a name nobody knows: %s', (wish, expected) => {
    expect(blurs(wish as string, PLAIN)).toEqual(expected);
  });

  it.each([
    ['розмий адалт та природу', [50, 0, 50, 50, 0, 50]],
    ['розмий адалт і природу на 90%', [90, 0, 90, 90, 0, 90]],
    ['розмий адалт на 90% і природу', [90, 0, 90, 90, 0, 90]],
    ['адалт і природа з блюром 90%', [90, 0, 90, 90, 0, 90]],
    ['адалт, природа з блюром 90%', [90, 0, 90, 90, 0, 90]],
    ['blur adult and nature', [50, 0, 50, 50, 0, 50]],
    ['розмий 1-шу та 3-тю', [50, 0, 50, 0, 0, 0]],
    ['розмий 2-гу і 4-ту вставки', [0, 50, 0, 50, 0, 0]],
    ['місто без блюру адалт з блюром 90%', [90, 0, 0, 90, 0, 0]],
    ['розмий адалт і обличчя', [50, 50, 50, 50, 50, 50]],
    ['розмий адалт, динамічний монтаж', [50, 0, 0, 50, 0, 0]],
    ['розмий адалт і зроби темп швидше', [50, 0, 0, 50, 0, 0]]
  ])('a list is one request: %s', (wish, expected) => {
    expect(blurs(wish as string)).toEqual(expected);
  });

  it.each([
    ['блюр на 5-10 секунді', [50, 50, 0, 0, 0, 0]],
    ['блюр на 5-10 секундах', [50, 50, 0, 0, 0, 0]],
    ['розмий з 5-ї по 10-ту секунду', [50, 50, 0, 0, 0, 0]],
    ['розмий останню секунду', [0, 0, 0, 0, 0, 0]],
    ['блюр 5', [50, 50, 50, 50, 50, 50]],
    ['блюр 0.5 на адалт', [50, 0, 0, 50, 0, 0]],
    ['блюр 0,5 на адалт', [50, 0, 0, 50, 0, 0]],
    ['розмий адалт 5', [50, 0, 0, 50, 0, 0]],
    ['розмий на 50-60', [60, 60, 60, 60, 60, 60]],
    ['розмий вставки 5, 12', [0, 0, 0, 0, 50, 0]]
  ])('numbers and seconds: %s', (wish, expected) => {
    expect(blurs(wish as string)).toEqual(expected);
  });

  it.each([
    ['не показуй адалт без блюру', [50, 0, 0, 50, 0, 0]],
    ['адалт не можна показувати без блюру', [50, 0, 0, 50, 0, 0]],
    ['усі без блюру, крім адалту', [50, 0, 0, 50, 0, 0]],
    ['адалт на 90 розмий, усі на 30 розмий', [90, 30, 30, 90, 30, 30]],
    ['розмий адалт на 90. Без блюру', [90, 0, 0, 90, 0, 0]],
    ['місто без блюру, адалт на 90%', [90, 0, 0, 90, 0, 0]],
    ['не сильно розмий адалт', [75, 0, 0, 75, 0, 0]]
  ])('a doubtful «no» uncovers nothing: %s', (wish, expected) => {
    expect(blurs(wish as string)).toEqual(expected);
  });

  it.each([
    ['розмий усі, крім адалту і природи', [0, 50, 0, 0, 50, 0]],
    ['розмий усі, місто не розмивай', [50, 0, 50, 50, 0, 50]],
    ['розмий усі на 40, але не першу', [0, 40, 40, 40, 40, 40]],
    ['blur all, but adult at 90', [90, 50, 50, 90, 50, 50]],
    ['усі розмий, місто і природу не розмивай', [50, 0, 0, 50, 0, 0]],
    ['зніми блюр з міста, решту розмий', [50, 0, 50, 50, 0, 50]]
  ])('a plain «no» about what is known does: %s', (wish, expected) => {
    expect(blurs(wish as string)).toEqual(expected);
  });

  const UK = ['Адалт', 'Місто', 'Природа'];
  const RU = ['Адалт', 'Город', 'Природа'];
  const EN = ['Adult', 'City', 'Nature'];
  it.each([
    ['розмий не тільки адалт, а й місто', UK, [50, 50, 0]],
    ['размой не только адалт, но и город', RU, [50, 50, 0]],
    ['blur not only adult but city', EN, [50, 50, 0]],
    ['блюр не на місто, а на адалт', UK, [50, 0, 50]],
    ['розмий усе. Зніми блюр з міста і постав на адалт', UK, [50, 0, 50]],
    ['зніми блюр з міста, додай на адалт і природу', UK, [50, 0, 50]],
    ['сними блюр с города и поставь на адалт', RU, [50, 0, 0]],
    ['remove blur from city and add it to adult', EN, [50, 0, 0]],
    ['не розмивай місто, тільки адалт', UK, [50, 0, 0]],
    ['не размывай город, только адалт', RU, [50, 0, 0]],
    ["don't blur city, only adult", EN, [50, 0, 0]],
    ['не розмивай тільки місто', UK, [50, 0, 50]],
    ['адалт без блюру заборонено', UK, [50, 0, 0]],
    ['адалт без блюра запрещено показывать', RU, [50, 0, 0]],
    ["adult can't be shown without blur", EN, [50, 0, 0]],
    ['блюрим адалт', RU, [50, 0, 0]],
    ['make adult blury', EN, [50, 0, 0]],
    ['без блюру, додай міста частіше', UK, [0, 0, 0]],
    ['зніми блюр і додай природи', UK, [0, 0, 0]],
    ['адалт треба розмивати', UK, [50, 0, 0]],
    ['размывать адалт', RU, [50, 0, 0]],
    ['размоем адалт', RU, [50, 0, 0]],
    ['город без блюра, другие размой', RU, [50, 0, 50]],
    ['размой адалт на 90, другие на 30', RU, [90, 30, 30]],
    ['размой другие вставки на 80', RU, [80, 80, 80]],
    ["don't just blur adult, blur city too", EN, [50, 50, 0]],
    ["don't only blur adult, but also city", EN, [50, 50, 0]],
    ['жоден адалт без блюру', UK, [50, 0, 0]],
    ['ни один адалт без блюра', RU, [50, 0, 0]],
    ['адалт без блюру ні в якому разі', UK, [50, 0, 0]],
    ['зніми блюр з міста і перенеси на адалт', UK, [50, 0, 0]],
    // And a plain refusal takes it off, in every form it is said in.
    ['размой всё, на городе блюр не нужен', RU, [50, 0, 50]],
    ['розмий усе. Зніми блюр з міста, тільки з міста', UK, [50, 0, 50]],
    ['размой всё. Сними блюр только с города, только с него', RU, [50, 0, 50]],
    ['blur everything. Remove blur from city, just city', EN, [50, 0, 50]],
    ['розмий усе, не розмивай місто, просто додай міста', UK, [50, 0, 50]],
    ['розмий усе. Зними блюр з міста', UK, [50, 0, 50]],
    ['розмий усе. Прибирати блюр з міста', UK, [50, 0, 50]],
    ['розмий усе. Не робимо блюр на місто', UK, [50, 0, 50]],
    ['розмий усе. Не ставимо блюр на місто', UK, [50, 0, 50]],
    ['размой всё. Не делаем блюр на городе', RU, [50, 0, 50]],
    ['размой всё. Не накладывать блюр на город', RU, [50, 0, 50]],
    ['размой всё. Выключать блюр на городе', RU, [50, 0, 50]],
    ['розмий усе, місто залиш без блюру', UK, [50, 0, 50]],
    ['размой всё, город оставь без блюра', RU, [50, 0, 50]],
    ['blur everything, leave city without blur', EN, [50, 0, 50]],
    // What is to be left as it is stays hidden.
    ['розмий усе. Зніми блюр з міста і на адалті залиш', UK, [50, 0, 50]],
    ['розмий адалт. Зніми блюр з міста і на адалті залиш', UK, [50, 0, 0]],
    ['зніми блюр з міста, на адалті залиш', UK, [50, 0, 0]],
    ['размой всё. Убери блюр с города и адалт оставь', RU, [50, 0, 50]],
    ['blur everything. Remove blur from city, but keep adult blurred', EN, [50, 0, 50]],
    ["don't blur city, but keep adult blurred", EN, [50, 0, 0]],
    ['no blur, but keep adult blurred', EN, [50, 0, 0]],
    ['зніми блюр з усіх, тільки з адалту не знімай', UK, [50, 0, 0]],
    ['сними блюр с города, только с адалта не снимай', RU, [50, 0, 0]],
    ['не розмивай нічого, тільки з папки адалт', UK, [50, 0, 0]],
    ["don't blur anything, only from the adult folder", EN, [50, 0, 0]],
    // Said twice as strongly, a refusal is still a refusal.
    ['ні в якому разі не розмивай місто', UK, [0, 0, 0]],
    ['размой адалт. Ни в коем случае не размывай город', RU, [50, 0, 0]],
    ['не розмивай жоден кліп', UK, [0, 0, 0]],
    ['не размывай ни один клип', RU, [0, 0, 0]],
    ['розмий усе. Ніколи не розмивай місто', UK, [50, 0, 50]],
    ['розмий адалт, ні в якому разі не знімай блюр з адалту', UK, [50, 0, 0]],
    ['ніколи не показуй адалт без блюру', UK, [50, 0, 0]]
  ])('a refusal of one is no refusal of the other: %s', (wish, names, expected) => {
    const folders = names.map(name => ({ name }));
    const items = names.map((folder, at) => ({ startMs: at * 5e3, endMs: at * 5e3 + 4e3, folder }));
    const got = wishedBlurs(items, readBlurWish(wish).rules, { folders, totalMs: 15_000 });
    expect(got.map(blur => blur ?? 0)).toEqual(expected);
  });

  it.each(['Знімки', 'Знижки', 'Прибирання', 'Ставки', 'Додатки', 'Показ', 'Фонтани', 'Software'])(
    'a folder is not taken for a word of the order: %s',
    name => {
      const folders = [{ name: 'Адалт' }, { name }];
      const items = folders.map((one, at) => ({
        startMs: at * 5e3,
        endMs: at * 5e3 + 4e3,
        folder: one.name
      }));
      const got = (wish: string) =>
        wishedBlurs(items, readBlurWish(wish).rules, { folders, totalMs: 10_000 });
      expect(got(`розмий ${name}`)).toEqual([undefined, 50]);
      expect(got(`розмий усі, ${name} без блюру`)).toEqual([50, undefined]);
    }
  );

  it.each([
    ['розмий адалт, їжу', 'Їжа', 50],
    ['размой адалт, еду', 'Еда', 50],
    ['розмий адалт, кішок', 'Кішки', 50],
    ['розмий адалт, музика весела', 'Місто', undefined]
  ])('a folder in passing is known in another form: %s', (wish, name, expected) => {
    const items = [{ startMs: 0, endMs: 4_000, folder: name }];
    const folders = [{ name: 'Адалт' }, { name }];
    expect(wishedBlurs(items, readBlurWish(wish).rules, { folders, totalMs: 9_000 })).toEqual([
      expected
    ]);
  });
});

const LANGUAGES = [
  {
    folders: ['Адалт', 'Місто', 'Природа', 'Кухня'],
    said: ['адалт', 'місто', 'природу', 'кухню'],
    first: ['розмий', 'заблюр', 'блюр на', 'зроби блюр на', 'розмиття на', 'додай сильний блюр на'],
    last: ['з блюром', 'розмий', 'блюр', 'розмити', 'треба заблюрити', 'у блюрі', 'з розмиттям'],
    and: [' і ', ' та ', ', ', ', а також ', ' й '],
    at: ['', ' на 90%', ' 90%', ' на 90', ' до 90 відсотків', ' сильно'],
    aside: [
      '',
      ', місто частіше',
      '. Далі природа',
      ', темп швидкий',
      ', текст без блюру',
      ' і покажи більше кухні',
      '. Музику не блюр',
      ', без тексту'
    ]
  },
  {
    folders: ['Адалт', 'Город', 'Природа', 'Кухня'],
    said: ['адалт', 'город', 'природу', 'кухню'],
    first: ['размой', 'заблюрь', 'блюр на', 'сделай размытие на', 'размыть'],
    last: ['с блюром', 'размой', 'блюр', 'размыть', 'надо размыть'],
    and: [' и ', ', ', ', а также '],
    at: ['', ' на 90%', ' 90 процентов', ' на 90'],
    aside: ['', ', чаще город', '. Потом природа', ', текст без блюра', ' и покажи больше кухни']
  },
  {
    folders: ['Adult', 'City', 'Nature', 'Kitchen'],
    said: ['adult', 'city', 'nature', 'the kitchen'],
    first: ['blur', 'please blur', 'add blur to', 'put a strong blur on', 'blurring on'],
    last: ['with blur', 'blurred', 'with a blur', 'should be blurred'],
    and: [' and ', ', ', ', and ', ' and also '],
    at: ['', ' at 90%', ' 90%', ' to 90 percent'],
    aside: ['', ', more city', '. Then nature', ', text without blur', ' and show more kitchen']
  }
];

/** Every way to name one, two or three of the folders. */
const LISTS = [[0], [1], [2], [0, 1], [2, 0], [3, 1], [0, 1, 2], [3, 2, 1]];

function* phrases(one: (typeof LANGUAGES)[number]) {
  for (const list of LISTS)
    for (const and of list.length > 1 ? one.and : [''])
      for (const at of one.at)
        for (const aside of one.aside) {
          const said = list
            .map(index => one.said[index])
            .join(', ')
            .replace(/, (?=[^,]*$)/u, and);
          for (const word of one.first) yield { list, wish: `${word} ${said}${at}${aside}` };
          for (const word of one.last) {
            yield { list, wish: `${said} ${word}${at}${aside}` };
            if (list.length === 1 && at)
              yield {
                list,
                wish: `${one.said[(list[0]! + 1) % 4]} без блюру ${said} ${word}${at}`
              };
          }
        }
}

describe('phrases made from every part', () => {
  // Thousands of them, each read twice: more than a test usually takes on a busy computer.
  it.each(LANGUAGES.map(one => [one.folders[1], one] as const))(
    'leave no named folder open, and leave no word of blur to the model: %s',
    (_, one) => {
      const open: string[] = [];
      const twice: string[] = [];
      let count = 0;
      const folders = one.folders.map(name => ({ name }));
      const items = folders.map(({ name }, index) => ({
        startMs: index * 5_000,
        endMs: index * 5_000 + 4_000,
        folder: name
      }));
      for (const { list, wish } of phrases(one)) {
        count += 1;
        const { rest, rules } = readBlurWish(wish);
        const got = wishedBlurs(items, rules, { folders, totalMs: 20_000 });
        if (list.some(index => (got[index] ?? 0) < 50)) open.push(`${wish} → ${got.join()}`);
        if (readBlurWish(rest).rest !== rest) twice.push(`${wish} → ${rest}`);
      }
      expect(count).toBeGreaterThan(1_500);
      expect(open.slice(0, 20)).toEqual([]);
      expect(twice.slice(0, 20)).toEqual([]);
    },
    60_000
  );
});
