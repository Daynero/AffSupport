import { describe, expect, it } from 'vitest';
import {
  folderCovers,
  INSERT_SHOWN_MAX_MS,
  INSERT_SHOWN_MIN_MS,
  poolFolders,
  seededRandom,
  writtenWord,
  type InsertClip,
  type InsertPlacement,
  type InsertTimingSettings,
  type InsertWord
} from '../packages/shared/src/inserts.js';
import { apportion, interleave } from '../packages/shared/src/inserts-mix.js';
import {
  cutInserts,
  insertsAnswerOf,
  insertsByRhythm,
  longestInsert,
  pickOpenings,
  speechPhrases,
  steadyTiming,
  type InsertsAnswer,
  type InsertsCut
} from '../packages/shared/src/inserts-plan.js';

/** The words of a text as they are spoken, a breath after each sentence. */
function spoken(text: string): InsertWord[] {
  let at = 300;
  return text.split(' ').map(word => {
    const startMs = at;
    const endMs = at + Math.max(140, word.length * 62);
    at = endMs + (/[.!?]$/u.test(word) ? 390 : /,$/u.test(word) ? 230 : 70);
    return { ...writtenWord(word)!, startMs, endMs };
  });
}

const clipsOf = (folder: string, count = 8): InsertClip[] =>
  Array.from({ length: count }, (_, i) => ({
    key: `${folder}/${i + 1}.mp4`,
    folder,
    durationMs: 5000 + i * 700
  }));

const TALK =
  'Привіт, друзі, сьогодні я розповім вам історію, яка змінила моє життя. ' +
  'Ще рік тому я заробляв копійки, гроші закінчувалися за тиждень до зарплати. ' +
  'Я рахував кожну гривню, відкладав монети у банку, і навіть хліб купував зі знижкою. ' +
  'А потім перші гроші прийшли вже за три дні, спочатку сто доларів, потім п’ятсот. ' +
  'Але спочатку про здоров’я. Лікар сказав пити воду і приймати ці таблетки щодня. ' +
  'І за два тижні я прокинувся без болю. Тисніть кнопку нижче, і почніть вже сьогодні.';
const words = spoken(TALK);
const durationMs = words[words.length - 1].endMs + 900;
const phrases = speechPhrases(words);
/** Money from the second sentence to the fourth, medicine in the fifth and the sixth. */
const aboutOf = (text: string) =>
  /копій|грош|гривн|монет|хліб|долар|п’ятсот/u.test(text)
    ? 'Гроші'
    : /здоров|лікар|таблет|болю/iu.test(text)
      ? 'Ліки'
      : null;
const answerOf = (extra: Partial<Parameters<typeof insertsAnswerOf>[0]> = {}): InsertsAnswer =>
  insertsAnswerOf(
    {
      parts: phrases.map(({ index, text }) => {
        const folder = aboutOf(text);
        const kind = folder ? 'theme' : 'fill';
        return { first: index, last: index, folder: folder ?? 'Місто', kind };
      }),
      wish: [],
      without: [],
      ...extra
    },
    phrases,
    durationMs
  );

const library = ['Гроші', 'Ліки', 'Місто'].flatMap(folder => clipsOf(folder));
const CUT: InsertsCut = {
  answer: answerOf(),
  words,
  durationMs,
  clips: library,
  timing: { mode: 'fixed', everySeconds: 6, leadInSeconds: 3 },
  zoom: 'combo',
  at: 7,
  history: []
};
const cut = (change: Partial<InsertsCut> = {}, hooks: Parameters<typeof cutInserts>[1] = [null]) =>
  cutInserts({ ...CUT, ...change }, hooks);
const lengthOf = ({ startMs, endMs }: { startMs: number; endMs: number }) => endMs - startMs;

/** What every montage must keep, whatever it was made of. */
function broken(
  placements: readonly InsertPlacement[],
  { openMs, durationMs: total, clips }: { openMs: number; durationMs: number; clips: InsertClip[] }
): string | null {
  let seenTo = openMs;
  for (const insert of placements) {
    const gap = insert.startMs - seenTo;
    if (gap < 0) return 'inserts overlap';
    if (gap > 0 && gap < INSERT_SHOWN_MIN_MS) return `the video blinks for ${gap} ms`;
    const length = lengthOf(insert);
    if (length < INSERT_SHOWN_MIN_MS || length > INSERT_SHOWN_MAX_MS)
      return `an insert of ${length} ms`;
    const clip = clips.find(entry => entry.key === insert.clipKey);
    if (!clip || insert.clipOffsetMs + length > clip.durationMs) return 'a clip past its end';
    seenTo = insert.endMs;
  }
  const rest = total - seenTo;
  return placements.length && rest > 0 && rest < INSERT_SHOWN_MIN_MS
    ? `the video blinks for ${rest} ms at the end`
    : null;
}

