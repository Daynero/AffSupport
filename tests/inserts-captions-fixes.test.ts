import { describe, expect, it } from 'vitest';
import {
  captionCues,
  captionLines,
  captionTexts,
  fixedWords,
  withCaptionFix,
  type CaptionFix,
  type InsertWord
} from '@video-compressor/shared';

const said = (...texts: string[]): InsertWord[] =>
  texts.map((text, index) => ({ text, startMs: index * 400, endMs: index * 400 + 300 }));
// Four words, a long pause, then two: two recognised lines.
const words: InsertWord[] = [
  ...said('one', 'two', 'three', 'four'),
  { text: 'five', startMs: 5000, endMs: 5400 },
  { text: 'six', startMs: 5500, endMs: 5900 }
];
const first = { startMs: 0, endMs: 1500 };
const second = { startMs: 5000, endMs: 5900 };

describe('fixed caption lines', () => {
  it('leaves the words alone without fixes', () => {
    expect(fixedWords(words, undefined)).toEqual(words);
    expect(fixedWords(words, [])).toEqual(words);
  });

  it('keeps each word time when the count is the same', () => {
    const out = fixedWords(words, [{ ...first, text: 'One Two Three Fore' }]);
    expect(out.slice(0, 4).map(word => [word.text, word.startMs, word.endMs])).toEqual([
      ['One', 0, 300],
      ['Two', 400, 700],
      ['Three', 800, 1100],
      ['Fore', 1200, 1500]
    ]);
    expect(out.slice(4)).toHaveLength(2);
  });

  it('shares the line time by the length of the words when the count changes', () => {
    const out = fixedWords(words, [{ ...second, text: 'ab cd ef' }]).slice(4);
    expect(out.map(word => [word.startMs, word.endMs])).toEqual([
      [5000, 5300],
      [5300, 5600],
      [5600, 5900]
    ]);
  });

  it('never splits a long written line and never joins it to a neighbour', () => {
    const fixes: CaptionFix[] = [{ ...first, text: 'a b c d e f g' }];
    const lines = captionLines(fixedWords(words, fixes));
    expect(lines.map(line => line.map(word => word.text).join(' '))).toEqual([
      'a b c d e f g',
      'five six'
    ]);
  });

  it('takes a line off the screen when its text is empty, and keeps it in the list', () => {
    const fixes: CaptionFix[] = [{ ...first, text: '  ' }];
    expect(captionCues(fixedWords(words, fixes), 'classic').map(cue => cue.words)).toEqual([
      ['five', 'six']
    ]);
    expect(captionTexts(words, fixes)[0]).toMatchObject({ text: '', fixed: true });
  });

  it('lists lines in their own case, marking the fixed ones', () => {
    const list = captionTexts(words, [{ ...second, text: 'Five  Six!' }]);
    expect(list.map(line => [line.text, line.fixed])).toEqual([
      ['one two three four', false],
      ['Five Six!', true]
    ]);
  });

  it('drops the fix when the text is what was recognised', () => {
    const one = withCaptionFix(words, undefined, second.startMs, second.endMs, 'Fiv');
    expect(one).toEqual([{ ...second, text: 'Fiv' }]);
    expect(withCaptionFix(words, one, second.startMs, second.endMs, 'five  six')).toBeUndefined();
    expect(withCaptionFix(words, undefined, 1, 2, 'x')).toBeUndefined();
  });

  it('draws Turkish capitals from the fixed words', () => {
    const turkish = said('ilk', 'iki');
    const cues = captionCues(
      fixedWords(turkish, [{ startMs: 0, endMs: 700, text: 'çalışıyor' }]),
      'bold'
    );
    expect(cues.flatMap(cue => cue.words)).toEqual(['ÇALIŞIYOR']);
  });
});
