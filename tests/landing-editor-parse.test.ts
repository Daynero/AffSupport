import { describe, expect, it } from 'vitest';
import {
  editBlock,
  emptyLandingState,
  LANDING_UNKNOWN_LANGUAGE,
  type LandingEditState
} from '../packages/shared/src/index.js';
import { cssAddresses, cssEdits, readBackgrounds } from '../apps/agent/src/landing-editor/css.js';
import { LandingFiles } from '../apps/agent/src/landing-editor/landing.js';
import {
  applyEdits,
  attributeText,
  parsePage,
  writePage,
  type ParsedPage
} from '../apps/agent/src/landing-editor/parse.js';
import { sniffMedia } from '../apps/agent/src/landing-editor/media.js';
import { annotatePage } from '../apps/agent/src/landing-editor/serve.js';
import { decodeText } from '../apps/agent/src/landing-editor/text.js';

const files = new LandingFiles(['index.html', 'img/a.png', 'img/b.jpg', 'v/clip.mp4']);
const parse = (html: string) =>
  parsePage('index.html', html, (address, base) => files.resolve('index.html', address, base), {
    blocks: 0,
    media: 0
  });
const sources = (page: ParsedPage) => page.blocks.map(block => block.source);
const write = (page: ParsedPage, state: LandingEditState = emptyLandingState()) =>
  writePage(page, state, LANDING_UNKNOWN_LANGUAGE, []);

/** Rewrites the only block with these words and gives back the page. */
function edit(html: string, from: string, to: string): string {
  const page = parse(html);
  const block = page.blocks.find(one => one.source.includes(from));
  if (!block) throw new Error(`No block with ${from} in ${JSON.stringify(sources(page))}`);
  return write(
    page,
    editBlock(emptyLandingState(), block, LANDING_UNKNOWN_LANGUAGE, block.source.replace(from, to))
  );
}

const PAGES: Record<string, string> = {
  plain:
    '<!doctype html><html lang="es"><head><title>One</title></head><body><p>Two</p></body></html>',
  'no head and no end tags': '<title>One<p>Two<p>Three<ul><li>Four<li>Five',
  'crossed marks': '<p>One <b>two <i>three</b> four</i> five</p><p>Six</p>',
  'text between table parts': '<table>lost<tr><td>One<td>Two <b>three</b></table><p>After</p>',
  'stray end tags': '</div><p>One</span></p></p><div>Two</div></body></html><p>Three',
  'conditional comments':
    '<head><!--[if lt IE 9]><script src="x.js"></script><![endif]--></head><p>One<!-- note --> two</p>',
  'template language': '<p>{{ user.name }} and {% if a < b %}one{% endif %}</p><p>Two</p>',
  'server code': '<?php echo "<p>no</p>"; ?><p>One <?= $price ?> two</p>',
  entities:
    '<p>One &amp; two&nbsp;&copy; 5&nbsp;&lt; 6&hellip;</p><p title="a &quot;b&quot;">x</p>',
  'odd attributes': "<p CLASS=a data-x='1' hidden>One</p><img src=img/a.png alt=Two><P>Three</P>",
  'line endings': '<div>\r\n  <p>One</p>\r\n\t<p>Two\r\n three</p>\r\n</div>\r\n',
  'byte order mark': '\uFEFF<!doctype html><p>One</p>',
  pre: '<pre>\n&lt;one\n  two</pre><textarea>\nthree</textarea>',
  svg: '<svg><title>One</title><text>Two</text></svg><p>Three</p>',
  'nothing to read': '',
  'cut in a tag': '<p>One</p><div class="a'
};

