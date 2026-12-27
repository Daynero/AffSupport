import { execFile } from 'node:child_process';
import { mkdir, readFile, readdir, stat, writeFile } from 'node:fs/promises';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import path from 'node:path';
import { promisify } from 'node:util';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { RestitchTailVideo } from '../packages/shared/src/team/restitch.js';
import { bytesHeld, trimToLimit } from '../apps/agent/src/files/tail-video-cache.js';
import { TailVideoReader } from '../apps/agent/src/team-bridge/tail-video-reader.js';
import { describeRequiring } from './support/requires.js';
import { temporaryDirectory } from './support/temp-dir.js';
import { ffmpegBinaries } from './support/toolchain.js';

const run = promisify(execFile);

/** An origin that behaves like `/agent/tail`: trade a ticket, then read ranges from the address. */
async function startOrigin(
  file: Buffer,
  options: { stall?: boolean; maxAnswer?: number; grantMax?: number } = {}
) {
  const stats = { servedBytes: 0, trades: 0, ranges: 0, tradeBodies: [] as string[] };
  const server: Server = createServer((request, response) => {
    if (request.method === 'POST') {
      stats.trades += 1;
      let body = '';
      request.on('data', chunk => (body += String(chunk)));
      request.on('end', () => stats.tradeBodies.push(body));
      const port = (server.address() as AddressInfo).port;
      response.setHeader('content-type', 'application/json');
      response.end(
        JSON.stringify({
          ok: true,
          value: { url: `http://127.0.0.1:${port}/object`, bytes: file.length }
        })
      );
      return;
    }
    if (options.stall) return; // never answers
    const match = /^bytes=(\d+)-(\d+)$/u.exec(String(request.headers.range ?? ''));
    if (!match) {
      response.writeHead(400).end();
      return;
    }
    const start = Number(match[1]);
    const end = Math.min(Number(match[2]), file.length - 1);
    // As space-storage: a range past what one answer carries is refused, whatever the ticket says.
    if (options.maxAnswer && end - start + 1 > options.maxAnswer) {
      response.writeHead(400).end();
      return;
    }
    stats.ranges += 1;
    stats.servedBytes += end - start + 1;
    response.writeHead(206, {
      'content-range': `bytes ${start}-${end}/${file.length}`,
      'content-length': String(end - start + 1)
    });
    response.end(file.subarray(start, end + 1));
  });
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
  const port = (server.address() as AddressInfo).port;
  const video = (size: number): RestitchTailVideo => ({
    source: 'global',
    id: 'video-1',
    contentId: 'content-aaaaaaaa',
    sizeBytes: size,
    durationSeconds: null,
    transfer: {
      transferUrl: `http://127.0.0.1:${port}/functions/v1/space-storage/agent/tail`,
      grant: {
        ticket: 'ticket',
        purpose: 'download_range',
        expiresAt: new Date(Date.now() + 3_600_000).toISOString(),
        maxRangeBytes: options.grantMax ?? 64 * 1024,
        maxUses: 100
      }
    }
  });
  return {
    stats,
    video,
    close: () =>
      new Promise<void>(resolve => (server.closeAllConnections(), server.close(() => resolve())))
  };
}

describe('downloading a ready copy whole (19.12)', () => {
  it('writes the file in the grant ranges, past the block cache, naming the copy in the trade', async () => {
    const dir = await temporaryDirectory();
    const data = Buffer.from(Array.from({ length: 200_000 }, (_, index) => (index * 7) % 251));
    const origin = await startOrigin(data);
    const reader = new TailVideoReader({ root: dir.path, blockBytes: 256, retryDelayMs: 1 });
    try {
      const file = path.join(dir.path, 'copy.mp4');
      const stats = await reader.download(
        {
          ...origin.video(data.length),
          copyId: '0c000000-0000-4000-8000-000000000001'
        },
        file
      );
      expect(Buffer.compare(await readFile(file), data)).toBe(0);
      // 64 KiB a range: four reads, not 782 blocks.
      expect(origin.stats.ranges).toBe(4);
      expect(stats.downloadedBytes).toBe(data.length);
      expect(JSON.parse(origin.stats.tradeBodies[0]!)).toMatchObject({
        copy: '0c000000-0000-4000-8000-000000000001'
      });
      expect(await bytesHeld(path.join(dir.path, 'blocks')).catch(() => 0)).toBe(0);
    } finally {
      await reader.close();
      await origin.close();
      await dir.cleanup();
    }
  });
});

