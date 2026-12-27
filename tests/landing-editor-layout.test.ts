import { parse, type DefaultTreeAdapterTypes } from 'parse5';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  addPlace,
  alignPlace,
  blockChanged,
  changeMedia,
  editBlock,
  emptyLandingState,
  LANDING_UNKNOWN_LANGUAGE,
  movePlace,
  removeMedia,
  restoreMedia,
  type LandingEditState,
  type LandingMediaFile,
  type LandingSide
} from '../packages/shared/src/index.js';
import { buildLanding } from '../apps/agent/src/landing-editor/build.js';
import { playerCss, standRules } from '../apps/agent/src/landing-editor/css.js';
import { readLanding, type Landing } from '../apps/agent/src/landing-editor/landing.js';
import { applyEdits } from '../apps/agent/src/landing-editor/parse.js';
import { annotatePage } from '../apps/agent/src/landing-editor/serve.js';
import { writeLandingFolder, type LandingFixture } from './support/landing-editor.js';
import { temporaryDirectory } from './support/temp-dir.js';

let root = '';
let cleanup = async () => {};
beforeEach(async () => {
  ({ path: root, cleanup } = await temporaryDirectory('soty-landing-layout-'));
});
afterEach(() => cleanup());

const PICTURE = `${'a'.repeat(16)}.webp`;
const VIDEO = `${'b'.repeat(16)}.mp4`;
const POSTER = `${'b'.repeat(16)}.poster.webp`;
const FILES: Record<string, LandingMediaFile> = {
  [PICTURE]: { file: PICTURE, kind: 'image', poster: null, size: 1 },
  [VIDEO]: { file: VIDEO, kind: 'video', poster: POSTER, size: 1 }
};

let count = 0;
const read = async (html: string, more: LandingFixture = {}): Promise<Landing> =>
  readLanding(
    await writeLandingFolder(path.join(root, `site${(count += 1)}`), {
      'index.html': html,
      ...more
    })
  );
const build = (landing: Landing, state: LandingEditState, language = '') =>
  buildLanding(landing, { state, boxes: {}, files: FILES }, language, false, () => Buffer.alloc(0));
const pageOf = (landing: Landing, state: LandingEditState, language = '') =>
  build(landing, state, language).texts.get('index.html') ?? landing.pages.get('index.html')!.html;
/** The finished page without the styles we add. */
const bare = (landing: Landing, state: LandingEditState) =>
  pageOf(landing, state).replace(
    /<style>(?:@layer|media-put|\.media-|@media)[\s\S]*?<\/style>/gu,
    ''
  );
const frame = (landing: Landing, state?: LandingEditState) =>
  annotatePage(
    landing.pages.get('index.html')!,
    '/key/',
    {},
    state && { state, painted: landing.painted }
  );
const at = (landing: Landing, tag: string) => {
  const found = landing.pages.get('index.html')!.html.indexOf(tag);
  expect(found).toBeGreaterThanOrEqual(0);
  return found;
};
const move = (
  landing: Landing,
  state: LandingEditState,
  id: string,
  tag: string,
  side: LandingSide
) => movePlace(state, id, { at: at(landing, tag), side });
const sidesAt = (landing: Landing, tag: string) =>
  landing.spots.find(spot => spot.at === at(landing, tag))?.sides ?? [];
const EMPTY = emptyLandingState();
const times = (text: string, part: string) => text.split(part).length - 1;

type Node = DefaultTreeAdapterTypes.ChildNode;
/** The elements as a browser reads them, ours left out: `div(p,media-put(img))`. */
function outline(html: string): string {
  const write = (nodes: readonly Node[]): string =>
    nodes
      .flatMap(node => ('tagName' in node ? [node] : []))
      .map(({ tagName, childNodes }) => {
        const inside = write(childNodes);
        return inside ? `${tagName}(${inside})` : tagName;
      })
      .join(',');
  const page = parse(html).childNodes.find(node => node.nodeName === 'html')!;
  const body =
    'childNodes' in page ? page.childNodes.find(node => node.nodeName === 'body')! : page;
  return 'childNodes' in body ? write(body.childNodes) : '';
}

