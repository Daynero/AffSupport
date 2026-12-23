import { describe, expect, it } from 'vitest';
import {
  applyAnalysis,
  applyTranslation,
  blockText,
  changeLink,
  changedPages,
  changeMedia,
  changeMediaAt,
  editBlock,
  emptyLandingState,
  findMatches,
  landingChanged,
  landingHref,
  linkHref,
  onPage,
  pageTrail,
  readFrameMessage,
  readLandingState,
  replaceEverywhere,
  resetLanding,
  resetPage,
  sameMedia,
  type LandingEditState,
  type LandingLink,
  type LandingMedia,
  type LandingSite
} from '@video-compressor/shared';

const link = (id: string, page: string, href: string, to: string | null = null): LandingLink => ({
  id,
  page,
  via: 'link',
  href,
  to,
  broken: !to && href.endsWith('.html')
});
const picture = (id: string, page: string, file: string | null): LandingMedia => ({
  id,
  kind: 'image',
  page,
  file,
  sprite: false
});

/** Three levels of folders, one picture on all of them and a link to nowhere. */
const site: LandingSite = {
  pages: [
    { path: 'index.html', title: 'Головна' },
    { path: 'order/form.html', title: 'Форма' },
    { path: 'order/done/thanks.html', title: 'Дякуємо' },
    { path: 'lost.html', title: 'Загублена' }
  ],
  blocks: [
    { id: 'b1', page: 'index.html', source: 'Порада Олени Коваль', marks: [] },
    { id: 'b2', page: 'order/form.html', source: 'Вам передзвонить Олена Коваль', marks: [] },
    { id: 'b3', page: 'order/done/thanks.html', source: 'Дякуємо! Олена Коваль', marks: [] }
  ],
  media: [
    picture('m1', 'index.html', 'img/a.png'),
    picture('m2', 'order/form.html', 'img/a.png'),
    picture('m3', 'order/done/thanks.html', 'img/a.png'),
    picture('m4', 'index.html', null),
    { ...picture('m5', 'index.html', 'img/bg.png'), kind: 'background', pages: ['lost.html'] }
  ],
  links: [
    link('a1', 'index.html', 'order/form.html', 'order/form.html'),
    link('a2', 'order/form.html', 'done/thanks.html', 'order/done/thanks.html'),
    link('a3', 'order/done/thanks.html', '../../index.html', 'index.html'),
    link('a4', 'index.html', 'https://shop.example/x'),
    link('a5', 'order/form.html', 'https://shop.example/x'),
    link('a6', 'index.html', 'gone.html')
  ]
};

const read = (state: LandingEditState, id: string, language = 'uk') =>
  blockText(
    state,
    site.blocks.find(block => block.id === id)!,
    language
  );

function analysed(): LandingEditState {
  return applyAnalysis(emptyLandingState(), site.blocks, {
    language: 'uk',
    person: {
      value: 'Олена Коваль',
      forms: { n: 'Олена Коваль', g: 'Олени Коваль' },
      short: {}
    },
    product: null,
    price: null,
    oldPrice: null
  });
}

const rename = {
  kind: 'entity',
  language: 'uk',
  key: 'person',
  value: 'Ірина Бойко',
  forms: { uk: { n: 'Ірина Бойко', g: 'Ірини Бойко' } }
} as const;

