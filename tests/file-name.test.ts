import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { cutHeadLines, lineCount, splitNameLong } from '../apps/web/src/lib/fileName';

/* One unit per character, so the lines can be counted by hand. */
const chars = (text: string) => text.length;

describe('a name that may take two lines', () => {
  it('keeps the last twelve characters, extension included, as the tail', () => {
    const { head, tail } = splitNameLong('vidos_2_TR_19_1_final_cut_v2.mp4');
    expect(tail).toBe('l_cut_v2.mp4');
    expect(head + tail).toBe('vidos_2_TR_19_1_final_cut_v2.mp4');
  });

  it('begins the tail at a word when that leaves a few words, and never splits an emoji', () => {
    expect(splitNameLong('Огляд каталогу для Reels і TikTok.mp4').tail).toBe('і TikTok.mp4');
    expect(splitNameLong('Огляд каталогу для TikTok.mp4').tail).toBe('TikTok.mp4');
    expect(splitNameLong('a'.repeat(30) + '🔥🔥🔥').tail.endsWith('🔥🔥🔥')).toBe(true);
    expect(splitNameLong('short.mp4')).toEqual({ head: '', tail: 'short.mp4' });
  });

  it('counts a long word broken between characters and a short one moved whole', () => {
    expect(lineCount('abcdefghij', 4, chars)).toBe(3);
    expect(lineCount('ab cd ef', 5, chars)).toBe(2);
    expect(lineCount('ab cdefghij', 5, chars)).toBe(3);
  });

  it('is not cut when it fits, and is cut with the tail whole when it does not', () => {
    const name = 'vidos_2_TR_19_1_final_cut_v2.mp4';
    const { head, tail } = splitNameLong(name);
    expect(cutHeadLines(head, tail, 40, 2, chars)).toBeNull();
    const cut = cutHeadLines(head, tail, 12, 2, chars)!;
    expect(cut.endsWith('…')).toBe(true);
    expect(lineCount(cut + tail, 12, chars)).toBeLessThanOrEqual(2);
    // As much of the head as there is room for: one more character would need a third line.
    expect(lineCount(head.slice(0, cut.length) + '…' + tail, 12, chars)).toBeGreaterThan(2);
    expect(tail.endsWith('cut_v2.mp4')).toBe(true);
  });
});

describe('a name on one line', () => {
  // FileName builds `file-name-head` and `file-name-tail` itself: a clean-up once took the rules
  // for dead, and every name in the product lost the space it was cut on.
  it.each([
    ['file-name', 'components.css'],
    ['widget-name', 'widget.css']
  ])('keeps the spaces of both halves of %s', (name, sheet) => {
    const css = readFileSync(`apps/web/src/styles/${sheet}`, 'utf8');
    for (const half of ['head', 'tail'])
      expect(css).toMatch(new RegExp(`\\.${name}-${half} \\{[^}]*white-space: pre;`));
  });
});