describe('reading and writing a page', () => {
  for (const [name, html] of Object.entries(PAGES)) {
    it(`gives an untouched page back byte for byte: ${name}`, () => {
      expect(write(parse(html))).toBe(html);
    });

    it(`changes nothing but the edited block: ${name}`, () => {
      const page = parse(html);
      for (const block of page.blocks) {
        const state = editBlock(emptyLandingState(), block, LANDING_UNKNOWN_LANGUAGE, 'Changed');
        const written = write(page, state);
        const tail = html.slice(block.span.end);
        expect(written.startsWith(html.slice(0, block.span.start))).toBe(true);
        expect(written.endsWith(tail)).toBe(true);
        expect(written).toContain('Changed');
      }
    });
  }

  it('keeps the marks, their attributes and the text around an edit', () => {
    expect(
      edit('<p>Hello, <b class="x">Ann</b>!<br> Bye</p><p>Next</p>', 'Hello', 'Good day')
    ).toBe('<p>Good day, <b class="x">Ann</b>!<br> Bye</p><p>Next</p>');
  });

  it('reads nested inline elements as one block', () => {
    const page = parse('<div><p>One <a href="#"><b>two <i>three</i></b></a> four</p></div>');
    expect(page.blocks).toHaveLength(1);
    expect(page.blocks[0]!.marks.map(mark => mark.tag)).toEqual(['a', 'b', 'i']);
  });

  it('writes typed markup as text', () => {
    const state = (page: ParsedPage) =>
      editBlock(
        emptyLandingState(),
        page.blocks[0]!,
        LANDING_UNKNOWN_LANGUAGE,
        '&lt;script&gt;alert(1)&lt;/script&gt; & "q"'
      );
    const page = parse('<p>One</p>');
    const written = write(page, state(page));
    expect(written).not.toContain('<script>');
    expect(parse(written).blocks).toHaveLength(1);
    const image = parse('<img src="img/a.png" alt="One">');
    const again = parse(write(image, state(image)));
    expect(again.media).toHaveLength(1);
    expect(again.blocks).toHaveLength(1);
  });

  it('offers the title and alternative texts, and no code or hidden data', () => {
    const page = parse(
      '<head><title>One</title><style>p{}</style></head><script>var a="no"</script>' +
        '<img src="img/a.png" alt="Two"><noscript>no</noscript><template><p>no</p></template><p>Three</p>'
    );
    expect(sources(page)).toEqual(['One', 'Two', 'Three']);
  });

  it('reads long rows of spaces and of comments without trying them every way', () => {
    const started = performance.now();
    const words = `One${' '.repeat(200_000)}<b>two</b>`;
    const comments = '<!-- x -->'.repeat(40);
    const page = parse(`<p>${words}</p><div>${comments}<b>Three</b> four \n</div>`);
    expect(write(page)).toBe(page.html);
    expect(page.blocks.at(-1)!.source).toBe('<1>Three</1> four');
    expect(sniffMedia(Buffer.from(`${comments}<p>`))).toBeNull();
    expect(sniffMedia(Buffer.from(`${comments}<svg>`))).toMatchObject({ extension: 'svg' });
    expect(performance.now() - started).toBeLessThan(5_000);
  });

  it('does not join texts that a table keeps apart', () => {
    expect(sources(parse('<table><tr><td>One</td><td>Two</td></tr></table>'))).toEqual([
      'One',
      'Two'
    ]);
  });
});

