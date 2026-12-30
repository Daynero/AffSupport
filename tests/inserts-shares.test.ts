import { describe, expect, it } from 'vitest';
import {
  cutInserts,
  insertShares,
  reshareInserts,
  tallyShares,
  type InsertClip,
  type InsertPlacement,
  type InsertsAnswer,
  type InsertsCut,
  type InsertShare,
  type InsertWord,
  type PhraseTheme
} from '../packages/shared/src/index.js';

const clipsOf = (folder: string, count = 12, seconds = 8): InsertClip[] =>
  Array.from({ length: count }, (_, at) => ({
    key: `${folder}/${at + 1}.mp4`,
    folder,
    durationMs: seconds * 1000 + at * 100
  }));
const FOLDERS = ['Гори', 'Море', 'Місто'];
const clips = FOLDERS.flatMap(folder => clipsOf(folder));
const city = (share: number | null): InsertShare => ({ folders: ['Місто'], share });

/** Phrases of three seconds, each about what is given; '-' for one no folder shows. */
const talk = (...about: string[]): PhraseTheme[] =>
  about.map((said, at) => {
    const [folder, kind = 'theme'] = said.split(':');
    const none = folder === '-';
    return {
      startMs: at * 3000,
      endMs: (at + 1) * 3000,
      folder: none ? '' : folder,
      kind: none ? 'fill' : (kind as PhraseTheme['kind']),
      about: `про ${at}`
    };
  });
const wordsOf = (texts: readonly string[]): InsertWord[] =>
  texts.map((text, at) => ({ text, startMs: at * 3000 + 200, endMs: at * 3000 + 2800 }));

const nothing: InsertsAnswer = { themes: [], wish: [], without: [] };
const cutOf = (themes: PhraseTheme[], change: Partial<InsertsCut> = {}): InsertsCut => ({
  answer: { themes, wish: [], without: [] },
  words: wordsOf(themes.map(() => 'слово')),
  durationMs: themes.length * 3000,
  clips,
  timing: { mode: 'fixed', everySeconds: 5, leadInSeconds: 0 },
  zoom: 'none',
  at: 1,
  history: [],
  fixed: themes.map(({ startMs, endMs }) => ({ startMs, endMs })),
  ...change
});
const folderOf = (item: Pick<InsertPlacement, 'clipKey'>) => item.clipKey.split('/')[0];
const lay = (cut: InsertsCut) => cutInserts(cut, [null])[0];
const count = (laid: readonly InsertPlacement[], folder = 'Місто') =>
  laid.filter(item => folderOf(item) === folder).length;

const TWELVE = talk(
  'Гори',
  'Гори',
  'Море',
  '-',
  'Море',
  'Гори',
  '-',
  'Море',
  'Місто',
  'Гори',
  '-',
  'Море'
);

describe('a share of the wish', () => {
  it('is of all the inserts, also where the words name another folder', () => {
    const laid = lay(cutOf(TWELVE, { shares: [city(0.5)] }));
    expect(laid).toHaveLength(12);
    expect(count(laid)).toBe(6);
    // The words about it and the places the words leave come first.
    for (const at of [3, 6, 8, 10]) expect(folderOf(laid[at])).toBe('Місто');
  });

  it('is of all the inserts by the rhythm too', () => {
    for (const mode of ['fixed', 'full', 'auto'] as const)
      for (const share of [0.25, 0.5, 0.75]) {
        const laid = lay(
          cutOf(TWELVE, {
            fixed: undefined,
            timing: { mode, everySeconds: 5, leadInSeconds: 0 },
            shares: [city(share)]
          })
        );
        expect(count(laid)).toBe(Math.round(laid.length * share));
      }
  });

  it('shows none of a folder at 0 %, and no more of it than was asked', () => {
    const themes = talk('Місто', 'Місто', 'Місто', 'Місто', 'Гори');
    expect(count(lay(cutOf(themes, { shares: [city(0)] })))).toBe(0);
    expect(count(lay(cutOf(themes, { shares: [city(0.4)] })))).toBe(2);
  });

  it('keeps several shares together', () => {
    const laid = lay(cutOf(TWELVE, { shares: [city(0.5), { folders: ['Море'], share: 0.25 }] }));
    expect([count(laid), count(laid, 'Море'), count(laid, 'Гори')]).toEqual([6, 3, 3]);
  });

  it('works with no answer at all, in the free fill', () => {
    const laid = lay(cutOf(TWELVE, { answer: nothing, shares: [city(0.5)] }));
    expect(count(laid)).toBe(6);
    expect(laid.filter(item => folderOf(item) === 'Місто').every(i => i.match === 'wish')).toBe(
      true
    );
    expect(laid.filter(item => folderOf(item) !== 'Місто').some(i => i.match)).toBe(false);
  });

  it('counts the inserts of the person, and lays the others around them', () => {
    const own = [0, 1].map(at => ({
      startMs: at * 3000,
      endMs: (at + 1) * 3000,
      folder: 'Місто',
      clipKey: `Місто/${at + 1}.mp4`,
      clipOffsetMs: 0
    }));
    const laid = lay(cutOf(TWELVE, { shares: [city(0.5)], own: [own] }));
    expect(laid).toHaveLength(10);
    expect(count(laid)).toBe(4);
    expect(laid.some(item => own.some(mine => mine.clipKey === item.clipKey))).toBe(false);
  });

  it('shows no clip twice to reach the number, and says that there are too few', () => {
    const few = [...clipsOf('Гори'), ...clipsOf('Море'), ...clipsOf('Місто', 4)];
    const laid = lay(cutOf(talk(...TWELVE.map(() => '-')), { clips: few, shares: [city(0.5)] }));
    expect(count(laid)).toBe(4);
    expect(tallyShares([city(0.5)], laid, few)).toEqual([
      { ...city(0.5), count: 4, wanted: 6, total: 12, short: true, clips: 4 }
    ]);
    // Laid before the share was asked for: the four are still to be had.
    const none = laid.filter(({ folder }) => folder !== city(0.5).folders[0]);
    expect(tallyShares([city(0.5)], none, few)[0]).toMatchObject({ count: 0, short: false });
    const gone = few.filter(({ folder }) => folder !== city(0.5).folders[0]);
    expect(tallyShares([city(0.5)], none, gone)[0]).toMatchObject({ count: 0, short: true });
  });

  it('gives more of a folder when no number is said', () => {
    const before = count(lay(cutOf(TWELVE)));
    const more = count(lay(cutOf(TWELVE, { shares: [city(null)] })));
    expect(more).toBeGreaterThanOrEqual(before + 2);
    expect(more).toBeLessThan(9);
  });
});