describe('a moved picture', () => {
  it('has a field that lost its place at the last one, where the end is not closed', async () => {
    const landing = await read('<p>One</p><img src="a.png"><p>Two</p><b>open');
    expect(landing.pages.get('index.html')!.places.tail).toBeNull();
    const { state } = addPlace(EMPTY, 'index.html', { at: 99_999, side: 'after' });
    const shown = frame(landing, state);
    expect(times(shown, 'data-soty-put="n1"')).toBe(1);
    expect(shown.indexOf('data-soty-put="n1"')).toBeGreaterThan(shown.indexOf('One'));
    const full = changeMedia(state, 'n1', { file: PICTURE });
    expect(pageOf(landing, full)).toMatch(
      /<media-put class="media-put-n1"><img src="index[^"]*\.webp"/u
    );
  });

  it('stands once in its new place and the one next to it stays whole', async () => {
    const landing = await read(
      '<div><img src="a.png" alt="A"><img src="b.png" alt="B"><img src="c.png" alt="C"></div><p>End</p>'
    );
    const B = '<img src="b.png"';
    // Each edge of the piece that moves is an edge of another one.
    for (const [tag, side, order] of [
      ['<img src="c.png"', 'after', 'acb'],
      ['<img src="c.png"', 'before', 'abc'],
      ['<img src="a.png"', 'before', 'bac'],
      ['<img src="a.png"', 'after', 'abc'],
      [B, 'before', 'abc'],
      [B, 'after', 'abc'],
      ['<p>', 'before', 'acb'],
      ['<p>', 'after', 'acb']
    ] as const) {
      const text = bare(landing, move(landing, EMPTY, 'm2', tag, side));
      expect([...text.matchAll(/src="(.)\.png"/gu)].map(one => one[1]).join('')).toBe(order);
      expect(times(text, '<media-put ')).toBe(1);
      expect(text).toMatch(
        /<media-put class="media-put-2"><img [^>]*src="b\.png"[^>]*><\/media-put>/u
      );
    }
  });

  it('takes its new file, words and size along, and the files count from the same page', async () => {
    const landing = await read('<div><img src="i/a.png" alt="One"></div><p>End</p>', {
      'i/a.png': 'a'
    });
    const alt = landing.blocks.find(block => block.attribute === 'alt')!;
    let state = changeMedia(EMPTY, 'm1', { file: PICTURE, scale: 50 });
    state = editBlock(state, alt, LANDING_UNKNOWN_LANGUAGE, 'Two');
    state = move(landing, state, 'm1', '<p>', 'after');
    const text = pageOf(landing, state);
    expect(text).toMatch(
      /<p>End<\/p><media-put class="media-put-1"><img class="media-scale-1" src="i\/a-2\.webp" alt="Two"><\/media-put>/u
    );
    expect(text).toContain('media-put{display:block}');
    expect(times(text, '<img')).toBe(1);
  });

  it('goes with its `<picture>` and its link, but without the link into another one', async () => {
    const unit =
      '<a class="z" href="/big"><picture><source srcset="b.webp"><img src="a.png"></picture></a>';
    const landing = await read(
      `<div>${unit}</div><p>One</p><a href="#form"><div>Two</div><section>Three</section></a>`
    );
    expect(bare(landing, move(landing, EMPTY, 'm1', '<p>', 'before'))).toContain(
      `<media-put class="media-put-1">${unit.replace('<img', '<img class="media-scale-1"')}</media-put><p>One</p>`
    );
    const inside = bare(landing, move(landing, EMPTY, 'm1', '<section>', 'before'));
    expect(inside).toContain(
      '<div>Two</div><media-put class="media-put-1"><picture><source srcset="b.webp">' +
        '<img class="media-scale-1" src="a.png"></picture></media-put><section>'
    );
    expect(outline(inside)).toBe('div,p,a(div,media-put(picture(source,img)),section)');
  });

  it('lines up with the others put there in the order they came', async () => {
    const landing = await read(
      '<img src="a.png"><hr><img src="b.png"><hr><img src="c.png"><p>End</p>'
    );
    let state = move(landing, EMPTY, 'm3', '<p>', 'before');
    state = move(landing, state, 'm1', '<p>', 'before');
    state = move(landing, state, 'm2', '<p>', 'before');
    const order = (text: string) =>
      [...text.matchAll(/src="(.)\.png"/gu)].map(one => one[1]).join('');
    expect(order(bare(landing, state))).toBe('cab');
    expect(order(frame(landing, state))).toBe('cab');
  });

  it('beside a piece makes a row, and only while that piece is there', async () => {
    const landing = await read(
      '<div><img src="a.png"></div><div><img src="b.png"></div><p>End</p>'
    );
    const beside = move(landing, EMPTY, 'm1', '<p>', 'left');
    expect(bare(landing, beside)).toContain(
      '<media-row><media-put class="media-put-1"><img class="media-scale-1" src="a.png"></media-put><p>End</p></media-row>'
    );
    const pair = move(landing, EMPTY, 'm1', '<img src="b.png">', 'right');
    expect(bare(landing, pair)).toContain(
      '<media-row><media-put><img src="b.png"></media-put><media-put class="media-put-1"><img class="media-scale-1" src="a.png"></media-put></media-row>'
    );
    const alone = bare(landing, removeMedia(pair, 'm2'));
    expect(alone).not.toContain('media-row');
    expect(alone).toContain(
      '<media-put class="media-put-1"><img class="media-scale-1" src="a.png">'
    );
    expect(alone).not.toContain('b.png');
  });

  it('stays home when the page has no such place, and an added one goes last', async () => {
    const landing = await read('<body><div><img src="a.png"></div><p>End</p></body>');
    const nowhere = movePlace(EMPTY, 'm1', { at: 3, side: 'after' });
    expect(outline(bare(landing, nowhere))).toBe('div(img),p');
    const { state } = addPlace(EMPTY, 'index.html', { at: 3, side: 'after' });
    const text = bare(landing, changeMedia(state, 'n1', { file: PICTURE }));
    expect(text).toMatch(
      /<p>End<\/p><media-put class="media-put-n1"><img [^>]*><\/media-put><\/body>$/u
    );
  });

  it('leaves no hole after it, except where something else may be drawn', async () => {
    const landing = await read(
      '<style>.hero{background:url(bg.jpg)}</style>' +
        '<div class="card"><figure><img src="a.png"></figure></div>' +
        '<div class="hero"><img src="b.png"></div><div id="x"><img src="c.png"></div>' +
        '<div class="main-slider"><div class="slide"><img src="d.png"></div></div>' +
        '<div class="card"><img src="e.png"><p>Words</p></div>',
      { 'bg.jpg': 'b' }
    );
    let state = EMPTY;
    for (const { id, kind } of landing.media)
      if (kind !== 'background') state = removeMedia(state, id);
    const text = bare(landing, state);
    expect(text).toContain(
      '<div class="card" data-media-empty><figure data-media-empty></figure></div>'
    );
    expect(times(text, 'data-media-empty>')).toBe(2);
    expect(text).not.toContain('<img');
    // Something put into the box: it is not empty any more.
    const { state: filled } = addPlace(state, 'index.html', {
      at: at(landing, '<figure>'),
      side: 'after'
    });
    const kept = bare(landing, changeMedia(filled, 'n1', { file: PICTURE }));
    expect(kept).toContain('<div class="card"><figure data-media-empty></figure><media-put');
  });

  it('is what it was, byte for byte, once put back', async () => {
    const landing = await read('<div><img src="a.png"></div><p>One <img src="b.png"> two</p>\r\n');
    const { html } = landing.pages.get('index.html')!;
    let state = move(landing, EMPTY, 'm1', '<p>', 'after');
    state = removeMedia(state, 'm2');
    expect(pageOf(landing, state)).not.toBe(html);
    state = restoreMedia(movePlace(state, 'm1', null), 'm2');
    expect(state).toEqual(EMPTY);
    expect(build(landing, state).texts.size).toBe(0);
    expect(pageOf(landing, EMPTY)).toBe(html);
  });
});

