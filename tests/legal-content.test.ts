import { describe, expect, it } from 'vitest';
import {
  privacy,
  terms,
  type LegalBlock,
  type LegalSection
} from '../apps/web/src/pages/legal-content';

const LANGUAGES = ['uk', 'en'] as const;

function texts(sections: readonly LegalSection[]): string[] {
  const out: string[] = [];
  const block = (b: LegalBlock) => {
    if (typeof b === 'string') out.push(b);
    else {
      if (b.lead) out.push(b.lead);
      out.push(...b.items);
    }
  };
  for (const section of sections) {
    out.push(section.heading);
    section.paragraphs.forEach(block);
  }
  return out;
}

describe('legal content', () => {
  for (const language of LANGUAGES) {
    for (const [name, sections] of [
      ['privacy', privacy[language]],
      ['terms', terms[language]]
    ] as const) {
      it(`${name} (${language}) has no placeholder marks, MVP or "free" wording`, () => {
        const all = texts(sections).join('\n');
        expect(all).not.toMatch(/[[\]]/u);
        expect(all).not.toMatch(/MVP/u);
        expect(all).not.toMatch(/\bfree\b|безкошт/iu);
        expect(all.trim().length).toBeGreaterThan(1000);
      });
    }
  }

  it('has the same number of sections in both languages', () => {
    expect(privacy.uk).toHaveLength(privacy.en.length);
    expect(terms.uk).toHaveLength(terms.en.length);
  });

  it('keeps the google-drive section the Google sign-in review links to', () => {
    for (const language of LANGUAGES) {
      const section = privacy[language].find(item => item.id === 'google-drive');
      expect(section, language).toBeDefined();
      const body = texts([section!]).join('\n');
      expect(body).toContain('drive.file');
      expect(body).toContain('Limited Use');
      expect(body).toContain('Google API Services User Data Policy');
    }
  });

  it('names every service that processes data in the privacy policy, in both languages', () => {
    for (const language of LANGUAGES) {
      const all = texts(privacy[language]).join('\n');
      for (const name of [
        'Cloudflare',
        'Supabase',
        'Anthropic',
        'Google',
        'GitHub',
        'Hugging Face',
        'Resend',
        'Telegram'
      ])
        expect(all, `${language}: ${name}`).toContain(name);
    }
  });
});