describe('downloading a copy larger than one answer (beta 19.12)', () => {
  it('asks no range past what one answer carries, even when the ticket allows more', async () => {
    const dir = await temporaryDirectory();
    const data = Buffer.alloc(20 * 1024 * 1024 + 123, 7);
    const origin = await startOrigin(data, {
      maxAnswer: 16 * 1024 * 1024,
      grantMax: 32 * 1024 * 1024
    });
    const reader = new TailVideoReader({ root: dir.path, retryDelayMs: 1 });
    try {
      const file = path.join(dir.path, 'copy.mp4');
      await reader.download({ ...origin.video(data.length), copyId: 'copy-0001' }, file);
      expect((await stat(file)).size).toBe(data.length);
      expect(origin.stats.ranges).toBe(2);
    } finally {
      await reader.close();
      await origin.close();
      await dir.cleanup();
    }
  });
});

describe('the local range reader', () => {
  it('answers ranges exactly, from blocks, and keeps them on disk', async () => {
    const dir = await temporaryDirectory();
    const data = Buffer.from(Array.from({ length: 1000 }, (_, index) => index % 251));
    const origin = await startOrigin(data);
    const reader = new TailVideoReader({ root: dir.path, blockBytes: 256, retryDelayMs: 1 });
    try {
      const registered = await reader.register(origin.video(data.length));
      expect(registered.url.startsWith('http://127.0.0.1:')).toBe(true);

      const part = await fetch(registered.url, { headers: { range: 'bytes=100-399' } });
      expect(part.status).toBe(206);
      expect(part.headers.get('content-range')).toBe('bytes 100-399/1000');
      expect(part.headers.get('content-length')).toBe('300');
      expect(part.headers.get('accept-ranges')).toBe('bytes');
      expect(Buffer.from(await part.arrayBuffer()).equals(data.subarray(100, 400))).toBe(true);

      const whole = await fetch(registered.url);
      expect(whole.status).toBe(200);
      expect(Buffer.from(await whole.arrayBuffer()).equals(data)).toBe(true);

      const head = await fetch(registered.url, { method: 'HEAD' });
      expect(head.headers.get('content-length')).toBe('1000');
      expect((await fetch(registered.url, { headers: { range: 'bytes=5000-' } })).status).toBe(416);
      const suffix = await fetch(registered.url, { headers: { range: 'bytes=-10' } });
      expect(Buffer.from(await suffix.arrayBuffer()).equals(data.subarray(990))).toBe(true);

      // 4 blocks of 256 bytes, each fetched once however often it was read.
      expect(registered.stats().blocksFetched).toBe(4);
      expect(registered.stats().downloadedBytes).toBe(1000);
      expect((await readdir(path.join(dir.path, 'blocks', 'content-aaaaaaaa'))).sort()).toEqual([
        '0',
        '1',
        '2',
        '3'
      ]);

      // The path is a secret: anything else is not found.
      const base = registered.url.slice(0, registered.url.lastIndexOf('/'));
      expect((await fetch(`${base}/nope`)).status).toBe(404);
      registered.release();
      expect((await fetch(registered.url)).status).toBe(404);
    } finally {
      await reader.close();
      await origin.close();
      await dir.cleanup();
    }
  });

  it('reads a block from disk the second time', async () => {
    const dir = await temporaryDirectory();
    const data = Buffer.alloc(600, 7);
    const origin = await startOrigin(data);
    const reader = new TailVideoReader({ root: dir.path, blockBytes: 256, retryDelayMs: 1 });
    try {
      const first = await reader.register(origin.video(data.length));
      await (await fetch(first.url)).arrayBuffer();
      const second = await reader.register(origin.video(data.length));
      await (await fetch(second.url)).arrayBuffer();
      expect(second.stats()).toMatchObject({
        blocksFetched: 0,
        blocksFromCache: 3,
        downloadedBytes: 0
      });
      expect(origin.stats.servedBytes).toBe(600);
    } finally {
      await reader.close();
      await origin.close();
      await dir.cleanup();
    }
  });

  it('keeps the cache under its limit by dropping the least recently used block', async () => {
    const dir = await temporaryDirectory();
    const data = Buffer.alloc(256 * 6, 1);
    const origin = await startOrigin(data);
    const reader = new TailVideoReader({
      root: dir.path,
      blockBytes: 256,
      maxCacheBytes: 256 * 3,
      retryDelayMs: 1
    });
    try {
      const registered = await reader.register(origin.video(data.length));
      for (let block = 0; block < 6; block += 1)
        await (
          await fetch(registered.url, {
            headers: { range: `bytes=${block * 256}-${block * 256 + 255}` }
          })
        ).arrayBuffer();
      expect(await bytesHeld(path.join(dir.path, 'blocks'))).toBeLessThanOrEqual(256 * 3);
      const kept = await readdir(path.join(dir.path, 'blocks', 'content-aaaaaaaa'));
      // The newest block survives, the oldest does not.
      expect(kept).toContain('5');
      expect(kept).not.toContain('0');
    } finally {
      await reader.close();
      await origin.close();
      await dir.cleanup();
    }
  });

  it('stops when the run is cancelled', async () => {
    const dir = await temporaryDirectory();
    const origin = await startOrigin(Buffer.alloc(1000), { stall: true });
    const reader = new TailVideoReader({ root: dir.path, blockBytes: 256, retryDelayMs: 1 });
    const controller = new AbortController();
    try {
      const registered = await reader.register(origin.video(1000), controller.signal);
      setTimeout(() => controller.abort(), 50);
      const started = Date.now();
      // The reader drops the connection: either the headers or the body never arrive whole.
      await expect(
        fetch(registered.url).then(response => response.arrayBuffer())
      ).rejects.toThrow();
      expect(Date.now() - started).toBeLessThan(5000);
    } finally {
      await reader.close();
      await origin.close();
      await dir.cleanup();
    }
  });

  it('refuses a video whose address is not the agent endpoint', async () => {
    const dir = await temporaryDirectory();
    const reader = new TailVideoReader({ root: dir.path });
    try {
      const bad = {
        ...({} as RestitchTailVideo),
        contentId: 'content-aaaaaaaa',
        sizeBytes: 10,
        transfer: {
          transferUrl: 'https://example.com/elsewhere',
          grant: { ticket: 't', purpose: 'p', expiresAt: '', maxRangeBytes: 1, maxUses: 1 }
        }
      };
      await expect(reader.register(bad)).rejects.toThrow('INVALID_INPUT');
    } finally {
      await reader.close();
      await dir.cleanup();
    }
  });
});

