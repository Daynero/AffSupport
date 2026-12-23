import { randomBytes } from 'node:crypto';
import { readFileSync } from 'node:fs';
import {
  cp,
  copyFile,
  mkdir,
  readFile,
  rename,
  rm,
  stat,
  statfs,
  writeFile
} from 'node:fs/promises';
import path from 'node:path';
import {
  LANDING_UNKNOWN_LANGUAGE,
  sourceLanguage,
  type LandingExportItem,
  type LandingExportRequest,
  type LandingExportView,
  type LandingSettings
} from '@video-compressor/shared';
import { LandingOptimizer } from '../landing/optimizer.js';
import { walkFiles, type ScannedFile } from '../landing/scan.js';
import { createWorkspace, removeWorkspace, uniquePath } from '../landing/workspace.js';
import { writeZipDirectory } from '../platform/zip.js';
import { buildLanding, type LandingBuild, type LandingChanges } from './build.js';
import { landingErrorCodeOf, LandingFailure } from './errors.js';
import type { Landing } from './landing.js';

/**
 * Makes the finished landing: for each language a copy of `source/` with the changes in it, then the
 * compression the landing tool has, then an archive beside the project under a name nothing has.
 */

export interface ExportSource extends LandingChanges {
  id: string;
  name: string;
  /** The project's own folder; results go beside it. */
  folder: string;
  mediaDir: string;
  landing: Landing;
}

interface Run {
  items: LandingExportItem[];
  running: boolean;
  controller: AbortController;
  outputs: Map<string, string>;
  done: Promise<void>;
}

const EMPTY: LandingExportView = { running: false, items: [] };
const MENTIONS = /\.(?:html?|css|m?js|cjs|json|php|phtml|xml|svg|txt|webmanifest)$/iu;
const MAX_MENTIONS_BYTES = 24 * 1024 * 1024;

const inFolder = (root: string, name: string) => path.join(root, ...name.split('/'));

function stopIfAborted(signal: AbortSignal): void {
  if (signal.aborted) throw new Error('canceled');
}

/** Which of these files some text of the landing still names, a script's own strings included. */
async function mentioned(root: string, names: readonly string[]): Promise<Set<string>> {
  const found = new Set<string>();
  if (!names.length) return found;
  const wanted = names.map(name => {
    const plain = path.posix.basename(name).toLowerCase();
    return { name, spellings: [...new Set([plain, encodeURI(plain), encodeURIComponent(plain)])] };
  });
  for (const file of await walkFiles(root)) {
    if (!MENTIONS.test(file.relPath) || file.size > MAX_MENTIONS_BYTES) continue;
    const text = (await readFile(file.absPath, 'utf8')).normalize('NFC').toLowerCase();
    for (const { name, spellings } of wanted) {
      if (found.has(name)) continue;
      const named = spellings.some(spelling => {
        const looked = spelling.normalize('NFC').toLowerCase();
        for (let at = text.indexOf(looked); at >= 0; at = text.indexOf(looked, at + 1))
          // `1.jpg` is not named by `11.jpg`.
          if (!/[\p{L}\p{N}_-]/u.test(text[at - 1] ?? '')) return true;
        return false;
      });
      if (named) found.add(name);
    }
  }
  return found;
}

const compresses = ({ images, videos, stripMetadata, renameMedia }: LandingExportRequest) =>
  images !== 'original' || videos !== 'original' || stripMetadata || renameMedia;

function optimizerSettings(request: LandingExportRequest, outputFolder: string): LandingSettings {
  const { images, videos, stripMetadata, renameMedia } = request;
  return {
    imageQuality: images === 'original' ? 'high' : images,
    videoQuality: videos === 'original' ? 'high' : videos,
    optimizeImages: images !== 'original',
    optimizeVideos: videos !== 'original',
    stripMetadata,
    renameMedia,
    archive: false,
    outputMode: 'chosen-folder',
    outputFolder
  };
}

export class LandingExporter {
  private readonly runs = new Map<string, Run>();
  /** One landing at a time over all projects: encoding two at once only makes both slower. */
  private last: Promise<unknown> = Promise.resolve();

  constructor(private readonly tools: () => { ffmpeg: boolean; ffprobe: boolean }) {}

  view(id: string): LandingExportView {
    const run = this.runs.get(id);
    return run ? { running: run.running, items: run.items.map(item => ({ ...item })) } : EMPTY;
  }

