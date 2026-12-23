import { execFileSync } from 'node:child_process';
import { mkdtemp, readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { NATIVE_UPDATE_LIMITS } from '@video-compressor/shared';
import { describe, expect, it } from 'vitest';
import { describeRequiring, requirePlatform } from './support/requires.js';
import { removeTemporaryDirectory } from './support/temp-dir.js';

/*
 * The macOS host answers the agent's updater poll twice a second for as long as Soty runs. Its
 * accept loop never returns, so nothing drained the autorelease pool around it, and every
 * parsed frame stayed: 2.7 GB after nine days on the owner's Mac (2026-12-23).
 */

const bridgeSource = 'packaging/NativeUpdates/Bridge.swift';

describe('native update bridge memory (wiring)', () => {
  it('gives every request its own autorelease pool inside the endless accept loop', async () => {
    const source = await readFile(bridgeSource, 'utf8');
    const loop = source.slice(
      source.indexOf('private func serve()'),
      source.indexOf('private func handle(')
    );
    expect(loop).toContain('while fd >= 0');
    expect(loop).toContain('autoreleasepool { handle(client) }');
  });
});

describeRequiring(requirePlatform('darwin'), 'native update bridge memory (measured)', () => {
  it('keeps nothing of an answered request', async () => {
    // A Unix socket path has room for 103 bytes; the runner's own temp directory is too deep.
    const root = await mkdtemp('/tmp/soty-bridge-');
    try {
      const policy = path.join(root, 'Policy.swift');
      const binary = path.join(root, 'probe');
      await writeFile(
        policy,
        `enum NativeUpdateBuildPolicy {
  static let frameBytes = ${NATIVE_UPDATE_LIMITS.frameBytes}
  static let canonicalPayloadBytes = ${NATIVE_UPDATE_LIMITS.canonicalPayloadBytes}
  static let archiveBytes: Int64 = ${NATIVE_UPDATE_LIMITS.archiveBytes}
  static let artifactPrefix = "https://example.invalid"
}
`
      );
      execFileSync(
        'swiftc',
        [
          '-O',
          'packaging/NativeUpdates/Models.swift',
          bridgeSource,
          policy,
          'packaging/NativeUpdates/Tests/BridgeMemory/main.swift',
          '-o',
          binary
        ],
        { timeout: 180_000, stdio: 'pipe' }
      );
      const output = execFileSync(binary, [path.join(root, 's')], {
        timeout: 60_000,
        encoding: 'utf8'
      });
      const measured = JSON.parse(output) as { blocksPerRequest: number; bytesPerRequest: number };
      // Without the pool: about 9 blocks and 4,900 bytes per request.
      expect(measured.blocksPerRequest).toBeLessThan(1);
      expect(measured.bytesPerRequest).toBeLessThan(500);
    } finally {
      await removeTemporaryDirectory(root);
    }
  }, 300_000);
});
