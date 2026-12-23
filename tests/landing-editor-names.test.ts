import { readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { tellNames } from '../apps/agent/src/landing-editor/names.js';
import { removeTemporaryDirectory, temporaryDirectory } from './support/temp-dir.js';

let root: string;

beforeEach(async () => {
  ({ path: root } = await temporaryDirectory('soty-landing-names-'));
});
afterEach(() => removeTemporaryDirectory(root));

async function retold(text: string, names: [string, string][]): Promise<string> {
  const file = path.join(root, 'index.html');
  await writeFile(file, text);
  await tellNames([{ file, size: Buffer.byteLength(text) }], new Map(names));
  return readFile(file, 'utf8');
}

describe('new names in the landing’s texts', () => {
  const names: [string, string][] = [
    ['order.php?id=5', 'order.php'],
    ['css?family=Open+Sans', 'css'],
    ['js?id=G-ABC', 'js-2'],
    ['A.png', 'A-2.png']
  ];

  it('leaves the addresses of other sites as they are', async () => {
    const outside =
      '<a href="https://shop.example.com/order.php?id=5">x</a>' +
      '<link href="https://fonts.googleapis.com/css?family=Open+Sans">' +
      '<script src=//www.googletagmanager.com/gtag/js?id=G-ABC></script>' +
      '<img src="https://cdn.example.com/A.png" srcset="//cdn.example.com/A.png 2x">' +
      '<script>var a = "https:\\/\\/cdn.example.com\\/A.png";</script>' +
      '<style>.a{background:url(//cdn.example.com/A.png)}</style>';
    expect(await retold(outside, names)).toBe(outside);
  });

  it('tells the landing’s own links, also right after one of another site', async () => {
    const own = (order: string, picture: string) =>
      `<a href="${order}">x</a><img src="img//${picture}" srcset="${picture} 1x,img/${picture} 2x">` +
      `<style>.a{b:url(https://x.example/y.png)}.c{b:url(img/${picture})}</style>`;
    expect(await retold(own('order.php?id=5', 'A.png'), names)).toBe(own('order.php', 'A-2.png'));
  });

  it('takes `aux` for a folder only beside a slash', async () => {
    const page = (folder: string) =>
      `<p class="aux" id=aux>One</p><script src="${folder}/a.js"></script>`;
    expect(await retold(page('aux'), [['aux', '_aux']])).toBe(page('_aux'));
  });

  // A search for every name by itself took tens of seconds here, and Soty answered nobody.
  it('does not stall on a mirror with hundreds of such names', async () => {
    const many = Array.from({ length: 400 }, (_, at): [string, string] => [
      `photo${at}.jpg?w=${at}&h=80`,
      `photo${at}.jpg`
    ]);
    const filler = '<img src="img/q.png" alt="some words here"> '.repeat(2400);
    const page = (picture: string) => `${filler}<img src="${picture}">`;
    expect(await retold(page('photo7.jpg?w=7&amp;h=80'), many)).toBe(page('photo7.jpg'));
  }, 10_000);
});
