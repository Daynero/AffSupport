import { mkdir, readdir, symlink, writeFile } from 'node:fs/promises';
import http from 'node:http';
import net from 'node:net';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { LandingProjectView } from '../packages/shared/src/index.js';
import { landingHosts } from '../apps/agent/src/landing-editor/hosts.js';
import { parsePage } from '../apps/agent/src/landing-editor/parse.js';
import { annotatePage, previewPolicy } from '../apps/agent/src/landing-editor/serve.js';
import { unpackLanding } from '../apps/agent/src/landing-editor/unpack.js';
import {
  multipart,
  startEditorAgent,
  writeLandingZip,
  type LandingFixture
} from './support/landing-editor.js';
import { temporaryDirectory } from './support/temp-dir.js';

let root: string;
let cleanup: () => Promise<void>;
let started: Awaited<ReturnType<typeof startEditorAgent>> | null = null;

beforeEach(async () => {
  ({ path: root, cleanup } = await temporaryDirectory('soty-landing-isolation-'));
  vi.stubEnv('AGENT_LANDING_WORKSPACE', path.join(root, 'workspaces'));
  vi.stubEnv('AGENT_UPLOADED_OUTPUT_PATH', path.join(root, 'downloads'));
});
afterEach(async () => {
  await started?.editor.shutdown();
  await started?.agent.stop();
  started = null;
  vi.unstubAllEnvs();
  await cleanup();
});

describe('an archive made to do harm', () => {
  const refuse = async (zip: Buffer | string, code: string) => {
    const file = path.join(root, 'hostile.zip');
    if (typeof zip !== 'string') await writeFile(file, zip);
    const into = path.join(root, 'into', 'source');
    await expect(unpackLanding(file, into)).rejects.toMatchObject({ code });
    // Checked whole before the first file: nothing was written, inside or outside.
    expect((await readdir(root)).filter(name => name !== 'hostile.zip')).toEqual([]);
  };
  /** The same length, so every offset in the archive stays right. */
  const renamed = async (from: string, to: string) => {
    const file = path.join(root, 'hostile.zip');
    await writeLandingZip(file, { 'index.html': '<p>One</p>', [from]: 'evil' });
    const { readFile } = await import('node:fs/promises');
    const bytes = await readFile(file);
    for (let at = bytes.indexOf(from); at >= 0; at = bytes.indexOf(from, at + 1))
      bytes.write(to, at, 'latin1');
    return bytes;
  };

  for (const [from, to] of [
    ['aa/evil.txt', '../evil.txt'],
    ['a/bb/evil.txt', 'a/../../e.txt'],
    ['aa/evil.txt', '..\\evil.txt'],
    ['aevil.txt', '/evil.txt'],
    ['aa/evil.txt', 'C:/evil.txt'],
    ['aa/evil.txt', 'aa/ev\0l.txt']
  ] as const)
    it(`refuses the name ${JSON.stringify(to)}`, async () => {
      expect(to).toHaveLength(from.length);
      await refuse(await renamed(from, to), 'LANDING_UNSAFE_ARCHIVE');
    });

  for (const [from, to, written] of [
    ['aa/evil.txt', 'aa/ev:l.txt', 'ev_l.txt'],
    ['aa/evil.html', 'aa/NUL..html', '_NUL..html'],
    ['aa/evil00.js', 'aa/conin$.js', '_conin$.js'],
    ['aa/evil00.txt', 'aa/CONOUT$.js', '_CONOUT$.js'],
    ['aaa/evil.txt', 'aa/.. /l.txt', 'l.txt']
  ] as const)
    it(`writes ${JSON.stringify(to)} under a name every disk takes`, async () => {
      expect(to).toHaveLength(from.length);
      const file = path.join(root, 'hostile.zip');
      await writeFile(file, await renamed(from, to));
      const into = path.join(root, 'into', 'source');
      const told = await unpackLanding(file, into);
      expect(told.map(one => one.from)).toEqual([to]);
      expect(told[0]!.to.endsWith(written)).toBe(true);
      expect(await readdir(path.join(into, path.dirname(told[0]!.to)))).toContain(written);
      expect((await readdir(root)).sort()).toEqual(['hostile.zip', 'into']);
    });

  it('refuses a symbolic link', async () => {
    const file = path.join(root, 'hostile.zip');
    await writeLandingZip(file, { 'index.html': '<p>One</p>' }, { 'a.css': '/etc/passwd' });
    await refuse(file, 'LANDING_UNSAFE_ARCHIVE');
  });

  it('refuses a small archive that unpacks into a big one', async () => {
    const file = path.join(root, 'hostile.zip');
    await writeLandingZip(file, { 'index.html': Buffer.alloc(8 * 1024 * 1024) });
    await refuse(file, 'LANDING_UNSAFE_ARCHIVE');
  });

  it('refuses what is not an archive', async () => {
    await refuse(Buffer.from('not an archive'), 'LANDING_UNREADABLE');
  });
});

