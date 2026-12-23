import { describe, expect, it } from 'vitest';
import { pillPieces } from '../apps/web/src/components/ui/StatusPill';

const keys = (text: string) => pillPieces(text).map(piece => piece.key);

describe('the parts of a pill that outlive a change of its words', () => {
  it('puts the words back together exactly', () => {
    const text = 'Оновити до 1.8.6';
    expect(
      pillPieces(text)
        .map(piece => piece.text)
        .join('')
    ).toBe(text);
  });

  it('keeps a word, and a digit in its place counted from the right', () => {
    expect(keys('99 чарунок').at(-1)).toBe(keys('100 чарунок').at(-1));
    expect(keys('128').at(-1)).toBe(keys('28').at(-1));
    expect(keys('99')).not.toContain(keys('100')[2]);
  });

  it('gives every part of one face its own key', () => {
    const named = keys('до 11 до 11.1 до').filter(key => key !== null);
    expect(named.filter(key => key.startsWith('до'))).toEqual(['до:0', 'до:1', 'до:2']);
  });
});
