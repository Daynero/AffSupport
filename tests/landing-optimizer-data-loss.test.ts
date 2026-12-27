import { mkdir, mkdtemp, readFile, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { deflateSync, crc32 } from 'node:zlib';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { LandingOptimizer } from '../apps/agent/src/landing/optimizer.js';
import { rewriteReferences } from '../apps/agent/src/landing/references.js';
import type { LandingSettings } from '@video-compressor/shared';
import { describeRequiring, requireBinaries } from './support/requires.js';
import { removeTemporaryDirectory } from './support/temp-dir.js';

const roots: string[] = [];

afterEach(async () => {
  vi.unstubAllEnvs();
  await Promise.all(roots.splice(0).map(root => removeTemporaryDirectory(root)));
});

/** Runs the optimizer over a folder of these files and answers with the output folder. */
async function optimize(
  files: Record<string, string | Buffer>,
  settings: Partial<LandingSettings>
): Promise<(name: string) => Promise<Buffer>> {
  const root = await mkdtemp(path.join(os.tmpdir(), 'landing-loss-'));
  roots.push(root);
  vi.stubEnv('AGENT_LANDING_WORKSPACE', path.join(root, 'workspaces'));
  vi.stubEnv('AGENT_LANDING_SETTINGS_PATH', path.join(root, 'settings.json'));
  const site = path.join(root, 'site');
  await mkdir(site);
  for (const [name, content] of Object.entries(files))
    await writeFile(path.join(site, name), content);
  const optimizer = new LandingOptimizer({ ffmpeg: true, ffprobe: true }, () => {});
  optimizer.updateSettings({ archive: false, stripMetadata: false, ...settings });
  await optimizer.prepareFromFolderPath(site);
  await optimizer.start();
  const job = optimizer.state().job!;
  expect(job.status).toBe('completed');
  await optimizer.shutdown();
  return name => readFile(path.join(job.outputPath!, name));
}

const renumberOnly = { renameMedia: true, optimizeImages: false };

describe('renumbering over a name that is being vacated', () => {
  it('gives it to no other file: what nobody can rewrite still asks for the first one', async () => {
    const read = await optimize(
      {
        'img2.png': 'first',
        'zz.png': 'second',
        'index.html': '<img src="img2.png"><img src="zz.png">',
        'send.php': '<?php $photo = "img2.png";'
      },
      renumberOnly
    );
    expect((await read('img1.png')).toString()).toBe('first');
    expect((await read('img2.png')).toString()).toBe('first');
    expect((await read('zz.png')).toString()).toBe('second');
    expect((await read('index.html')).toString()).toBe('<img src="img1.png"><img src="zz.png">');
  });
});

describe('an address with a space in it', () => {
  it('is rewritten whole', () => {
    const renames = new Map([['my photo.jpg', 'img1.jpg']]);
    const html = `<img src="my photo.jpg?v=1"><div style="background:url('my photo.jpg')">`;
    expect(rewriteReferences(html, 'index.html', renames).text).toBe(
      `<img src="img1.jpg?v=1"><div style="background:url('img1.jpg')">`
    );
  });

  it('keeps the old name alive for a mention that could not be rewritten', async () => {
    const html = '<img src="my photo.png"><i style="background:url(my photo.png)"></i>';
    const read = await optimize({ 'my photo.png': 'pixels', 'index.html': html }, renumberOnly);
    expect((await read('index.html')).toString()).toContain('src="img1.png"');
    expect((await read('img1.png')).toString()).toBe('pixels');
    expect((await read('my photo.png')).toString()).toBe('pixels');
  });
});

describe('a windows-1251 page', () => {
  it('keeps every byte outside the rewritten address', async () => {
    // "Привіт" in windows-1251, and the byte that code page leaves undefined.
    const text = Buffer.from([0xcf, 0xf0, 0xe8, 0xe2, 0xb3, 0xf2, 0x98]);
    const page = (name: string) =>
      Buffer.concat([
        Buffer.from('<meta charset="windows-1251"><p>'),
        text,
        Buffer.from(`</p><img src="${name}">`)
      ]);
    const read = await optimize(
      { 'logo.png': 'pixels', 'index.html': page('logo.png') },
      renumberOnly
    );
    expect(await read('index.html')).toEqual(page('img1.png'));
  });

  it('follows a Cyrillic file name written in that code page', async () => {
    // "фото.png"
    const name = Buffer.from([0xf4, 0xee, 0xf2, 0xee]);
    const page = Buffer.concat([Buffer.from('<img src="'), name, Buffer.from('.png">')]);
    const read = await optimize({ 'фото.png': 'pixels', 'index.html': page }, renumberOnly);
    expect((await read('index.html')).toString()).toBe('<img src="img1.png">');
  });
});

function png(): Buffer {
  const chunk = (type: string, data: Buffer) => {
    const body = Buffer.concat([Buffer.from(type), data]);
    const framed = Buffer.alloc(body.length + 8);
    framed.writeUInt32BE(data.length);
    body.copy(framed, 4);
    framed.writeUInt32BE(crc32(body), body.length + 4);
    return framed;
  };
  const header = Buffer.from([0, 0, 0, 64, 0, 0, 0, 64, 8, 2, 0, 0, 0]);
  return Buffer.concat([
    Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]),
    chunk('IHDR', header),
    // Stored, not compressed, so that the WebP is certainly smaller.
    chunk('IDAT', deflateSync(Buffer.alloc(64 * (64 * 3 + 1)), { level: 0 })),
    chunk('IEND', Buffer.alloc(0))
  ]);
}

const media = await requireBinaries('ffmpeg', 'ffprobe');

describeRequiring(media, 'the original of a converted image', () => {
  it('goes only when its references were rewritten and nothing names it', async () => {
    const read = await optimize(
      {
        'gone.png': png(),
        'named.png': png(),
        'unused.png': png(),
        'index.html': '<img src="gone.png"><img src="named.png">',
        'data.json': '{"poster":"named.png"}'
      },
      { optimizeImages: true }
    );
    await expect(read('gone.png')).rejects.toThrow();
    await expect(read('named.png')).resolves.toBeDefined();
    await expect(read('unused.png')).resolves.toBeDefined();
    expect((await read('index.html')).toString()).toBe(
      '<img src="gone.webp"><img src="named.webp">'
    );
  });

  it('reads past a picture inlined in the page without trying every character of it', () => {
    const inlined = `data:image/png;base64,${'Ab3+'.repeat(100_000)}`;
    const html = `<img src="${inlined}"><img src="img/a.png">`;
    const started = performance.now();
    const { text } = rewriteReferences(html, 'index.html', new Map([['img/a.png', 'img/a.webp']]));
    expect(text).toBe(`<img src="${inlined}"><img src="img/a.webp">`);
    // From every character this is minutes; from the start of a token it is milliseconds.
    expect(performance.now() - started).toBeLessThan(5_000);
  });
});
