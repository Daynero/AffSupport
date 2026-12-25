import { describe, expect, it } from 'vitest';
import { knowledgeWords } from '../apps/web/src/knowledge/knowledge-words';
import { en as enLocale } from '../apps/web/src/locales/en';
import { uk as ukLocale } from '../apps/web/src/locales/uk';
import { KNOWLEDGE } from '../supabase/functions/support-bot/knowledge';

/**
 * The support bot retells knowledge.ts and nothing else, so what it says of a button must be what
 * the button says. A renamed button fails here, next to the entry that has to change.
 */
// The guide's words live beside the guide, outside the dictionary every page loads.
const en = { ...enLocale, ...knowledgeWords.en };
const uk = { ...ukLocale, ...knowledgeWords.uk };
const texts = (locale: unknown, key: string): string => {
  const value = (locale as Record<string, unknown>)[key];
  // A text built from figures: its body is the source the person sees.
  return typeof value === 'function' ? String(value) : JSON.stringify(value ?? null);
};
const same = (text: string) => text.replace(/[’ʼ`]/gu, "'").replace(/\\u2019/gu, "'");

describe('what the support bot knows', () => {
  it('has an id, a question and both languages for every entry', () => {
    expect(KNOWLEDGE.length).toBeGreaterThanOrEqual(40);
    expect(new Set(KNOWLEDGE.map(entry => entry.id)).size).toBe(KNOWLEDGE.length);
    for (const entry of KNOWLEDGE) {
      expect(entry.asks.length, entry.id).toBeGreaterThan(0);
      expect(entry.uk.length, entry.id).toBeLessThanOrEqual(400);
      expect(entry.en.length, entry.id).toBeLessThanOrEqual(400);
    }
  });

  // The person reads an entry as it is written, so a `{time}` of the interface would stay a `{time}`.
  it.each(KNOWLEDGE.map(entry => [entry.id, entry] as const))(
    '%s leaves no placeholder in what the person reads',
    (_id, entry) => expect(`${entry.uk} ${entry.en}`).not.toMatch(/[{}]/u)
  );

  it.each(KNOWLEDGE.map(entry => [entry.id, entry] as const))(
    '%s quotes the interface word for word',
    (_id, entry) => {
      for (const [said, locale, quoted] of [
        [entry.uk, uk, /«([^»]+)»/gu],
        [entry.en, en, /“([^”]+)”/gu]
      ] as const) {
        const source = entry.keys.map(key => {
          expect(key in locale, `${key} is not a key of the interface`).toBe(true);
          return same(texts(locale, key));
        });
        for (const [, quote] of said.matchAll(quoted))
          expect(
            source.some(text => text.includes(same(quote!))),
            `«${quote}» is not in ${entry.keys.join(', ')}`
          ).toBe(true);
      }
    }
  );

  it('does not speak of cells or of the Atlas, and links only to Soty', () => {
    for (const { id, uk: ukrainian, en: english } of KNOWLEDGE) {
      const said = `${ukrainian} ${english}`;
      expect(said, id).not.toMatch(/чарун|\bcells?\b|атлас|\batlas\b/iu);
      for (const [url] of said.matchAll(/https?:\/\/\S+/gu))
        expect(url, id).toMatch(/^https:\/\/soty\.pp\.ua(\/|$)/u);
    }
  });
});