describe('places on a page', () => {
  it('leave out the ones an end tag nobody wrote would move', async () => {
    const landing = await read(
      '<div><p>One<div class="x"><i></i><h2>Two</h2></div></div>' +
        '<ul><li><img src="a.png"><li>Three</ul>' +
        '<table><tr><td><img src="b.png"><td>Four</table>'
    );
    // Before it is still inside the paragraph, and so would be a row around it.
    expect(sidesAt(landing, '<div class="x">')).toEqual(['after']);
    expect(sidesAt(landing, '<h2>')).toEqual(['before', 'after', 'left', 'right']);
    expect(sidesAt(landing, '<li>')).toEqual([]);
    expect(sidesAt(landing, '<tr>')).toEqual([]);
    expect(sidesAt(landing, '<td>')).toEqual([]);
    for (const picture of ['<img src="a.png">', '<img src="b.png">'])
      expect(sidesAt(landing, picture)).toEqual(['before', 'after', 'left', 'right']);
    const state = move(landing, EMPTY, 'm2', '<img src="a.png">', 'after');
    expect(outline(bare(landing, state))).toContain('ul(li(img,media-put(img)),li)');
  });

  it('are what the browser makes of them, whatever the page forgot to close', async () => {
    const pages = [
      '<div><p>One<p>Two<div>Three</div><p>Four</div><section>Five</section>',
      '<p><b>One</p><div>Two</div><div>Three</div><p>Four</p>',
      '<div><a href="x">One<div>Two</div></div><div>Three</div>',
      '<table>lost<tr><td>One</table><div>Two</div>',
      '<div>One</div></div></p><section>Two</section></body></html><p>Three</p>',
      '<form><div><p>One</form></div><div>Two</div>',
      '<dl><dt>One<dd><div>Two</div></dl><button><div>Three</div></button><div>Four</div>'
    ];
    for (const html of pages) {
      const landing = await read(`<img src="a.png"><hr>${html}`);
      const own = outline(html);
      expect(landing.spots.length, html).toBeGreaterThan(0);
      for (const { at: place, sides } of landing.spots)
        for (const side of sides) {
          const text = bare(landing, movePlace(EMPTY, 'm1', { at: place, side }));
          const tree = outline(text);
          expect(times(tree, 'media-put(img)'), `${html} ${place} ${side}`).toBe(1);
          const without = tree
            .replace(/media-put\(img\)/gu, '')
            .replace(/media-row\(/gu, '(')
            .replace(/[(),]+/gu, ' ');
          expect(without.trim(), `${html} ${place} ${side}`).toBe(
            `hr ${own.replace(/[(),]+/gu, ' ')}`.trim()
          );
        }
    }
  });

  it('keep a paragraph whole around the picture in it', async () => {
    const landing = await read('<p><img src="a.png"></p><p><img src="b.png"></p><p>Words</p>');
    const beside = bare(landing, move(landing, EMPTY, 'm1', '<img src="b.png">', 'left'));
    expect(outline(beside)).toBe('p,p(media-row(media-put(img),media-put(img))),p');
    const before = bare(landing, move(landing, EMPTY, 'm1', '<img src="b.png">', 'before'));
    expect(outline(before)).toBe('p,p(media-put(img),img),p');
  });

  it('are not inside words, buttons, lists, sliders and what is not shown', async () => {
    const landing = await read(
      '<p>One <b>two</b> <img src="a.png"></p><button><span><i></i></span><em>x</em></button>' +
        '<div class="swiper-wrapper"><div class="swiper-slide"><h3>One</h3></div></div>' +
        '<noscript><div>No</div></noscript><script>let a = "<div></div>";</script>'
    );
    const places = landing.spots.map(
      spot => /^<[^>]+>/u.exec(landing.pages.get('index.html')!.html.slice(spot.at))![0]
    );
    expect(places).toEqual(['<p>', '<button>', '<div class="swiper-wrapper">', '<h3>']);
    expect(landing.media[0]).toMatchObject({ id: 'm1', inline: true });
  });
});

describe('an added field', () => {
  it('has numbers of its own beside the picture of the same number', async () => {
    const landing = await read('<div><img src="a.png"></div><p>End</p>');
    const added = addPlace(EMPTY, 'index.html', { at: at(landing, '<p>'), side: 'after' });
    let state = changeMedia(added.state, 'n1', { file: PICTURE, scale: 50 });
    state = alignPlace(state, 'm1', 'right');
    const text = pageOf(landing, state);
    expect(text).toContain('<img class="media-scale-1" src="a.png">');
    expect(text).toMatch(
      /<media-put class="media-put-n1"><img src="index-2\.webp" class="media-scale-n1" alt=""><\/media-put>/u
    );
    expect(text).toMatch(/\.media-scale-1[^\w-][^}]*margin-left:auto!important;margin-right:0!/u);
    expect(text).toMatch(/\.media-scale-n1[^\w-][^}]*width:min\(/u);
    expect([...build(landing, state).added]).toEqual([['index-2.webp', PICTURE]]);
  });

  it('is not in the finished page until it has a file, in the frame it is', async () => {
    const landing = await read('<div><img src="a.png"></div><p>End</p>');
    const { state } = addPlace(EMPTY, 'index.html', { at: at(landing, '<p>'), side: 'left' });
    expect(build(landing, state).texts.size).toBe(0);
    const shown = frame(landing, state);
    expect(shown).toMatch(
      /<media-row><media-put class="media-put-n1" data-soty-put="n1"><img data-soty-media="n1" data-soty-empty src="data:image\/svg\+xml,[^"]+" alt=""><\/media-put><p /u
    );
    const video = pageOf(landing, changeMedia(state, 'n1', { file: VIDEO }));
    expect(video).toMatch(
      /<video src="index-2\.mp4" poster="index-2\.webp" class="media-scale-n1" autoplay muted loop playsinline><\/video>/u
    );
  });

  it('goes to its own page only', async () => {
    const landing = await read('<p>One</p>', { 'two.html': '<p>Two</p>' });
    const { state } = addPlace(EMPTY, 'two.html', { at: 0, side: 'after' });
    const { texts } = build(landing, changeMedia(state, 'n1', { file: PICTURE }));
    expect([...texts.keys()]).toEqual(['two.html']);
  });
});

