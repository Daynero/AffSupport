import { readdir, rm, stat, symlink, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import path from 'node:path';
import { chromium } from 'playwright-core';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  applyPictures,
  changeLink,
  changeMedia,
  emptyLandingState,
  hiddenWithOldWords,
  LANDING_BRIDGE_VERSION,
  scaleCss,
  type LandingEditState,
  type LandingLink,
  type LandingMediaFile
} from '../packages/shared/src/index.js';
import { LANDING_BRIDGE_SOURCE } from '../apps/agent/src/landing-editor/bridge.js';
import { buildLanding, type LandingChanges } from '../apps/agent/src/landing-editor/build.js';
import { readLanding, type Landing } from '../apps/agent/src/landing-editor/landing.js';
import { LandingProjects } from '../apps/agent/src/landing-editor/project.js';
import {
  startEditorAgent,
  writeLandingFolder,
  type LandingFixture
} from './support/landing-editor.js';
import { itRequiring, requireChromiumSandbox, requirePath } from './support/requires.js';
import { temporaryDirectory } from './support/temp-dir.js';
import { waitFor, waitForValue } from './support/wait.js';

const browser = { ...requirePath(chromium.executablePath()), names: ['chromium'] };
const sandboxedBrowser = await requireChromiumSandbox();

let root = '';
let cleanup = async () => {};
beforeEach(async () => {
  ({ path: root, cleanup } = await temporaryDirectory('soty-landing-pages-'));
});
afterEach(() => cleanup());

let count = 0;
const read = async (files: LandingFixture): Promise<Landing> =>
  readLanding(await writeLandingFolder(path.join(root, `site${(count += 1)}`), files));

const picture = (letter: string): LandingMediaFile => ({
  file: `${letter.repeat(16)}.webp`,
  kind: 'image',
  poster: null,
  size: 1
});
const NEW_NAME = picture('a').file;
const NEW = { [NEW_NAME]: picture('a') };

const build = (
  landing: Landing,
  state: LandingEditState,
  compress = false,
  more: Partial<LandingChanges> = {}
) =>
  buildLanding(landing, { state, boxes: {}, files: NEW, ...more }, '', compress, () =>
    Buffer.alloc(0)
  );

describe('a new name and price where no block is', () => {
  const page = (name: string, price: string) =>
    '<meta charset="utf-8">' +
    `<meta property="og:title" content="${name} za ${price}">` +
    `<meta name="twitter:description" content="${name}">` +
    '<meta property="og:url" content="https://detoxin.example/Detoxin">' +
    `<p title="${name}" aria-label="${price}">One</p>` +
    `<noscript><p class="Detoxin">${name} <b>${price}</b></p><img src="Detoxin.png" alt="${name}">` +
    '</noscript>' +
    `<template><span>${name}</span> <!-- Detoxin --></template>` +
    '<p data-x="Detoxin">1 149 zł, 149 złotych, Detoxin2, a@Detoxin.pl</p>' +
    '<form><input type="hidden" name="price" value="149">' +
    '<input type="hidden" name="offer" value="Detoxin"><input type="hidden" name="id" value="1149">' +
    '</form>';
  const entity = (found: string, value: string) => ({ found, value, forms: {} });
  const state = (): LandingEditState => {
    const empty = emptyLandingState();
    return {
      ...empty,
      entities: {
        ...empty.entities,
        product: entity('Detoxin', 'Slim & Co'),
        price: entity('149 zł', '199 zł')
      }
    };
  };

  it('takes the place of the old ones, and of nothing that only looks like them', async () => {
    const landing = await read({ 'index.html': page('Detoxin', '149 zł') });
    const made = build(landing, state()).texts.get('index.html')!;
    // Everything else, comments, classes and addresses included, is as it was.
    expect(made).toBe(page('Slim &amp; Co', '199 zł'));
  });

  it('renames a title that begins like «Name: …», and leaves what is an address', async () => {
    const head = (name: string) =>
      '<meta charset="utf-8">' +
      `<meta property="og:title" content="${name}: a natural way">` +
      '<meta property="og:image" content="https://cdn.example.com/Detoxin">' +
      '<meta name="twitter:app:url:iphone" content="app://Detoxin">';
    const landing = await read({ 'index.html': `${head('Detoxin')}<p>One</p>` });
    expect(build(landing, state()).texts.get('index.html')).toBe(
      `${head('Slim &amp; Co')}<p>One</p>`
    );
  });

  it('reads a sum with its thousands whole, however either side writes it', () => {
    const field = (name: string, value: string) => ({ page: 'index.html', name, value });
    const hidden = [
      field('price', '1149'),
      field('spaced', '1 149'),
      field('cents', '39.99'),
      field('dotted', '12.900,00'),
      field('quantity', '1'),
      field('thousands', '12')
    ];
    const names = (found: string) =>
      hiddenWithOldWords({ ...state().entities, price: entity(found, '5') }, hidden).map(
        one => one.name
      );
    expect(names('1\u00a0149 zł')).toEqual(['price', 'spaced']);
    expect(names('39,99 €')).toEqual(['cents']);
    expect(names('12 900 Ft')).toEqual(['dotted']);
  });

  it('leaves hidden fields, and says which of them still hold the old words', async () => {
    const landing = await read({ 'index.html': page('Detoxin', '149 zł') });
    expect(hiddenWithOldWords(state().entities, landing.hidden).map(one => one.name)).toEqual([
      'price',
      'offer'
    ]);
    expect(hiddenWithOldWords(emptyLandingState().entities, landing.hidden)).toEqual([]);
  });
});

