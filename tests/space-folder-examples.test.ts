import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import {
  spaceContentId,
  spacePartBytes,
  spacePartCount,
  spacePartRange
} from '@video-compressor/shared';
import { describe, expect, it } from 'vitest';

/**
 * The clients of the space folder are written in Swift and C#, and a `content_id`
 * they count differently would send every file twice or call two files one. So the
 * numbers live in one file that each of them is held against, and this is the
 * side of packages/shared.
 */
interface Examples {
  sizes: {
    size: number;
    partBytes: number;
    partCount: number;
    lastPartStart: number;
    lastPartBytes: number;
    contentId: string;
  }[];
  files: { repeat: string; size: number; md5s: string[]; contentId: string }[];
  refused: { size: number; md5s?: string[]; why: 'size' | 'part_count' | 'md5' }[];
}

const examples: Examples = JSON.parse(
  readFileSync(
    new URL('../packaging/FolderProvider/Examples/content-id.json', import.meta.url),
    'utf8'
  )
);
const md5 = (bytes: string | Buffer) => createHash('md5').update(bytes).digest('hex');

describe('the examples every client of the space folder is held against', () => {
  it.each(examples.sizes)('parts and content_id of $size bytes', async example => {
    const { size, partCount } = example;
    expect(spacePartBytes(size)).toBe(example.partBytes);
    expect(spacePartCount(size)).toBe(partCount);
    expect(spacePartRange(size, partCount)).toMatchObject({
      start: example.lastPartStart,
      bytes: example.lastPartBytes
    });
    const md5s = Array.from({ length: partCount }, (_, n) => md5(`soty:${size}:${n + 1}`));
    expect(await spaceContentId(size, md5s)).toEqual({ ok: true, contentId: example.contentId });
  });

  it.each(examples.files)('a real file of $size bytes', async example => {
    const { size } = example;
    const bytes = size ? Buffer.alloc(size, example.repeat, 'utf8') : Buffer.alloc(0);
    const md5s = Array.from({ length: spacePartCount(size) }, (_, n) => {
      const { start, bytes: length } = spacePartRange(size, n + 1);
      return md5(bytes.subarray(start, start + length));
    });
    expect(md5s).toEqual(example.md5s);
    expect(await spaceContentId(size, md5s)).toEqual({ ok: true, contentId: example.contentId });
  });

  it.each(examples.refused)('$size bytes are refused for the $why', async example => {
    const reason = example.why === 'md5' ? 'etag' : example.why;
    expect(await spaceContentId(example.size, example.md5s ?? [])).toEqual({ ok: false, reason });
  });
});
