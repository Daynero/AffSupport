/**
 * The picture of a held screen, fitted to the frame once per picture rather than once per run.
 *
 * Every variation of a catalog draws its screens from the same few pictures of the space, and
 * every one of them decoded its picture, turned it and fitted it to the frame again: a twelve
 * megapixel photo through Lanczos, about a second of FFmpeg per screen, three of them side by
 * side when three variations run together. The fitted frame is a pure function of the picture's
 * bytes, the tool that fits it and that tool's arguments, so it is kept under a name made of
 * exactly those three things and copied back the next time they come up.
 *
 * Nothing about a result changes. A frame taken from here is byte for byte the frame the tool
 * would have written, because it is one the same tool wrote from the same picture with the same
 * arguments; a different picture, tool or argument is a different name. Whatever cannot be
 * named — the tool or the picture cannot be read — is simply fitted as before, and so is
 * anything this fails to read or write: it may only ever save time.
 *
 * A frame is kept with its own digest and checked against it every time it is taken. A file
 * damaged where it lay — a power cut on a disk that had not written it yet leaves the right
 * length full of zeroes — is therefore fitted again, never shown.
 */

import { createHash, randomUUID } from 'node:crypto';
import { createReadStream } from 'node:fs';
import { mkdir, readFile, readdir, rename, rm, stat, utimes, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { ffmpegPath } from '../ffmpeg/tools.js';
import { applicationSupportRoot } from '../files/support-dir.js';

/** A frame of 1080×1080 is 1.7 MB and of 4K 12 MB: room for every picture a space draws from. */
const DEFAULT_MAX_BYTES = 256 * 1024 * 1024;
const KEPT = /^[0-9a-f]{64}\.raw$/u;
/** A kept file is the frame followed by the SHA-256 of the frame. */
const DIGEST_BYTES = 32;
/** A file still being written is left alone for this long; after it, a crash left it behind. */
const ABANDONED_AFTER_MS = 60 * 60 * 1000;
/** A fit takes a second or two. A run waits this long for another run's, then fits its own. */
const DEFAULT_WAIT_MS = 15_000;

export type FitStep = 'ok' | 'failed' | 'cancelled';

async function sha256OfFile(file: string): Promise<string> {
  const hash = createHash('sha256');
  for await (const chunk of createReadStream(file)) hash.update(chunk as Buffer);
  return hash.digest('hex');
}

/** The build of the tool at `file`: a new build of the application is a new tool. */
async function buildOf(file: string): Promise<string | null> {
  if (!path.isAbsolute(file)) return null;
  try {
    const found = await stat(file);
    return `${found.size}:${Math.round(found.mtimeMs)}`;
  } catch {
    return null;
  }
}

export class FittedFrameCache {
  private readonly directory: string;
  private readonly maxBytes: number;
  private readonly waitMs: number;
  private readonly tool: () => Promise<string | null>;
  /** Frames being fitted right now, so two runs that want the same one fit it once. */
  readonly #fitting = new Map<string, Promise<void>>();

  constructor(
    options: {
      root?: string;
      maxBytes?: number;
      waitMs?: number;
      tool?: () => Promise<string | null>;
    } = {}
  ) {
    this.directory = path.join(options.root ?? applicationSupportRoot(), 'stitcher', 'frames');
    this.maxBytes = options.maxBytes ?? DEFAULT_MAX_BYTES;
    this.waitMs = options.waitMs ?? DEFAULT_WAIT_MS;
    this.tool = options.tool ?? (() => buildOf(ffmpegPath));
  }

  /**
   * The name of the frame `args` write from the picture at `imagePath`, or null when it has
   * none. The two paths in `args` are where this run happens to work, not what the frame is
   * made of, so they are named by their role; every other argument is part of the name as it
   * stands.
   */
  async keyFor(
    imagePath: string,
    args: readonly string[],
    frameOutput: string
  ): Promise<string | null> {
    try {
      const tool = await this.tool();
      if (tool === null) return null;
      const picture = await sha256OfFile(imagePath);
      const shape = args.map(argument =>
        argument === imagePath ? '<picture>' : argument === frameOutput ? '<frame>' : argument
      );
      if (!shape.includes('<picture>') || !shape.includes('<frame>')) return null;
      return createHash('sha256')
        .update(JSON.stringify([1, tool, picture, shape]))
        .digest('hex');
    } catch {
      return null;
    }
  }

  /**
   * The frame named `key` at `destination`: copied from here when it is kept, and otherwise
   * written by `fit` and kept for the next run. A run that wants a frame another run is
   * fitting waits for that one and copies it — for a while: a fit that hangs must hang only
   * its own run. `fit` writes to `destination` and says how it went; a frame that failed or
   * was cancelled is not kept.
   */
  async frame(
    key: string | null,
    destination: string,
    fit: () => Promise<FitStep>
  ): Promise<FitStep> {
    if (key === null) return fit();
    if (await this.#take(key, destination)) return 'ok';
    const other = this.#fitting.get(key);
    if (other) {
      await this.#endedOrOverdue(other);
      if (await this.#take(key, destination)) return 'ok';
    }
    let settle: () => void = () => undefined;
    const fitting = new Promise<void>(resolve => {
      settle = resolve;
    });
    this.#fitting.set(key, fitting);
    try {
      const step = await fit();
      if (step === 'ok') await this.#keep(key, destination);
      return step;
    } finally {
      if (this.#fitting.get(key) === fitting) this.#fitting.delete(key);
      settle();
    }
  }

  async #endedOrOverdue(fitting: Promise<void>): Promise<void> {
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      await Promise.race([
        fitting,
        new Promise<void>(resolve => {
          timer = setTimeout(resolve, this.waitMs);
        })
      ]);
    } finally {
      clearTimeout(timer);
    }
  }

  async #take(key: string, destination: string): Promise<boolean> {
    const kept = path.join(this.directory, `${key}.raw`);
    let stored: Buffer;
    try {
      stored = await readFile(kept);
    } catch {
      return false;
    }
    const frame = stored.subarray(0, Math.max(0, stored.length - DIGEST_BYTES));
    const digest = stored.subarray(frame.length);
    if (frame.length === 0 || !createHash('sha256').update(frame).digest().equals(digest)) {
      // Not the frame that was kept. It is fitted again, and this file is not asked twice.
      await rm(kept, { force: true }).catch(() => undefined);
      return false;
    }
    try {
      await writeFile(destination, frame);
    } catch {
      await rm(destination, { force: true }).catch(() => undefined);
      return false;
    }
    const now = new Date();
    // Recently used is what survives the pruning.
    await utimes(kept, now, now).catch(() => undefined);
    return true;
  }

  async #keep(key: string, source: string): Promise<void> {
    const partial = path.join(this.directory, `${key}.${randomUUID()}.partial`);
    try {
      const frame = await readFile(source);
      if (frame.length === 0) return;
      await mkdir(this.directory, { recursive: true });
      // Whole or not at all: the name is given only to a file that is completely written.
      await writeFile(partial, Buffer.concat([frame, createHash('sha256').update(frame).digest()]));
      await rename(partial, path.join(this.directory, `${key}.raw`));
      await this.#prune();
    } catch {
      await rm(partial, { force: true }).catch(() => undefined);
    }
  }

  async #prune(): Promise<void> {
    const kept: { file: string; bytes: number; usedAt: number }[] = [];
    for (const name of await readdir(this.directory)) {
      const file = path.join(this.directory, name);
      const found = await stat(file).catch(() => null);
      if (!found) continue;
      if (KEPT.test(name)) kept.push({ file, bytes: found.size, usedAt: found.mtimeMs });
      else if (name.endsWith('.partial') && Date.now() - found.mtimeMs > ABANDONED_AFTER_MS)
        await rm(file, { force: true }).catch(() => undefined);
    }
    let total = kept.reduce((sum, frame) => sum + frame.bytes, 0);
    for (const frame of kept.sort((a, b) => a.usedAt - b.usedAt)) {
      if (total <= this.maxBytes) return;
      await rm(frame.file, { force: true }).catch(() => undefined);
      total -= frame.bytes;
    }
  }
}
