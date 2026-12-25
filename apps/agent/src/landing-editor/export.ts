import { randomBytes } from 'node:crypto';
import { constants, readFileSync } from 'node:fs';
import {
  chmod,
  cp,
  copyFile,
  mkdir,
  readFile,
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
import { replaceFile } from '../files/replace-file.js';
import { stripFileMetadata } from '../landing/metadata.js';
import { LandingOptimizer } from '../landing/optimizer.js';
import { classifyAsset, walkFiles, type ScannedFile } from '../landing/scan.js';
import { createWorkspace, removeWorkspace, uniquePath } from '../landing/workspace.js';
import { writeZipDirectory } from '../platform/zip.js';
import { buildLanding, type LandingBuild, type LandingChanges } from './build.js';
import { landingErrorCodeOf, LandingFailure } from './errors.js';
import { LandingFiles, type Landing } from './landing.js';
import { isMedia } from './media.js';
import { fileInside } from './serve.js';
import { decodeText } from './text.js';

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

/** The file to copy from: a link put into the project later must not bring in one from outside. */
async function insideOr(root: string, name: string): Promise<string> {
  const file = await fileInside(root, name);
  if (!file) throw new LandingFailure('LANDING_EXPORT_FAILED');
  return file;
}

/** A copy takes the original's mode along, and a read-only one could not be changed any more. */
async function copyWritable(from: string, to: string): Promise<void> {
  await copyFile(from, to);
  const { mode } = await stat(to);
  if (!(mode & 0o200)) await chmod(to, mode | 0o200);
}

/** The text as it was, and without the ways HTML and addresses write a space, a `&` or a letter. */
function spellings(text: string): string[] {
  const plain = text.replace(/&(?:amp|#38|#x26);/giu, '&').replace(/(?:%[0-9a-f]{2})+/giu, one => {
    try {
      return decodeURIComponent(one);
    } catch {
      return one;
    }
  });
  return [...new Set([text, plain])].map(one => one.normalize('NFC').toLowerCase());
}

/**
 * Ends of names standing by themselves: `'.jpg'`, `-big.jpg` after `${n}`. A script puts the rest
 * of the name before them, and nobody can tell which names come out. What follows `?` is not read:
 * looked for from every `}` of a long stylesheet, its end takes minutes.
 */
const PIECES = /["'`}]([._-][^\s"'`{}/<>()?#]*\.[a-z0-9]{2,5}|\.[a-z0-9]{2,5})(?=["'`?#])/gu;

/** Which of these files some text of the landing still names, a script's own strings included. */
async function mentioned(
  root: string,
  names: readonly string[],
  encoding: string | null
): Promise<Set<string>> {
  const found = new Set<string>();
  if (!names.length) return found;
  const wanted = names.map(name => ({ name, plain: LandingFiles.key(path.posix.basename(name)) }));
  for (const file of await walkFiles(root)) {
    if (!MENTIONS.test(file.relPath) || file.size > MAX_MENTIONS_BYTES) continue;
    const texts = spellings(decodeText(await readFile(file.absPath), encoding).text);
    const pieces = new Set(texts.flatMap(text => [...text.matchAll(PIECES)].map(one => one[1]!)));
    for (const { name, plain } of wanted) {
      if (found.has(name)) continue;
      const named = texts.some(text => {
        for (let at = text.indexOf(plain); at >= 0; at = text.indexOf(plain, at + 1))
          // `1.jpg` is not named by `11.jpg`.
          if (!/[\p{L}\p{N}_-]/u.test(text[at - 1] ?? '')) return true;
        return false;
      });
      if (named || [...pieces].some(piece => plain.endsWith(piece))) found.add(name);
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
    // The name is one plain name since the project was read; a result still goes nowhere else.
    if (path.basename(title) !== title || /^\.*$/u.test(title))
      throw new LandingFailure('LANDING_EXPORT_FAILED');
    const compress = compresses(request);
    const files = await walkFiles(landing.root);
    const bytes = files.reduce((sum, file) => sum + file.size, 0);
    item.originalBytes = bytes;

    const staging = await createWorkspace();
    // Hidden and beside the result: the last step is only a new name for it.
    const draft = path.join(destination, `.${randomBytes(6).toString('hex')}.soty-landing-export`);
    try {
      const sources = new Map(files.map(file => [file.relPath, file]));
      const build = buildLanding(landing, source, language, compress, file => {
        // Listed a moment ago as a plain file, links left out.
        const listed = sources.get(file);
        if (!listed) throw new LandingFailure('LANDING_EXPORT_FAILED');
        return readFileSync(listed.absPath);
      });
      const added = [...build.added.values()].reduce(
        (sum, file) => sum + (source.files[file]?.size ?? 0),
        0
      );
      const enough = async (disk: string, wanted: number) => {
        const space = await statfs(disk).catch(() => null);
        if (space && space.bavail * space.bsize < wanted)
          throw new LandingFailure('LANDING_NO_SPACE');
      };
      await enough(staging, (bytes + added) * (compress ? 2 : 1));
      await enough(destination, bytes + added);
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
      // Laid out as the landing came: in its one folder, or with no folder around it.
      const inside = path.relative(path.join(folder, 'source'), landing.root);
      if (request.archive) await writeZipDirectory(made, draft, inside.split(path.sep).join('/'));
      else await cp(made, draft, { recursive: true });
      stopIfAborted(signal);
      item.outputBytes = request.archive
        ? (await stat(draft)).size
        : (await walkFiles(draft)).reduce((sum, file) => sum + file.size, 0);
      const target = await uniquePath(
        path.join(destination, request.archive ? `${title}.zip` : title)
      );
      if (path.dirname(target) !== destination) throw new LandingFailure('LANDING_EXPORT_FAILED');
      await replaceFile(draft, target);
      return target;
    } finally {
      await rm(draft, { recursive: true, force: true }).catch(() => {});
      await removeWorkspace(staging);
    }
  }

  /** The landing with the changes in it; every file nobody touched is copied byte for byte. */
  private async write(
    { mediaDir, landing }: ExportSource,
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
    for (const name of sources.keys()) {
      stopIfAborted(signal);
      const text = build.texts.get(name);
      if (text === undefined)
        await copyWritable(await insideOr(landing.root, name), await place(name));
      else await writeFile(await place(name), text, 'utf8');
      progress((at += 1) / sources.size);
    }
    for (const [name, file] of build.added) {
      stopIfAborted(signal);
      await copyWritable(await insideOr(mediaDir, file), await place(name));
    }
    // The old picture goes too, unless something we could not change still asks for it.
    const replaced = [...build.replaced];
    const needed = await mentioned(target, replaced, landing.encoding);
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
      const held = path.join(staging, 'held');
      const reserved = await this.hold(input, held);
      const before = (await walkFiles(input)).map(file => file.relPath);
      await optimizer.finishFolderUpload(reserved);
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
      await this.restore(source, build, before, job.outputPath, request.stripMetadata);
      // The originals the landing tool itself left beside their smaller copies.
      if (request.stripMetadata)
        for (const { relPath, newRelPath } of job.assets) {
          const kept = newRelPath ? await fileInside(job.outputPath, relPath) : null;
          if (kept) await stripFileMetadata(kept);
        }
      // Their names were kept free; were one taken after all, better no result than a wrong picture.
      for (const { relPath, absPath } of await walkFiles(held)) {
        const place = inFolder(job.outputPath, relPath);
        await mkdir(path.dirname(place), { recursive: true });
        await copyFile(absPath, place, constants.COPYFILE_EXCL);
      }
      const made = path.join(staging, 'ready', title);
      await mkdir(path.dirname(made), { recursive: true });
      await replaceFile(job.outputPath, made);
      return made;
    } finally {
      signal.removeEventListener('abort', stop);
      await optimizer.shutdown();
    }
  }

  /**
   * Files that are not the pictures or videos their names say. FFmpeg reads the content, and a
   * playlist called `a.mp4` would send it to any file or address; they wait the compression out.
   * Answers with their names.
   */
  private async hold(input: string, held: string): Promise<string[]> {
    const names: string[] = [];
    await mkdir(held, { recursive: true });
    for (const { relPath, absPath } of await walkFiles(input)) {
      const kind = classifyAsset(relPath);
      if (!kind || (await isMedia(absPath, kind === 'video' ? 'video' : 'image'))) continue;
      const place = inFolder(held, relPath);
      await mkdir(path.dirname(place), { recursive: true });
      await replaceFile(absPath, place);
      names.push(relPath);
    }
    return names;
  }

  /**
   * Compression gives a picture another name and corrects the addresses it can read. One it cannot
   * read (a name put together by a script, or with a space in it) keeps the file it names.
   */
  private async restore(
    { mediaDir, landing }: ExportSource,
    build: LandingBuild,
    before: readonly string[],
    output: string,
    stripMetadata: boolean
  ): Promise<void> {
    // In one letter case: on most disks a copy would land on the file with the other one.
    const after = new Set((await walkFiles(output)).map(file => LandingFiles.key(file.relPath)));
    const gone = before.filter(name => !after.has(LandingFiles.key(name)));
    for (const name of await mentioned(output, gone, landing.encoding)) {
      const added = build.added.get(name);
      const from = added ? await insideOr(mediaDir, added) : await insideOr(landing.root, name);
      const to = inFolder(output, name);
      await mkdir(path.dirname(to), { recursive: true });
      await copyWritable(from, to);
      // Only what compression took in is ever gone, so it is a picture or a video for sure.
      if (stripMetadata) await stripFileMetadata(to);
    }
  }
}