const LANDING: LandingFixture = {
  'index.html': '<head></head><p>One</p><img src="/img/a.svg">',
  'img/a.svg': '<svg xmlns="http://www.w3.org/2000/svg"/>',
  'css/a.css': '.a{background:url(/img/a.svg)}'
};

async function openLanding() {
  started = await startEditorAgent(true);
  const { call, zipOf } = started;
  const zip = await writeLandingZip(path.join(root, 'upload.zip'), LANDING);
  const reply = await call('POST', 'projects/open/upload', multipart('Site.zip', await zipOf(zip)));
  const view = reply.json<LandingProjectView>();
  const folder = path.join(root, 'downloads', 'Soty Landings', 'Site.soty-landing');
  return { view, call, folder, preview: new URL(view.previewUrl), agent: started.agent };
}

/** The request as it is written, with no help from `fetch`, which tidies paths up. */
function ask(to: URL, target: string, headers: Record<string, string> = {}, method = 'GET') {
  return new Promise<{ status: number; headers: http.IncomingHttpHeaders; body: string }>(
    (resolve, reject) => {
      const request = http.request(
        { host: to.hostname, port: to.port, path: target, method, headers },
        response => {
          let body = '';
          response.setEncoding('latin1');
          response.on('data', chunk => (body += chunk));
          response.on('end', () =>
            resolve({ status: response.statusCode!, headers: response.headers, body })
          );
        }
      );
      request.once('error', reject);
      request.end();
    }
  );
}