describe('a landing of several pages (097)', () => {
  it('knows the way to a page, and survives links that go round', () => {
    expect(pageTrail(site, 'index.html')).toEqual(['index.html']);
    expect(pageTrail(site, 'order/done/thanks.html')).toEqual([
      'index.html',
      'order/form.html',
      'order/done/thanks.html'
    ]);
    expect(pageTrail(site, 'lost.html')).toEqual(['lost.html']);
    expect(onPage(site.media[4]!, 'lost.html')).toBe(true);
  });

  it('shows every match by page and replaces only the chosen ones', () => {
    const state = analysed();
    const matches = findMatches(state, site, rename);
    expect(matches.map(one => [one.page, one.after])).toEqual([
      ['index.html', 'Порада Ірини Бойко'],
      ['order/form.html', 'Вам передзвонить Ірина Бойко'],
      ['order/done/thanks.html', 'Дякуємо! Ірина Бойко']
    ]);
    const next = replaceEverywhere(state, site, rename, new Set(['b2']));
    expect(read(next, 'b1')).toBe('Порада Ірини Бойко');
    expect(read(next, 'b2')).toBe('Вам передзвонить Олена Коваль');
    expect(read(next, 'b3')).toBe('Дякуємо! Ірина Бойко');
  });

  it('keeps a left-out name in a translation as well', () => {
    const { state } = applyTranslation(analysed(), site.blocks, {
      language: 'pl',
      blocks: { b1: 'Rada {P.g}', b2: 'Zadzwoni {P}', b3: 'Dziękujemy! {P}' },
      forms: { person: { forms: { n: 'Olena Kowal', g: 'Oleny Kowal' }, short: {} } }
    });
    const next = replaceEverywhere(state, site, rename, new Set(['b1']));
    expect(read(next, 'b1', 'pl')).toBe('Rada Oleny Kowal');
    expect(read(next, 'b2', 'pl')).toBe('Zadzwoni Ірина Бойко');
  });

  it('replaces a word and an address on every page', () => {
    const own = { kind: 'own', language: 'uk', query: 'Дякуємо', by: 'Спасибі' } as const;
    expect(findMatches(analysed(), site, own).map(one => one.id)).toEqual(['b3']);
    const change = { kind: 'link', from: 'https://shop.example/x', to: '{offer}' } as const;
    const state = emptyLandingState();
    expect(findMatches(state, site, change).map(one => one.page)).toEqual([
      'index.html',
      'order/form.html'
    ]);
    const next = replaceEverywhere(state, site, change);
    expect(next.links).toEqual({ a4: '{offer}', a5: '{offer}' });
    expect(replaceEverywhere(state, site, change, new Set(['a4'])).links).toEqual({
      a5: '{offer}'
    });
  });

  it('finds the other places of a picture', () => {
    expect(sameMedia(site.media, 'm1').map(one => one.id)).toEqual(['m2', 'm3']);
    expect(sameMedia(site.media, 'm4')).toEqual([]);
    const next = changeMediaAt(emptyLandingState(), ['m1', 'm2', 'm3'], { file: 'b.webp' });
    expect([...changedPages(next, site)]).toEqual([
      'index.html',
      'order/form.html',
      'order/done/thanks.html'
    ]);
  });

  it('takes one page back, or the whole landing with its names', () => {
    const start = analysed();
    let state = editBlock(start, site.blocks[0]!, 'uk', 'Інше');
    state = editBlock(state, site.blocks[1]!, 'uk', 'Чекайте');
    state = changeMedia(state, 'm1', { file: 'b.webp' });
    state = changeLink(state, site.links[3]!, 'https://other.example');
    state = replaceEverywhere(state, site, rename);
    const page = resetPage(state, site, 'index.html');
    expect([...changedPages(page, site)]).toEqual(['order/form.html']);
    expect(read(page, 'b1')).toBe('Порада Ірини Бойко');
    const back = resetLanding(state);
    expect(read(back, 'b1')).toBe('Порада Олени Коваль');
    expect(landingChanged(back, site)).toBe(false);
    expect(back.entities).toEqual(start.entities);
  });

  it('refuses an address that runs a script, and reads the state back', () => {
    for (const bad of [
      'javascript:alert(1)',
      ' JavaScript:x',
      'java\nscript:x',
      'data:text/html,x',
      ''
    ])
      expect(landingHref(bad)).toBeNull();
    for (const good of [
      'https://a.example/?x=1',
      '#order',
      'form.html',
      'tel:+380',
      '{offer_link}'
    ])
      expect(landingHref(good)).toBe(good);
    const state = changeLink(analysed(), site.links[0]!, 'https://a.example');
    expect(linkHref(state, site.links[0]!)).toBe('https://a.example');
    expect(changeLink(state, site.links[0]!, null).links).toEqual({});
    const saved = replaceEverywhere(state, site, rename);
    expect(readLandingState(JSON.parse(JSON.stringify(saved)))).toEqual(saved);
    expect(readLandingState({ ...saved, links: { a1: 'javascript:x' } })).toBeNull();
    const older: Partial<LandingEditState> = { ...saved };
    delete older.links;
    expect(readLandingState(older)?.links).toEqual({});
  });

  it('reads what the frame says about links as data', () => {
    const head = { v: 1, channel: 'c' };
    expect(readFrameMessage({ ...head, type: 'go', linkId: 'a1' }, 'c')).toEqual({
      type: 'go',
      linkId: 'a1'
    });
    expect(readFrameMessage({ ...head, type: 'go', linkId: 'https://x' }, 'c')).toBeNull();
    expect(readFrameMessage({ ...head, type: 'link', rect: null }, 'c')).toEqual({
      type: 'link',
      rect: null
    });
    expect(readFrameMessage({ ...head, type: 'link', rect: { id: 'a1', x: NaN } }, 'c')).toBeNull();
  });
});