describe('the least-recently-used trimming', () => {
  it('removes the oldest files first and spares what a run is using', async () => {
    const dir = await temporaryDirectory();
    try {
      await mkdir(path.join(dir.path, 'a'), { recursive: true });
      const old = path.join(dir.path, 'a', 'old');
      const fresh = path.join(dir.path, 'a', 'fresh');
      await writeFile(old, Buffer.alloc(100));
      await writeFile(fresh, Buffer.alloc(100));
      const { utimes } = await import('node:fs/promises');
      await utimes(old, new Date(1000), new Date(1000));
      const result = await trimToLimit(dir.path, 150, new Set());
      expect(result.removed).toBe(1);
      expect(await stat(fresh)).toBeTruthy();
      await expect(stat(old)).rejects.toThrow();
      expect((await trimToLimit(dir.path, 10, new Set([fresh]))).removed).toBe(0);
    } finally {
      await dir.cleanup();
    }
  });
});

describeRequiring(ffmpegBinaries, 'reading a real video through the reader', () => {
  let work: Awaited<ReturnType<typeof temporaryDirectory>>;
  let file: string;
  beforeAll(async () => {
    work = await temporaryDirectory();
    file = path.join(work.path, 'long.mp4');
    // Thirty seconds at a high rate so the file is big enough for a tenth of it to be measurable.
    await run('ffmpeg', [
      '-hide_banner',
      '-loglevel',
      'error',
      '-f',
      'lavfi',
      '-i',
      'testsrc2=size=1280x720:rate=25:duration=30',
      '-c:v',
      'libx264',
      '-b:v',
      '4M',
      '-g',
      '25',
      '-movflags',
      '+faststart',
      '-y',
      file
    ]);
  }, 120_000);
  afterAll(async () => work?.cleanup());

  it('downloads only a prefix for a tenth of the duration', async () => {
    const data = await readFile(file);
    const origin = await startOrigin(data);
    const reader = new TailVideoReader({
      root: path.join(work.path, 'cache'),
      blockBytes: 128 * 1024,
      retryDelayMs: 1
    });
    try {
      const registered = await reader.register(origin.video(data.length));
      await run('ffmpeg', [
        '-hide_banner',
        '-loglevel',
        'error',
        '-t',
        '3',
        '-i',
        registered.url,
        '-map',
        '0:v:0',
        '-c',
        'copy',
        '-f',
        'null',
        '-'
      ]);
      const downloaded = registered.stats().downloadedBytes;
      expect(downloaded).toBeGreaterThan(0);
      expect(downloaded / data.length).toBeLessThan(0.3);
      console.log(
        `tail reader: ${downloaded} of ${data.length} bytes (${Math.round((downloaded / data.length) * 100)}%)`
      );
    } finally {
      await reader.close();
      await origin.close();
    }
  }, 120_000);
});