  running(id: string): boolean {
    return this.runs.get(id)?.running ?? false;
  }

  busy(): boolean {
    return [...this.runs.values()].some(run => run.running);
  }

  output(id: string, language: string): string | null {
    return this.runs.get(id)?.outputs.get(language) ?? null;
  }

  start(source: ExportSource, request: LandingExportRequest): LandingExportView {
    if (this.running(source.id)) throw new LandingFailure('LANDING_EXPORT_RUNNING');
    // A language nobody translated to would come out as the original under another name.
    const known = new Set([sourceLanguage(source.state), ...source.state.languages]);
    if (!request.languages.every(language => known.has(language)))
      throw new LandingFailure('LANDING_STATE_INVALID');
    const run: Run = {
      items: request.languages.map(language => ({
        language,
        status: 'waiting',
        progress: 0,
        output: null,
        originalBytes: null,
        outputBytes: null,
        error: null
      })),
      running: true,
      controller: new AbortController(),
      outputs: new Map(),
      done: Promise.resolve()
    };
    this.runs.set(source.id, run);
    run.done = this.last
      .catch(() => {})
      .then(async () => {
        for (const item of run.items) await this.runItem(source, request, run, item);
      })
      .finally(() => {
        run.running = false;
      });
    this.last = run.done;
    return this.view(source.id);
  }

  async cancel(id: string): Promise<boolean> {
    const run = this.runs.get(id);
    if (!run?.running) return false;
    for (const item of run.items) if (item.status === 'waiting') item.status = 'canceled';
    run.controller.abort();
    // One that waits for another landing's export has nothing to stop.
    if (run.items.some(item => item.status === 'running')) await run.done;
    else run.running = false;
    return true;
  }

  async cancelAll(): Promise<number> {
    const stopped = await Promise.all([...this.runs.keys()].map(id => this.cancel(id)));
    return stopped.filter(Boolean).length;
  }

  /** The project is closed: what its last export made is not asked for any more. */
  async forget(id: string): Promise<void> {
    await this.cancel(id);
    this.runs.delete(id);
  }

  private async runItem(
    source: ExportSource,
    request: LandingExportRequest,
    run: Run,
    item: LandingExportItem
  ): Promise<void> {
    const { signal } = run.controller;
    if (signal.aborted) item.status = 'canceled';
    if (item.status === 'canceled') return;
    item.status = 'running';
    try {
      const made = await this.make(source, request, item, signal);
      run.outputs.set(item.language, made);
      item.output = path.basename(made);
      item.progress = 100;
      item.status = 'done';
    } catch (error) {
      item.outputBytes = null;
      if (signal.aborted) {
        item.status = 'canceled';
        return;
      }
      item.status = 'failed';
      item.error = landingErrorCodeOf(error, 'LANDING_EXPORT_FAILED');
    }
  }

  private async make(
    source: ExportSource,
    request: LandingExportRequest,
    item: LandingExportItem,
    signal: AbortSignal
  ): Promise<string> {
    const { landing, name, folder } = source;
    const { language } = item;
    const title = language === LANDING_UNKNOWN_LANGUAGE ? name : `${name}-${language}`;
    const destination = path.dirname(folder);
    const compress = compresses(request);
    const files = await walkFiles(landing.root);
    const bytes = files.reduce((sum, file) => sum + file.size, 0);
    item.originalBytes = bytes;

    const staging = await createWorkspace();
    // Hidden and beside the result: the last step is only a new name for it.
    const draft = path.join(destination, `.${randomBytes(6).toString('hex')}.soty-landing-export`);
    try {
      const space = await statfs(staging).catch(() => null);
      if (space && space.bavail * space.bsize < bytes * (compress ? 2 : 1))
        throw new LandingFailure('LANDING_NO_SPACE');
      const sources = new Map(files.map(file => [file.relPath, file]));
      const build = buildLanding(landing, source, language, compress, file =>
        readFileSync(inFolder(landing.root, file))
      );
      let made = path.join(staging, 'ready', title);
      const report = (share: number, from: number, to: number) => {
        item.progress = Math.max(item.progress, Math.round(from + (to - from) * share));
      };
      if (compress) {
        made = await this.compress(source, request, build, sources, staging, title, signal, report);
      } else {
        await this.write(source, build, sources, made, signal, share => report(share, 0, 70));
      }
      stopIfAborted(signal);
      report(1, 0, compress ? 92 : 70);
      if (request.archive) await writeZipDirectory(made, draft);
      else await cp(made, draft, { recursive: true });
      stopIfAborted(signal);
      item.outputBytes = request.archive
        ? (await stat(draft)).size
        : (await walkFiles(draft)).reduce((sum, file) => sum + file.size, 0);
      const target = await uniquePath(
        path.join(destination, request.archive ? `${title}.zip` : title)
      );
      await rename(draft, target);
      return target;
    } finally {
      await rm(draft, { recursive: true, force: true }).catch(() => {});
      await removeWorkspace(staging);
    }
  }

