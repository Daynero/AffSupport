import { describe, expect, it } from 'vitest';
import {
  CLIP_LOOKS_BATCH,
  clipLooksPrice,
  parseClipLook,
  parseClipLooks,
  parseClipSights,
  parseClipSort,
  parseClipThemes,
  themePools,
  type ClipTheme,
  type ThemedFolder
} from '../packages/shared/src/clip-looks.js';
import {
  folderCovers,
  INSERTS_FOLDER_NAME_MAX_CHARS,
  INSERTS_MAX_FOLDERS
} from '../packages/shared/src/inserts.js';

const theme = (name: string, family = name): ClipTheme => ({
  id: `${family}/${name}`,
  name,
  family,
  about: `about ${name}`
});

/** A folder whose clips are named after their theme: `['Капсули', 3]` is three clips of it. */
function folder(
  name: string,
  themes: ClipTheme[],
  counts: readonly (readonly [string | null, number])[]
): ThemedFolder {
  const themeOf = new Map<string, string>();
  const clips = counts.flatMap(([of, count]) =>
    Array.from({ length: count }, (_, at) => {
      const key = `${name}:${of ?? '-'}:${at}`;
      const found = themes.find(entry => entry.name === of);
      if (found) themeOf.set(key, found.id);
      return key;
    })
  );
  return { name, themes, themeOf, clips };
}

const MEDICINE = [theme('Капсули', 'Ліки'), theme('Таблетки', 'Ліки'), theme('Море')];

describe('the themes of a folder as folders of the plan', () => {
  it('stand inside it, the close ones together, and know where to turn', () => {
    const { folderOf, pools } = themePools([
      folder('Вставки', MEDICINE, [
        ['Капсули', 2],
        ['Таблетки', 2],
        ['Море', 2],
        [null, 1]
      ])
    ]);
    expect(folderOf.get('Вставки:Капсули:0')).toBe('Вставки / Ліки / Капсули');
    expect(folderOf.get('Вставки:Море:1')).toBe('Вставки / Море');
    expect(folderOf.get('Вставки:-:0')).toBe('Вставки / Інше');
    expect(pools.find(pool => pool.name.endsWith('Капсули'))).toEqual({
      name: 'Вставки / Ліки / Капсули',
      about: 'about Капсули',
      family: 'Вставки / Ліки',
      inside: 'Вставки'
    });
    expect(pools.find(pool => pool.name.endsWith('Море'))).not.toHaveProperty('family');
  });

  it('leave a folder without themes as the person made it', () => {
    const one = themePools([
      folder('Лікарі', [theme('Лікар')], [['Лікар', 4]]),
      folder('Гори', [], [[null, 3]])
    ]);
    expect(new Set(one.folderOf.values())).toEqual(new Set(['Лікарі / Лікар', 'Гори']));
    expect(one.pools).toContainEqual({ name: 'Гори' });
  });

  it('keep their names when the clips of another theme move', () => {
    const named = (counts: readonly (readonly [string | null, number])[]) =>
      themePools([folder('Вставки', MEDICINE, counts)]).folderOf.get('Вставки:Капсули:0');
    const name = named([
      ['Капсули', 1],
      ['Таблетки', 1],
      ['Море', 1]
    ]);
    expect(name).toBe('Вставки / Ліки / Капсули');
    expect(named([['Капсули', 3]])).toBe(name);
    expect(
      named([
        ['Капсули', 1],
        [null, 2]
      ])
    ).toBe(name);
  });

  it('are joined with the closest ones when they are more than the plan reads', () => {
    const themes = Array.from({ length: 80 }, (_, at) => theme(`Тема ${at}`, `Родина ${at % 8}`));
    const counts = themes.map(({ name }, at) => [name, 1 + (at % 5)] as const);
    const { folderOf, pools } = themePools([folder('Смітник', themes, counts)]);
    expect(pools.length).toBeLessThanOrEqual(INSERTS_MAX_FOLDERS);
    expect(folderOf.size).toBe(counts.reduce((sum, [, count]) => sum + count, 0));
    // Joined whole: no pool stands inside another one.
    for (const pool of pools)
      for (const other of pools)
        if (other !== pool) expect(folderCovers(pool.name, other.name)).toBe(false);

    const alone = Array.from({ length: 80 }, (_, at) => theme(`Окрема ${at}`));
    const joined = themePools([
      folder(
        'Смітник',
        alone,
        alone.map(({ name }, at) => [name, 1 + at] as const)
      )
    ]);
    expect(joined.pools.length).toBeLessThanOrEqual(INSERTS_MAX_FOLDERS);
    // The smallest ones gave way.
    expect(joined.folderOf.get('Смітник:Окрема 0:0')).toBe('Смітник / Інше');
    expect(joined.folderOf.get('Смітник:Окрема 79:0')).toBe('Смітник / Окрема 79');
  });

  it('fit the length of a name, and their family still covers them', () => {
    const long = 'Дуже довга назва теки '.repeat(6).trim();
    const { folderOf, pools } = themePools([
      folder(long, MEDICINE, [
        ['Капсули', 1],
        ['Таблетки', 1],
        ['Море', 1]
      ]),
      folder(`${long} друга`, MEDICINE, [
        ['Капсули', 1],
        ['Море', 1]
      ])
    ]);
    expect(new Set(folderOf.values()).size).toBe(5);
    for (const { name, family, inside } of pools) {
      expect(name.length).toBeLessThanOrEqual(INSERTS_FOLDER_NAME_MAX_CHARS);
      expect(folderCovers(inside ?? '', name)).toBe(true);
      if (family) expect(folderCovers(family, name)).toBe(true);
    }
  });
});

