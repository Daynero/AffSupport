import { createHash, randomBytes } from 'node:crypto';
import { lstat, mkdir, readdir, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import type { BrowserContext } from 'playwright-core';
import { replaceFile } from '../files/replace-file.js';
import { LandingPageRenderer } from '../landing-preview/renderer.js';
import { activeGovernorOrNull } from '../power/spawn.js';
import { fileInside } from './serve.js';

/**
 * A page of the landing drawn small, for the list of pages.
 *
 * The browser is the one the landing previewer has, but not the way it loads a page: that one goes
 * out to the network. Here the page comes from the project's own preview server, isolated as in the
 * frame, and everything else it asks for is refused.
 */

const VIEW = { width: 1_280, height: 960 };
const WIDTH = 480;
/** A browser's first start on a busy computer takes longer than any page. */
const START_TIMEOUT_MS = 45_000;
const DRAW_TIMEOUT_MS = 30_000;
const IDLE_MS = 30_000;
const LOAD_TIMEOUT_MS = 20_000;
/** Nobody listens there: whatever gets past the first refusal ends at this address. */
const NOWHERE = 'http://127.0.0.1:9';

export const THUMBNAILS = 'thumbnails';

interface Drawn {
  folder: string;
  previewUrl: string;
}

/** The limit grows as the person lets Soty have less of the computer. */
async function within<T>(milliseconds: number, work: Promise<T>): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const limit = activeGovernorOrNull()?.scaleTimeout(milliseconds) ?? milliseconds;
  const late = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new Error('The page took too long.')), limit);
  });
  try {
    return await Promise.race([work, late]);
  } finally {
    clearTimeout(timer);
  }
}

export class LandingThumbnails {
  private readonly renderer = new LandingPageRenderer({ sandbox: true });
  private ready: Promise<void> | null = null;
  private last: Promise<unknown> = Promise.resolve();
  private waiting = 0;
  private closed = false;
  private idle: ReturnType<typeof setTimeout> | undefined;

  /** The picture's file; null when the page cannot be drawn. One page at a time. */
  read(project: Drawn, page: string): Promise<string | null> {
    return this.inTurn(() => this.make(project, page));
  }

  /**
   * A recent landing's card: its first page as last saved. `show` serves the landing, and is
   * called only when there is no picture of this save yet.
   */
  card(
    folder: string,
    savedAt: number,
    show: () => Promise<{ preview: { url: string; close(): Promise<void> }; page: string }>
  ): Promise<string | null> {
    return this.inTurn(async () => {
      const name = `card-${savedAt}.jpg`;
      const kept = await fileInside(folder, `${THUMBNAILS}/${name}`);
      if (kept) return kept;
      if (!(await this.prepare(folder))) return null;
      const { preview, page } = await show();
      try {
        const target = await this.keep(folder, name, preview.url, page);
        const own = path.join(folder, THUMBNAILS);
        for (const other of await readdir(own))
          if (other.startsWith('card-') && other !== name)
            await rm(path.join(own, other), { force: true });
        return target;
      } finally {
        await preview.close();
      }
    });
  }

  private inTurn(work: () => Promise<string | null>): Promise<string | null> {
    this.waiting += 1;
    clearTimeout(this.idle);
    const next = this.last
      .catch(() => {})
      .then(work)
      .catch(() => null)
      .finally(() => {
        this.waiting -= 1;
        // The list asks for its pages one after another; after them nobody needs the browser.
        if (!this.waiting && !this.closed)
          this.idle = setTimeout(() => void this.renderer.shutdown(), IDLE_MS).unref();
      });
    this.last = next;
    return next;
  }

  async shutdown(): Promise<void> {
    this.closed = true;
    clearTimeout(this.idle);
    await this.renderer.shutdown();
    await this.last.catch(() => {});
  }

  private async make({ folder, previewUrl }: Drawn, page: string): Promise<string | null> {
    const name = `${createHash('sha256').update(page).digest('hex').slice(0, 32)}.jpg`;
    const kept = await fileInside(folder, `${THUMBNAILS}/${name}`);
    if (kept) return kept;
    if (!(await this.prepare(folder))) return null;
    // Kept for good, so of the page as it came: what is moved on it now may be back in a minute.
    return this.keep(folder, name, previewUrl, page, '?original=1');
  }

  /** The folder for the pictures and a browser to draw them; false when there is neither. */
  private async prepare(folder: string): Promise<boolean> {
    // A link in the folder's place would take the picture out of the project.
    const own = path.join(folder, THUMBNAILS);
    await mkdir(own, { recursive: true });
    if (!(await lstat(own)).isDirectory()) return false;
    this.ready ??= this.renderer.init();
    await this.ready;
    return !this.closed && this.renderer.availability().available;
  }

  private async keep(folder: string, name: string, previewUrl: string, page: string, query = '') {
    const address = previewUrl + 'p/' + page.split('/').map(encodeURIComponent).join('/') + query;
    const picture = await this.draw(address, previewUrl);
    const target = path.join(folder, THUMBNAILS, name);
    const draft = path.join(folder, THUMBNAILS, `.${randomBytes(8).toString('hex')}.jpg`);
    try {
      await writeFile(draft, picture, { flag: 'wx' });
      await replaceFile(draft, target);
    } finally {
      await rm(draft, { force: true }).catch(() => {});
    }
    return target;
  }

  private async draw(address: string, allowed: string): Promise<Buffer> {
    let context: BrowserContext | null = null;
    const browser = await within(START_TIMEOUT_MS, this.renderer['getBrowser']());
    const work = async () => {
      context = await browser.newContext({
        viewport: VIEW,
        deviceScaleFactor: WIDTH / VIEW.width,
        serviceWorkers: 'block',
        acceptDownloads: false,
        proxy: { server: NOWHERE, bypass: '127.0.0.1' }
      });
      await context.route('**/*', route =>
        route.request().url().startsWith(allowed) ? route.continue() : route.abort()
      );
      const page = await context.newPage();
      page.on('dialog', dialog => void dialog.dismiss().catch(() => {}));
      page.on('popup', popup => void popup.close().catch(() => {}));
      await page.goto(address, { waitUntil: 'domcontentloaded', timeout: LOAD_TIMEOUT_MS });
      // A video that never ends loading is no reason to have no picture.
      await page.waitForLoadState('load', { timeout: 5_000 }).catch(() => {});
      return page.screenshot({ type: 'jpeg', quality: 78, animations: 'disabled' });
    };
    try {
      return await within(DRAW_TIMEOUT_MS, work());
    } finally {
      await (context as BrowserContext | null)?.close().catch(() => {});
    }
  }
}