describe('a picture taken out of a text', () => {
  const html =
    '<meta charset="utf-8"><p class="t">One <a href="/x"><img src="a.png" alt="Hi"></a> two</p><div>Three</div>\n';

  it('leaves the text its marks, and comes back byte for byte', async () => {
    const landing = await read(html);
    const block = landing.blocks.find(one => one.source.includes('One'))!;
    expect(block.source).toBe('One <1><2/></1> two');
    const away = move(landing, EMPTY, 'm1', '<div>', 'after');
    expect(bare(landing, away)).toContain('<p class="t">One  two</p>');

    // A word is changed while the picture is away, and then changed back.
    const typed = editBlock(away, block, LANDING_UNKNOWN_LANGUAGE, 'Four <1><2/></1> two');
    const text = bare(landing, typed);
    expect(text).toContain('<p class="t">Four  two</p>');
    expect(times(text, '<img')).toBe(1);
    const home = movePlace(typed, 'm1', null);
    expect(pageOf(landing, home)).toBe(html.replace('One', 'Four'));
    const undone = editBlock(home, block, LANDING_UNKNOWN_LANGUAGE, block.source);
    expect(blockChanged(undone, block, LANDING_UNKNOWN_LANGUAGE)).toBe(false);
    expect(build(landing, undone).texts.size).toBe(0);
  });

  it('is out of the text in the other language too', async () => {
    const landing = await read(html);
    const block = landing.blocks.find(one => one.source.includes('One'))!;
    const known = { ...EMPTY, language: 'en', languages: ['uk'] };
    const words = { ...known, translations: { uk: { [block.id]: 'Один <1><2/></1> два' } } };
    const text = pageOf(landing, move(landing, words, 'm1', '<div>', 'after'), 'uk');
    expect(text).toContain('<p class="t">Один  два</p>');
    expect(times(text, '<img')).toBe(1);
    expect(pageOf(landing, words, 'uk')).toBe(html.replace('One', 'Один').replace('two', 'два'));
    // Words typed inside the picture's own link are not the picture.
    const inside = editBlock(
      move(landing, known, 'm1', '<div>', 'after'),
      block,
      'en',
      'One <1>more<2/></1> two'
    );
    expect(pageOf(landing, inside, 'en')).toContain('<p class="t">One more two</p>');
  });

  it('leaves unseen stand-ins in the frame, one id for one piece', async () => {
    const landing = await read(html);
    const shown = frame(landing, move(landing, EMPTY, 'm1', '<div>', 'after'));
    expect(shown).toContain(
      'One <soty-gone data-soty-m="1" style="display:contents">' +
        '<soty-gone data-soty-m="2" data-soty-atom style="display:none!important"></soty-gone>' +
        '</soty-gone> two</p>'
    );
    expect(shown).toMatch(
      /<media-put class="media-put-1" data-soty-put="m1"><a data-soty-link="l1" href="[^"]*"><img data-soty-media="m1" src="a\.png" alt="Hi"><\/a><\/media-put>/u
    );
    for (const name of ['data-soty-media="m1"', 'data-soty-m="1"', 'data-soty-m="2"'])
      expect(times(shown, name), name).toBe(1);
  });
});

