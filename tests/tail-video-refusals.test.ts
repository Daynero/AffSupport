import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  TAIL_REFUSAL_LIMIT,
  TAIL_REFUSAL_TTL_MS,
  TailVideoRefusals
} from '../apps/agent/src/team-bridge/tail-video-refusals.js';
import { temporaryDirectory } from './support/temp-dir.js';

describe('the local list of tail videos that do not work', () => {
  it('remembers a refusal across restarts', async () => {
    const dir = await temporaryDirectory();
    try {
      const first = new TailVideoRefusals({ root: dir.path });
      expect(await first.isRefused('content-1')).toBe(false);
      await first.refuse('content-1', 'TAIL_VIDEO_UNDECODABLE');
      expect(await first.isRefused('content-1')).toBe(true);
      expect(await new TailVideoRefusals({ root: dir.path }).isRefused('content-1')).toBe(true);
      expect(await new TailVideoRefusals({ root: dir.path }).isRefused('content-2')).toBe(false);
    } finally {
      await dir.cleanup();
    }
  });

  it('forgets after thirty days', async () => {
    const dir = await temporaryDirectory();
    try {
      let now = 1_000_000;
      const list = new TailVideoRefusals({ root: dir.path, now: () => now });
      await list.refuse('content-1', 'TAIL_VIDEO_UNDECODABLE');
      now += TAIL_REFUSAL_TTL_MS - 1;
      expect(await list.isRefused('content-1')).toBe(true);
      now += 2;
      expect(await list.isRefused('content-1')).toBe(false);
      expect(
        await new TailVideoRefusals({ root: dir.path, now: () => now }).isRefused('content-1')
      ).toBe(false);
    } finally {
      await dir.cleanup();
    }
  });

  it('keeps at most 512 entries, dropping the oldest', async () => {
    const dir = await temporaryDirectory();
    try {
      const list = new TailVideoRefusals({ root: dir.path });
      for (let index = 0; index < TAIL_REFUSAL_LIMIT + 5; index += 1)
        await list.refuse(`content-${index}`, 'TAIL_VIDEO_UNDECODABLE');
      expect(await list.isRefused('content-0')).toBe(false);
      expect(await list.isRefused(`content-${TAIL_REFUSAL_LIMIT + 4}`)).toBe(true);
      const stored = JSON.parse(await readFile(path.join(dir.path, 'refusals.json'), 'utf8'));
      expect(stored).toHaveLength(TAIL_REFUSAL_LIMIT);
    } finally {
      await dir.cleanup();
    }
  });

  it('treats a damaged file as an empty list', async () => {
    const dir = await temporaryDirectory();
    try {
      const { writeFile } = await import('node:fs/promises');
      await writeFile(path.join(dir.path, 'refusals.json'), '{not json');
      expect(await new TailVideoRefusals({ root: dir.path }).isRefused('content-1')).toBe(false);
    } finally {
      await dir.cleanup();
    }
  });
});
