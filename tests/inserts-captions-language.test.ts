import { describe, expect, it } from 'vitest';
import { captionCues, captionLocale, type InsertWord } from '@video-compressor/shared';

const said = (...texts: string[]): InsertWord[] =>
  texts.map((text, index) => ({ text, startMs: index * 500, endMs: index * 500 + 400 }));
const shown = (words: InsertWord[], language?: string, hookText = '') =>
  captionCues(words, 'bold', { language, hookText }).flatMap(cue => cue.words);

describe('capital letters follow the language of the video', () => {
  it('writes a Turkish «i» as «İ» when the video is Turkish', () => {
    expect(shown(said('bilmiyordunuz'), 'tr')).toEqual(['BİLMİYORDUNUZ']);
  });

  it('knows a Turkish video by its letters when no language was named', () => {
    const words = said('bilmiyordunuz', 'çalışıyor');
    expect(captionLocale(words)).toBe('tr');
    expect(shown(words)).toEqual(['BİLMİYORDUNUZ', 'ÇALIŞIYOR']);
  });

  it('draws the hook line in the same language as the captions', () => {
    const cues = captionCues(said('bilmiyordunuz'), 'none', { language: 'tr', hookText: 'ilk' });
    expect(cues.map(cue => cue.words)).toEqual([['İLK']]);
  });

  it('leaves English and Ukrainian as they were', () => {
    expect(shown(said('it', 'is', 'fine'), 'en')).toEqual(['IT', 'IS', 'FINE']);
    expect(shown(said('привіт', 'їжак'), 'uk')).toEqual(['ПРИВІТ', 'ЇЖАК']);
    expect(shown(said('it', 'is'))).toEqual(['IT', 'IS']);
    expect(captionLocale(said('привіт'))).toBe('und');
  });
});