describe('the phrases of a voiceover', () => {
  it('end where a sentence or a part of one does, and follow one another', () => {
    expect(phrases[0]).toMatchObject({ index: 0, startMs: 0 });
    expect(phrases.map(phrase => phrase.text).join(' ')).toBe(TALK);
    for (const [at, phrase] of phrases.entries()) {
      expect(phrase.text).toMatch(/[.,!?]$/u);
      if (at > 0) expect(phrase.startMs).toBe(phrases[at - 1].endMs);
    }
  });

  it('leave a long silence to nobody, and are never more than asked for', () => {
    const late = words.map(word => ({
      ...word,
      startMs: word.startMs + 5000,
      endMs: word.endMs + 5000
    }));
    expect(speechPhrases(late)[0].startMs).toBe(5100);
    const few = speechPhrases(words, 5);
    expect(few.length).toBeLessThanOrEqual(5);
    expect(few.map(phrase => phrase.text).join(' ')).toBe(TALK);
    expect(speechPhrases([])).toEqual([]);
  });
});

describe('a rhythm', () => {
  it('is brought inside the rules, also one saved before they were made', () => {
    expect(steadyTiming({ mode: 'random', everySeconds: 1, leadInSeconds: 1 })).toEqual({
      mode: 'fixed',
      everySeconds: 4,
      leadInSeconds: 3
    });
    expect(steadyTiming({ mode: 'full', everySeconds: 20, leadInSeconds: 0 })).toEqual({
      mode: 'full',
      everySeconds: 7,
      leadInSeconds: 0
    });
    expect(steadyTiming(null)).toEqual({ mode: 'fixed', everySeconds: 6, leadInSeconds: 3 });
  });

  it('brings inserts about as often as it says where the words name nothing', () => {
    const long = spoken(Array.from({ length: 8 }, () => TALK).join(' '));
    const total = long[long.length - 1].endMs;
    const laid = (timing: Partial<InsertTimingSettings>) =>
      insertsByRhythm({
        words: long,
        durationMs: total,
        timing: { ...CUT.timing, leadInSeconds: 0, ...timing },
        openMs: 0,
        longestFillMs: INSERT_SHOWN_MAX_MS
      });
    for (const everySeconds of [5, 8, 10, 20]) {
      const often = total / laid({ everySeconds }).length / 1000;
      expect(Math.abs(often - everySeconds)).toBeLessThan(everySeconds * 0.2);
    }
    // Quicker than an insert and the speaker can take turns: two in a row, then the speaker.
    const quick = laid({ everySeconds: 5 });
    expect(quick.some((insert, at) => insert.startMs === quick[at - 1]?.endMs)).toBe(true);
    expect(quick.some((insert, at) => at > 0 && insert.startMs > quick[at - 1].endMs)).toBe(true);
    // Without pauses the speaker is not seen at all.
    const full = laid({ mode: 'full', everySeconds: 5 });
    expect(full.reduce((sum, insert) => sum + lengthOf(insert), 0)).toBe(total);
  });

  it('has no insert where the video or every clip is too short for one', () => {
    expect(cut({ durationMs: 5000, words: words.filter(word => word.endMs < 5000) })).toEqual([[]]);
    const short = library.map(clip => ({ ...clip, durationMs: 2000 }));
    expect(longestInsert(short)).toBe(0);
    expect(cut({ clips: short })).toEqual([[]]);
  });
});