describe('a script that says nothing of its encoding', () => {
  const script = Buffer.from('say("F\xe9licitations")', 'latin1');
  const page = (words: string) =>
    Buffer.from(`<meta charset="iso-8859-1"><p>${words}</p><script src="a.js"></script>`, 'latin1');

  it('is read as the pages say, and moves to UTF-8 as it was', async () => {
    for (const words of ['Caf\xe9', 'Cafe']) {
      const landing = await read({ 'index.html': page(words), 'a.js': script });
      expect(landing.encoding).toBe('iso-8859-1');
      const made = buildLanding(
        landing,
        { state: emptyLandingState(), boxes: {}, files: {} },
        '',
        true,
        () => script
      );
      expect(made.texts.get('a.js')).toBe('say("Félicitations")');
    }
  });

  it('is not read by an old `meta` of a page that is UTF-8', async () => {
    const landing = await read({ 'index.html': '<meta charset="iso-8859-1"><p>Привіт</p>' });
    expect(landing.encoding).toBeNull();
  });
});

describe('a landing with more in it than a project holds', () => {
  it('says that not all of it is offered', async () => {
    const whole = await read({ 'index.html': '<img src="a.png">', 'a.png': 'x' });
    expect(whole.partial).toBe(false);

    const full = await read({ 'index.html': '<img src="a.png">'.repeat(2_001), 'a.png': 'x' });
    expect([full.media.length, full.partial]).toEqual([2_000, true]);

    const long = await read({
      'index.html': '<p>One</p>'.repeat(5_000),
      'two.html': '<p>Two</p>'
    });
    expect([long.blocks.length, long.partial]).toEqual([5_000, true]);
  });
});

/** Three levels of folders, a picture and a stylesheet shared by all of them. */
const SITE: LandingFixture = {
  'index.html':
    '<title>Start</title><link rel="stylesheet" href="css/all.css"><p>One</p>' +
    '<a href="shop/">Shop</a><a href="shop/item/one.html?x=1#buy">Item</a><a href="gone.html">Gone</a>' +
    '<a href="#">Top</a><a href="">Nothing</a><a href="javascript:void(0)">Script</a>' +
    '<a href="../beyond.html">Beyond</a><a href="https://other.example/">Other</a>' +
    '<a href="files/a.pdf">File</a><a>No address</a>' +
    '<form action="shop/thanks.html"><button>Send</button></form>' +
    '<iframe src="shop/item/one.html"></iframe>' +
    '<map name="m"><area href="shop/index.html"></map><img src="img/a.png" usemap="#m">',
  'shop/index.html':
    '<link rel="stylesheet" href="../css/all.css"><p>Two</p><img src="../img/a.png">' +
    '<a href="../index.html">Home</a><a href="item/one.html">Item</a>',
  'shop/thanks.html': '<title> Thank\n you </title><p>Three</p><a href="/index.html">Home</a>',
  'shop/item/one.html':
    '<title>Item</title><link rel="stylesheet" href="../../css/all.css"><p>Four</p>' +
    '<img src="../../img/a.png"><a href="../../index.html">Home</a><a href="../../../out.html">Out</a>',
  'css/all.css': '@import "more.css";.hero{background:url(../img/bg.png)}',
  'css/more.css': '.b{background:url("../img/more.png")}',
  'img/a.png': 'a',
  'img/bg.png': 'bg',
  'img/more.png': 'more',
  'files/a.pdf': 'pdf'
};

const linkOf = (landing: Landing, page: string, href: string): LandingLink => {
  const link = landing.links.find(one => one.page === page && one.href === href);
  if (!link) throw new Error(`No link ${href} on ${page}`);
  return link;
};

