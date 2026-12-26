import { execFile } from 'node:child_process';
import {
  chmod,
  copyFile,
  mkdir,
  readdir,
  readFile,
  rename,
  rm,
  stat,
  symlink,
  utimes,
  writeFile
} from 'node:fs/promises';
import path from 'node:path';
import { promisify } from 'node:util';
import { crc32 } from 'node:zlib';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  addPlace,
  changeMedia,
  editBlock,
  emptyLandingState,
  LANDING_UNKNOWN_LANGUAGE,
  movePlace,
  removeMedia,
  type LandingEditState,
  type LandingExportRequest,
  type LandingExportView,
  type LandingMediaFile,
  type LandingProjectView
} from '../packages/shared/src/index.js';
import { LandingExporter } from '../apps/agent/src/landing-editor/export.js';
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
import { removeTemporaryDirectory, temporaryDirectory } from './support/temp-dir.js';
import { waitFor, waitForValue } from './support/wait.js';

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
  return waitForValue(
    async () => {
      const view = (await call('GET', `projects/${id}/export`)).json<LandingExportView>();
      return view.running ? null : view;
    },
    { timeoutMs: 60_000, intervalMs: 20, describe: 'the export to end' }
  );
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

  it('says from which folder a page with a base counts its addresses', async () => {
    const { view } = await openUpload({
      'index.html': '<p>One</p>',
      'sub/a.html': '<base href="/"><p>Two</p>',
      'sub/b.html': '<base href="deep/"><p>Three</p>',
      'sub/c.html': '<base href="https://other.example/"><p>Four</p>'
    });
    expect(view.pages.map(({ path, base }) => [path, base])).toEqual([
      ['index.html', undefined],
      ['sub/a.html', ''],
      ['sub/b.html', 'sub/deep'],
      ['sub/c.html', undefined]
    ]);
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
    const old = await picture('green', 'green.png');
    const { view, call } = await openUpload({ ...LANDING, 'img/a.png': old });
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
    expect(html).toContain('class="media-scale-');
    // The layer is named before anything of the landing's own.
    expect(html.match(/<style>/gu)).toHaveLength(2);
    expect(html.indexOf('@layer soty-size;')).toBeLessThan(html.indexOf('</head>'));
    expect(made.get('img/a-2.png')).toEqual(png);
    expect(made.get('css/a.css')!.toString()).toBe('.hero{background:url("../img/bg-2.jpg")}\n');
    // The second page still shows the old picture; nothing asks for the old background.
    expect(second!.page).toBe('more/two.html');
    expect(made.get('img/a.png')).toEqual(old);
    expect(made.has('img/bg.jpg')).toBe(false);

    const source = path.join(downloads(), 'Landing.soty-landing', 'source');
    expect(await readFile(path.join(source, 'index.html'), 'utf8')).toBe(LANDING['index.html']);
    const got = await call('GET', `projects/${view.id}/media/${first!.id}/file?file=${file.file}`);
    expect(got.rawPayload).toEqual(png);
    expect(got.headers['content-disposition']).toContain('attachment; filename="a.png"');
    const original = await call('GET', `projects/${view.id}/media/${first!.id}/file`);
    expect(original.rawPayload).toEqual(old);
    // A file that is no picture is not handed out as one, whatever its name says.
    const fake = await call('GET', `projects/${view.id}/media/${background!.id}/file`);
    expect([fake.statusCode, fake.json()]).toEqual([404, { error: 'LANDING_NOT_FOUND' }]);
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

  it('refuses what is no picture or video, and a video where CSS draws', async () => {
    const { view, call } = await openUpload(LANDING);
    const { id } = view.media[0]!;
    const background = view.media.find(one => one.kind === 'background')!;
    const text = await put(call, view, id, Buffer.from('<html>not a picture</html>'));
    expect(text.reply.json()).toEqual({ error: 'LANDING_MEDIA_TYPE' });
    const video = await put(call, view, background.id, await clip());
    expect(video.reply.json()).toEqual({ error: 'LANDING_MEDIA_TYPE' });
    const empty = await put(call, view, id, Buffer.from('89504e470d0a1a0a', 'hex'));
    expect(empty.reply.json()).toEqual({ error: 'LANDING_MEDIA_FAILED' });
    // As big as a video may be, and a picture all the same.
    const huge = Buffer.alloc(33 * 1024 * 1024);
    (await picture('red', 'red.png')).copy(huge);
    expect((await put(call, view, id, huge)).reply.json()).toEqual({ error: 'LANDING_TOO_LARGE' });
    expect(await readdir(path.join(downloads(), 'Landing.soty-landing', 'media'))).toEqual([]);
  });

  it('takes a video for a picture and a file for a field nobody has saved yet', async () => {
    const { view, call } = await openUpload(LANDING);
    const { id } = view.media[0]!;
    const mp4 = await clip();
    const video = (await put(call, view, id, mp4)).file;
    expect(video.kind).toBe('video');
    const png = await picture('red', 'red.png');
    const image = (await put(call, view, 'n1', png)).file;
    expect(image.kind).toBe('image');
    for (const name of ['n', 'n1x', 'n12345678', 'm99'])
      expect((await put(call, view, name, png)).reply.statusCode).toBe(404);

    const at = LANDING['index.html']!.toString().indexOf('<h1>');
    const added = addPlace(emptyLandingState(), 'index.html', { at, side: 'after' });
    let state = changeMedia(added.state, 'n1', { file: image.file });
    state = changeMedia(state, id, { file: video.file });
    await save(call, view, state);
    for (const [one, { file }, bytes] of [
      [id, video, mp4],
      ['n1', image, png]
    ] as const) {
      const got = await call('GET', `projects/${view.id}/media/${one}/file?file=${file}`);
      expect(got.statusCode).toBe(200);
      expect(got.rawPayload).toEqual(bytes);
    }
    expect((await call('GET', `projects/${view.id}/media/n1/file`)).statusCode).toBe(404);

    await finishExport(call, view.id, AS_IS);
    const made = await readLandingZip(path.join(downloads(), 'Landing.zip'));
    const html = made.get('index.html')!.toString();
    expect(html).toMatch(/<\/h1><media-put class="media-put-n1"><img src="index-2\.png"/u);
    expect(html).toMatch(/<video src="img\/a-2\.mp4" [^>]*autoplay muted loop playsinline>/u);
    expect(made.get('index-2.png')).toEqual(png);
    expect(made.get('img/a-2.mp4')).toEqual(mp4);
  });

  it('keeps the old picture for a page in windows-1251 that cannot be changed', async () => {
    const png = await picture('red', 'new.png');
    // «фото.png»
    const name = Buffer.from([0xf4, 0xee, 0xf2, 0xee, 0x2e, 0x70, 0x6e, 0x67]);
    const { view, call } = await openUpload({
      'index.html': '<p>One</p><img src="фото.png"><img src="other.png">',
      'фото.png': png,
      'other.png': png,
      'other.php': Buffer.concat([Buffer.from('<img src="'), name, Buffer.from('">')]),
      // Each rule looks like the end of a name, and not one has a quote to end at.
      'a.css': '}.a.bcd#id{'.repeat(90_000)
    });
    let state = emptyLandingState();
    for (const { id } of view.media) {
      const { file } = await put(call, view, id, png);
      state = changeMedia(state, id, { file: file.file });
    }
    await save(call, view, state);
    const started = performance.now();
    await finishExport(call, view.id, AS_IS);
    expect(performance.now() - started).toBeLessThan(10_000);
    const files = await readLandingZip(path.join(downloads(), 'Landing.zip'));
    expect(files.has('фото.png')).toBe(true);
    expect(files.has('other.png')).toBe(false);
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

describeRequiring(binaries, 'compression', () => {
  const noise = async (name: string, ...more: string[]) => {
    const file = path.join(root, name);
    const input = ['-f', 'lavfi', '-i', 'mandelbrot=s=320x240', '-frames:v', '1'];
    await run('ffmpeg', ['-v', 'error', ...input, ...more, '-y', file]);
    return readFile(file);
  };
  const made = async (files: LandingFixture, request: Partial<LandingExportRequest> = {}) => {
    const { view, call } = await openUpload(files);
    const wanted = { ...AS_IS, images: 'optimal' as const, ...request };
    const { items } = await finishExport(call, view.id, wanted);
    expect(items).toMatchObject([{ status: 'done', error: null }]);
    return readLandingZip(path.join(downloads(), 'Landing.zip'));
  };

  it('keeps the files whose names a script puts together, and only their kind', async () => {
    const png = await noise('a.png');
    const jpg = await noise('a.jpg');
    const files = await made({
      'index.html': '<p>One</p><img src="img/1.png"><img src="img/x.jpg">',
      'img/1.png': png,
      'img/x.jpg': jpg,
      'js/a.js': "for (let i = 1; i < 3; i += 1) add('img/' + i + '.png');"
    });
    expect(files.get('img/1.png')).toEqual(png);
    expect(files.has('img/1.webp')).toBe(true);
    expect(files.has('img/x.jpg')).toBe(false);
  });

  it('keeps names with a space, an ampersand and a tail after them', async () => {
    const png = await noise('a.png');
    const names = ['my photo.png', 'salt&pepper.png', 'v.png', 'icons.png'];
    const files = await made({
      'index.html': '<p>One</p><img src="img/unused.png">',
      'data.json': JSON.stringify(['img/my%20photo.png', 'img/v.png?v=3', 'img/icons.png#a']),
      'data.xml': '<a>img/salt&amp;pepper.png</a>',
      'img/unused.png': png,
      ...Object.fromEntries(names.map(name => [`img/${name}`, png]))
    });
    for (const name of names) expect(files.has(`img/${name}`), name).toBe(true);
    expect(files.has('img/unused.png')).toBe(false);
  });

  it('leaves a UTF-8 file with a broken letter as it is', async () => {
    const broken = (text: string) => Buffer.concat([Buffer.from(text), Buffer.from([0xd0])]);
    const page = broken('<meta charset="utf-8"><p>Привіт</p>');
    const script = broken('say("Замовити");//');
    const files = await made({ 'index.html': page, 'app.js': script });
    expect(files.get('index.html')).toEqual(page);
    expect(files.get('app.js')).toEqual(script);
  });

  it('takes the name of no file it could not read', async () => {
    const png = await noise('a.png');
    const files = await made(
      {
        'index.html': '<p>One</p><img src="a.png"><img src="b.png">',
        'a.png': png,
        'b.png': png,
        'img1.webp': 'no picture',
        'b.webp': 'no picture either'
      },
      { renameMedia: true }
    );
    expect(files.get('img1.webp')!.toString()).toBe('no picture');
    expect(files.get('b.webp')!.toString()).toBe('no picture either');
    const html = files.get('index.html')!.toString();
    for (const [, name] of html.matchAll(/src="([^"]+)"/gu))
      expect(sniffMedia(files.get(name!)!), name).toMatchObject({ extension: 'webp' });
  });

  it('changes files that came as read-only', async () => {
    const from = await writeLandingFolder(path.join(root, 'site'), {
      'index.html': '<p>One</p><img src="a.png">',
      'a.png': await noise('a.png')
    });
    for (const name of ['index.html', 'a.png']) await chmod(path.join(from, name), 0o444);
    const project = await opener().open({ name: 'site', kind: 'folder', path: from, beside: root });
    const { id, name, folder, mediaDir, landing, state, boxes, files } = project;
    const exporter = new LandingExporter(() => ({ ffmpeg: true, ffprobe: true }));
    exporter.start(
      { id, name, folder, mediaDir, landing, state, boxes, files },
      { ...AS_IS, images: 'optimal', stripMetadata: true }
    );
    await waitFor(() => !exporter.busy(), { timeoutMs: 60_000, describe: 'the export to end' });
    expect(exporter.view(id).items).toMatchObject([{ status: 'done', error: null }]);
    const made = await readLandingZip(exporter.output(id, und)!);
    expect(made.get('index.html')!.toString()).toContain('src="a.webp"');
  });

  it('gives a playlist under the name of a film back as it was, unopened', async () => {
    const secret = path.join(root, 'secret.txt');
    await writeFile(secret, 'private words');
    const playlist = `#EXTM3U\n#EXTINF:1,\nfile://${secret}\n#EXT-X-ENDLIST\n`;
    const list = `ffconcat version 1.0\nfile '${secret}'\n`;
    const files = await made(
      {
        'index.html': '<video src="v/a.mp4"></video><img src="v/b.png"><p>One</p>',
        'v/a.mp4': playlist,
        'v/b.png': list
      },
      { videos: 'optimal', stripMetadata: true, renameMedia: true }
    );
    expect(files.get('v/a.mp4')!.toString()).toBe(playlist);
    expect(files.get('v/b.png')!.toString()).toBe(list);
    expect([...files.values()].some(one => one.includes('private words'))).toBe(false);
  });

  it('leaves no metadata in an original it gives back', async () => {
    const plain = await noise('a.png');
    const words = Buffer.from('tEXtComment\0made by somebody');
    const chunk = Buffer.alloc(words.length + 8);
    chunk.writeUInt32BE(words.length - 4);
    words.copy(chunk, 4);
    chunk.writeUInt32BE(crc32(words), words.length + 4);
    // After the signature and the header, where cameras and editors sign their work.
    const png = Buffer.concat([plain.subarray(0, 33), chunk, plain.subarray(33)]);
    expect(png.includes('made by somebody')).toBe(true);
    const files = await made(
      {
        'index.html': '<p>One</p><img src="img/a.png">',
        'img/a.png': png,
        'a.js': 'x("a.png")'
      },
      { stripMetadata: true }
    );
    expect(files.has('img/a.png')).toBe(true);
    expect(files.get('img/a.png')!.includes('made by somebody')).toBe(false);
  });
});

describe('a project with pictures moved', () => {
  const HTML = '<div><img src="a.png"></div><p>One</p><img src="b.png"><p>Two</p>';
  const open = async (files: LandingFixture = { 'index.html': HTML }) => {
    const from = await writeLandingFolder(path.join(root, 'site'), files);
    return opener().open({ name: 'site', kind: 'folder', path: from, beside: root });
  };
  const stored = async (folder: string) =>
    JSON.parse(await readFile(path.join(folder, 'project.json'), 'utf8')) as {
      version: number;
      files: object;
      lost?: { media: object; added?: object };
    };
  const place = (text: string) => ({ at: HTML.indexOf(text), side: 'after' as const });

  it('is closed to an older Soty only while that one would lose something', async () => {
    const project = await open();
    expect((await stored(project.folder)).version).toBe(1);
    let revision = 0;
    const versionWith = async (state: LandingEditState) => {
      revision = await project.save({ revision, state });
      return (await stored(project.folder)).version;
    };
    const none = emptyLandingState();
    expect(await versionWith(changeMedia(none, 'm1', { scale: 50 }))).toBe(1);
    expect(await versionWith(movePlace(none, 'm1', place('<p>One')))).toBe(2);
    expect(await versionWith(removeMedia(none, 'm1'))).toBe(2);
    expect(await versionWith(addPlace(none, 'index.html', place('<p>One')).state)).toBe(2);
    expect(await versionWith(none)).toBe(1);

    // Nothing but a video in place of a picture: the older one would refuse the whole project.
    const picture = { file: 'a.png', kind: 'image', poster: null, size: 1 } as const;
    await project.addFile(picture);
    await project.addFile({ file: 'b.mp4', kind: 'video', poster: null, size: 1 });
    expect(await versionWith(changeMedia(none, 'm1', { file: 'a.png' }))).toBe(1);
    expect(await versionWith(changeMedia(none, 'm1', { file: 'b.mp4' }))).toBe(2);
    // And so it stays while the piece it belongs to is not found.
    await opener().close(project.id);
    await writeFile(path.join(project.folder, 'source', 'index.html'), '<p>One</p>');
    const without = await opener().openRecent(project.id);
    expect(without.view()).toMatchObject({ lost: true, state: { media: {} } });
    expect((await stored(project.folder)).version).toBe(2);
  });

  it('refuses a place of a stranger and an added field on no page', async () => {
    const project = await open();
    const none = emptyLandingState();
    const refused: LandingEditState[] = [
      { ...none, places: { m9: { gone: true } } },
      { ...none, places: { n1: { to: place('<p>One') } } },
      { ...none, added: { n1: { page: 'other.html' } } }
    ];
    for (const state of refused)
      await expect(project.save({ revision: 0, state })).rejects.toMatchObject({
        code: 'LANDING_STATE_INVALID'
      });
  });

  it('keeps the places while the page is read otherwise, and their order', async () => {
    const project = await open({
      'index.html': HTML,
      'two.html': '<p>Three</p>',
      'a.png': 'a',
      'b.png': 'b',
      'c.png': 'c'
    });
    const { id, folder } = project;
    let state = movePlace(emptyLandingState(), 'm2', place('<p>Two'));
    state = addPlace(state, 'index.html', place('<p>Two')).state;
    state = addPlace(state, 'two.html', { at: 0, side: 'after' }).state;
    state = movePlace(state, 'm1', place('<p>Two'));
    await project.save({ revision: 0, state });
    await opener().close(id);

    const source = path.join(folder, 'source');
    await writeFile(path.join(source, 'index.html'), HTML.replace('<img src="b.png">', ''));
    await rename(path.join(source, 'two.html'), path.join(source, 'two.txt'));
    const without = (await opener().openRecent(id)).view();
    expect(without.lost).toBe(true);
    expect(Object.keys(without.state.places)).toEqual(['n1', 'm1']);
    expect(without.state.added).toEqual({ n1: { page: 'index.html' } });
    const { lost, version } = await stored(folder);
    expect(version).toBe(2);
    expect(Object.values(lost!.media)).toEqual([{ place: { to: place('<p>Two') } }]);
    expect(lost!.added).toEqual({
      n2: { page: 'two.html', place: { to: { at: 0, side: 'after' } } }
    });
    await opener().close(id);

    // A picture before the others: the same ones have other numbers now.
    await writeFile(path.join(source, 'index.html'), `<img src="c.png">${HTML}`);
    await rename(path.join(source, 'two.txt'), path.join(source, 'two.html'));
    const again = (await opener().openRecent(id)).view();
    expect(again.lost).toBeUndefined();
    expect(Object.keys(again.state.places)).toEqual(['n1', 'm2', 'm3', 'n2']);
    expect(again.state.added).toEqual(state.added);
  });

  it('is closed to an older Soty that would lose the width given to another file', async () => {
    const project = await open();
    const file = `${'a'.repeat(16)}.webp`;
    await writeFile(path.join(project.mediaDir, file), 'a');
    await project.addFile({ file, kind: 'image', poster: null, size: 1 });
    const versionWith = async (revision: number, scale: number) => {
      const state = { ...emptyLandingState(), media: { m1: { file, scale } } };
      await project.save({ revision, state });
      return (await stored(project.folder)).version;
    };
    expect(await versionWith(0, 100)).toBe(2);
    expect(await versionWith(1, 50)).toBe(1);
  });

  it('opens with more added fields than it holds, and keeps the rest waiting', async () => {
    const project = await open();
    const { id, folder } = project;
    let state = emptyLandingState();
    for (let i = 0; i < 150; i += 1) state = addPlace(state, 'index.html', place('<p>Two')).state;
    await project.save({ revision: 0, state });
    await opener().close(id);
    const written = await stored(folder);
    const added = Object.fromEntries(
      Array.from({ length: 100 }, (_, i) => [`n${i + 1}`, { page: 'index.html' }])
    );
    await writeFile(
      path.join(folder, 'project.json'),
      JSON.stringify({ ...written, version: 2, lost: { blocks: {}, media: {}, links: {}, added } })
    );
    // They come back when the page is read otherwise.
    await writeFile(path.join(folder, 'source', 'index.html'), `${HTML}<p>Three</p>`);
    const again = await opener().openRecent(id);
    expect(Object.keys(again.view().state.added)).toHaveLength(200);
    await again.save({ revision: again.view().revision, state: again.view().state });
    expect(Object.keys((await stored(folder)).lost!.added!)).toHaveLength(50);
  });

  it('drops a waiting place that makes no sense, not the project', async () => {
    const project = await open();
    const { id, folder } = project;
    await opener().close(id);
    const written = await stored(folder);
    const name = '0 ["index.html","image","gone.png"]';
    await writeFile(
      path.join(folder, 'project.json'),
      JSON.stringify({
        ...written,
        lost: {
          media: { [name]: { change: { scale: 50 }, place: { to: { at: -1, side: 'up' } } } },
          added: { x: { page: 'index.html' }, n1: { page: 7 } }
        }
      })
    );
    const again = await opener().openRecent(id);
    expect(again.view()).toMatchObject({ lost: true });
    await again.save({ revision: 0, state: emptyLandingState() });
    expect((await stored(folder)).lost).toMatchObject({
      media: { [name]: { change: { scale: 50 } } }
    });
    expect((await stored(folder)).version).toBe(1);
  });

  it('opens its frame laid out as saved, and as it came when that is asked for', async () => {
    const project = await open();
    const { spots, previewUrl } = project.view();
    expect(spots).toContainEqual({
      page: 'index.html',
      at: HTML.indexOf('<p>One'),
      sides: ['before', 'after', 'left', 'right']
    });
    const page = async (query = '') => (await fetch(`${previewUrl}p/index.html${query}`)).text();
    const before = await page();
    expect(before).not.toContain('<media-put');
    await project.save({
      revision: 0,
      state: movePlace(emptyLandingState(), 'm1', place('<p>One'))
    });
    expect(await page('?soty-channel=x')).toContain('</p><media-put class="media-put-1"');
    expect(await page('?soty-channel=x&original=1')).toBe(before);
  });
});

describe('a project somebody handed over', () => {
  /** A project on the disk, closed; what is changed in it before it is opened again. */
  const planted = async (change: (project: Record<string, unknown>) => unknown) => {
    const from = await writeLandingFolder(path.join(root, 'site'), LANDING);
    const project = await opener().open({ name: 'site', kind: 'folder', path: from, beside: root });
    const { id, folder } = project;
    await opener().close(id);
    const file = path.join(folder, 'project.json');
    const written = JSON.parse(await readFile(file, 'utf8')) as Record<string, unknown>;
    await change(written);
    await writeFile(file, JSON.stringify(written));
    return { folder, reopen: () => opener().openRecent(id) };
  };

  it('cannot send a result to another folder by its name', async () => {
    for (const [name, plain] of [
      ['../../x', 'x'],
      ['..\\..\\y', 'y'],
      ['/etc/z', 'z'],
      ['..', 'landing']
    ] as const) {
      const { reopen } = await planted(project => (project.name = name));
      const project = await reopen();
      expect([name, project.name]).toEqual([name, plain]);
      await opener().close(project.id);
    }
  });

  it('is written nowhere but beside itself even with such a name', async () => {
    const { reopen, folder } = await planted(() => {});
    const { id, mediaDir, landing, state, boxes, files } = await reopen();
    const exporter = new LandingExporter(() => ({ ffmpeg: true, ffprobe: true }));
    const source = { id, folder, mediaDir, landing, state, boxes, files, name: '../../x' };
    const before = await readdir(path.dirname(root));
    for (const archive of [true, false]) {
      exporter.start(source, { ...AS_IS, archive });
      await waitFor(() => !exporter.busy(), { describe: 'the export to end' });
      expect(exporter.view(id).items).toMatchObject([
        { status: 'failed', error: 'LANDING_EXPORT_FAILED' }
      ]);
    }
    expect((await readdir(path.dirname(root))).filter(one => !before.includes(one))).not.toContain(
      'x.zip'
    );
  });

  it('is not opened with a link in place of a folder or a file of its own', async () => {
    const secret = path.join(root, 'secret');
    await writeLandingFolder(secret, { 'index.html': '<p>Private</p>', 'a.png': 'private' });
    const name = `${'a'.repeat(16)}.png`;
    const swaps: ((folder: string) => Promise<void>)[] = [
      async folder => {
        await removeTemporaryDirectory(path.join(folder, 'source'));
        await symlink(secret, path.join(folder, 'source'));
      },
      async folder => {
        await removeTemporaryDirectory(path.join(folder, 'media'));
        await symlink(secret, path.join(folder, 'media'));
      },
      folder => symlink(path.join(secret, 'a.png'), path.join(folder, 'media', name)),
      folder => symlink(secret, path.join(folder, 'thumbnails')),
      async folder => {
        await rename(path.join(folder, 'project.json'), path.join(secret, 'project.json'));
        await symlink(path.join(secret, 'project.json'), path.join(folder, 'project.json'));
      }
    ];
    for (const swap of swaps) {
      const { folder, reopen } = await planted(project => {
        project.files = { [name]: { kind: 'image', poster: null, size: 1 } };
      });
      await swap(folder);
      await expect(reopen()).rejects.toMatchObject({ code: 'LANDING_UNREADABLE' });
      await removeTemporaryDirectory(folder);
    }
  });

  it('exports nothing through a link put in after it was opened', async () => {
    const { view, call } = await openUpload(LANDING);
    const secret = path.join(root, 'secret.txt');
    await writeFile(secret, 'private words');
    const file = path.join(downloads(), 'Landing.soty-landing', 'source', 'js', 'a.js');
    await rm(file);
    await symlink(secret, file);
    await finishExport(call, view.id, AS_IS);
    const files = await readLandingZip(path.join(downloads(), 'Landing.zip'));
    expect([...files.values()].some(one => one.includes('private words'))).toBe(false);
  });

  it('is refused with edits of what the landing does not have', async () => {
    const { reopen } = await planted(project => {
      const state = project.state as LandingEditState;
      state.media = { m1: { file: 'nobody.png' } };
    });
    await expect(reopen()).rejects.toMatchObject({ code: 'LANDING_UNREADABLE' });
  });
});

describe('the archive that comes out', () => {
  for (const [shape, top] of [
    ['in the one folder it came in', 'detoxin_pl/'],
    ['with no folder around it, as it came', '']
  ] as const)
    it(`has the files ${shape}`, async () => {
      const { view, call } = await openUpload({
        [`${top}index.html`]: '<p>One</p>',
        [`${top}css/a.css`]: 'p{}'
      });
      await finishExport(call, view.id, AS_IS);
      const files = await readLandingZip(path.join(downloads(), 'Landing.zip'));
      expect([...files.keys()].sort()).toEqual([`${top}css/a.css`, `${top}index.html`]);
    });
});

describe('opening a landing again', () => {
  const files = { 'index.html': '<p>Once more</p>' };

  it('finds its work after the archive was renamed and moved', async () => {
    const [here, there] = [path.join(root, 'here'), path.join(root, 'there')];
    await mkdir(here, { recursive: true });
    await mkdir(there, { recursive: true });
    const zip = await writeLandingZip(path.join(here, 'Shop.zip'), files);
    const first = await opener().open({ name: 'Shop.zip', kind: 'zip', path: zip, beside: here });
    await first.save({ revision: 0, state: { ...emptyLandingState(), language: 'es' } });
    await opener().close(first.id);

    const moved = path.join(there, 'Copy.zip');
    await copyFile(zip, moved);
    const again = await opener().open({
      name: 'Copy.zip',
      kind: 'zip',
      path: moved,
      beside: there
    });
    expect([again.folder, again.id, again.state.language]).toEqual([first.folder, first.id, 'es']);
    expect(await readdir(there)).toEqual(['Copy.zip']);
  });

  it('says that a damaged project is damaged, and leaves it where it is', async () => {
    const zip = await writeLandingZip(path.join(root, 'Broken.zip'), files);
    const source = { name: 'Broken.zip', kind: 'zip', path: zip, beside: root } as const;
    const first = await opener().open(source);
    expect(first.view().damaged).toBeUndefined();
    await opener().close(first.id);
    const written = path.join(first.folder, 'project.json');
    await writeFile(written, '{"version":1,');

    const again = await opener().open(source);
    expect(again.folder).toBe(path.join(root, 'Broken 2.soty-landing'));
    expect(again.view().damaged).toBe('Broken.soty-landing');
    expect(await readFile(written, 'utf8')).toBe('{"version":1,');
    await again.save({ revision: 0, state: emptyLandingState() });
    expect(again.view().damaged).toBeUndefined();
  });
});

describe('names that not every disk takes', () => {
  it('gives such a file a plain name, tells the landing, and tells the person', async () => {
    const { view, call } = await openUpload({
      'index.html':
        '<link href="css/style.css?ver=1.2" rel="stylesheet"><p>One</p>' +
        '<link href="css/theme.css%3Fver=2" rel="stylesheet"><img src="img/A.png">' +
        '<img src="img/a.png"><script src="js/aux.js"></script><p>my style.css?ver=1.2x</p>',
      'css/style.css?ver=1.2': 'p{color:red}',
      'css/theme.css?ver=2': 'p{color:blue}',
      'img/a.png': 'small',
      'img/A.png': 'capital',
      'js/aux.js': 'var x = 1;',
      '.git/HEAD': 'ref',
      'node_modules/lib/demo.html': '<p>Not the landing</p>'
    });
    expect(view.pages.map(page => page.path)).toEqual(['index.html']);
    expect(view.renamed?.map(one => one.from).sort()).toEqual([
      'css/style.css?ver=1.2',
      'css/theme.css?ver=2',
      'img/A.png',
      'js/aux.js'
    ]);
    await finishExport(call, view.id, AS_IS);
    const files = await readLandingZip(path.join(downloads(), 'Landing.zip'));
    expect([...files.keys()].filter(name => !name.startsWith('node_modules/')).sort()).toEqual([
      'css/style.css',
      'css/theme.css',
      'img/A-2.png',
      'img/a.png',
      'index.html',
      'js/_aux.js'
    ]);
    expect(files.get('index.html')!.toString()).toBe(
      '<link href="css/style.css" rel="stylesheet"><p>One</p>' +
        '<link href="css/theme.css" rel="stylesheet"><img src="img/A-2.png">' +
        '<img src="img/a.png"><script src="js/_aux.js"></script><p>my style.css?ver=1.2x</p>'
    );
    expect(files.get('img/A-2.png')!.toString()).toBe('capital');
  });
});

describe('work on a piece that a new reading does not find', () => {
  const page = (second: string, rest: string) => `<p>Same</p><p>${second}</p>${rest}`;
  const WHOLE = page('Same', '<img src="a.png"><a href="https://one.example/">Go</a>');

  it('waits in the project file and comes back with the piece', async () => {
    const from = await writeLandingFolder(path.join(root, 'site'), {
      'index.html': WHOLE,
      'a.png': 'a picture'
    });
    const first = await opener().open({ name: 'site', kind: 'folder', path: from, beside: root });
    const { id, folder } = first;
    const [, second] = first.view().blocks.filter(one => one.source === 'Same');
    const block = second!.id;
    const media = first.view().media[0]!.id;
    const link = first.view().links[0]!.id;
    const state: LandingEditState = {
      ...emptyLandingState(),
      templates: { [block]: 'Same {price}' },
      translations: { uk: { [block]: 'Те саме' } },
      edits: { [und]: { [block]: 'Mine' } },
      media: { [media]: { scale: 150 } },
      pictures: { [media]: true },
      drawn: { [media]: { text: 'Same', language: 'en' } },
      links: { [link]: 'https://two.example/' }
    };
    const boxes = { [media]: [{ v: 400, w: 100, h: 50, x: 0 }] };
    await first.save({ revision: 0, state, boxes });
    await opener().close(id);

    // As if a newer app read the page into other pieces.
    const source = path.join(folder, 'source', 'index.html');
    await writeFile(source, page('Other', ''));
    const without = await opener().openRecent(id);
    expect(without.view().state).toEqual(emptyLandingState());
    expect(without.view().boxes).toEqual({});
    // The person is told that some of their changes are not on the page now.
    expect(without.view().lost).toBe(true);
    // The landing's language is found out while the work waits; saving does not drop it.
    const spanish = { ...emptyLandingState(), language: 'es', languages: ['es'] };
    await without.save({ revision: 1, state: spanish });
    await opener().close(id);

    await writeFile(source, WHOLE);
    const again = await opener().openRecent(id);
    expect(again.view().state).toEqual({
      ...state,
      language: 'es',
      languages: ['es'],
      edits: { es: { [block]: 'Mine' } }
    });
    expect(again.view().boxes).toEqual(boxes);
    expect(again.view().lost).toBeUndefined();
    const written = JSON.parse(await readFile(path.join(folder, 'project.json'), 'utf8')) as {
      lost: unknown;
    };
    expect(written.lost).toEqual({ blocks: {}, media: {}, links: {} });
  });
});

describe('a project somebody handed over', () => {
  it('cannot write into every other landing through a language that is no language', async () => {
    const from = await writeLandingFolder(path.join(root, 'site'), { 'index.html': '<p>One</p>' });
    const first = await opener().open({ name: 'site', kind: 'folder', path: from, beside: root });
    const { id, folder } = first;
    const [block] = first.view().blocks;
    await opener().close(id);

    const written = path.join(folder, 'project.json');
    const project = JSON.parse(await readFile(written, 'utf8')) as Record<string, unknown>;
    const texts = JSON.parse('{"__proto__":"A stranger\'s","es":"Mine","fr":7}') as object;
    project.blocks = [];
    project.lost = {
      blocks: { '0 ["index.html","One",null]': { edits: texts, translations: texts } }
    };
    await writeFile(written, JSON.stringify(project));

    const again = await opener().openRecent(id);
    expect(({} as Record<string, unknown>)[block!.id]).toBeUndefined();
    expect(again.view().state.edits).toEqual({ es: { [block!.id]: 'Mine' } });
    expect(again.view().state.translations).toEqual({ es: { [block!.id]: 'Mine' } });
  });
});

describe('a project that is closed', () => {
  it('writes nothing any more, and opens again over a link to its folder as itself', async () => {
    const from = await writeLandingFolder(path.join(root, 'site'), LANDING);
    const source = { name: 'site', kind: 'folder', path: from, beside: root } as const;
    const project = await opener().open(source);
    await symlink(project.folder, path.join(root, 'other.soty-landing'));
    const again = await opener().open({
      ...source,
      path: path.join(root, 'other.soty-landing')
    });
    expect(again).toBe(project);
    await opener().close(project.id);
    const state = { ...emptyLandingState(), language: 'es' };
    await expect(project.save({ revision: 0, state })).rejects.toMatchObject({
      code: 'LANDING_NOT_FOUND'
    });
    expect((await opener().open(source)).view().revision).toBe(0);
  });

  it('is not closed to make room while a file is being taken in', async () => {
    const used = new Set<string>();
    projects = new LandingProjects([], id => used.has(id));
    const ids: string[] = [];
    for (let n = 0; n < 12; n += 1) {
      const name = `site${n}`;
      const from = await writeLandingFolder(path.join(root, name), {
        'index.html': `<p>One ${n}</p>`
      });
      const { id } = await projects.open({ name, kind: 'folder', path: from, beside: root });
      if (!n) used.add(id);
      ids.push(id);
    }
    expect(projects.get(ids[0]!).id).toBe(ids[0]);
    expect(() => projects!.get(ids[1]!)).toThrow('LANDING_NOT_FOUND');
  });

  it('is swept of what an app that was killed left half done, a day later', async () => {
    const from = await writeLandingFolder(path.join(root, 'site'), LANDING);
    const source = { name: 'site', kind: 'folder', path: from, beside: root } as const;
    const { id, folder } = await opener().open(source);
    await opener().close(id);
    const old = new Date(Date.now() - 48 * 60 * 60 * 1000);
    const hex = (length: number) => 'a1'.repeat(length / 2);
    const left = [
      path.join(root, `.${hex(12)}.soty-landing-export`),
      path.join(folder, `project.json.${hex(12)}.tmp`),
      path.join(folder, 'media', `.${hex(16)}.upload`)
    ];
    const fresh = path.join(folder, 'media', `.${'b2'.repeat(8)}.upload`);
    for (const file of [...left, fresh]) await writeFile(file, 'half');
    for (const file of left) await utimes(file, old, old);
    await opener().openRecent(id);
    for (const file of left) await expect(stat(file), file).rejects.toThrow();
    expect((await stat(fresh)).isFile()).toBe(true);
  });

  it('says when a change could not be written, and keeps the last good state', async () => {
    const { view, call } = await openUpload(LANDING);
    const folder = path.join(downloads(), 'Landing.soty-landing');
    const file = path.join(folder, 'project.json');
    const before = await readFile(file, 'utf8');
    // A folder in the file's place refuses the new one on every system, whoever runs the test.
    await rm(file);
    await writeLandingFolder(file, { 'x.txt': 'x' });
    const refused = await call('PUT', `projects/${view.id}/state`, {
      revision: 0,
      state: { ...emptyLandingState(), language: 'es' }
    });
    expect([refused.statusCode, refused.json()]).toEqual([500, { error: 'LANDING_SAVE_FAILED' }]);
    expect((await readdir(folder)).sort()).toEqual(['media', 'project.json', 'source']);
    await removeTemporaryDirectory(file);
    await writeFile(file, before);
    await save(call, view, { ...emptyLandingState(), language: 'es' });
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
    const target = `projects/${view.id}/media/${view.media[0]!.id}`;
    const media = await call('POST', target, multipart('a.png', 'any'));
    expect([media.statusCode, media.json()]).toEqual([409, pending]);
    await save(call, view, { ...emptyLandingState(), language: 'es' });
    expect(started!.editor.busy()).toBe(false);
  });
});
