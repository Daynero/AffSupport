import { mkdir, readdir, symlink, writeFile } from 'node:fs/promises';
import http from 'node:http';
import net from 'node:net';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { LandingProjectView } from '../packages/shared/src/index.js';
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

  it('stops with the project', async () => {
    const { preview, call, view } = await openLanding();
    await call('DELETE', `projects/${view.id}`);
    await expect(ask(preview, `${preview.pathname}p/index.html`)).rejects.toThrow();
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

  it('is announced only by an agent that has the editor', async () => {
    const { agent } = await openLanding();
    const health = await agent.app.inject({
      url: '/api/health',
      headers: { 'x-session-token': agent.token }
    });
    expect(health.json().capabilities).toContain('landing-editor-v1');
  });
});