describe('the preview server', () => {
  it('serves the landing and its bridge, isolated on every answer', async () => {
    const { preview, agent } = await openLanding();
    const key = preview.pathname;
    expect(preview.hostname).toBe('127.0.0.1');
    expect(key).toMatch(/^\/[\w-]{32}\/$/u);
    const answers = await Promise.all(
      ['p/index.html', 'bridge.js', 'p/img/a.svg', 'p/css/a.css', 'p/none.html', '../x'].map(name =>
        ask(preview, `${key}${name}`)
      )
    );
    expect(answers.map(one => one.status)).toEqual([200, 200, 200, 200, 404, 404]);
    for (const { headers } of answers) {
      const policy = headers['content-security-policy'] as string;
      expect(policy).toMatch(/^sandbox allow-scripts;/u);
      expect(policy).not.toMatch(/allow-(?:same-origin|popups|top-navigation|forms|downloads)/u);
      expect(policy).toContain("default-src 'none'");
      expect(policy).toContain("connect-src 'none'");
      expect(policy).toContain("form-action 'none'");
      expect(policy).toContain("frame-src 'none'");
      expect(policy).toContain(`frame-ancestors ${[...agent.allowedOrigins].join(' ')}`);
      expect(headers['x-content-type-options']).toBe('nosniff');
      expect(headers['referrer-policy']).toBe('no-referrer');
    }
    expect(answers[0]!.body).toContain(`src="${key}p/img/a.svg"`);
    expect(answers[3]!.body).toBe(`.a{background:url(${key}p/img/a.svg)}`);
  });

  it('gives nothing outside the landing, however the path is spelled', async () => {
    const { preview, folder } = await openLanding();
    const key = preview.pathname;
    await writeFile(path.join(folder, 'media', 'real.png'), 'real');
    await symlink('/etc/hosts', path.join(folder, 'media', 'link.png'));
    await mkdir(path.join(folder, 'media', 'sub'));
    expect((await ask(preview, `${key}m/real.png`)).status).toBe(200);
    for (const target of [
      `${key}p/../../project.json`,
      `${key}p/%2e%2e/%2e%2e/project.json`,
      `${key}p/..%2f..%2fproject.json`,
      `${key}p/%2e%2e%2f%2e%2e%2fproject.json`,
      `${key}p/..%5c..%5cproject.json`,
      `${key}p/%252e%252e/project.json`,
      `${key}p//etc/hosts`,
      `${key}p/%2fetc%2fhosts`,
      `${key}p/index.html%00.png`,
      `${key}p/%E0%A4%A`,
      `${key}m/../project.json`,
      `${key}m/..%2fproject.json`,
      `${key}m/%2e%2e%2fproject.json`,
      `${key}m/real.png%00`,
      `${key}m/link.png`,
      `${key}m/sub`,
      `${key}m/`,
      `${key}project.json`,
      key,
      '/',
      '/p/index.html',
      `/${'A'.repeat(32)}/p/index.html`,
      '/%2e%2e/%2e%2e/etc/hosts'
    ]) {
      const { status, body } = await ask(preview, target);
      expect([target, status, body]).toEqual([target, 404, '']);
    }
    expect((await ask(preview, `${key}p/index.html`, {}, 'POST')).status).toBe(405);
    expect((await ask(preview, `${key}p/index.html`, {}, 'OPTIONS')).status).toBe(405);
  });

  it('answers only to its own address', async () => {
    const { preview } = await openLanding();
    const target = `${preview.pathname}p/index.html`;
    for (const host of [
      'evil.example',
      `evil.example:${preview.port}`,
      `localhost:${preview.port}`
    ])
      expect([host, (await ask(preview, target, { host })).status]).toEqual([host, 403]);
    const twice = await new Promise<string>(resolve => {
      const socket = net.connect(Number(preview.port), '127.0.0.1');
      let text = '';
      socket.on('data', chunk => (text += chunk));
      socket.on('close', () => resolve(text));
      socket.write(
        `GET ${target} HTTP/1.1\r\nHost: ${preview.host}\r\nHost: evil.example\r\nConnection: close\r\n\r\n`
      );
    });
    expect(twice).not.toContain('200 OK');
    expect(twice).not.toContain('One');
  });

  it('lets in the sites the landing shows something from, and no others', async () => {
    const files: LandingFixture = {
      'index.html':
        '<head><link rel="stylesheet" href="https://fonts.googleapis.com/css2?family=A">' +
        '<link rel="canonical" href="https://canonical.example/">' +
        '<script src="https://script.example/a.js"></script></head><p>One</p>' +
        '<img src="https://cdn.example/a.png"><img data-src="//lazy.example:8443/a" src="x.gif">' +
        '<img srcset="https://set.example/a.png 1x, https://set2.example/b.png 2x">' +
        '<img src="https://dot.example/p?id=1" width="1" height="1">' +
        '<img src="https://hidden.example/p" style="display:none">' +
        '<img src="https://www.facebook.com/tr?id=1"><noscript><img src="https://no.example/a.png"></noscript>' +
        '<img src="http://192.168.0.1/a.png"><img src="http://localhost:9/a.png"><img src="http://nas.local/a.png">' +
        '<img src="https://x.example; script-src *">' +
        '<video poster="https://poster.example/a.jpg"><source src="https://film.example/a.mp4"></video>' +
        '<a href="https://link.example/">z</a><style>.a{background:url(https://inline.example/a.png)}</style>',
      'a.css': '@font-face{src:url(https://font.example/a.woff2)}'
    };
    started = await startEditorAgent(true);
    const zip = await writeLandingZip(path.join(root, 'upload.zip'), files);
    const body = multipart('Site.zip', await started.zipOf(zip));
    const view = (
      await started.call('POST', 'projects/open/upload', body)
    ).json<LandingProjectView>();
    const preview = new URL(view.previewUrl);
    const { headers } = await ask(preview, `${preview.pathname}p/index.html`);
    const policy = new Map(
      String(headers['content-security-policy'])
        .split('; ')
        .map(one => [one.split(' ')[0]!, one.split(' ').slice(1)] as const)
    );
    const outside = policy.get('img-src')!.filter(one => /^https?:/u.test(one));
    expect(outside.sort()).toEqual(
      [
        preview.origin,
        'http://lazy.example:8443',
        'https://cdn.example',
        'https://film.example',
        'https://font.example',
        'https://fonts.googleapis.com',
        'https://fonts.gstatic.com',
        'https://inline.example',
        'https://poster.example',
        'https://set.example',
        'https://set2.example'
      ].sort()
    );
    for (const name of ['img-src', 'media-src', 'font-src', 'style-src'])
      for (const wide of ['https:', 'http:', '*']) expect(policy.get(name)).not.toContain(wide);
    expect(policy.get('script-src')).toEqual([preview.origin, "'unsafe-inline'", "'unsafe-eval'"]);
    expect(policy.get('webrtc')).toEqual(["'block'"]);
    // A landing that leaves the frame by itself is shown again with none of its scripts.
    const still = await ask(preview, `${preview.pathname}p/index.html?soty-still=1`);
    expect(String(still.headers['content-security-policy'])).toContain(
      `; script-src ${preview.href}bridge.js; `
    );
    expect(headers['access-control-allow-origin']).toBe('null');
  });

  it('puts nothing into the policy but plain names of hosts', () => {
    expect(
      landingHosts([
        "https://a.example/'; script-src *",
        'https://user:pass@b.example/x',
        'https://[::1]/a.png',
        'https://127.0.0.1/a.png',
        'https://2130706433/a.png',
        'https://bare/a.png',
        'ftp://c.example/a',
        'javascript:alert(1)',
        'not an address'
      ])
    ).toEqual(['https://a.example', 'https://b.example']);
    const many = Array.from({ length: 500 }, (_, n) => `https://h${n}.example/a.png`);
    expect(landingHosts(many)).toHaveLength(100);
    expect(previewPolicy('http://127.0.0.1:1', [])).toContain('img-src http://127.0.0.1:1 data:');
  });

  it('stops with the project', async () => {
    const { preview, call, view } = await openLanding();
    await call('DELETE', `projects/${view.id}`);
    await expect(ask(preview, `${preview.pathname}p/index.html`)).rejects.toThrow();
  });
});

