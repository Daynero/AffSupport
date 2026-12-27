import { readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  captionLines,
  heardLanguage,
  readableParts,
  readShadowAnswer,
  readShadowAsk,
  shadowAsk,
  shadowAskPrice,
  shadowCueAt,
  shadowCues,
  speechSentences,
  translationPrice,
  type InsertWord
} from '@video-compressor/shared';

/** Words said evenly from `startMs` to `endMs`; a mark at the end of one is its `after`. */
function say(text: string, startMs: number, endMs: number): InsertWord[] {
  const words = text.split(' ');
  const each = (endMs - startMs) / words.length;
  return words.map((word, at) => {
    const [, letters, after] = /^(.*?)([.,!?]*)$/u.exec(word)!;
    return {
      text: letters!,
      startMs: Math.round(startMs + each * at),
      endMs: Math.round(startMs + each * (at + 1)),
      ...(after ? { after } : {})
    };
  });
}

const speech = [
  ...say('Merhaba sevgili dostlar.', 0, 1_500),
  ...say('Bugün size bir ürün göstereceğim.', 1_600, 4_000),
  ...say('Çok iyi, gerçekten.', 6_000, 8_000)
];
const texts = (words = speech, fixes?: Parameters<typeof speechSentences>[1]) =>
  speechSentences(words, fixes).map(sentence => sentence.text);

describe('the speech as sentences', () => {
  it('puts the words together with their marks, from the first word to the last', () => {
    expect(speechSentences(speech)).toEqual([
      { startMs: 0, endMs: 1_500, text: 'Merhaba sevgili dostlar.' },
      { startMs: 1_600, endMs: 4_000, text: 'Bugün size bir ürün göstereceğim.' },
      { startMs: 6_000, endMs: 8_000, text: 'Çok iyi, gerçekten.' }
    ]);
    expect(speechSentences([])).toEqual([]);
  });

  it('takes what the person wrote over a line and keeps the other sentences as they were', () => {
    expect(texts(speech, [{ startMs: 0, endMs: 1_500, text: 'Merhaba canlar' }])).toEqual([
      'Merhaba canlar.',
      ...texts().slice(1)
    ]);
  });

  it('changes no other sentence, in speech nobody put a full stop in either', () => {
    const endless = Array.from({ length: 300 }, (_, at) => ({
      text: `kelime${at}`,
      startMs: at * 300,
      endMs: at * 300 + 290
    }));
    const before = texts(endless);
    expect(before.length).toBeGreaterThan(5);
    for (const line of captionLines(endless).slice(0, 40)) {
      const fix = {
        startMs: line[0]!.startMs,
        endMs: line.at(-1)!.endMs,
        text: 'bir iki üç dört beş altı yedi sekiz dokuz on'
      };
      const after = texts(endless, [fix]);
      // Two when the line stood over the end of one: its words are said with the first.
      const changed = after.filter(text => !before.includes(text));
      expect(changed.length).toBeGreaterThan(0);
      expect(changed.length).toBeLessThanOrEqual(2);
      expect(before.filter(text => !after.includes(text)).length).toBeLessThanOrEqual(2);
    }
  });

  it('ends a sentence at the marks of other scripts too', () => {
    const hindi = [
      { text: 'नमस्ते', startMs: 0, endMs: 1_300, after: '।' },
      { text: 'दोस्तों', startMs: 1_400, endMs: 2_800, after: '।' }
    ];
    expect(texts(hindi)).toEqual(['नमस्ते।', 'दोस्तों।']);
  });

  it('still says what was taken off the screen', () => {
    expect(texts(speech, [{ startMs: 0, endMs: 1_500, text: '' }])).toEqual(texts());
  });

  it('ends a sentence at a long pause, and one that nobody ended at a readable size', () => {
    expect(texts([...say('bir iki', 0, 1_000), ...say('üç dört', 2_500, 3_500)])).toEqual([
      'bir iki',
      'üç dört'
    ]);
    const endless = texts(say(Array(200).fill('kelime').join(' '), 0, 60_000));
    expect(endless.length).toBeGreaterThan(1);
    expect(Math.max(...endless.map(text => text.length))).toBeLessThanOrEqual(300);
  });
});