describe('the shares the AI read', () => {
  it('are of all the inserts when it says whether they are exact', () => {
    const answer = (exact?: boolean): InsertsAnswer => ({
      themes: TWELVE,
      wish: [{ folder: 'Місто', share: 0.5, ...(exact === undefined ? {} : { exact }) }],
      without: []
    });
    expect(count(lay(cutOf(TWELVE, { answer: answer(true) })))).toBe(6);
    expect(count(lay(cutOf(TWELVE, { answer: answer(false) })))).toBeGreaterThanOrEqual(3);
    // An answer of before shares out what the words leave: three places, and the one about it.
    expect(count(lay(cutOf(TWELVE, { answer: answer() })))).toBe(4);
  });

  it('give way to what was read without it', () => {
    const wish = [
      { folder: 'Місто', share: 1, exact: true },
      { folder: 'Море', share: 1, exact: false }
    ];
    expect(insertShares({ wish }, [city(0.3)])).toEqual([
      city(0.3),
      { folders: ['Море'], share: null }
    ]);
    const mix = [
      { folder: 'Місто', share: 70, exact: true },
      { folder: 'Море', share: 30, exact: true }
    ];
    expect(insertShares({ wish: mix }).map(({ share }) => share)).toEqual([0.7, 0.3]);
  });
});

describe('why a clip is where it is', () => {
  it('is kept with every insert the words were compared for', () => {
    const themes = talk('Гори', '-', 'Море:near', 'Місто:placed');
    const [words, none, near, placed] = lay(cutOf(themes));
    expect(words).toMatchObject({ match: 'words' });
    expect(words).not.toHaveProperty('about');
    expect(none).toMatchObject({ match: 'none', about: 'про 1' });
    expect(near).toMatchObject({ match: 'near', about: 'про 2' });
    expect(placed).toMatchObject({ match: 'wish' });
  });

  it('does not say that no folder shows the words when its share is full', () => {
    const laid = lay(
      cutOf(talk('Гори', 'Гори', 'Гори', 'Гори'), { shares: [{ folders: ['Гори'], share: 0.25 }] })
    );
    const others = laid.filter(({ match }) => match === 'none');
    expect(others).toHaveLength(3);
    for (const item of others) expect(item).not.toHaveProperty('about');
  });

  it('is the wish for a share, unless the words are about it too', () => {
    const laid = lay(cutOf(talk('Гори', '-', 'Місто'), { shares: [city(0.67)] }));
    expect(laid.map(item => item.match)).toEqual(['words', 'wish', 'words']);
  });
});