describe('a page that would leave the frame by itself', () => {
  it('has its refresh switched off however the tag is written, and nothing else', () => {
    const script = `<script>const tag = '<meta http-equiv="refresh">';</script>`;
    const html =
      '<head><meta http-equiv=refresh content="0;url=https://a.example/">' +
      '<meta/http-equiv="Refresh" content="0;url=b">' +
      `<meta content="0;url=https://a.example/?x=1>2" http-equiv='REFRESH'>` +
      `<meta content='0;url=b'http-equiv=refresh>` +
      `<meta data-a="${'a'.repeat(500)}" http-equiv="&#114;efresh" content="0">` +
      `</head><body><canvas><meta http-equiv=refresh content="0"></canvas>${script}<p>One</p>`;
    const shown = annotatePage(
      parsePage('index.html', html, () => null),
      '/key/',
      {}
    );
    expect(shown.match(/http-equiv="x-refresh"/gu)).toHaveLength(6);
    expect(parsePage('index.html', shown, () => null).refreshes).toEqual([]);
    expect(shown).toContain(script);
  });
});

describe('what the landing gets from the agent itself', () => {
  it('is never the token, and never an answer it may read', async () => {
    const { agent, view, preview } = await openLanding();
    const to = new URL(agent.origin);
    const nonce = 'nonce=abcdefgh12345678';
    const wanted: [string, string, number][] = [
      ['GET', '/api/health', 403],
      ['GET', '/api/landing-editor/recent', 403],
      ['GET', `/api/landing-editor/projects/${view.id}`, 403],
      ['DELETE', `/api/landing-editor/projects/${view.id}`, 403],
      ['GET', '/health', 200],
      ['GET', '/pair', 403],
      ['GET', `/pair?${nonce}`, 403],
      ['GET', `/pair/handshake?${nonce}`, 403],
      ['GET', '/local', 403],
      ['GET', '/local/widget', 403]
    ];
    for (const origin of ['null', preview.origin])
      for (const [method, target, status] of wanted) {
        const answer = await ask(to, target, { origin }, method);
        const all = JSON.stringify(answer.headers) + answer.body;
        expect(answer.headers['access-control-allow-origin'], target).toBeUndefined();
        if (origin === 'null') {
          expect([target, answer.status]).toEqual([target, status]);
          expect(all, target).not.toContain(agent.token);
        }
      }
    const asked = await ask(
      to,
      '/api/landing-editor/recent',
      {
        origin: 'null',
        'access-control-request-method': 'GET',
        'access-control-request-headers': 'x-session-token'
      },
      'OPTIONS'
    );
    expect(asked.headers['access-control-allow-origin']).toBeUndefined();
  });

  it('is no page with the token inside a frame or a picture, told without an Origin', async () => {
    const { agent, preview } = await openLanding();
    const to = new URL(agent.origin);
    const nonce = 'nonce=abcdefgh12345678';
    const status = async (target: string, headers: Record<string, string>) => {
      const answer = await ask(to, target, headers);
      if (answer.status === 403) expect(answer.body).not.toContain(agent.token);
      return answer.status;
    };
    for (const target of ['/pair', '/local', '/local/widget']) {
      for (const dest of ['iframe', 'frame', 'embed', 'object', 'image', 'script', 'empty'])
        expect([target, dest, await status(target, { 'sec-fetch-dest': dest })]).toEqual([
          target,
          dest,
          403
        ]);
      // A person's own tab or the app's window, and a browser too old to say.
      for (const headers of [{ 'sec-fetch-dest': 'document' }, {}] as Record<string, string>[])
        expect([target, (await status(target, headers)) < 400]).toEqual([target, true]);
    }
    const handshake = `/pair/handshake?${nonce}`;
    const dest = { 'sec-fetch-dest': 'iframe' };
    const own = [...agent.allowedOrigins][0]!;
    expect(await status(handshake, { ...dest, referer: `${preview.origin}/` })).toBe(403);
    expect(await status(handshake, { ...dest, referer: 'https://evil.example/' })).toBe(403);
    expect(await status(handshake, { ...dest, referer: `${own}/x` })).toBe(200);
    expect(await status(handshake, dest)).toBe(200);
    expect(await status(handshake, { referer: 'https://evil.example/' })).toBe(200);
  });

  it('may not take its frame to another site, as the local copy tells the browser', async () => {
    const { agent } = await openLanding();
    const { status, headers } = await ask(new URL(agent.origin), '/index.html');
    expect(status).toBe(200);
    const [, ...frames] = String(headers['content-security-policy']).split(' ');
    expect(headers['content-security-policy']).toMatch(/^frame-src /u);
    expect(frames).toContain('http://127.0.0.1:*');
    for (const wide of ['*', 'http:', 'https:', "'self'"]) expect(frames).not.toContain(wide);
  });

  it('gives a ticket for one file or one small picture of a page, and nothing wider', async () => {
    const { agent, view } = await openLanding();
    const ticket = async (wanted: string) =>
      (
        await agent.app.inject({
          method: 'POST',
          url: '/api/tickets',
          headers: { 'x-session-token': agent.token, origin: agent.config.publicOrigin as string },
          payload: { path: wanted }
        })
      ).statusCode;
    const project = `/api/landing-editor/projects/${view.id}`;
    expect(await ticket(`${project}/media/m1/file`)).toBe(200);
    expect(await ticket(`${project}/pages/thumbnail`)).toBe(200);
    for (const wanted of [
      project,
      `${project}/state`,
      `${project}/export`,
      `${project}/media/m1`,
      `${project}/media/m1/file/../../../state`,
      `${project}/media/../file`,
      '/api/landing-editor/recent',
      '/api/landing-editor/projects/open/recent'
    ])
      expect([wanted, await ticket(wanted)]).not.toEqual([wanted, 200]);
  });

  it('is announced only by an agent that has the editor', async () => {
    const { agent } = await openLanding();
    const health = await agent.app.inject({
      url: '/api/health',
      headers: { 'x-session-token': agent.token }
    });
    expect(health.json().capabilities).toEqual(
      expect.arrayContaining(['landing-editor-v1', 'landing-layout-v1'])
    );
  });
});
