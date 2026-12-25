import { mkdir, mkdtemp, readdir, readFile, utimes, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { MediaPreviewManager } from '../apps/agent/src/transcription/media-preview.js';
import {
  sweepAbandonedTempDirectories,
  VIDEO_TEMP_PREFIXES
} from '../apps/agent/src/whisper/transcriber.js';
import { TranscriptionQueue } from '../apps/agent/src/queue/transcription-queue.js';
import { removeTemporaryDirectory } from './support/temp-dir.js';

const directories: string[] = [];
afterEach(async () => {
  for (const directory of directories.splice(0)) await removeTemporaryDirectory(directory);
});

async function scratch(prefix: string) {
  const directory = await mkdtemp(path.join(os.tmpdir(), prefix));
  directories.push(directory);
  return directory;
}

describe('housekeeping at boot', () => {
  it('removes preview proxies whose job no longer exists, and unfinished ones', async () => {
    const directory = await scratch('soty-previews-');
    const manager = new MediaPreviewManager(directory);
    await writeFile(path.join(directory, 'kept-job-0123456789abcdef.mp4'), 'x');
    await writeFile(path.join(directory, 'gone-job-0123456789abcdef.mp4'), 'x');
    await writeFile(path.join(directory, 'kept-job-fedcba9876543210.mp4.part'), 'x');
    const removed = await manager.sweepOrphans(new Set(['kept-job']));
    expect(removed).toBe(2);
    expect((await readdir(directory)).sort()).toEqual(['kept-job-0123456789abcdef.mp4']);
  });

  it('sweeps abandoned whisper scratch directories, leaving young ones alone', async () => {
    const root = await scratch('soty-tmp-root-');
    const old = path.join(root, 'wishly-transcribe-old');
    const young = path.join(root, 'wishly-transcribe-young');
    const other = path.join(root, 'something-else');
    for (const directory of [old, young, other]) {
      await mkdir(directory);
      await writeFile(path.join(directory, 'audio.wav'), 'x');
    }
    const ancient = new Date(Date.now() - 3 * 60 * 60_000);
    await utimes(old, ancient, ancient);
    const removed = await sweepAbandonedTempDirectories(root, 60 * 60_000);
    expect(removed).toBe(1);
    expect((await readdir(root)).sort()).toEqual(['something-else', 'wishly-transcribe-young']);
  });

  it('sweeps what a killed export left, and knows every folder the video tools make', async () => {
    const root = await scratch('soty-tmp-root-');
    const ancient = new Date(Date.now() - 25 * 60 * 60_000);
    for (const name of [...VIDEO_TEMP_PREFIXES.map(prefix => `${prefix}old`), 'soty-space-uploads'])
      await utimes((await mkdir(path.join(root, name), { recursive: true }))!, ancient, ancient);
    await mkdir(path.join(root, 'soty-inserts-young'));
    await sweepAbandonedTempDirectories(root, 24 * 60 * 60_000, VIDEO_TEMP_PREFIXES);
    expect((await readdir(root)).sort()).toEqual(['soty-inserts-young', 'soty-space-uploads']);

    for (const file of [
      'inserts/render',
      'stitcher/queue',
      'ffmpeg/encoder',
      'team-bridge/transfer'
    ])
      expect(
        /mkdtemp\(path\.join\([^,]+, '(soty-[a-z-]+)'/u.exec(
          await readFile(new URL(`../apps/agent/src/${file}.ts`, import.meta.url), 'utf8')
        )?.[1]
      ).toBeOneOf([...VIDEO_TEMP_PREFIXES]);
  });

  it('removes upload directories no job uses, keeping the ones still pointed at', async () => {
    const directory = await scratch('soty-imports-');
    const imports = path.join(directory, 'TranscribeImports');
    const used = path.join(imports, 'import-used');
    const orphan = path.join(imports, 'import-orphan');
    const foreign = path.join(imports, 'something');
    for (const folder of [used, orphan, foreign]) {
      await mkdir(folder, { recursive: true });
      await writeFile(path.join(folder, 'clip.wav'), Buffer.alloc(64));
    }
    process.env.AGENT_TRANSCRIBE_DOCUMENTS_PATH = path.join(directory, 'docs');
    process.env.AGENT_TRANSLATION_CACHE_PATH = path.join(directory, 'cache');
    process.env.AGENT_TRANSCRIBE_PREVIEWS_PATH = path.join(directory, 'previews');
    try {
      const queue = new TranscriptionQueue({ ffmpeg: false, whisper: false }, () => {});
      expect(await queue.addUploaded(path.join(used, 'clip.wav'), 'clip.wav', 'key')).toEqual([]);
      const removed = await queue.sweepImports(imports);
      expect(removed).toBe(1);
      expect((await readdir(imports)).sort()).toEqual(['import-used', 'something']);
      await queue.shutdown();
    } finally {
      delete process.env.AGENT_TRANSCRIBE_DOCUMENTS_PATH;
      delete process.env.AGENT_TRANSLATION_CACHE_PATH;
      delete process.env.AGENT_TRANSCRIBE_PREVIEWS_PATH;
    }
  });
});
