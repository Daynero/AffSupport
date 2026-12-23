import { execFile } from 'node:child_process';
import { readdir, readFile } from 'node:fs/promises';
import path from 'node:path';
import { promisify } from 'node:util';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  changeMedia,
  editBlock,
  emptyLandingState,
  LANDING_UNKNOWN_LANGUAGE,
  type LandingEditState,
  type LandingExportRequest,
  type LandingExportView,
  type LandingMediaFile,
  type LandingProjectView
} from '../packages/shared/src/index.js';
import { LandingProjects } from '../apps/agent/src/landing-editor/project.js';
import { attachmentHeader, sniffMedia } from '../apps/agent/src/landing-editor/media.js';
import {
  multipart,
  readLandingZip,
  startEditorAgent,
  writeLandingFolder,
  writeLandingZip,
  type LandingFixture
} from './support/landing-editor.js';
import { describeRequiring, requireBinaries } from './support/requires.js';
import { temporaryDirectory } from './support/temp-dir.js';

const binaries = await requireBinaries('ffmpeg', 'ffprobe');
const run = promisify(execFile);
const und = LANDING_UNKNOWN_LANGUAGE;

let root: string;
let cleanup: () => Promise<void>;
let started: Awaited<ReturnType<typeof startEditorAgent>> | null = null;
let projects: LandingProjects | null = null;

beforeEach(async () => {
  ({ path: root, cleanup } = await temporaryDirectory('soty-landing-editor-'));
  vi.stubEnv('AGENT_LANDING_WORKSPACE', path.join(root, 'workspaces'));
  vi.stubEnv('AGENT_UPLOADED_OUTPUT_PATH', path.join(root, 'downloads'));
});
afterEach(async () => {
  await projects?.shutdown();
  await started?.editor.shutdown();
  await started?.agent.stop();
  projects = started = null;
  vi.unstubAllEnvs();
  await cleanup();
});

const LANDING: LandingFixture = {
  'index.html':
    '<!doctype html>\r\n<html lang="es"><head><title>One</title><link rel="stylesheet" href="css/a.css"></head>' +
    '<body><h1>Two <b>three</b></h1><img src="img/a.png" srcset="img/a.png 2x" alt="Four">' +
    '<div class="hero">x</div><a href="more/two.html">y</a></body></html>\n',
  'more/two.html': '<p>Five</p><img src="../img/a.png">',
  'css/a.css': '.hero{background:url("../img/bg.jpg")}\n',
  'img/a.png': 'first picture',
  'img/bg.jpg': 'a background',
  'js/a.js': 'var a = "img/none.png";',
  'data/odd name (1).bin': Buffer.from([0, 255, 1, 254])
};
const AS_IS: LandingExportRequest = {
  languages: [und],
  images: 'original',
  videos: 'original',
  archive: true,
  stripMetadata: false,
  renameMedia: false
};

const opener = () => (projects ??= new LandingProjects([], () => false));

/** Opens the landing through the agent, as a browser that gives no path does. */
async function openUpload(files: LandingFixture, name = 'Landing.zip') {
  started ??= await startEditorAgent();
  const zip = await writeLandingZip(path.join(root, 'upload.zip'), files);
  const { call, zipOf } = started;
  const reply = await call('POST', 'projects/open/upload', multipart(name, await zipOf(zip)));
  return { reply, view: reply.json<LandingProjectView>(), call };
}

type Call = Awaited<ReturnType<typeof openUpload>>['call'];

async function save(call: Call, view: LandingProjectView, state: LandingEditState, boxes?: object) {
  const reply = await call('PUT', `projects/${view.id}/state`, {
    revision: view.revision,
    state,
    ...(boxes ? { boxes } : {})
  });
  expect(reply.json()).toEqual({ revision: view.revision + 1 });
  view.revision += 1;
}

async function finishExport(call: Call, id: string, request: LandingExportRequest) {
  const begun = await call('POST', `projects/${id}/export`, request);
  expect(begun.statusCode).toBe(200);
  for (;;) {
    const view = (await call('GET', `projects/${id}/export`)).json<LandingExportView>();
    if (!view.running) return view;
    await new Promise(resolve => setTimeout(resolve, 20));
  }
}
const downloads = () => path.join(root, 'downloads', 'Soty Landings');