describe('the pages of a landing and what leads between them', () => {
  it('knows where every link goes, and which go nowhere', async () => {
    const landing = await read(SITE);
    const start = landing.links
      .filter(one => one.page === 'index.html')
      .map(({ via, href, to, broken }) => [via, href, to, broken]);
    expect(start).toEqual([
      ['link', 'shop/', 'shop/index.html', false],
      ['link', 'shop/item/one.html?x=1#buy', 'shop/item/one.html', false],
      ['link', 'gone.html', null, true],
      ['link', '#', null, false],
      ['link', '', null, false],
      ['link', 'javascript:void(0)', null, false],
      ['link', '../beyond.html', null, true],
      ['link', 'https://other.example/', null, false],
      ['link', 'files/a.pdf', null, false],
      ['form', 'shop/thanks.html', 'shop/thanks.html', false],
      ['frame', 'shop/item/one.html', 'shop/item/one.html', false],
      ['link', 'shop/index.html', 'shop/index.html', false]
    ]);
    expect(linkOf(landing, 'shop/thanks.html', '/index.html').to).toBe('index.html');
    expect(linkOf(landing, 'shop/item/one.html', '../../index.html').to).toBe('index.html');
    expect(linkOf(landing, 'shop/item/one.html', '../../../out.html').to).toBeNull();
    expect(new Set(landing.links.map(({ id }) => id)).size).toBe(landing.links.length);
  });

  it('names every page a background from shared CSS is on', async () => {
    const landing = await read(SITE);
    const on = (file: string) => landing.media.find(one => one.file === file)?.pages;
    const styled = ['index.html', 'shop/index.html', 'shop/item/one.html'];
    expect([...(on('img/bg.png') ?? [])].sort()).toEqual(styled);
    expect([...(on('img/more.png') ?? [])].sort()).toEqual(styled);
  });

  it('writes a changed address and leaves every other byte', async () => {
    const landing = await read(SITE);
    const link = linkOf(landing, 'index.html', 'gone.html');
    const form = linkOf(landing, 'index.html', 'shop/thanks.html');
    let state = changeLink(emptyLandingState(), link, 'https://x.example/?a=1&b="2"><script>');
    state = changeLink(state, form, 'shop/index.html');
    const { texts } = build(landing, state);
    expect([...texts.keys()]).toEqual(['index.html']);
    const html = texts.get('index.html')!;
    expect(html).not.toContain('"><script>');
    expect(html.replace(/href="https:\/\/x\.example[^"]*"/u, 'href="gone.html"')).toBe(
      String(SITE['index.html']).replace('action="shop/thanks.html"', 'action="shop/index.html"')
    );
    const again = await read({ ...SITE, 'index.html': html });
    expect(linkOf(again, 'index.html', 'https://x.example/?a=1&b="2"><script>').via).toBe('link');
  });

  it('writes no script as an address, even when the state has one', async () => {
    const landing = await read(SITE);
    const { id } = linkOf(landing, 'index.html', 'gone.html');
    const state = emptyLandingState();
    for (const href of ['javascript:alert(1)', ' JaVa\nScript:alert(1)', 'data:text/html,x', ''])
      expect(build(landing, { ...state, links: { [id]: href } }).texts.size).toBe(0);
  });

  it('puts one new picture on pages of different depth by their own addresses', async () => {
    const landing = await read(SITE);
    let state = emptyLandingState();
    for (const { id, file } of landing.media)
      if (file !== 'img/more.png') state = changeMedia(state, id, { file: NEW_NAME });
    const { texts, added } = build(landing, state);
    expect([...added.keys()]).toEqual(['img/bg-2.webp']);
    expect(texts.get('index.html')).toContain('src="img/bg-2.webp"');
    expect(texts.get('shop/index.html')).toContain('src="../img/bg-2.webp"');
    expect(texts.get('shop/item/one.html')).toContain('src="../../img/bg-2.webp"');
    expect(texts.get('css/all.css')).toContain('../img/bg-2.webp');
    expect(texts.get('index.html')).toContain('<iframe src="shop/item/one.html">');
    expect(texts.has('shop/thanks.html')).toBe(false);
  });
});

describe('a page that counts its addresses from another site', () => {
  const HTML =
    '<head><base href="https://far.example/dir/"><title>One</title></head><img src="img/a.png">' +
    '<img src="img/far.png" srcset="img/far.png 1x, img/a.png 2x, data:image/gif;base64,AA== 3x">' +
    '<a href="next.html">Two</a><a href="#x">Here</a>';
  const files = { 'index.html': HTML, 'img/a.png': 'a' };

  it('is left as it is until something of ours is put there', async () => {
    const landing = await read(files);
    expect(build(landing, emptyLandingState()).texts.size).toBe(0);
  });

  it('asks for the new file at home, and for the rest where it asked before', async () => {
    const landing = await read(files);
    const { id } = landing.media[0]!;
    const { texts, added } = build(
      landing,
      changeMedia(emptyLandingState(), id, { file: NEW_NAME })
    );
    const html = texts.get('index.html')!;
    const [[name, file]] = [...added] as [[string, string]];
    expect(file).toBe(NEW_NAME);
    expect(html).not.toContain('href="https://far.example/dir/"');
    expect(html).toContain(`<img src="${name}">`);
    expect(html).toContain('src="https://far.example/dir/img/far.png"');
    expect(html).toContain(
      'srcset="https://far.example/dir/img/far.png 1x, img/a.png 2x, data:image/gif;base64,AA== 3x"'
    );
    expect(html).toContain('href="https://far.example/dir/next.html"');
    expect(html).toContain('href="#x"');
  });
});