describe('inserts under the words', () => {
  const told = (folder: string) => {
    const about = phrases.filter(phrase => aboutOf(phrase.text) === folder);
    return { startMs: about[0].startMs, endMs: about[about.length - 1].endMs };
  };

  it('keep what is talked about on screen for as long as it is, in pieces of their own lengths', () => {
    const money = told('Гроші');
    expect(lengthOf(money)).toBeGreaterThan(15_000);
    const [inserts] = cut();
    const shown = inserts.filter(insert => insert.folder === 'Гроші');
    expect(shown.length).toBeGreaterThanOrEqual(3);
    expect(new Set(shown.map(insert => insert.clipKey)).size).toBe(shown.length);
    expect(new Set(shown.map(lengthOf)).size).toBeGreaterThan(1);
    // One after another, from the first word of it to the last.
    for (const [at, insert] of shown.entries())
      if (at > 0) expect(insert.startMs).toBe(shown[at - 1].endMs);
    expect(Math.abs(shown[0].startMs - money.startMs)).toBeLessThan(700);
    expect(Math.abs(shown[shown.length - 1].endMs - money.endMs)).toBeLessThan(3000);
    expect(shown.every(insert => insert.kind === 'theme')).toBe(true);
  });

  it('show a folder only under its own words', () => {
    const [inserts] = cut({ timing: { ...CUT.timing, mode: 'full', leadInSeconds: 0 } });
    for (const insert of inserts) {
      const middle = (insert.startMs + insert.endMs) / 2;
      const said = phrases.find(phrase => phrase.startMs <= middle && phrase.endMs > middle);
      const about = said && aboutOf(said.text);
      if (about) expect(insert.folder).toBe(about);
    }
  });

  it('draw on every folder that shows the same, the best one first, before any clip repeats', () => {
    const few = [...clipsOf('Гроші', 2), ...clipsOf('Картки', 9), ...clipsOf('Місто')];
    const money = answerOf().themes.map(theme =>
      theme.folder === 'Гроші'
        ? { ...theme, also: ['Картки'] }
        : { ...theme, kind: 'fill' as const }
    );
    const [inserts] = cut({ answer: { ...answerOf(), themes: money }, clips: few });
    const shown = inserts.filter(insert => insert.kind === 'theme');
    expect(shown.length).toBeGreaterThan(2);
    expect(new Set(shown.map(insert => insert.clipKey)).size).toBe(shown.length);
    expect(shown[0].clipKey).toMatch(/^Гроші/u);
    expect(shown.some(insert => insert.clipKey.startsWith('Картки'))).toBe(true);
    // Another clip is asked for from the same folders.
    for (const insert of shown) expect(poolFolders(insert)).toEqual(['Гроші', 'Картки']);
  });

  it('let the speaker back once in a long talk, and not where it costs a subject its picture', () => {
    // Forty seconds in which something is always shown, the third subject for three of them.
    const ends = [0, 15_000, 24_000, 27_000, 40_000];
    const talk = Array.from({ length: 100 }, (_, at): InsertWord => {
      return { text: `w${at}`, startMs: at * 400, endMs: at * 400 + 400 };
    });
    const themes = ['Гроші', 'Ліки', 'Місто', 'Гроші'].map((folder, at) => ({
      startMs: ends[at],
      endMs: ends[at + 1],
      folder,
      kind: 'theme' as const
    }));
    for (const everySeconds of [5, 6, 8])
      for (const inserts of cut(
        {
          answer: { themes, wish: [], without: [] },
          words: talk,
          durationMs: 40_000,
          timing: { mode: 'fixed', everySeconds, leadInSeconds: 0 }
        },
        [null, null, null]
      )) {
        const shown = inserts.reduce((sum, insert) => sum + lengthOf(insert), 0);
        expect(40_000 - shown).toBeLessThan(4500);
        expect(inserts.some(insert => insert.folder === 'Місто')).toBe(true);
      }
  });

  it('stand by the rhythm where the folders only come near the words, and show those', () => {
    const near = answerOf();
    const themes = near.themes.map(theme => ({
      ...theme,
      kind: theme.kind === 'theme' ? ('near' as const) : theme.kind
    }));
    const [inserts] = cut({
      answer: { ...near, themes },
      timing: { ...CUT.timing, everySeconds: 10 }
    });
    expect(inserts.every(insert => insert.kind === 'fill')).toBe(true);
    expect(inserts.some(insert => insert.folder === 'Гроші')).toBe(true);
    for (const [at, insert] of inserts.entries())
      if (at > 0) expect(insert.startMs - inserts[at - 1].endMs).toBeGreaterThanOrEqual(3000);
  });

  it('leave the speaker more of the time when the rhythm is slow', () => {
    const shown = (everySeconds: number) =>
      cut({ timing: { ...CUT.timing, everySeconds } })[0].reduce(
        (sum, insert) => sum + lengthOf(insert),
        0
      );
    expect(shown(20)).toBeLessThan(shown(6) * 0.75);
  });

  it('are cut anew from the same answer, the same way every time', () => {
    expect(cut()).toEqual(cut());
    const other = cut({ timing: { ...CUT.timing, everySeconds: 15 } });
    expect(other).not.toEqual(cut());
  });
});