describe('what the model says of clips', () => {
  const look = (shows: string) => ({
    shows,
    action: 'pours',
    subject: 'hand',
    tags: ['hand', 'pill'],
    text: '',
    sure: 0.9
  });

  it('is read clip by clip, and an answer without one of them is no answer', () => {
    const answer = {
      clips: [
        { n: 2, ...look('two') },
        { n: 1, ...look('one') }
      ]
    };
    expect(parseClipLooks(answer, 2).map(({ shows }) => shows)).toEqual(['one', 'two']);
    expect(() => parseClipLooks(answer, 3)).toThrow('CLIP_LOOK_MISSING');
  });

  it('gives new themes once, and sorts only into the ones there are', () => {
    const named = parseClipThemes(
      {
        families: [
          { family: 'Море', themes: [{ name: 'Море', about: 'waves' }] },
          { family: 'Природа', themes: [{ name: 'Гори', about: 'peaks' }] }
        ]
      },
      [theme('Море')]
    );
    expect(named.map(({ name }) => name)).toEqual(['Гори']);
    const answer = {
      clips: [
        { n: 1, theme: 0 },
        { n: 2, theme: 9 }
      ]
    };
    expect(parseClipSort(answer, 3, 1)).toEqual([0, null, null]);
  });

  it('costs one чарунка for every few clips, never nothing', () => {
    expect(clipLooksPrice(1)).toBe(1);
    expect(clipLooksPrice(CLIP_LOOKS_BATCH)).toBe(3);
    expect(clipLooksPrice(1000)).toBe(334);
  });
});

describe('what is known of a folder', () => {
  it('is read as it is kept, and a state it does not know is planned by the name', () => {
    const known = parseClipSights({
      folders: [
        {
          id: 'f1',
          auto: true,
          autoNew: false,
          autoLeft: 9,
          editable: true,
          themes: [{ id: 't1', name: 'Море', family: '', about: 'waves' }],
          clips: [
            { materialId: 'm1', contentId: 'c1', state: 'seen', theme: 't1', sorted: true },
            { materialId: 'm2', contentId: 'c2', state: 'dreaming', theme: null, sorted: false }
          ]
        }
      ]
    });
    expect(known?.[0].themes[0].family).toBe('Море');
    expect(known?.[0].editable).toBe(true);
    expect(known?.[0].clips.map(({ state }) => state)).toEqual(['seen', 'no_picture']);
    expect(parseClipSights({})).toBeNull();
  });
});

describe('the words of a look', () => {
  it('are cut between characters, so the database takes them', () => {
    const look = parseClipLook({ shows: `${'a'.repeat(159)}💊💊`, text: 'one\u0000two\ud83d' });
    expect(look?.shows).toBe(`${'a'.repeat(159)}💊`);
    expect(look?.text).toBe('one two');
  });
});