describe('what the archive and the preview must agree on', () => {
  it('draws a new file of another shape by the same rule', async () => {
    const landing = await read({ 'index.html': '<p>One</p><img src="a.png">', 'a.png': 'a' });
    const { id } = landing.media[0]!;
    const boxes = { [id]: [360, 1280].map(v => ({ v, w: 200, h: 100, x: 180 })) };
    const rule = (replaced: boolean) =>
      scaleCss(`.media-scale-${id.replace(/\D/gu, '')}`, 50, boxes[id]!, replaced);
    expect(rule(true)).not.toBe(rule(false));
    const written = (file?: string) =>
      build(
        landing,
        changeMedia(emptyLandingState(), id, { scale: 50, ...(file ? { file } : {}) }),
        false,
        { boxes }
      ).texts.get('index.html');
    expect(written()).toContain(rule(false));
    expect(written(NEW_NAME)).toContain(rule(true));
  });

  it('takes the important word out of the style of a picture that has a size', async () => {
    const style = 'width:100% !important;border:0';
    const landing = await read({
      'index.html': `<p>One</p><img src="a.png" style="${style}"><img src="b.png" style="${style}">`,
      'a.png': 'a',
      'b.png': 'b'
    });
    const { id } = landing.media[0]!;
    const boxes = { [id]: [{ v: 1280, w: 200, h: 100, x: 180 }] };
    const state = changeMedia(emptyLandingState(), id, { scale: 50 });
    const html = build(landing, state, false, { boxes }).texts.get('index.html')!;
    expect(html).toContain('style="width:100% ;border:0"');
    expect(html).toContain(`<img src="b.png" style="${style}">`);
  });

  it('writes the new background and the size into one style', async () => {
    const landing = await read({
      'index.html': '<p>One</p><img src="a.png" style="background:url(b.png);width:9px!important">',
      'a.png': 'a',
      'b.png': 'b'
    });
    const picture = landing.media.find(({ kind }) => kind === 'image')!;
    const behind = landing.media.find(({ kind }) => kind === 'background')!;
    const boxes = { [picture.id]: [{ v: 1280, w: 200, h: 100, x: 180 }] };
    const sized = changeMedia(emptyLandingState(), picture.id, { scale: 50 });
    const state = changeMedia(sized, behind.id, { file: NEW_NAME });
    const html = build(landing, state, false, { boxes }).texts.get('index.html')!;
    expect(html).not.toContain('b.png');
    expect(html).not.toContain('9px!important');
    expect(html).toContain('width:9px');
  });

  it('says of a script now in UTF-8 that it is', async () => {
    const landing = await read({
      'index.html':
        '<meta charset="utf-8"><p>One</p><script charset="windows-1251" src="a.js"></script>' +
        '<script charset="windows-1251" src="https://far.example/b.js"></script>',
      'a.js': 'x'
    });
    expect(build(landing, emptyLandingState()).texts.size).toBe(0);
    const html = build(landing, emptyLandingState(), true).texts.get('index.html')!;
    expect(html).toContain('<script charset="utf-8" src="a.js">');
    expect(html).toContain('<script charset="windows-1251" src="https://far.example/b.js">');
  });

  it('gives two new files names that differ in more than letter case', async () => {
    const landing = await read({
      'index.html': '<p>One</p><img src="Hero.png"><img src="hero.jpg">',
      'Hero.png': 'a',
      'hero.jpg': 'b'
    });
    const second = picture('b').file;
    let state = changeMedia(emptyLandingState(), landing.media[0]!.id, { file: NEW_NAME });
    state = changeMedia(state, landing.media[1]!.id, { file: second });
    const { added } = build(landing, state, false, {
      files: { ...NEW, [second]: picture('b') }
    });
    expect([...added.keys()]).toHaveLength(2);
    expect(new Set([...added.keys()].map(name => name.toLowerCase())).size).toBe(2);
  });
});

