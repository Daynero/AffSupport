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
  landingAddress,
  landingHref,
  linkHref,
  linkTarget,
  onPage,
  pagesNow,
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
    const next = replaceEverywhere(state, site, rename, new Set([matches[1]!.id]));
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
    const matches = findMatches(state, site, rename);
    expect(matches.map(one => [one.page, one.language])).toEqual([
      ['index.html', 'uk'],
      ['index.html', 'pl'],
      ['order/form.html', 'uk'],
      ['order/form.html', 'pl'],
      ['order/done/thanks.html', 'uk'],
      ['order/done/thanks.html', 'pl']
    ]);
    const next = replaceEverywhere(state, site, rename, new Set([matches[1]!.id]));
    expect(read(next, 'b1')).toBe('Порада Ірини Бойко');
    expect(read(next, 'b1', 'pl')).toBe('Rada Oleny Kowal');
    expect(read(next, 'b2', 'pl')).toBe('Zadzwoni Ірина Бойко');
  });

  it('replaces a word and an address on every page', () => {
    const own = { kind: 'own', language: 'uk', query: 'Дякуємо', by: 'Спасибі' } as const;
    expect(findMatches(analysed(), site, own).map(one => one.place)).toEqual(['b3']);
    const change = { kind: 'link', link: 'a4', to: '{offer}' } as const;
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

  it('mends a slip in the scheme of a typed address', () => {
    const slips = {
      'https//shop.example/go': 'https://shop.example/go',
      'https:/shop.example': 'https://shop.example',
      'http:shop.example': 'http://shop.example',
      'http://shop .example': 'http://shop.example',
      'https://shop.example/a b': 'https://shop.example/a b'
    };
    for (const [typed, href] of Object.entries(slips))
      expect(landingAddress(site, 'index.html', typed)).toEqual({ href });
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

  it('asks about every match, not every text, and takes whole words only', () => {
    const blocks = [
      { id: 'b1', page: 'index.html', source: 'Ціна: наша ціна — цінний подарунок', marks: [] }
    ];
    const own = { kind: 'own', language: 'und', query: 'ціна', by: 'вартість' } as const;
    const start = emptyLandingState();
    const matches = findMatches(start, { ...site, blocks }, own);
    expect(matches.map(one => one.after)).toEqual([
      'вартість: наша ціна — цінний подарунок',
      'Ціна: наша вартість — цінний подарунок'
    ]);
    const next = replaceEverywhere(start, { ...site, blocks }, own, new Set([matches[0]!.id]));
    expect(blockText(next, blocks[0]!, 'und')).toBe('Ціна: наша вартість — цінний подарунок');
  });

  it('leaves out one name of two in the same text', () => {
    const blocks = [
      { id: 'b1', page: 'index.html', source: 'Олена Коваль. Пише Олена Коваль', marks: [] }
    ];
    const start = applyAnalysis(emptyLandingState(), blocks, {
      language: 'uk',
      person: { value: 'Олена Коваль', forms: { n: 'Олена Коваль' }, short: {} },
      product: null,
      price: null,
      oldPrice: null
    });
    const matches = findMatches(start, { ...site, blocks }, rename);
    expect(matches).toHaveLength(2);
    const next = replaceEverywhere(start, { ...site, blocks }, rename, new Set([matches[1]!.id]));
    expect(blockText(next, blocks[0]!, 'uk')).toBe('Ірина Бойко. Пише Олена Коваль');
  });

  it('replaces a word of a text not translated yet in the original', () => {
    const { state } = applyTranslation(analysed(), site.blocks, {
      language: 'pl',
      blocks: { b1: 'Rada {P.g}' },
      forms: {}
    });
    const own = { kind: 'own', language: 'pl', query: 'Дякуємо', by: 'Спасибі' } as const;
    const next = replaceEverywhere(state, site, own);
    expect(next.edits).toEqual({ uk: { b3: 'Спасибі! {P}' } });
    expect(read(next, 'b3', 'pl')).toBe('Спасибі! Олена Коваль');
  });

  it('does not call a place that kept the old name changed', () => {
    const start = analysed();
    const [first] = findMatches(start, site, rename);
    let next = replaceEverywhere(start, site, rename, new Set([first!.id]));
    expect([...changedPages(next, site)]).toEqual([]);
    next = changeMedia(next, 'm4', { file: 'b.webp' });
    expect(read(resetPage(next, site, 'index.html'), 'b1')).toBe('Порада Олени Коваль');
  });
});

/** Two folders with a page of the same name in each. */
const twins: LandingSite = {
  pages: ['index.html', 'thanks.html', 'form/index.html', 'form/thanks.html'].map(path => ({
    path,
    title: path
  })),
  blocks: [],
  media: [picture('m1', 'index.html', 'files.info')],
  links: [
    link('a1', 'index.html', 'thanks.html', 'thanks.html'),
    link('a2', 'form/index.html', 'thanks.html', 'form/thanks.html'),
    link('a3', 'form/index.html', '../thanks.html', 'thanks.html'),
    link('a4', 'form/index.html', '/thanks.html?from=form', 'thanks.html'),
    link('a5', 'index.html', '#order'),
    link('a6', 'index.html', '#top'),
    link('a7', 'form/index.html', '../index.html#order', 'index.html')
  ]
};

describe('addresses of a landing in folders', () => {
  const start = emptyLandingState();

  it('are the same when they lead to the same page, and are written for each page anew', () => {
    const change = { kind: 'link', link: 'a1', to: 'form/thanks.html' } as const;
    expect(
      findMatches(start, twins, change).map(one => [one.place, one.before, one.after])
    ).toEqual([
      ['a1', 'thanks.html', 'form/thanks.html'],
      ['a3', '../thanks.html', 'thanks.html'],
      ['a4', '/thanks.html?from=form', 'thanks.html']
    ]);
    expect(replaceEverywhere(start, twins, change).links).toEqual({
      a1: 'form/thanks.html',
      a3: 'thanks.html',
      a4: 'thanks.html'
    });
    const site = { kind: 'link', link: 'a2', to: 'https://shop.example' } as const;
    expect(replaceEverywhere(start, twins, site).links).toEqual({ a2: 'https://shop.example' });
    const place = { kind: 'link', link: 'a5', to: '#form' } as const;
    expect(replaceEverywhere(start, twins, place).links).toEqual({
      a5: '#form',
      a7: '../index.html#form'
    });
  });

  it('may not leave the folder of the landing', () => {
    for (const [page, href] of [
      ['index.html', '../index.html'],
      ['index.html', 'form/../../x.html'],
      ['index.html', '%2e%2e/x.html'],
      ['index.html', '..\\x.html'],
      ['form/index.html', '../../index.html']
    ] as const) {
      expect(landingAddress(twins, page, href)).toEqual({ refused: 'outside' });
      const one = twins.links.find(item => item.page === page)!;
      expect(changeLink(start, one, href)).toBe(start);
    }
    expect(landingAddress(twins, 'form/index.html', '../index.html')).toEqual({
      href: '../index.html'
    });
    expect(landingAddress(twins, 'index.html', 'javascript:x')).toEqual({ refused: 'address' });
    expect(
      linkTarget({ ...start, links: { a1: '../x.html' } }, twins.pages, twins.links[0]!)
    ).toEqual({ to: null, broken: true });
  });

  it('get https:// when they are another site, unless the landing has such a file', () => {
    const typed = (href: string, page = 'index.html') => landingAddress(twins, page, href);
    expect(typed('mysite.com/offer')).toEqual({ href: 'https://mysite.com/offer' });
    expect(typed('t.me/bot')).toEqual({ href: 'https://t.me/bot' });
    expect(typed('www.shop.example:8080?x={sub}')).toEqual({
      href: 'https://www.shop.example:8080?x={sub}'
    });
    expect(typed('магазин.укр')).toEqual({ href: 'https://магазин.укр' });
    for (const same of [
      'files.info',
      'thanks.html',
      'policy.pdf',
      'form/',
      '{offer}',
      '#order',
      'tel:+380',
      '//cdn.example/x'
    ])
      expect(typed(same)).toEqual({ href: same });
    expect(typed('files.info', 'form/index.html')).toEqual({ href: 'https://files.info' });
  });

  it('are counted from the base of their page', () => {
    const based: LandingSite = {
      pages: [
        { path: 'index.html', title: 'a' },
        { path: 'new.html', title: 'b' },
        { path: 'sub/index.html', title: 'c', base: '' },
        { path: 'sub/two.html', title: 'd' }
      ],
      blocks: [],
      media: [],
      links: [
        link('a1', 'sub/index.html', 'index.html', 'index.html'),
        link('a2', 'sub/two.html', '../index.html', 'index.html'),
        link('a3', 'sub/two.html', 'index.html', 'sub/index.html')
      ]
    };
    const change = { kind: 'link', link: 'a1', to: 'new.html' } as const;
    const state = replaceEverywhere(start, based, change);
    expect(state.links).toEqual({ a1: 'new.html', a2: '../new.html' });
    for (const one of based.links.slice(0, 2))
      expect(linkTarget(state, based.pages, one)).toEqual({ to: 'new.html', broken: false });
    expect(landingAddress(based, 'sub/index.html', '../new.html')).toEqual({ refused: 'outside' });
    expect(changeLink(start, based.links[0]!, '../new.html', based.pages)).toBe(start);
  });

  it('change the way to a page', () => {
    expect(pageTrail(twins, 'form/thanks.html')).toEqual(['form/thanks.html']);
    const state = changeLink(start, twins.links[0]!, 'form/');
    expect(pageTrail(twins, 'form/thanks.html', state)).toEqual([
      'index.html',
      'form/index.html',
      'form/thanks.html'
    ]);
  });
});

describe('the names of the pages', () => {
  const titled = {
    pages: [
      { path: 'a.html', title: 'Відгуки & поради' },
      { path: 'b.html', title: 'b.html' }
    ],
    blocks: [
      { id: 't', page: 'a.html', source: 'Відгуки & поради', marks: [] },
      { id: 'p', page: 'a.html', source: 'Інший рядок', marks: [] }
    ]
  };

  it('follow their <title> and fall back to what the landing came with', () => {
    const state = editBlock(emptyLandingState(), titled.blocks[0]!, 'uk', 'Питання');
    expect(pagesNow(state, titled.pages, titled.blocks, 'uk').map(one => one.title)).toEqual([
      'Питання',
      'b.html'
    ]);
    expect(
      pagesNow(emptyLandingState(), titled.pages, titled.blocks, 'uk').map(one => one.title)
    ).toEqual(['Відгуки & поради', 'b.html']);
  });
});