describe('a project', () => {
  it('lies beside the landing, and the same landing opens it again', async () => {
    const zip = await writeLandingZip(path.join(root, 'Shop.zip'), {
      'x/index.html': '<p>One</p>'
    });
    const source = { name: 'Shop.zip', kind: 'zip', path: zip, beside: root } as const;
    const first = await opener().open(source);
    expect(first.folder).toBe(path.join(root, 'Shop.soty-landing'));
    expect(first.view().pages.map(page => page.path)).toEqual(['index.html']);
    await first.save({ revision: 0, state: { ...emptyLandingState(), language: 'es' } });
    await opener().close(first.id);

    const again = await opener().open(source);
    expect(again.id).toBe(first.id);
    expect(again.view()).toMatchObject({ revision: 1, state: { language: 'es' } });
    expect((await opener().list())[0]).toMatchObject({ id: first.id, name: 'Shop' });
    expect((await opener().openRecent(first.id)).folder).toBe(first.folder);

    await writeLandingZip(zip, { 'index.html': '<p>Other</p>' });
    expect((await opener().open(source)).folder).toBe(path.join(root, 'Shop 2.soty-landing'));
  });

  it('opens a folder and does not touch it', async () => {
    const from = await writeLandingFolder(path.join(root, 'site'), LANDING);
    const project = await opener().open({ name: 'site', kind: 'folder', path: from, beside: root });
    expect(project.view().pages.map(page => page.path)).toEqual(['index.html', 'more/two.html']);
    const names = await readdir(from, { recursive: true, withFileTypes: true });
    expect(names.filter(one => one.isFile())).toHaveLength(Object.keys(LANDING).length);
    expect(await readFile(path.join(from, 'index.html'), 'utf8')).toBe(LANDING['index.html']);
  });

  it('refuses a landing without an HTML page, and leaves nothing behind', async () => {
    const { reply } = await openUpload({ 'index.php': '<?php echo 1;', 'a.css': 'p{}' });
    expect([reply.statusCode, reply.json()]).toEqual([400, { error: 'LANDING_NO_HTML' }]);
    expect(await readdir(downloads())).toEqual([]);
  });

  it('opens the pages of a landing with server code beside them', async () => {
    const { view } = await openUpload({ 'order.php': '<?php', 'promo.htm': '<p>One</p>' });
    expect(view.pages.map(page => page.path)).toEqual(['promo.htm']);
  });

  it('keeps one writer: an old revision and unknown texts are refused', async () => {
    const { view, call } = await openUpload(LANDING);
    await save(call, view, { ...emptyLandingState(), language: 'es', languages: ['es'] });
    const old = await call('PUT', `projects/${view.id}/state`, {
      revision: 0,
      state: emptyLandingState()
    });
    expect([old.statusCode, old.json()]).toEqual([409, { error: 'REVISION_CONFLICT' }]);
    const strange = await call('PUT', `projects/${view.id}/state`, {
      revision: 1,
      state: { ...emptyLandingState(), templates: { b999: 'x' } }
    });
    expect([strange.statusCode, strange.json()]).toEqual([400, { error: 'LANDING_STATE_INVALID' }]);
    expect((await call('GET', `projects/${view.id}`)).json()).toMatchObject({ revision: 1 });
    expect((await call('DELETE', `projects/${view.id}`)).json()).toEqual({ ok: true });
    expect((await call('GET', `projects/${view.id}`)).statusCode).toBe(404);
  });
});