  /** The landing with the changes in it; every file nobody touched is copied byte for byte. */
  private async write(
    { mediaDir }: ExportSource,
    build: LandingBuild,
    sources: ReadonlyMap<string, ScannedFile>,
    target: string,
    signal: AbortSignal,
    progress: (share: number) => void
  ): Promise<void> {
    await mkdir(target, { recursive: true });
    const place = async (name: string) => {
      const file = inFolder(target, name);
      await mkdir(path.dirname(file), { recursive: true });
      return file;
    };
    let at = 0;
    for (const [name, { absPath }] of sources) {
      stopIfAborted(signal);
      const text = build.texts.get(name);
      if (text === undefined) await copyFile(absPath, await place(name));
      else await writeFile(await place(name), text, 'utf8');
      progress((at += 1) / sources.size);
    }
    for (const [name, file] of build.added) {
      stopIfAborted(signal);
      await copyFile(path.join(mediaDir, file), await place(name));
    }
    // The old picture goes too, unless something we could not change still asks for it.
    const replaced = [...build.replaced];
    const needed = await mentioned(target, replaced);
    for (const name of replaced)
      if (!needed.has(name)) await rm(inFolder(target, name), { force: true });
  }

  /** Through the landing tool's own compression, but not through the person's list or settings. */
  private async compress(
    source: ExportSource,
    request: LandingExportRequest,
    build: LandingBuild,
    sources: ReadonlyMap<string, ScannedFile>,
    staging: string,
    title: string,
    signal: AbortSignal,
    report: (share: number, from: number, to: number) => void
  ): Promise<string> {
    const outputFolder = path.join(staging, 'optimized');
    await mkdir(outputFolder);
    const optimizer: LandingOptimizer = new LandingOptimizer(
      { ...this.tools() },
      () => report((optimizer.state().job?.progress ?? 0) / 100, 10, 90),
      optimizerSettings(request, outputFolder)
    );
    const stop = () => void optimizer.cancelAll();
    try {
      const input = path.join(await optimizer.beginUpload('folder', 'landing'), 'site');
      await this.write(source, build, sources, input, signal, share => report(share, 0, 10));
      const before = (await walkFiles(input)).map(file => file.relPath);
      await optimizer.finishFolderUpload();
      signal.addEventListener('abort', stop, { once: true });
      stopIfAborted(signal);
      optimizer.queueStart();
      await optimizer.drain();
      stopIfAborted(signal);
      const job = optimizer.state().job;
      if (job?.status !== 'completed' || !job.outputPath)
        throw new LandingFailure(
          job?.errorCode === 'DISK_FULL' ? 'LANDING_NO_SPACE' : 'LANDING_EXPORT_FAILED'
        );
      await this.restore(source, build, sources, before, job.outputPath);
      const made = path.join(staging, 'ready', title);
      await mkdir(path.dirname(made), { recursive: true });
      await rename(job.outputPath, made);
      return made;
    } finally {
      signal.removeEventListener('abort', stop);
      await optimizer.shutdown();
    }
  }

  /**
   * Compression gives a picture another name and corrects the addresses it can read. One it cannot
   * read (a name put together by a script, or with a space in it) keeps the file it names.
   */
  private async restore(
    { mediaDir }: ExportSource,
    build: LandingBuild,
    sources: ReadonlyMap<string, ScannedFile>,
    before: readonly string[],
    output: string
  ): Promise<void> {
    const after = new Set((await walkFiles(output)).map(file => file.relPath));
    const gone = before.filter(name => !after.has(name));
    for (const name of await mentioned(output, gone)) {
      const added = build.added.get(name);
      const from = added ? path.join(mediaDir, added) : sources.get(name)?.absPath;
      if (from) await copyFile(from, inFolder(output, name));
    }
  }
}