describe('the frame', () => {
  it('knows its places by the original offsets, and the original is there for the asking', async () => {
    const landing = await read('<div><img src="a.png"></div><p>End</p>');
    const state = move(landing, EMPTY, 'm1', '<p>', 'after');
    const shown = frame(landing, state);
    const places = [...shown.matchAll(/ data-soty-at="(\d+)"/gu)].map(one => Number(one[1]));
    expect(places).toEqual([at(landing, '<div>'), at(landing, '<p>')]);
    expect(frame(landing, EMPTY)).toBe(frame(landing));
    expect(frame(landing)).toContain(`data-soty-at="${at(landing, '<img')}"`);
    expect(shown).toContain('data-media-empty');
  });

  it('has the pieces in the order the finished page has them', async () => {
    const landing = await read(
      'words<video src="a.mp4"></video>more<div><img src="b.png"></div><p>End</p>'
    );
    let state = move(landing, EMPTY, 'm2', '<video', 'before');
    const { state: next } = addPlace(state, 'index.html', {
      at: at(landing, '<video'),
      side: 'right'
    });
    state = changeMedia(next, 'n1', { file: PICTURE });
    const plain = (html: string) =>
      outline(html)
        .replace(/soty-run,?/gu, '')
        .replace(/,+$/u, '');
    expect(plain(frame(landing, state))).toBe(outline(bare(landing, state)));
  });
});