describe('an export', () => {
  it('gives an untouched landing back byte for byte, under a new name each time', async () => {
    const { view, call } = await openUpload(LANDING);
    const { items } = await finishExport(call, view.id, AS_IS);
    expect(items).toMatchObject([{ status: 'done', progress: 100, output: 'Landing.zip' }]);
    const files = await readLandingZip(path.join(downloads(), 'Landing.zip'));
    expect(Object.fromEntries(files)).toEqual(
      Object.fromEntries(Object.entries(LANDING).map(([name, one]) => [name, Buffer.from(one)]))
    );
    const second = await finishExport(call, view.id, AS_IS);
    expect(second.items[0]!.output).toBe('Landing 2.zip');
    const folder = await finishExport(call, view.id, { ...AS_IS, archive: false });
    expect(folder.items[0]!.output).toBe('Landing');
    expect(await readdir(downloads())).toHaveLength(4);
  });

  it('writes each language into its own archive', async () => {
    const { view, call } = await openUpload(LANDING);
    const three = view.blocks.find(block => block.source.includes('three'))!;
    const own = { ...emptyLandingState(), language: 'es', languages: ['es', 'uk'] };
    const state = editBlock(own, three, 'uk', three.source.replace('three', 'три'));
    await save(call, view, state);
    const { items } = await finishExport(call, view.id, { ...AS_IS, languages: ['es', 'uk'] });
    expect(items.map(item => item.output)).toEqual(['Landing-es.zip', 'Landing-uk.zip']);
    const original = await readLandingZip(path.join(downloads(), 'Landing-es.zip'));
    expect(original.get('index.html')!.toString()).toBe(LANDING['index.html']);
    const written = await readLandingZip(path.join(downloads(), 'Landing-uk.zip'));
    expect(written.get('index.html')!.toString()).toBe(
      String(LANDING['index.html'])
        .replace('three', 'три')
        .replace('lang="es"', 'lang="uk"')
        .replace('<head>', '<head><meta charset="utf-8">')
    );
    const unknown = await call('POST', `projects/${view.id}/export`, {
      ...AS_IS,
      languages: ['de']
    });
    expect(unknown.json()).toEqual({ error: 'LANDING_STATE_INVALID' });
  });

  it('moves a page in windows-1251 to UTF-8 only when it changes', async () => {
    const page = Buffer.concat([
      Buffer.from('<meta charset="windows-1251"><p>One</p><p>'),
      Buffer.from([0xcf, 0xf0, 0xe8]),
      Buffer.from('</p>')
    ]);
    const { view, call } = await openUpload({ 'index.html': page });
    await finishExport(call, view.id, AS_IS);
    const same = await readLandingZip(path.join(downloads(), 'Landing.zip'));
    expect(same.get('index.html')).toEqual(page);
    await save(call, view, editBlock(emptyLandingState(), view.blocks[0]!, und, 'Два'));
    await finishExport(call, view.id, AS_IS);
    const moved = await readLandingZip(path.join(downloads(), 'Landing 2.zip'));
    expect(moved.get('index.html')!.toString()).toBe('<meta charset="utf-8"><p>Два</p><p>При</p>');
  });

  it('stops, and leaves no half of an archive', async () => {
    const { view, call } = await openUpload(LANDING);
    const begun = await call('POST', `projects/${view.id}/export`, AS_IS);
    expect(begun.json()).toMatchObject({ running: true });
    const twice = await call('POST', `projects/${view.id}/export`, AS_IS);
    expect([twice.statusCode, twice.json()]).toEqual([409, { error: 'LANDING_EXPORT_RUNNING' }]);
    const stopped = await call('POST', `projects/${view.id}/export/cancel`);
    expect(stopped.json()).toMatchObject({ running: false, items: [{ status: 'canceled' }] });
    expect(await readdir(downloads())).toEqual(['Landing.soty-landing']);
    expect(await readdir(path.join(root, 'workspaces'))).toEqual([]);
  });

  it('keeps the other languages when one cannot be made', async () => {
    const { view, call } = await openUpload(LANDING);
    await save(call, view, { ...emptyLandingState(), language: 'es', languages: ['es', 'uk'] });
    const project = started!.editor['projects']!.get(view.id);
    let asked = 0;
    const broken = new Proxy(project.landing, {
      get: (target, key) => {
        if (key === 'backgrounds' && (asked += 1) === 1) throw new Error('broken');
        return Reflect.get(target, key) as unknown;
      }
    });
    vi.spyOn(project, 'landing', 'get').mockReturnValue(broken);
    const { items } = await finishExport(call, view.id, { ...AS_IS, languages: ['es', 'uk'] });
    expect(items).toMatchObject([
      { status: 'failed', error: 'LANDING_EXPORT_FAILED', output: null },
      { status: 'done', output: 'Landing-uk.zip' }
    ]);
  });
});