describe('the wish', () => {
  it('shows what it puts at the start, sooner than the rhythm would', () => {
    const answer = answerOf({
      parts: [
        { first: 0, last: 0, folder: 'Місто', kind: 'placed' },
        { first: 1, last: phrases.length - 1, folder: '', kind: 'fill' }
      ]
    });
    const [inserts] = cut({ answer });
    expect(inserts[0]).toMatchObject({ startMs: 0, folder: 'Місто', kind: 'wish' });
  });

  it('never shows a folder where it keeps it out, whatever else is said', () => {
    const last = phrases.length - 1;
    const full = { ...CUT.timing, mode: 'full' as const, leadInSeconds: 0 };
    const never = answerOf({
      wish: [{ folder: 'Гроші', share: 1 }],
      without: [{ folder: 'Гроші', first: 0, last }]
    });
    for (const timing of [CUT.timing, full])
      expect(cut({ answer: never, timing })[0].some(insert => insert.folder === 'Гроші')).toBe(
        false
      );
    const later = answerOf({ without: [{ folder: 'Місто', first: 0, last: 3 }] });
    for (const insert of cut({ answer: later, timing: full })[0])
      if (insert.startMs < phrases[3].endMs) expect(insert.folder).not.toBe('Місто');
  });

  it('shares what comes by the rhythm in exactly its proportions', () => {
    const long = spoken(Array.from({ length: 6 }, () => TALK).join(' '));
    const answer: InsertsAnswer = {
      themes: [],
      wish: [
        { folder: 'Гроші', share: 70 },
        { folder: 'Місто', share: 30 }
      ],
      without: []
    };
    const [inserts] = cut({ answer, words: long, durationMs: long[long.length - 1].endMs });
    const money = inserts.filter(insert => insert.folder === 'Гроші').length;
    expect([money, inserts.length - money]).toEqual(apportion([70, 30], inserts.length));
    expect(inserts.every(insert => insert.kind === 'wish')).toBe(true);
    const mixed = interleave([
      { value: 'a', count: 7 },
      { value: 'b', count: 3 }
    ]);
    expect(mixed.join('')).toBe('abaaabaaba');
    expect(apportion([70, 30], 10)).toEqual([7, 3]);
    expect(apportion([1, 1, 1], 10).reduce((a, b) => a + b, 0)).toBe(10);
  });
});

describe('the variations', () => {
  it('cut the same talk differently and from other clips', () => {
    const [first, second] = cut({}, [null, null]);
    expect(second.map(lengthOf)).not.toEqual(first.map(lengthOf));
    const used = new Set(first.map(insert => insert.clipKey));
    expect(second.filter(insert => used.has(insert.clipKey)).length).toBeLessThan(first.length / 2);
  });

  it('begin after their hook, whose clip comes back only when there is nothing else to show', () => {
    const hook = { clipKey: 'Гроші/1.mp4', offsetMs: 0, durationMs: 4500 };
    const money = (count: number) =>
      cut({ clips: [...clipsOf('Гроші', count), ...clipsOf('Ліки')] }, [hook])[0]
        .filter(insert => insert.folder === 'Гроші')
        .map(insert => insert.clipKey);
    const [inserts] = cut({}, [hook]);
    expect(inserts[0].startMs).toBeGreaterThanOrEqual(7500);
    expect(money(8)).not.toContain(hook.clipKey);
    // Of two clips the one that opened the video is seen again sooner than one twice in a row.
    const shown = money(2);
    expect(shown.length).toBeGreaterThan(1);
    expect(shown[0]).not.toBe(hook.clipKey);
    for (const [at, key] of shown.entries()) if (at > 0) expect(key).not.toBe(shown[at - 1]);
  });
});

