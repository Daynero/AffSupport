import { describe, expect, it } from 'vitest';
import {
  CAPTION_MAX_MS,
  CAPTION_MAX_WORDS,
  captionCues,
  captionLines,
  captionTexts,
  fixedWords,
  withCaptionFix,
  type CaptionFix,
  type InsertWord
} from '@video-compressor/shared';

/** Speech written as text: a word is said for 60 ms a letter, a mark is a short pause. */
function said(text: string, pauseMs = 200): InsertWord[] {
  let at = 0;
  return text.split(' ').map(token => {
    const [, word, after] = /^(.*?)([.,!?]?)$/u.exec(token)!;
    const startMs = at;
    const endMs = startMs + word!.length * 60;
    at = endMs + (after ? pauseMs : 20);
    return { text: word!, ...(after ? { after } : {}), startMs, endMs };
  });
}
const linesOf = (words: readonly InsertWord[], fixes?: readonly CaptionFix[]) =>
  captionLines(words, fixes).map(line => line.map(word => word.text).join(' '));

describe('the lines of captions', () => {
  it('are whole sentences and clauses where they fit', () => {
    const text =
      'Я погасив борги, відклав на чорний день і перестав рахувати копійки до зарплати. ' +
      'Торік я купив машину своєї мрії.';
    expect(linesOf(said(text))).toEqual([
      'Я погасив борги',
      'відклав на чорний день',
      'і перестав рахувати',
      'копійки до зарплати',
      'Торік я купив машину',
      'своєї мрії'
    ]);
  });

  it('leave no word over, and keep a number with what it counts', () => {
    expect(linesOf(said('Dışarıdan kimse ne aldığınızı öğrenemez. Şu anda ürün.'))).toEqual([
      'Dışarıdan kimse',
      'ne aldığınızı öğrenemez',
      'Şu anda ürün'
    ]);
    expect(linesOf(said('ти заробиш понад тисячу за 30 днів роботи вдома.')).join('|')).toContain(
      '30 днів'
    );
  });

  it('end at a long pause, and a short sentence waits for the next one', () => {
    const paused = [...said('перші гроші'), ...said('вдома')].map((word, at) =>
      at < 2 ? word : { ...word, startMs: 3000, endMs: 3400 }
    );
    expect(linesOf(paused)).toEqual(['перші гроші', 'вдома']);
    // Alone it would be gone in a moment.
    expect(linesOf(said('Так! Це правда.', 60))).toEqual(['Так Це правда']);
  });

  it('count letters rather than words', () => {
    expect(linesOf(said('і за рік я маю дім, а ти ні.'))).toEqual([
      'і за рік я маю дім',
      'а ти ні'
    ]);
    expect(linesOf(said('найвідповідальніші користувачі застосунку'))).toEqual([
      'найвідповідальніші',
      'користувачі застосунку'
    ]);
  });

  it('hold a few words, for a moment, and all that is said', () => {
    const words = said('слово '.repeat(400).trim() + '.');
    const lines = captionLines(words);
    expect(lines.flat()).toEqual(words);
    for (const line of lines) {
      expect(line.length).toBeLessThanOrEqual(CAPTION_MAX_WORDS);
      expect(line.at(-1)!.endMs - line[0]!.startMs).toBeLessThanOrEqual(CAPTION_MAX_MS);
    }
  });

  it('stay where they are when one of them is written over', () => {
    let seed = 7;
    const random = () => (seed = (seed * 16807) % 2147483647) / 2147483647;
    for (let round = 0; round < 60; round += 1) {
      let at = 0;
      const words = Array.from({ length: 40 }, (): InsertWord => {
        const length = 1 + Math.floor(random() * 11);
        const startMs = at + Math.floor(random() ** 4 * 900);
        at = startMs + length * 60;
        const after = random() < 0.2 ? (random() < 0.5 ? '.' : ',') : undefined;
        return { text: 'а'.repeat(length), ...(after ? { after } : {}), startMs, endMs: at };
      });
      const before = captionTexts(words, undefined);
      const line = before[Math.floor(random() * before.length)]!;
      const fixes = withCaptionFix(words, undefined, line.startMs, line.endMs, 'зовсім інше')!;
      expect(captionTexts(words, fixes).map(({ startMs, endMs }) => [startMs, endMs])).toEqual(
        before.map(({ startMs, endMs }) => [startMs, endMs])
      );
      expect(withCaptionFix(words, fixes, line.startMs, line.endMs, null)).toBeUndefined();
    }
  });

  it('keep what was written over a line that would be cut elsewhere today', () => {
    const words = said('Dışarıdan kimse ne aldığınızı öğrenemez.');
    const fixes = [{ startMs: words[0]!.startMs, endMs: words[3]!.endMs, text: 'Ніхто не знає' }];
    expect(captionTexts(words, fixes).map(line => [line.text, line.recognised])).toEqual([
      ['Ніхто не знає', 'Dışarıdan kimse ne aldığınızı'],
      ['öğrenemez', 'öğrenemez']
    ]);
    expect(linesOf(fixedWords(words, fixes))).toEqual(['Ніхто не знає', 'öğrenemez']);
  });

  it('follow one another without a blink, and leave the screen when nothing is said', () => {
    const at = (text: string, startMs: number): InsertWord => ({
      ...{ text, after: '.', startMs },
      endMs: startMs + 900
    });
    const cues = captionCues([at('перше', 0), at('друге', 1500), at('третє', 4000)], 'classic');
    expect(cues.map(cue => [cue.startMs, cue.endMs])).toEqual([
      [0, 1500],
      [1500, 2650],
      [4000, 5150]
    ]);
  });
});