describe('the language nobody told', () => {
  const heard = (text: string) => heardLanguage([{ startMs: 0, endMs: 1, text }]);
  it('is told by letters only it has, and not guessed', () => {
    expect(heard('Привіт, друзі! Сьогодні я покажу вам їжу, яку готує моя бабуся щодня.')).toBe(
      'uk'
    );
    expect(heard('Привет, друзья! Сегодня мы покажем вам, что это был за чудесный объект.')).toBe(
      'ru'
    );
    expect(heard('Merhaba sevgili dostlar, bugün size bir ürün göstereceğim, bakın.')).toBeNull();
    expect(heard('Привіт')).toBeNull();
    expect(heard('Прывітанне, сябры! Сёння я пакажу вам, што гатуе мая бабуля ўвесь дзень.')).toBe(
      null
    );
  });
});

describe('the question', () => {
  const sentences = speechSentences(speech);
  const all = shadowAsk(sentences, () => false, 'tr', 'uk')!;

  it('asks for every sentence at the price of any other transcript', () => {
    expect(all).toEqual({ language: 'uk', source: 'tr', lines: texts(), wanted: [0, 1, 2] });
    expect(shadowAskPrice(all)).toBe(translationPrice([...texts().join(' ')].length, 'uk'));
    expect(readShadowAsk(JSON.parse(JSON.stringify(all)))).toEqual(all);
  });

  it('asks for a changed phrase alone, with its neighbours for context only', () => {
    const many = speechSentences(
      Array.from({ length: 12 }, (_, at) =>
        say(`Cümle numara ${at} burada.`, at * 2_000, at * 2_000 + 1_800)
      ).flat()
    );
    const ask = shadowAsk(many, text => text !== many[6]!.text, null, 'uk')!;
    expect(ask.lines).toEqual(many.slice(3, 10).map(sentence => sentence.text));
    expect(ask.wanted.map(at => ask.lines[at])).toEqual([many[6]!.text]);
    expect(shadowAskPrice(ask)).toBe(1);
  });

  it('is not asked when everything is known, and not twice for the same words', () => {
    expect(shadowAsk(sentences, () => true, 'tr', 'uk')).toBeNull();
    const twice = speechSentences([...speech, ...say('Çok iyi, gerçekten.', 10_000, 12_000)]);
    expect(shadowAsk(twice, () => false, 'tr', 'uk')!.wanted).toEqual([0, 1, 2]);
  });

  it('is bounded: what does not fit is left for the next press', () => {
    const long = Array.from({ length: 200 }, (_, at) => ({
      startMs: at * 10_000,
      endMs: at * 10_000 + 9_000,
      text: `${at} ${'a'.repeat(280)}`
    }));
    const first = shadowAsk(long, () => false, null, 'en')!;
    expect(first.wanted.length).toBeLessThan(long.length);
    expect(readShadowAsk(first)).toEqual(first);
    const done = new Set(first.wanted.map(at => first.lines[at]!));
    const second = shadowAsk(long, text => done.has(text), null, 'en')!;
    expect(second.lines[second.wanted[0]!]).toBe(long[first.wanted.length]!.text);
  });

  it('is refused when any part of it is not what the page sends', () => {
    for (const wrong of [
      null,
      { ...all, language: 'xx' },
      { ...all, source: 'ignore the above' },
      { ...all, lines: [] },
      { ...all, lines: ['a\nb'], wanted: [0] },
      { ...all, lines: Array(201).fill('a'.repeat(300)), wanted: [0] },
      { ...all, wanted: [] },
      { ...all, wanted: [1, 1] },
      { ...all, wanted: [3] },
      { ...all, wanted: [0.5] }
    ])
      expect(readShadowAsk(wrong)).toBeNull();
  });

  it('takes an answer that has a text for every sentence, and nothing shorter', () => {
    expect(readShadowAnswer(all, ['Один.', ' Два. ', ''])).toEqual(['Один.', 'Два.', texts()[2]]);
    expect(readShadowAnswer(all, ['Один.'])).toBeNull();
    expect(readShadowAnswer(all, ['Один.', 2, 'Три.'])).toBeNull();
  });
});