describe('knowing a file by its content', () => {
  it('goes by the first bytes, whatever the name', () => {
    expect(sniffMedia(Buffer.from('ffd8ffe0', 'hex'))).toMatchObject({ kind: 'image' });
    expect(sniffMedia(Buffer.from('\0\0\0\x20ftypisom'))).toMatchObject({ kind: 'video' });
    expect(sniffMedia(Buffer.from('<?xml version="1.0"?><svg xmlns="x">'))).toMatchObject({
      extension: 'svg'
    });
    expect(sniffMedia(Buffer.from('<!doctype html><p>svg</p>'))).toBeNull();
    expect(sniffMedia(Buffer.from('MZ\0\0'))).toBeNull();
    expect(sniffMedia(Buffer.alloc(0))).toBeNull();
  });

  it('gives a download a name that cannot break the header', () => {
    const header = attachmentHeader('img/a"\r\nX: y.png', 'x.webp');
    expect(header).not.toMatch(/[\r\n]/u);
    expect(header).toMatch(/^attachment; filename="[^"]*\.webp"; filename\*=UTF-8''\S+\.webp$/u);
    expect(attachmentHeader('img/фото.png', 'x.png')).toContain("UTF-8''%D1%84");
  });
});

describeRequiring(binaries, 'replacing media', () => {
  const make = async (name: string, ...args: string[]) => {
    const file = path.join(root, name);
    await run('ffmpeg', ['-v', 'error', '-f', 'lavfi', ...args, '-y', file]);
    return readFile(file);
  };
  const picture = (color: string, name: string) =>
    make(name, '-i', `color=c=${color}:s=64x48`, '-frames:v', '1');
  const clip = () =>
    make('new.mp4', '-i', 'testsrc=s=64x48:d=1:r=10', '-c:v', 'libx264', '-pix_fmt', 'yuv420p');

  const put = async (call: Call, view: LandingProjectView, id: string, content: Buffer) => {
    const reply = await call(
      'POST',
      `projects/${view.id}/media/${id}`,
      multipart('x.txt', content)
    );
    return { reply, file: reply.json<LandingMediaFile>() };
  };

  it('puts a picture in every place of the old one, on both pages and in the CSS', async () => {
    const { view, call } = await openUpload(LANDING);
    const [first, second, background] = view.media;
    expect(view.media.map(one => one.kind)).toEqual(['image', 'image', 'background']);
    const png = await picture('red', 'red.png');
    const { file } = await put(call, view, first!.id, png);
    expect(file).toMatchObject({ kind: 'image', poster: null, size: png.length });
    expect(file.file).toMatch(/^[a-f0-9]{16}\.png$/u);
    const jpg = (await put(call, view, background!.id, await picture('blue', 'blue.jpg'))).file;

    let state = changeMedia(emptyLandingState(), first!.id, { file: file.file, scale: 50 });
    state = changeMedia(state, background!.id, { file: jpg.file });
    const boxes = { [first!.id]: [360, 1280].map(v => ({ v, w: 200, h: 100, x: 180 })) };
    await save(call, view, state, boxes);
    await finishExport(call, view.id, AS_IS);
    const made = await readLandingZip(path.join(downloads(), 'Landing.zip'));
    const html = made.get('index.html')!.toString();
    expect(html).toContain('src="img/a-2.png"');
    expect(html).toContain('srcset="img/a-2.png');
    expect(html).toContain('class="soty-size-');
    expect(html.match(/<style>/gu)).toHaveLength(1);
    expect(made.get('img/a-2.png')).toEqual(png);
    expect(made.get('css/a.css')!.toString()).toBe('.hero{background:url("../img/bg-2.jpg")}\n');
    // The second page still shows the old picture; nothing asks for the old background.
    expect(second!.page).toBe('more/two.html');
    expect(made.get('img/a.png')!.toString()).toBe('first picture');
    expect(made.has('img/bg.jpg')).toBe(false);

    const source = path.join(downloads(), 'Landing.soty-landing', 'source');
    expect(await readFile(path.join(source, 'index.html'), 'utf8')).toBe(LANDING['index.html']);
    const got = await call('GET', `projects/${view.id}/media/${first!.id}/file?file=${file.file}`);
    expect(got.rawPayload).toEqual(png);
    expect(got.headers['content-disposition']).toContain('attachment; filename="a.png"');
    const old = await call('GET', `projects/${view.id}/media/${first!.id}/file`);
    expect(old.body).toBe('first picture');
    const strange = await call(
      'GET',
      `projects/${view.id}/media/${first!.id}/file?file=..%2Fproject.json`
    );
    expect(strange.statusCode).toBe(404);
  });

  it('puts a video in place of a video and of a player, with a frame of it', async () => {
    const { view, call } = await openUpload({
      'index.html':
        '<head></head><video poster="p.jpg" src="old.webm"></video>' +
        '<iframe class="wide" width="560" src="https://www.youtube.com/embed/x" allowfullscreen></iframe>' +
        '<style>.box iframe{width:100%}</style>',
      'old.webm': 'old video',
      'p.jpg': 'old poster'
    });
    const mp4 = await clip();
    let state = emptyLandingState();
    for (const { id } of view.media) {
      const { file } = await put(call, view, id, mp4);
      expect(file).toMatchObject({ kind: 'video', poster: expect.stringMatching(/\.webp$/u) });
      state = changeMedia(state, id, { file: file.file });
    }
    await save(call, view, state);
    await finishExport(call, view.id, AS_IS);
    const made = await readLandingZip(path.join(downloads(), 'Landing.zip'));
    const html = made.get('index.html')!.toString();
    expect(html).not.toContain('<iframe');
    expect(html).not.toContain('youtube');
    expect(html).toMatch(
      /<video [^>]*class="wide soty-player"[^>]*controls playsinline><\/video>/u
    );
    expect(html).toContain('.box iframe,.box video.soty-player{width:100%}');
    expect(html).toContain('style="height:auto;max-width:100%"');
    expect(html).toContain('width="560"');
    for (const [, name] of html.matchAll(/(?:src|poster)="([^"]+)"/gu))
      expect(made.has(name!), name).toBe(true);
    expect(made.has('old.webm')).toBe(false);
  });

  it('refuses a file of another kind and one that only begins like a picture', async () => {
    const { view, call } = await openUpload(LANDING);
    const id = view.media[0]!.id;
    const text = await put(call, view, id, Buffer.from('<html>not a picture</html>'));
    expect(text.reply.json()).toEqual({ error: 'LANDING_MEDIA_TYPE' });
    const video = await put(call, view, id, await clip());
    expect(video.reply.json()).toEqual({ error: 'LANDING_MEDIA_TYPE' });
    const empty = await put(call, view, id, Buffer.from('89504e470d0a1a0a', 'hex'));
    expect(empty.reply.json()).toEqual({ error: 'LANDING_MEDIA_FAILED' });
    expect(await readdir(path.join(downloads(), 'Landing.soty-landing', 'media'))).toEqual([]);
  });

  it('compresses through the landing tool and leaves the person’s settings alone', async () => {
    const png = await make('noise.png', '-i', 'mandelbrot=s=320x240', '-frames:v', '1');
    const { view, call } = await openUpload({
      'index.html': '<p>One</p><img src="img/a b.png"><img src="img/c.png">',
      'img/a b.png': png,
      'img/c.png': png,
      'js/a.js': 'load("img/" + "c.png")'
    });
    const { items } = await finishExport(call, view.id, { ...AS_IS, images: 'optimal' });
    expect(items).toMatchObject([{ status: 'done', error: null }]);
    expect(items[0]!.outputBytes!).toBeLessThan(items[0]!.originalBytes!);
    const made = await readLandingZip(path.join(downloads(), 'Landing.zip'));
    const html = made.get('index.html')!.toString();
    for (const [, name] of html.matchAll(/src="([^"]+)"/gu)) {
      expect(name).toMatch(/\.webp$/u);
      expect(made.has(decodeURIComponent(name!)), name).toBe(true);
    }
    // A script names it, so it stays under its own name as well.
    expect(made.has('img/c.png')).toBe(true);
    expect(await readdir(downloads())).toEqual(['Landing.soty-landing', 'Landing.zip']);
  });
});

describe('an update that waits', () => {
  it('refuses to open and to export, and goes on saving', async () => {
    const { view, call } = await openUpload(LANDING);
    started!.admission.open = false;
    const pending = { error: 'UPDATE_PENDING' };
    const { reply } = await openUpload(LANDING);
    expect([reply.statusCode, reply.json()]).toEqual([409, pending]);
    const recent = await call('POST', 'projects/open/recent', { id: view.id });
    expect([recent.statusCode, recent.json()]).toEqual([409, pending]);
    const exported = await call('POST', `projects/${view.id}/export`, AS_IS);
    expect([exported.statusCode, exported.json()]).toEqual([409, pending]);
    await save(call, view, { ...emptyLandingState(), language: 'es' });
    expect(started!.editor.busy()).toBe(false);
  });
});