describe('a place the words leave free', () => {
  const folders = ['Геморой / побут', 'Природа', 'Їжа'];
  const home = folders.flatMap(folder => clipsOf(folder));
  const texts = ['він пішов', 'подзвоніть зараз', 'на нашому сайті', 'ціна 5 €', 'і все', 'так'];
  const free = (change: Partial<InsertsCut> = {}) =>
    lay(
      cutOf(talk(...texts.map(() => '-')), {
        clips: home,
        words: wordsOf(texts),
        answer: nothing,
        ...change
      })
    ).map(item => item.folder);

  it('has no body and no illness under a phone, a site or a price while there is another', () => {
    const laid = free();
    for (const at of [1, 2, 3]) expect(laid[at]).not.toBe(folders[0]);
    expect(laid).toContain(folders[0]);
    expect(free({ clips: clipsOf(folders[0]) })).toEqual(texts.map(() => folders[0]));
  });

  it('never shows a folder twice in a row while there are three', () => {
    const laid = free();
    for (let at = 1; at < laid.length; at += 1) expect(laid[at]).not.toBe(laid[at - 1]);
  });

  it('does not take what the AI would show there against that either', () => {
    const themes = talk(...texts.map(() => '-')).map(theme => ({ ...theme, folder: folders[0] }));
    const laid = free({ answer: { themes, wish: [], without: [] } });
    for (const at of [1, 2, 3]) expect(laid[at]).not.toBe(folders[0]);
    expect(laid[0]).toBe(folders[0]);
  });
});

describe('a folder the wish keeps out', () => {
  const themes = [...TWELVE].map(theme => ({ ...theme, also: ['Місто'] }));
  const without = [{ folder: 'Місто', startMs: 0, endMs: 36_000 }];
  const answer: InsertsAnswer = { themes, wish: [], without };

  it('is on no place: not under its own words, in turn, or as other clips', () => {
    for (const fixed of [cutOf(TWELVE).fixed, undefined])
      for (const at of [1, 2, 3, 4, 5]) {
        const laid = lay(cutOf(TWELVE, { answer, fixed, at }));
        expect(laid.length).toBeGreaterThan(0);
        expect(count(laid)).toBe(0);
        const avoid = new Set(laid.map(item => item.clipKey));
        const other = lay(cutOf(TWELVE, { answer, fixed, at: at + 10, avoid }));
        expect(count(other)).toBe(0);
      }
  });

  it('gets none from the share of another folder, nor from one of its own', () => {
    for (const shares of [[{ folders: ['Море'], share: 0.5 }], [city(0.5)]]) {
      expect(count(lay(cutOf(TWELVE, { answer, shares })))).toBe(0);
      const before = lay(cutOf(TWELVE, { answer }));
      const cut = cutOf(TWELVE, { answer, shares });
      expect(count([...reshareInserts(cut, [{ hook: null, placements: before }])[0]])).toBe(0);
    }
  });
});

describe('the shares on a montage that stands', () => {
  const before = lay(cutOf(TWELVE));
  const again = (
    placements: readonly InsertPlacement[],
    shares: InsertShare[],
    change: Partial<InsertsCut> = {}
  ) => {
    const cut = cutOf(TWELVE, { shares, ...change });
    return reshareInserts(cut, [{ hook: null, placements }])[0];
  };

  it('change only the places that go to another folder', () => {
    const after = again(before, [city(0.5)]);
    expect(count(after)).toBe(6);
    const same = after.filter((item, at) => item.clipKey === before[at].clipKey);
    expect(same).toHaveLength(12 - (6 - count(before)));
    after.forEach((item, at) => {
      const { slotIndex, startMs, endMs } = before[at];
      expect(item).toMatchObject({ slotIndex, startMs, endMs });
    });
    expect(new Set(after.map(item => item.clipKey)).size).toBe(12);
  });

  it('are the same montage when nothing is asked, or it is so already', () => {
    expect(again(before, [])).toBe(before);
    const half = again(before, [city(0.5)]);
    expect(again(half, [city(0.5)])).toBe(half);
  });

  it('give the places back to the words when the wish asks for less', () => {
    const half = again(before, [city(0.5)]);
    const less = again(half, [city(0.25)]);
    expect(count(less)).toBe(3);
    const none = again(half, []);
    none.forEach((item, at) => {
      if (TWELVE[at].folder) expect(folderOf(item)).toBe(TWELVE[at].folder);
    });
  });

  it('leave what the person chose', () => {
    const own = before.map((item, at) => (at < 6 ? { ...item, byHand: true as const } : item));
    const after = again(own, [city(0.5)]);
    expect(after.slice(0, 6)).toEqual(own.slice(0, 6));
    expect(count(after)).toBe(6);
  });

  it('follow the free fill too', () => {
    const filled = lay(cutOf(TWELVE, { answer: nothing }));
    const after = again(filled, [city(0.75)], { answer: nothing });
    expect(count(after)).toBe(9);
    expect(after.filter((item, at) => item === filled[at]).length).toBeGreaterThan(0);
  });
});