describe('the script inside the preview', () => {
  itRequiring(
    browser,
    'shows a link to the app and opens nothing itself',
    async () => {
      const landing = await read(SITE);
      const link = linkOf(landing, 'index.html', 'shop/');
      const chrome = await chromium.launch();
      try {
        const page = await chrome.newPage();
        const channel = 'c'.repeat(16);
        const html = `<script>${LANDING_BRIDGE_SOURCE}</script><p>One</p><a href="/gone" data-soty-link="${link.id}">Shop</a>`;
        await page.route('**/*', route =>
          route.request().url().includes('/frame')
            ? route.fulfill({ contentType: 'text/html', body: html })
            : route.fulfill({
                contentType: 'text/html',
                body: `<script>window.said=[];addEventListener('message',e=>said.push(e.data))</script>
                  <iframe sandbox="allow-scripts" width="600" height="300" src="/frame?soty-channel=${channel}"></iframe>`
              })
        );
        await page.goto('http://preview.test/');
        const said = (type: string) =>
          page.evaluate(
            wanted =>
              (window as unknown as { said: { type: string }[] }).said.filter(
                one => one.type === wanted
              ),
            type
          );
        const frame = page.frames()[1]!;
        await frame.locator('a').hover();
        await waitFor(async () => (await said('link')).length === 1, { describe: 'the link' });
        expect(await said('link')).toMatchObject([{ channel, rect: { id: link.id } }]);
        await frame.locator('p').hover();
        await waitFor(async () => (await said('link')).length === 2, { describe: 'its end' });
        expect((await said('link'))[1]).toMatchObject({ rect: null });
        await frame.locator('a').click();
        // A click made by the landing's own script is not the person's. Both keys: with the other
        // system's one alone the browser follows the link in the frame itself.
        await frame.evaluate(() =>
          document.querySelector('a')!.dispatchEvent(
            new MouseEvent('click', {
              metaKey: true,
              ctrlKey: true,
              bubbles: true,
              cancelable: true
            })
          )
        );
        await frame.locator('a').click({ modifiers: ['ControlOrMeta'] });
        await waitFor(async () => (await said('go')).length > 0, { describe: 'the way there' });
        expect(await said('go')).toMatchObject([{ linkId: link.id }]);
        expect(frame.url()).toContain('/frame');
      } finally {
        await chrome.close();
      }
    },
    60_000
  );

  itRequiring(
    browser,
    'measures pictures that never come into view, and the drawn copy of a clone',
    async () => {
      const svg = (color: string) =>
        `<svg xmlns="http://www.w3.org/2000/svg" width="200" height="100"><rect width="200" height="100" fill="${color}"/></svg>`;
      const channel = 'c'.repeat(16);
      // No doctype, and a root narrower than the screen: its width is not the screen's.
      const html = `<html style="max-width:300px"><head><script>${LANDING_BRIDGE_SOURCE}</script></head><body>
        <img data-soty-media="m3" src="/a.svg" style="display:none"><img data-soty-media="m3" src="/a.svg">
        <div style="height:9000px"></div><img data-soty-media="m1" loading="lazy" src="/b.svg">
        <img data-soty-media="m2" data-src="/c.svg">
        <div style="position:fixed;inset:0;overflow:auto"><img data-soty-media="m4" src="/late.svg"></div></body></html>`;
      type Said = { type: string; width: number; boxes: { id: string; w: number; h: number }[] };
      const chrome = await chromium.launch();
      try {
        const page = await chrome.newPage();
        let answer = () => {};
        const held = new Promise<void>(resolve => (answer = resolve));
        await page.route('**/*', async route => {
          const url = route.request().url();
          if (url.includes('late')) await held;
          if (url.includes('.svg'))
            return route.fulfill({ contentType: 'image/svg+xml', body: svg('red') });
          return route.fulfill({
            contentType: 'text/html',
            body: url.includes('/frame')
              ? html
              : `<script>window.said=[];addEventListener('message',e=>said.push(e.data))</script>
                <iframe sandbox="allow-scripts" width="600" height="300" src="/frame?soty-channel=${channel}"></iframe>`
          });
        });
        // The late picture holds the page's own `load` back.
        await page.goto('http://preview.test/', { waitUntil: 'domcontentloaded' });
        await waitFor(
          () =>
            page.evaluate(() =>
              (window as unknown as { said: Said[] }).said.some(one => one.type === 'ready')
            ),
          { describe: 'the page' }
        );
        await page.evaluate(
          message => document.querySelector('iframe')!.contentWindow!.postMessage(message, '*'),
          { v: LANDING_BRIDGE_VERSION, channel, type: 'measure' }
        );
        const measured = () =>
          page.evaluate(() =>
            (window as unknown as { said: Said[] }).said.find(one => one.type === 'measured')
          );
        await waitFor(async () => Boolean(await measured()), { describe: 'the sizes' });
        const { width, boxes } = (await measured())!;
        expect(width).toBe(600);
        expect(boxes.map(({ id, w, h }) => [id, w, h])).toEqual([
          ['m3', 0, 0],
          ['m3', 200, 100],
          ['m1', 200, 100],
          ['m2', 200, 100],
          ['m4', 0, 0]
        ]);
        // It comes late and moves nothing around it: its load is the only sign.
        type Rects = { type: string; rects: { id: string; w: number }[] };
        const late = () =>
          page.evaluate(() =>
            (window as unknown as { said: Rects[] }).said.some(
              one => one.type === 'rects' && one.rects.some(({ id, w }) => id === 'm4' && w === 200)
            )
          );
        expect(await late()).toBe(false);
        answer();
        await waitFor(late, { describe: 'the late picture' });
      } finally {
        await chrome.close();
      }
    },
    60_000
  );

  itRequiring(
    browser,
    'sizes a picture whole, whatever the landing makes of it',
    async () => {
      const channel = 'c'.repeat(16);
      const svg =
        '<svg xmlns="http://www.w3.org/2000/svg" width="200" height="100"><rect width="200" height="100"/></svg>';
      // Both of the owner's landings: a block that cuts, and a comment with an important width.
      const html = `<!doctype html><html><head><style>body{margin:0}img{display:block}#c img{width:100%!important}</style>
        <script>${LANDING_BRIDGE_SOURCE}</script></head><body>
        <div style="overflow:hidden;width:500px;margin:auto"><div style="width:300px"><img data-soty-media="m1" src="/a.svg" style="width:100%"></div></div>
        <div id="c" style="overflow:hidden;width:300px"><img data-soty-media="m2" src="/a.svg" style="width:100% !important"></div>
        <img data-soty-media="m3" src="/a.svg" style="width:200px;margin:auto;transition:width .3s"></body></html>`;
      type Box = { id: string; w: number; h: number; x: number; m?: number; a?: number };
      type Said = { type: string; boxes: Box[]; rects: { id: string; own: number }[] };
      const chrome = await chromium.launch();
      try {
        const page = await chrome.newPage();
        await page.route('**/*', route =>
          route.request().url().includes('.svg')
            ? route.fulfill({ contentType: 'image/svg+xml', body: svg })
            : route.fulfill({
                contentType: 'text/html',
                body: route.request().url().includes('/frame')
                  ? html
                  : `<script>window.said=[];addEventListener('message',e=>said.push(e.data))</script>
                    <iframe sandbox="allow-scripts" width="600" height="900" src="/frame?soty-channel=${channel}"></iframe>`
              })
        );
        await page.goto('http://preview.test/');
        const last = (type: string) =>
          page.evaluate(
            wanted =>
              (window as unknown as { said: Said[] }).said
                .filter(one => one.type === wanted)
                .at(-1),
            type
          );
        const tell = (message: object) =>
          page.evaluate(
            data => document.querySelector('iframe')!.contentWindow!.postMessage(data, '*'),
            { v: LANDING_BRIDGE_VERSION, channel, ...message }
          );
        await tell({ type: 'measure' });
        await waitFor(async () => Boolean(await last('measured')), { describe: 'the sizes' });
        const { boxes } = (await last('measured'))!;
        expect(boxes).toMatchObject([
          { id: 'm1', w: 300, a: 0 },
          { id: 'm2', w: 300, m: 300 },
          { id: 'm3', w: 200, a: 1 }
        ]);
        // It ends where the block cuts, to a hundredth of the picture.
        expect(boxes[0]!.m).toBeGreaterThan(495);
        expect(boxes[0]!.m).toBeLessThanOrEqual(500);

        const draw = async (scale: number) => {
          const css = boxes
            .map(({ id, ...box }) =>
              scaleCss(`[data-soty-media="${id}"]`, scale, [{ v: 600, ...box }])
            )
            .join('');
          await tell({ type: 'render', blocks: {}, media: {}, css, language: 'en' });
          const seen = async () =>
            Object.fromEntries((await last('rects'))!.rects.map(({ id, own }) => [id, own]));
          // The last one goes there slowly, and the number must not stay behind it.
          const goal = 2 * scale;
          await waitFor(async () => Math.abs((await seen()).m3! - goal) < 0.1, {
            describe: `the picture at ${scale} %`
          });
          const now = await page.frames()[1]!.evaluate(() =>
            [...document.querySelectorAll('img')].map(node => {
              const { left, right, width, height } = node.getBoundingClientRect();
              return { left, right, ratio: width / height };
            })
          );
          for (const { ratio } of now) expect(ratio).toBeCloseTo(2, 1);
          return { now, seen: await seen() };
        };
        const large = await draw(156);
        expect(large.now[0]!.left).toBeCloseTo(50, 0);
        expect(large.now[0]!.right).toBeCloseTo(50 + 468, 0);
        expect(Math.abs(large.now[2]!.left + large.now[2]!.right - 600)).toBeLessThan(2);
        const small = await draw(10);
        expect(small.seen).toMatchObject({ m1: 30, m2: 30, m3: 20 });
        const most = await draw(300);
        expect(most.now[0]!.right).toBeLessThanOrEqual(550);
        expect(most.now[1]!.right).toBeLessThanOrEqual(300);
      } finally {
        await chrome.close();
      }
    },
    60_000
  );

  it('tells how far a picture may grow by trying it on', async () => {
    const channel = 'c'.repeat(16);
    const img = (id: string, style = '') =>
      `<img data-soty-media="${id}" src="/a.svg" style="width:200px;height:100px;${style}">`;
    const slide = (id: string) => `<div style="flex:0 0 600px;text-align:center">${img(id)}</div>`;
    const html = `<!doctype html><html><head><style>body{margin:0}img{display:block}section{width:600px;margin:auto}</style>
        <script>${LANDING_BRIDGE_SOURCE}</script></head><body>
        <section>${img('turned', 'margin:160px auto;transform:rotate(90deg)')}</section>
        <section style="overflow:hidden"><div style="position:relative;height:400px">${img('hung', 'position:absolute;left:100px')}</div></section>
        <section style="display:flex">${img('one')}${img('two')}</section>
        <section style="text-align:center"><div style="display:inline-block;overflow:hidden">${img('framed')}</div></section>
        <section style="overflow:hidden"><div style="display:flex">${slide('first')}${slide('second')}</div></section>
        <section style="overflow:hidden;height:160px">${img('card')}<p style="margin:0;height:20px">Words</p></section>
        <section style="position:relative">${img('hero', 'margin:auto')}<div style="position:absolute;top:0;right:-200px">${img('medal')}</div></section>
        <section style="overflow:hidden"><div style="display:flex">${[1, 2, 3].map(n => `<div style="flex:0 0 50%">${img(`half${n}`, 'width:100%')}</div>`).join('')}</div></section>
        <section style="width:350px;text-align:center">${[1, 2].map(n => `<div style="display:inline-block">${img(`under${n}`)}<p>Item</p></div>`).join(' ')}</section>
        <section>${img('coming', 'margin:auto;opacity:0;transform:translateX(-300px)')}</section></body></html>`;
    type Box = { id: string; w: number; h: number; m: number; a: number };
    const chrome = await chromium.launch();
    try {
      const page = await chrome.newPage();
      await page.route('**/*', route =>
        route.fulfill(
          route.request().url().includes('.svg')
            ? { contentType: 'image/svg+xml', body: '<svg xmlns="http://www.w3.org/2000/svg"/>' }
            : {
                contentType: 'text/html',
                body: route.request().url().includes('/frame')
                  ? html
                  : `<script>window.said=[];addEventListener('message',e=>said.push(e.data))</script>
                      <iframe sandbox="allow-scripts" width="1000" height="900" src="/frame?soty-channel=${channel}"></iframe>`
              }
        )
      );
      await page.goto('http://preview.test/');
      await page.evaluate(
        data => document.querySelector('iframe')!.contentWindow!.postMessage(data, '*'),
        { v: LANDING_BRIDGE_VERSION, channel, type: 'measure' }
      );
      const measured = () =>
        page.evaluate(
          () =>
            (window as unknown as { said: { type: string; boxes: Box[] }[] }).said.find(
              one => one.type === 'measured'
            )?.boxes
        );
      await waitFor(async () => Boolean(await measured()), { describe: 'the sizes' });
      const boxes = Object.fromEntries((await measured())!.map(({ id, ...box }) => [id, box]));
      const room = (id: string) => boxes[id]!.m;
      expect(boxes.turned).toMatchObject({ w: 200, h: 100, m: 600 });
      // Cut by the block outside of the one it hangs on.
      expect(room('hung')).toBeGreaterThan(495);
      expect(room('hung')).toBeLessThanOrEqual(501);
      // Two on one line may both be made as large as they can be.
      expect(room('one') + room('two')).toBeLessThanOrEqual(802);
      expect(room('one')).toBeGreaterThan(300);
      // A frame as wide as its picture widens with it.
      expect(room('framed')).toBe(600);
      expect([room('first'), room('second')]).toEqual([600, 600]);
      // The words under it stay in the card.
      expect(room('card')).toBeGreaterThan(260);
      expect(room('card')).toBeLessThanOrEqual(283);
      expect(room('coming')).toBe(600);
      // One at the edge that cannot grow does not hold the other.
      expect(room('medal')).toBeLessThan(210);
      expect(room('hero')).toBeGreaterThan(300);
      // A slide that would stretch with its picture is cut by the carousel.
      expect(room('half3')).toBeLessThanOrEqual(303);
      // Cards one under another keep their own width, or two of them would meet on one line.
      expect(boxes.under1).toMatchObject({ a: 0 });
      expect(room('under1')).toBeGreaterThan(340);
      expect(room('under1')).toBeLessThanOrEqual(352);
    } finally {
      await chrome.close();
    }
  }, 60_000);

  it('is one that a browser can read, and tells of links', () => {
    expect(() => new Function(LANDING_BRIDGE_SOURCE)).not.toThrow();
    expect(LANDING_BRIDGE_SOURCE).toContain(`const V = ${LANDING_BRIDGE_VERSION};`);
    for (const part of ["type: 'link'", "type: 'go'", 'event.isTrusted'])
      expect(LANDING_BRIDGE_SOURCE).toContain(part);
  });
});

