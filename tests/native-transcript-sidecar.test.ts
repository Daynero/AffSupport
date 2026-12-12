import { mkdtemp, readdir, readFile, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import {
  transcriptPlainText,
  transcriptSidecarCandidate,
  writeTranscriptSidecar
} from '../apps/agent/src/native-activity/transcript-sidecar.js';
import { removeTemporaryDirectory } from './support/temp-dir.js';

let root = '';

afterEach(async () => {
  if (root) await removeTemporaryDirectory(root);
  root = '';
});

const segment = (sourceText: string, startMs: number, endMs: number) => ({
  id: `${startMs}`,
  startMs,
  endMs,
  sourceText,
  words: []
});

describe('transcript sidecar text', () => {
  it('puts one segment per line and a blank line at a long pause', () => {
    const text = transcriptPlainText({
      segments: [
        segment(' Hello there. ', 0, 1_000),
        segment('How are   you?', 1_200, 2_000),
        segment('', 2_000, 2_100),
        segment('After a pause.', 6_000, 7_000)
      ]
    });
    expect(text).toBe('Hello there.\nHow are you?\n\nAfter a pause.\n');
  });

  it('is empty for a recording with no speech', () => {
    expect(transcriptPlainText({ segments: [] })).toBe('');
  });
});

describe('transcript sidecar naming', () => {
  it('drops the media extension and numbers later candidates', () => {
    expect(transcriptSidecarCandidate('/a/clip.mp4', 1)).toBe(path.join('/a', 'clip.txt'));
    expect(transcriptSidecarCandidate('/a/clip.mp4', 2)).toBe(path.join('/a', 'clip (2).txt'));
    expect(transcriptSidecarCandidate('/a/my.clip.final.mov', 3)).toBe(
      path.join('/a', 'my.clip.final (3).txt')
    );
  });

  it('writes clip.txt next to the source', async () => {
    root = await mkdtemp(path.join(os.tmpdir(), 'soty sidecar '));
    const source = path.join(root, 'clip.mp4');
    await writeFile(source, 'video');
    const written = await writeTranscriptSidecar(source, 'words\n');
    expect(written).toBe(path.join(root, 'clip.txt'));
    expect(await readFile(written, 'utf8')).toBe('words\n');
    // The temporary file is gone: only the source and the transcript remain.
    expect((await readdir(root)).sort()).toEqual(['clip.mp4', 'clip.txt']);
  });

  it('never overwrites: an existing clip.txt and clip (2).txt push it to clip (3).txt', async () => {
    root = await mkdtemp(path.join(os.tmpdir(), 'soty sidecar '));
    const source = path.join(root, 'clip.mp4');
    await writeFile(source, 'video');
    await writeFile(path.join(root, 'clip.txt'), 'mine');
    await writeFile(path.join(root, 'clip (2).txt'), 'also mine');
    const written = await writeTranscriptSidecar(source, 'transcript');
    expect(path.basename(written)).toBe('clip (3).txt');
    expect(await readFile(path.join(root, 'clip.txt'), 'utf8')).toBe('mine');
    expect(await readFile(path.join(root, 'clip (2).txt'), 'utf8')).toBe('also mine');
    expect(await readFile(written, 'utf8')).toBe('transcript');
  });

  it('gives two transcripts of the same source two files', async () => {
    root = await mkdtemp(path.join(os.tmpdir(), 'soty sidecar '));
    const source = path.join(root, 'talk.m4a');
    await writeFile(source, 'audio');
    const [first, second] = await Promise.all([
      writeTranscriptSidecar(source, 'one'),
      writeTranscriptSidecar(source, 'two')
    ]);
    expect(new Set([path.basename(first), path.basename(second)])).toEqual(
      new Set(['talk.txt', 'talk (2).txt'])
    );
    expect(new Set([await readFile(first, 'utf8'), await readFile(second, 'utf8')])).toEqual(
      new Set(['one', 'two'])
    );
  });

  it('leaves no temporary file behind when the folder is gone', async () => {
    root = await mkdtemp(path.join(os.tmpdir(), 'soty sidecar '));
    await expect(
      writeTranscriptSidecar(path.join(root, 'missing', 'clip.mp4'), 'x')
    ).rejects.toThrow();
    expect(await readdir(root)).toEqual([]);
  });
});
