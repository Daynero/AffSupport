// @vitest-environment node
import path from 'node:path';
import { readdir, stat } from 'node:fs/promises';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { chromium } from 'playwright-core';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  emptyLandingState,
  type LandingProjectView,
  type LandingRecentProject
} from '../packages/shared/src/index.js';
import { startEditorAgent, writeLandingFolder } from './support/landing-editor.js';
import { itRequiring, requireChromiumSandbox, requirePath } from './support/requires.js';
import { temporaryDirectory } from './support/temp-dir.js';
import { waitForValue } from './support/wait.js';

const browser = { ...requirePath(chromium.executablePath()), names: ['chromium'] };
const sandboxedBrowser = await requireChromiumSandbox();

let root = '';
let cleanup = async () => {};
let started: Awaited<ReturnType<typeof startEditorAgent>> | null = null;
beforeEach(async () => {
  ({ path: root, cleanup } = await temporaryDirectory('soty-landing-card-'));
});
afterEach(async () => {
  await started?.agent.app.close();
  started = null;
  await cleanup();
});

/** A landing opened, given a new text, saved and closed: what the Studio's home is left with. */
async function savedAndClosed(page: string) {
  started = await startEditorAgent(true);
  const { editor, call } = started;
  const projects = editor['projects']!;
  const open = async (name: string, html: string) => {
    const from = await writeLandingFolder(path.join(root, name), { 'index.html': html });
    return projects.open({ name, kind: 'folder', path: from, beside: root });
  };
  const edited = await open('first', page);
  const view: LandingProjectView = edited.view();
  const state = {
    ...emptyLandingState(),
    language: 'es',
    edits: { es: { [view.blocks[0]!.id]: 'Saved words' } }
  };
  const saved = await call('PUT', `projects/${view.id}/state`, { revision: view.revision, state });
  expect(saved.statusCode).toBe(200);
  const other = await open('second', '<p>Two</p>');
  await projects.close(edited.id);
  await projects.close(other.id);
  const recent = async () =>
    (await call('GET', 'recent')).json<{ projects: LandingRecentProject[] }>().projects;
  return { projects, call, recent, id: edited.id, folder: edited.folder };
}

describe('the picture of a recent landing’s card', () => {
  it('is asked for by an id of the list and by nothing else', async () => {
    const { call, folder } = await savedAndClosed('<p>One</p>');
    for (const id of ['0'.repeat(32), encodeURIComponent(folder), '..%2F..', 'recent']) {
      const answer = await call('GET', `recent/${id}/thumbnail`);
      expect([id, answer.statusCode]).toEqual([id, 404]);
    }
    await expect(stat(path.join(folder, 'thumbnails'))).rejects.toThrow();
  });

  it('shows the landing as saved, and neither opens it nor moves it in the list', async () => {
    const { projects, recent, id, folder } = await savedAndClosed('<p>One</p>');
    const before = await recent();
    expect(before.map(one => typeof one.savedAt)).toEqual(['number', 'number']);

    const { preview, page } = await projects.show(folder);
    try {
      const html = await (await fetch(`${preview.url}p/${page}`)).text();
      expect(html).toContain('Saved words');
      expect(html).not.toContain('>One<');
    } finally {
      await preview.close();
    }
    expect(() => projects.get(id)).toThrow();
    expect(await recent()).toEqual(before);
  });

  itRequiring(
    sandboxedBrowser,
    'is drawn once a save, without a request to another site',
    async () => {
      const asked: string[] = [];
      const far = createServer((request, response) => {
        asked.push(request.url!);
        response.end('ok');
      });
      await new Promise<void>(resolve => far.listen(0, '127.0.0.1', resolve));
      const site = `http://127.0.0.1:${(far.address() as AddressInfo).port}`;
      const { call, recent, id, folder } = await savedAndClosed(
        `<p>One</p><img src="${site}/a.png"><script src="${site}/b.js"></script>`
      );
      const before = await recent();
      // On a busy computer the browser's first start may outlast one answer: asked until drawn.
      const first = await waitForValue(
        async () => {
          const answer = await call('GET', `recent/${id}/thumbnail`);
          return answer.statusCode === 200 ? answer : null;
        },
        { timeoutMs: 120_000, intervalMs: 100, describe: 'the card’s picture' }
      );
      far.close();
      expect(asked).toEqual([]);
      expect([...first.rawPayload.subarray(0, 3)]).toEqual([0xff, 0xd8, 0xff]);
      const savedAt = before.find(one => one.id === id)!.savedAt;
      expect(await readdir(path.join(folder, 'thumbnails'))).toEqual([`card-${savedAt}.jpg`]);
      expect(await recent()).toEqual(before);
    },
    180_000
  );
});