describe('a project whose landing changed under it', () => {
  let projects: LandingProjects | null = null;
  afterEach(async () => {
    await projects?.shutdown();
    projects = null;
  });

  it('takes the links and pictures along to their new places', async () => {
    const from = await writeLandingFolder(path.join(root, 'site'), {
      'index.html': '<p>One</p><img src="a.png"><a href="gone.html">Two</a>',
      'a.png': 'a',
      'b.png': 'b'
    });
    projects = new LandingProjects([], () => false);
    const source = { name: 'site', kind: 'folder', path: from, beside: root } as const;
    const { id, folder, landing } = await projects.open(source);
    const state = changeLink(
      applyPictures(emptyLandingState(), {
        [landing.media[0]!.id]: { text: 'One', language: 'en' }
      }),
      landing.links[0]!,
      'https://x.example/'
    );
    await projects.get(id).save({ revision: 0, state });
    await projects.close(id);
    await writeFile(
      path.join(folder, 'source', 'index.html'),
      '<p>One</p><img src="b.png"><a href="new.html">Zero</a><img src="a.png"><a href="gone.html">Two</a>'
    );
    const again = await projects.openRecent(id);
    const view = again.view();
    const link = view.links.find(one => one.href === 'gone.html')!;
    const picture = view.media.find(one => one.file === 'a.png')!;
    expect(view.state.links).toEqual({ [link.id]: 'https://x.example/' });
    expect(view.state.pictures).toEqual({ [picture.id]: true });
    expect(view.state.drawn).toEqual({ [picture.id]: { text: 'One', language: 'en' } });
  });
});