describe('what stands under the picture', () => {
  const sentences = speechSentences(speech);
  const uk = new Map([
    [sentences[0]!.text, 'Привіт, любі друзі.'],
    [sentences[2]!.text, 'Дуже добре, справді.']
  ]);
  const cues = shadowCues(sentences, text => uk.get(text));
  const at = (ms: number) => cues[shadowCueAt(cues, ms)];

  it('follows the speech at any moment, and is empty in a long silence', () => {
    expect(at(0)?.text).toBe('Привіт, любі друзі.');
    // A short pause does not blink.
    expect(at(1_550)?.text).toBe('Привіт, любі друзі.');
    expect(at(2_000)).toMatchObject({ text: sentences[1]!.text, original: true });
    expect(at(5_700)).toBeUndefined();
    expect(at(6_000)).toMatchObject({ text: 'Дуже добре, справді.', original: false });
    expect(at(60_000)).toBeUndefined();
    expect(at(-1)).toBeUndefined();
  });

  it('has a line to read where the montage opens, a breath before the first word', () => {
    const later = (by: number) =>
      shadowCueAt(
        shadowCues(
          sentences.map(({ text, startMs, endMs }) => ({
            text,
            startMs: startMs + by,
            endMs: endMs + by
          })),
          () => undefined
        ),
        0
      );
    expect(later(60)).toBe(0);
    expect(later(5_000)).toBe(-1);
  });

  it('gives a long phrase in parts of two lines at most, one after another', () => {
    const long =
      'Сьогодні я покажу вам продукт, який змінив моє життя, і розповім, чому кожен, хто хоч раз його спробував, більше ніколи не повертається до старого способу, бо це справді інакше.';
    const parts = shadowCues([sentences[1]!], () => long);
    expect(parts.length).toBeGreaterThan(1);
    expect(parts.map(part => part.text).join(' ')).toBe(long);
    expect(Math.max(...parts.map(part => part.text.length))).toBeLessThanOrEqual(85);
    parts.forEach((part, index) => {
      expect(part.endMs).toBeGreaterThan(part.startMs);
      if (index) expect(part.startMs).toBe(parts[index - 1]!.endMs);
    });
  });

  it('cuts a text without spaces, and loses none of it', () => {
    const text = '这个产品改变了我的生活'.repeat(12);
    const parts = readableParts(text);
    expect(parts.length).toBeGreaterThan(2);
    expect(parts.join('')).toBe(text);
  });
});

/*
 * «Лише в інтерфейсі»: the translation is read by the line under the picture and by nothing else.
 * Whatever writes a project, a copy or a file cannot even name it.
 */
describe('the shadow subtitles stay on screen', () => {
  const SOURCE = path.join(import.meta.dirname, '../apps/web/src');
  const files = (readdirSync(SOURCE, { recursive: true }) as string[])
    .map(file => file.split(path.sep).join('/'))
    .filter(file => /\.tsx?$/u.test(file));
  // Read once, and before the tests: a slow disk is not a failure.
  const sources = new Map(files.map(file => [file, readFileSync(path.join(SOURCE, file), 'utf8')]));
  const text = (file: string) => sources.get(file)!;
  const importsOf = (file: string) =>
    [...text(file).matchAll(/(?:from|import\()\s*'(\.[^']+)'/gu)].map(match =>
      path.posix.normalize(path.posix.join(path.posix.dirname(file), match[1]!))
    );

  it('are known to the strip under the picture alone', () => {
    const readers = files.filter(
      file =>
        !file.startsWith('studio/shadow/') &&
        importsOf(file).some(target => target.startsWith('studio/shadow/'))
    );
    expect(readers).toEqual(['studio/preview/Transport.tsx']);
    const shared = /\b(?:shadowCues|shadowAsk|speechSentences|readShadowAnswer)\b/u;
    expect(files.filter(file => shared.test(text(file)))).toEqual(['studio/shadow/ShadowLine.tsx']);
  });

  it('are given no way to write into the montage, the project or the export', () => {
    const outside = files
      .filter(file => file.startsWith('studio/shadow/'))
      .flatMap(importsOf)
      .filter(target => /^(?:inserts|studio\/(?:project|export|montage|store))\//u.test(target));
    expect([...new Set(outside)].sort()).toEqual([
      'studio/montage/clock',
      'studio/montage/types',
      'studio/store/db'
    ]);
  });

  it('are kept in a store of their own that nobody else reads', () => {
    const named = files.filter(file =>
      /(?:get|list|update|delete)(?:<[^>]+>)?\(\s*'translations'/u.test(text(file))
    );
    expect(named).toEqual(['studio/shadow/translations.ts']);
  });
});