describe('pictures, videos and backgrounds', () => {
  it('finds every address of one picture', () => {
    const [picture, ...others] = parse(
      '<picture><source srcset="img/b.jpg 1x" type="image/jpeg">' +
        '<img src="data:," data-src="img/a.png" srcset="img/a.png 2x"></picture>'
    ).media;
    expect(others).toEqual([]);
    expect(picture).toMatchObject({ kind: 'image', file: expect.stringMatching(/^img\//u) });
    expect(picture!.places.map(place => place.attribute).sort()).toEqual([
      'data-src',
      'src',
      'srcset',
      'srcset',
      'type'
    ]);
  });

  it('knows a video, its sources and a player of another site', () => {
    const { media } = parse(
      '<video poster="img/a.png"><source src="v/clip.mp4" type="video/mp4"></video>' +
        '<iframe src="https://www.youtube.com/embed/x"></iframe><iframe src="https://maps.example/x"></iframe>'
    );
    expect(media.map(({ kind, file }) => ({ kind, file }))).toEqual([
      { kind: 'video', file: 'v/clip.mp4' },
      { kind: 'embed', file: null }
    ]);
  });

  it('counts one background for a file however often the CSS names it', () => {
    const css = `.a{background:url(img/a.png)}.b{background:url("./img/a.png")}
      /* url(img/b.jpg) */ @font-face{src:url(img/x.woff2)}`;
    const resolve = (address: string) => files.resolve('index.html', address);
    const found = readBackgrounds(
      [{ page: 'index.html', css, resolve }],
      { blocks: 0, media: 0 },
      9
    );
    expect([...found.values()].map(({ file, media }) => [file, media.sprite])).toEqual([
      ['img/a.png', false]
    ]);
  });

  it('marks a sheet of small pictures as one that is not replaced', () => {
    const css =
      '.a{background:url(img/a.png) 0 -20px}.b{background:url(img/a.png);background-position:-40px 0}';
    const resolve = (address: string) => files.resolve('index.html', address);
    const [sheet] = readBackgrounds(
      [{ page: 'index.html', css, resolve }],
      { blocks: 0, media: 0 },
      9
    ).values();
    expect(sheet!.media.sprite).toBe(true);
  });

  it('does not let a new address end the brackets around it', () => {
    const css = '.a{background:url(img/a.png)}';
    const written = applyEdits(
      css,
      cssEdits(css, () => "x) ; } body{color:red} '.png")
    );
    expect(cssAddresses(written)).toHaveLength(1);
    expect(written.match(/\{/gu)).toHaveLength(1 + 1);
  });
});

describe('the copy for the frame', () => {
  const html =
    '<html><head><link rel="stylesheet" href="/css/a.css"><style>.a{background:url(/img/a.png)}' +
    '@font-face{src:url(/f/x.woff2)}</style></head><body><script src="/js/a.js"></script>' +
    '<a href="/two.html">Two</a><img src="/img/a.png" srcset="/img/a.png 1x, /img/b.jpg 2x">' +
    '<div style="background:url(/img/b.jpg)">x</div><a href="//cdn.example/x">y</a>' +
    '<a href="https://site.example/">z</a></body></html>';

  it('leads addresses from the root behind the secret, and only those', () => {
    const page = parse(html);
    const framed = annotatePage(page, '/key/', {});
    expect(framed.match(/\/key\/p\//gu)).toHaveLength(9);
    expect(framed).not.toMatch(/["(, ]\/(?:css|img|js|f|two)/u);
    expect(framed).toContain('//cdn.example/x');
    expect(framed).toContain('https://site.example/');
    expect(write(page)).toBe(html);
  });

  it('gives a video in place of a player the look the player has', () => {
    const page = parse(
      '<style>.a iframe{top:0}</style><iframe src="//youtube.com/embed/x"></iframe>'
    );
    expect(annotatePage(page, '/key/', {})).toContain('.a iframe,.a video.soty-player{top:0}');
  });

  it('starts with the bridge and marks blocks without moving the text', () => {
    const framed = annotatePage(parse('<head></head><p>One <b>two</b></p>'), '/key/', {});
    expect(framed.indexOf('bridge.js')).toBeLessThan(framed.indexOf('<p'));
    // Sizes win over the landing's own layers only when their layer is named first.
    expect(framed).toContain('<head><style>@layer soty-size;</style>');
    expect(
      framed.replace(/<(script|style)[\s\S]*?<\/\1>| data-soty-[a-z]+(?:="[^"]*")?/gu, '')
    ).toBe('<head></head><p>One <b>two</b></p>');
  });
});

describe('encodings', () => {
  // «Привіт» in windows-1251.
  const bytes = Buffer.from([0xcf, 0xf0, 0xe8, 0xe2, 0xb3, 0xf2]);

  it('reads windows-1251 with and without a word about it', () => {
    const said = Buffer.concat([Buffer.from('<meta charset="windows-1251"><p>'), bytes]);
    expect(decodeText(said)).toEqual({
      text: '<meta charset="windows-1251"><p>Привіт',
      utf8: false
    });
    expect(decodeText(bytes)).toEqual({ text: 'Привіт', utf8: false });
  });

  it('believes the bytes before the page’s own word', () => {
    const html = '<meta charset="windows-1251"><p>Привіт 😀</p>';
    expect(decodeText(Buffer.from(html))).toEqual({ text: html, utf8: true });
  });

  it('reads UTF-8 with a letter cut in half as UTF-8', () => {
    const cut = (text: string) => Buffer.concat([Buffer.from(text), Buffer.from([0xd0])]);
    const said = '<meta charset="utf-8"><p>Так';
    expect(decodeText(cut(said))).toEqual({ text: `${said}\uFFFD`, utf8: true });
    expect(decodeText(cut('say("Замовити")'))).toEqual({
      text: 'say("Замовити")\uFFFD',
      utf8: true
    });
  });

  it('escapes what goes into an attribute', () => {
    expect(attributeText('alt', 'a "b" <c> & d')).not.toMatch(/="[^"]*"[^"]+"/u);
  });
});
