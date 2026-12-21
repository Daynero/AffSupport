import { describe, expect, it } from 'vitest';
import {
  KNOWLEDGE_GROUPS,
  KNOWLEDGE_PLACES,
  isKnowledgePlace,
  parseYouTubeId
} from '../packages/shared/src/knowledge';

const ID = 'M7lc1UVf-VE';

describe('parseYouTubeId', () => {
  it.each([
    [ID],
    [`  ${ID}  `],
    [`https://www.youtube.com/watch?v=${ID}`],
    [`https://youtube.com/watch?feature=share&v=${ID}&t=12s`],
    [`https://m.youtube.com/watch?v=${ID}`],
    [`www.youtube.com/watch?v=${ID}`],
    [`http://youtu.be/${ID}`],
    [`https://youtu.be/${ID}?si=abc&t=3`],
    [`https://www.youtube.com/shorts/${ID}`],
    [`https://www.youtube.com/embed/${ID}?rel=0`],
    [`https://www.youtube-nocookie.com/embed/${ID}`],
    [`https://www.youtube.com/live/${ID}?feature=share`]
  ])('finds the id in %s', input => {
    expect(parseYouTubeId(input)).toBe(ID);
  });

  it.each([
    [''],
    [null],
    [undefined],
    ['M7lc1UVf-V'],
    ['M7lc1UVf-VE1'],
    ['M7lc1UVf VE'],
    ['https://vimeo.com/123456789'],
    [`https://evil.example/watch?v=${ID}`],
    [`https://youtube.com.evil.example/watch?v=${ID}`],
    ['https://www.youtube.com/playlist?list=PL1234567890'],
    ['https://www.youtube.com/@channel'],
    ['https://www.youtube.com/watch?v=short'],
    [`javascript:alert('${ID}')`],
    [`ftp://youtu.be/${ID}`]
  ])('refuses %s', input => {
    expect(parseYouTubeId(input as string | null | undefined)).toBeNull();
  });
});

describe('KNOWLEDGE_PLACES', () => {
  it('names 24 places, each once, in the groups of the hive', () => {
    expect(KNOWLEDGE_PLACES).toHaveLength(24);
    const ids = KNOWLEDGE_PLACES.map(place => place.id);
    expect(new Set(ids).size).toBe(ids.length);
    for (const place of KNOWLEDGE_PLACES) {
      // The database's check on knowledge_videos.place.
      expect(place.id).toMatch(/^[a-z][a-z0-9-]{1,47}$/);
      expect(KNOWLEDGE_GROUPS).toContain(place.group);
    }
  });

  it('knows its own ids and nothing else', () => {
    expect(isKnowledgePlace('explorer')).toBe(true);
    expect(isKnowledgePlace('quick-launch')).toBe(true);
    expect(isKnowledgePlace('1')).toBe(false);
    expect(isKnowledgePlace(undefined)).toBe(false);
  });
});