describe('nothing on the picture blinks', () => {
  it('whatever the words, the answer, the clips, the rhythm and the hook are', () => {
    const folders = ['А', 'Б', 'В / Г', 'В / Д'];
    for (let n = 1; n <= 250; n += 1) {
      const random = seededRandom(n * 31);
      const one = <T>(list: readonly T[]) => list[Math.floor(random() * list.length)];
      let at = random() * 4000;
      const talk = Array.from({ length: Math.floor(random() * 200) }, (_, i): InsertWord => {
        const startMs = Math.round(at);
        const endMs = Math.round(at + 60 + random() * 900);
        at = endMs + (random() < 0.04 ? random() * 9000 : random() * 260);
        return { text: `w${i}`, ...(random() < 0.15 ? { after: '.' } : {}), startMs, endMs };
      });
      const total = Math.round(Math.max(500, (talk.at(-1)?.endMs ?? 0) + random() * 5000));
      const said = speechPhrases(talk);
      const answer = insertsAnswerOf(
        {
          parts: said.map(({ index }) => ({
            first: index,
            last: index,
            folder: one([...folders, 'В', '']),
            ...(random() < 0.3 ? { also: [one(folders)] } : {}),
            kind: one(['theme', 'theme', 'placed', 'near', 'fill'] as const)
          })),
          wish: random() < 0.4 ? [{ folder: 'В', share: 1 }] : [],
          without:
            said.length && random() < 0.4
              ? [{ folder: one(folders), first: 0, last: Math.floor(random() * said.length) }]
              : []
        },
        said,
        total
      );
      const clips = folders.flatMap(folder =>
        Array.from({ length: Math.floor(random() * 5) }, (_, i) => ({
          key: `${folder}/${i}`,
          folder,
          durationMs: Math.round(800 + random() * 12_000)
        }))
      );
      const opens = Math.min(total, 500 + random() * 8000);
      const hooks = [null, { clipKey: 'А/0', offsetMs: 0, durationMs: opens }];
      const made = cutInserts(
        {
          answer,
          words: talk,
          durationMs: total,
          clips,
          timing: {
            mode: one(['full', 'fixed'] as const),
            everySeconds: random() * 30,
            leadInSeconds: random() * 10
          },
          zoom: 'combo',
          at: n,
          history: []
        },
        hooks
      );
      for (const [variation, inserts] of made.entries()) {
        const openMs = hooks[variation]?.durationMs ?? 0;
        expect([n, broken(inserts, { openMs, durationMs: total, clips })]).toEqual([n, null]);
        for (const insert of inserts) {
          const { folder } = clips.find(clip => clip.key === insert.clipKey)!;
          const out = answer.without.some(
            entry =>
              folderCovers(entry.folder, folder) &&
              entry.startMs < insert.endMs &&
              entry.endMs > insert.startMs
          );
          expect([n, out]).toEqual([n, false]);
        }
      }
    }
  }, 30_000);
});

describe('what opens the video and plays under it', () => {
  const input: Parameters<typeof pickOpenings>[0] = {
    hooks: clipsOf('хуки', 3),
    hookSeconds: 4,
    music: clipsOf('музика', 2),
    durationMs: 60_000,
    variations: 2,
    at: 1,
    history: []
  };

  it('is another hook and another track for every variation while the folders have them', () => {
    const made = pickOpenings({ ...input, variations: 3 });
    expect(new Set(made.map(opening => opening.hook?.clipKey)).size).toBe(3);
    expect(new Set(made.slice(0, 2).map(opening => opening.music?.clipKey)).size).toBe(2);
    expect(made.every(opening => opening.hook?.durationMs === 4000)).toBe(true);
    expect(pickOpenings({ ...input, hooks: [], music: [] })).toEqual([
      { hook: null, music: null },
      { hook: null, music: null }
    ]);
  });

  it('stays what stands on the timeline while its folder still has it', () => {
    const hook = { clipKey: 'хуки/3.mp4', offsetMs: 1234, durationMs: 2500 };
    const music = { clipKey: 'музика/2.mp4', offsetMs: 777 };
    const [kept, next] = pickOpenings({ ...input, standing: [{ hook, music }] });
    expect(kept).toEqual({ hook, music });
    expect(next.hook?.clipKey).not.toBe(hook.clipKey);
    const gone = { hook: { ...hook, clipKey: 'gone' }, music: { ...music, clipKey: 'gone' } };
    const [picked] = pickOpenings({ ...input, standing: [gone] });
    expect(picked.hook).toMatchObject({ clipKey: expect.stringMatching(/^хуки/u), offsetMs: 0 });
    expect(picked.music?.clipKey).toMatch(/^музика/u);
  });

  it('starts a hook where its note says, and ends it with its clip', () => {
    const clip = { key: 'a', folder: 'хуки', durationMs: 6000, hints: { startMs: 2500 } };
    const [made] = pickOpenings({ ...input, hooks: [clip], hookSeconds: 10 });
    expect(made.hook).toEqual({ clipKey: 'a', offsetMs: 2500, durationMs: 3500 });
    // One too short to be seen opens the video only when there is no other.
    const short = { key: 'b', folder: 'хуки', durationMs: 1200 };
    const opens = (hooks: InsertClip[]) => pickOpenings({ ...input, hooks })[0].hook?.clipKey;
    expect(opens([short, clip])).toBe('a');
    expect(opens([short])).toBe('b');
  });
});