describe('a file of another kind', () => {
  it('puts a living picture for a picture, and a picture for a video and a player', async () => {
    const landing = await read(
      '<head><style>.b img,.c :not(img){width:9px}video{border:0}</style></head>' +
        '<div class="b"><picture><source srcset="x.webp"><img class="hero lazyload" id="h" width="9" ' +
        'height="9" style="color:red" data-src="a.png" src="s.gif" alt="A"></picture></div>' +
        '<video class="v" controls src="c.mp4"></video>' +
        '<iframe width="560" src="https://www.youtube.com/embed/x"></iframe>',
      { 'a.png': 'a', 'c.mp4': 'c' }
    );
    let state = changeMedia(EMPTY, 'm1', { file: VIDEO });
    state = changeMedia(state, 'm2', { file: PICTURE });
    state = changeMedia(state, 'm3', { file: PICTURE });
    const { texts, replaced } = build(landing, state);
    const text = texts.get('index.html')!;
    expect(text).toContain(
      '<div class="b"><video src="a-2.mp4" poster="a-2.webp" class="hero soty-was-img" id="h" ' +
        'style="color:red" autoplay muted loop playsinline></video></div>'
    );
    expect(text).toContain('<img src="c-2.webp" class="v soty-was-video" alt="">');
    expect(text).toContain('<img src="c-2.webp" class="soty-was-iframe" alt="">');
    expect(text).toContain('.b video:where(.soty-was-img){width:9px}');
    expect(text).toContain('img:where(.soty-was-video){border:0}');
    expect(text).toContain('.b img,.c :not(img){width:9px}');
    expect(text).toContain('.soty-was-img{opacity:1!important}');
    expect([...replaced]).toEqual(['a.png', 'c.mp4']);
  });

  it('writes no rule for it while there is none', async () => {
    const landing = await read('<style>img{width:9px}</style><img src="a.png"><p>One</p>');
    const text = pageOf(landing, changeMedia(EMPTY, 'm1', { file: PICTURE }));
    expect(text).not.toContain('soty-was');
  });

  it('repeats a rule with the addresses it has now, and no brackets cut in two', () => {
    const css = '.a:is(.b,.c) img[src],p{background:url(/x.png)}@media all{:is(img,b){top:0}}';
    const rooted = [{ start: css.indexOf('/x.png'), end: css.indexOf('/x.png'), text: '/key' }];
    expect(applyEdits(css, [...rooted, ...standRules(css, ['image'], rooted)])).toBe(
      '.a:is(.b,.c) img[src],p{background:url(/key/x.png)}' +
        '.a:is(.b,.c) video:where(.soty-was-img){background:url(/key/x.png)}' +
        '@media all{:is(img,b){top:0}}'
    );
    expect(playerCss('.a:not(iframe){top:0}')).toEqual([]);
  });

  it('drops the file of what was taken off, and does not pack the one that took its place', async () => {
    const landing = await read('<img src="a.png"><p>One</p>', { 'a.png': 'a' });
    const { added, replaced } = build(
      landing,
      removeMedia(changeMedia(EMPTY, 'm1', { file: PICTURE }), 'm1')
    );
    expect([...added]).toEqual([]);
    expect([...replaced]).toEqual(['a.png']);
  });
});
