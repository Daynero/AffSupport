/**
 * The caption layer of a replaced video (088), made while the video is encoded.
 *
 * A second FFmpeg reads the caption strip of the finished video, frame after frame, as raw RGB.
 * For a frame that stands under a new clip the old captions are carried over (`layer`) into an
 * RGBA picture; any other frame gets a clear one. The pictures are written, in order, into the
 * stdin of the encoder, which lays them over the whole video. Nothing goes to disk.
 *
 * The encoder pulls at its own speed, so the writer waits for `drain` before it writes more, and
 * while it waits it reads nothing: the reader's pipe fills and FFmpeg stops by itself. Whatever
 * ends first (the reader, the encoder, a cancel), the other side is stopped too.
 */

import { spawnTracked } from '../power/spawn.js';
import type { Readable, Writable } from 'node:stream';

/** Enough of the reader's stderr to say why it failed. */
const READER_STDERR_BYTES = 2_000;

/** A running reader: its raw frames, a way to stop it and the way it ended. */
export interface CaptionReader {
  stdout: Readable;
  kill(): void;
  done: Promise<{ code: number | null; stderr: string; spawnErrorCode: string | null }>;
}

/** Starts the reader FFmpeg. Its stderr is read from the first byte, so a full pipe never stops it. */
export function spawnCaptionReader(
  command: string,
  args: readonly string[],
  cwd: string
): CaptionReader {
  const child = spawnTracked(command, args, { toolId: 'inserts', cwd });
  let stderr = '';
  child.stderr.on('data', chunk => {
    stderr = (stderr + chunk).slice(-READER_STDERR_BYTES);
  });
  // Without a listener a failed spawn would throw out of the process.
  let spawnErrorCode: string | null = null;
  child.on('error', (error: NodeJS.ErrnoException) => {
    spawnErrorCode ??= error.code ?? 'SPAWN_FAILED';
  });
  const done = new Promise<{ code: number | null; stderr: string; spawnErrorCode: string | null }>(
    resolve => {
      child.once('close', code => resolve({ code, stderr, spawnErrorCode }));
      child.once('error', () => {
        if (typeof child.pid !== 'number' || child.pid < 1)
          resolve({ code: null, stderr, spawnErrorCode });
      });
    }
  );
  return { stdout: child.stdout, kill: () => void child.kill('SIGTERM'), done };
}

export interface CaptionPumpOptions {
  /** Width and rows of the strip; a frame read is `width * height * 3` bytes. */
  width: number;
  height: number;
  /** Whether a frame stands under a new clip (and so carries the old captions). */
  covered: (frame: number) => boolean;
  /** The old frame's strip (RGB) into the layer (RGBA, set whole). */
  layer: (band: Uint8Array, out: Uint8ClampedArray) => void;
  signal?: AbortSignal;
}

/** Waits until `sink` can take more; fails if it closes, breaks or the pump is stopped meanwhile. */
function drained(sink: Writable, signal?: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    const settle = (error?: Error) => {
      sink.off('drain', onDrain);
      sink.off('error', onError);
      sink.off('close', onClose);
      signal?.removeEventListener('abort', onAbort);
      if (error) reject(error);
      else resolve();
    };
    const onDrain = () => settle();
    const onError = (error: Error) => settle(error);
    const onClose = () => settle(new Error('caption layer pipe closed'));
    const onAbort = () => settle(new Error('caption layer cancelled'));
    sink.once('drain', onDrain);
    sink.once('error', onError);
    sink.once('close', onClose);
    if (signal?.aborted) onAbort();
    else signal?.addEventListener('abort', onAbort, { once: true });
  });
}

/**
 * Carries the reader's frames into `sink`, one layer picture for each, and ends `sink` when the
 * reader has ended cleanly. Rejects when anything breaks; the reader is stopped in every case.
 */
export async function pumpCaptionLayers(
  reader: CaptionReader,
  sink: Writable,
  options: CaptionPumpOptions
): Promise<void> {
  const { width, height, signal } = options;
  const bandBytes = width * height * 3;
  const layerBytes = width * height * 4;
  // One clear picture serves every frame outside the clips: it is never written into.
  const clear = Buffer.alloc(layerBytes);
  const frame = Buffer.allocUnsafe(bandBytes);
  let filled = 0;
  let n = 0;
  const stop = () => reader.kill();
  signal?.addEventListener('abort', stop, { once: true });
  try {
    if (signal?.aborted) throw new Error('caption layer cancelled');
    for await (const chunk of reader.stdout as AsyncIterable<Buffer>) {
      let from = 0;
      while (from < chunk.length) {
        const take = Math.min(bandBytes - filled, chunk.length - from);
        chunk.copy(frame, filled, from, from + take);
        filled += take;
        from += take;
        if (filled < bandBytes) continue;
        filled = 0;
        let picture = clear;
        if (options.covered(n)) {
          // A new buffer each time: the stream may hold the written one until it is flushed.
          picture = Buffer.allocUnsafe(layerBytes);
          options.layer(
            frame,
            new Uint8ClampedArray(picture.buffer, picture.byteOffset, layerBytes)
          );
        }
        n += 1;
        if (!sink.write(picture)) await drained(sink, signal);
        if (signal?.aborted) throw new Error('caption layer cancelled');
      }
    }
    if (signal?.aborted) throw new Error('caption layer cancelled');
    const exit = await reader.done;
    if (exit.code !== 0)
      throw new Error(
        `caption reader failed (${exit.spawnErrorCode ?? exit.code}): ${exit.stderr.trim()}`
      );
    if (filled !== 0) throw new Error('caption reader ended inside a frame');
    sink.end();
  } catch (error) {
    stop();
    throw error;
  } finally {
    signal?.removeEventListener('abort', stop);
    // Never leave the reader running; its end is awaited so nothing outlives the render.
    stop();
    await reader.done.catch(() => undefined);
  }
}
