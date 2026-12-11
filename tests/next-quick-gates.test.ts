import { mkdtemp, readFile, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import {
  GATES_LOG,
  NO_GREEN_GATES,
  greenGatesFor,
  recordGates,
  requireGreenGates
} from '../scripts/lib/next-quick-gates.mjs';
import { removeTemporaryDirectory } from './support/temp-dir';

const source = 'a'.repeat(40);
const base = 'b'.repeat(40);
const other = 'c'.repeat(40);
const roots: string[] = [];

async function setup() {
  const root = await mkdtemp(path.join(tmpdir(), 'soty-next-quick-gates-'));
  roots.push(root);
  const log = path.join(root, 'gates.log');
  await writeFile(log, '== BATCH GREEN\n');
  return { root, log };
}

afterEach(async () => {
  for (const root of roots.splice(0)) await removeTemporaryDirectory(root);
});

describe('next:quick --skip-related', () => {
  it('is refused with its own code when no gates were recorded at all', async () => {
    const { root } = await setup();
    expect(() => requireGreenGates(root, { sourceSha: source, base })).toThrow(
      expect.objectContaining({ code: NO_GREEN_GATES })
    );
  });

  it('is refused when the green record is for another commit or another base', async () => {
    const { root, log } = await setup();
    recordGates(root, { sourceSha: source, base: other, ok: true, log });
    recordGates(root, { sourceSha: other, base, ok: true, log });
    expect(() => requireGreenGates(root, { sourceSha: source, base })).toThrow(
      expect.objectContaining({ code: NO_GREEN_GATES })
    );
  });

  it('is refused when the last record for the pair is red, even after a green one', async () => {
    const { root, log } = await setup();
    recordGates(root, { sourceSha: source, base, ok: true, log });
    recordGates(root, { sourceSha: source, base, ok: false, log });
    expect(() => requireGreenGates(root, { sourceSha: source, base })).toThrow(
      expect.objectContaining({ code: NO_GREEN_GATES })
    );
  });

  it('finds the green record for the exact pair, pointing at the log it vouches for', async () => {
    const { root, log } = await setup();
    recordGates(root, { sourceSha: source, base, ok: true, log, files: 54, tests: 827 });
    expect(requireGreenGates(root, { sourceSha: source, base })).toMatchObject({
      sourceSha: source,
      base,
      ok: true,
      log,
      files: 54,
      tests: 827,
      logSha256: expect.stringMatching(/^[0-9a-f]{64}$/u)
    });
  });

  it('skips a corrupt line instead of trusting or failing on it', () => {
    const line = JSON.stringify({ sourceSha: source, base, ok: true });
    expect(greenGatesFor(`{not json\n${line}\n`, { sourceSha: source, base })).toMatchObject({
      ok: true
    });
  });

  it('records only full commit ids and an existing log', async () => {
    const { root, log } = await setup();
    expect(() => recordGates(root, { sourceSha: 'abc', base, ok: true, log })).toThrow();
    expect(() =>
      recordGates(root, { sourceSha: source, base, ok: true, log: path.join(root, 'none') })
    ).toThrow();
    await expect(readFile(path.join(root, GATES_LOG), 'utf8')).rejects.toThrow();
  });
});