describe('the small pictures of pages', () => {
  let started: Awaited<ReturnType<typeof startEditorAgent>> | null = null;
  afterEach(async () => {
    await started?.agent.app.close();
    started = null;
  });

  const open = async (files: LandingFixture) => {
    started = await startEditorAgent(true);
    const from = await writeLandingFolder(path.join(root, 'site'), files);
    const project = await started.editor['projects']!.open({
      name: 'site',
      kind: 'folder',
      path: from,
      beside: root
    });
    const ask = (page: string) =>
      started!.call(
        'GET',
        `projects/${project.id}/pages/thumbnail?page=${encodeURIComponent(page)}`
      );
    return { project, ask };
  };

  it('are of the pages of the landing and of nothing else', async () => {
    const { project, ask } = await open(SITE);
    await writeFile(path.join(project.folder, 'x.html'), '<p>x</p>');
    for (const page of [
      '',
      '../x.html',
      '../../project.json',
      '/etc/hosts',
      'shop/../index.html',
      'css/all.css',
      'none.html',
      'https://other.example/'
    ]) {
      const { statusCode, json } = await ask(page);
      expect([page, statusCode, json()]).toEqual([page, 404, { error: 'LANDING_NOT_FOUND' }]);
    }
    await expect(stat(path.join(project.folder, 'thumbnails'))).rejects.toThrow();
  });

  it('are kept in the project, and never read through a link', async () => {
    const { project, ask } = await open({ 'index.html': '<p>One</p>' });
    const secret = path.join(root, 'secret');
    await writeLandingFolder(secret, { 'a.txt': 'private' });
    await symlink(secret, path.join(project.folder, 'thumbnails'));
    const answer = await ask('index.html');
    expect(answer.statusCode).toBe(404);
    expect(await readdir(secret)).toEqual(['a.txt']);
    await rm(path.join(project.folder, 'thumbnails'));
  });

  itRequiring(
    sandboxedBrowser,
    'are drawn once, without a request to another site',
    async () => {
      const asked: string[] = [];
      const other = createServer((request, response) => {
        asked.push(request.url!);
        response.end('ok');
      });
      await new Promise<void>(resolve => other.listen(0, '127.0.0.1', resolve));
      const far = `http://127.0.0.1:${(other.address() as AddressInfo).port}`;
      const { project, ask } = await open({
        ...SITE,
        'shop/item/one.html': `${String(SITE['shop/item/one.html'])}<img src="${far}/a.png">
          <script>fetch('${far}/b');new Image().src='${far}/c';location='${far}/d'</script>`
      });
      // On a busy computer the browser's first start may outlast one answer; it goes on meanwhile.
      const first = await waitForValue(
        async () => {
          const answer = await ask('shop/item/one.html');
          return answer.statusCode === 200 ? answer : null;
        },
        { timeoutMs: 120_000, intervalMs: 100, describe: 'the small picture' }
      );
      other.close();
      expect(asked).toEqual([]);
      expect(first.headers['content-type']).toBe('image/jpeg');
      expect([...first.rawPayload.subarray(0, 3)]).toEqual([0xff, 0xd8, 0xff]);
      const folder = path.join(project.folder, 'thumbnails');
      const names = await readdir(folder);
      expect(names).toEqual([expect.stringMatching(/^[a-f0-9]{32}\.jpg$/u)]);
      await writeFile(path.join(folder, names[0]!), 'kept');
      expect((await ask('shop/item/one.html')).body).toBe('kept');
    },
    180_000
  );
});
