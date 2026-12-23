import { execFileSync } from 'node:child_process';
import { mkdtemp, readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { renderNativeUpdatePolicy } from '../scripts/lib/native-update-policy.mjs';
import { describeRequiring, requirePlatform } from './support/requires.js';
import { removeTemporaryDirectory } from './support/temp-dir.js';

/*
 * The macOS host answers the agent's updater poll up to twice a second for as long as Soty runs.
 * Its accept loop never returns, so nothing drained the autorelease pool around it, and 4.8 KB
 * of every question and answer stayed: 2.7 GB after nine days on the owner's Mac (2026-12-23).
 */

const bridgeSource = 'packaging/NativeUpdates/Bridge.swift';

describe('native update bridge memory (wiring)', () => {
  it('gives every request its own autorelease pool inside the endless accept loop', async () => {
    const source = await readFile(bridgeSource, 'utf8');
    const loop = source.slice(
      source.indexOf('private func serve()'),
      source.indexOf('private func handle(')
    );
    expect(loop).toMatch(/while fd >= 0/u);
    expect(loop).toMatch(/autoreleasepool\s*\{[^}]*\bhandle\(client\)/u);
  });

  it('gives the main-thread half of a request a pool too', async () => {
    // Not measurable here: this macOS drains one per run loop block, older ones may not.
    const source = await readFile(bridgeSource, 'utf8');
    expect(source).toMatch(/CFRunLoopPerformBlock\([^{]*\{[^{}]*autoreleasepool\s*\{/u);
  });

  it("stops reading the agent's output at its end", async () => {
    // Left in place, the handler ran 42,000 times a second under the start-failure alert.
    const source = await readFile('packaging/Launcher.swift', 'utf8');
    expect(source).toMatch(
      /if data\.isEmpty \{[^}]*handle\.readabilityHandler = nil\s+return\s+\}/u
    );
  });
});

describeRequiring(requirePlatform('darwin'), 'native update bridge memory (measured)', () => {
  it('keeps nothing of an answered request and outlives a failed accept', async () => {
    // A Unix socket path has room for 103 bytes; the runner's own temp directory is too deep.
    const root = await mkdtemp('/tmp/soty-bridge-');
    try {
      const policy = path.join(root, 'Policy.swift');
      const binary = path.join(root, 'probe');
      await writeFile(policy, renderNativeUpdatePolicy(process.arch === 'x64' ? 'x64' : 'arm64'));
      execFileSync(
        'nice',
        [
          ...['-n', '15', 'swiftc', '-O', '-j', '1'],
          'packaging/NativeUpdates/Models.swift',
          bridgeSource,
          policy,
          'packaging/NativeUpdates/Tests/BridgeMemory/main.swift',
          '-o',
          binary
        ],
        { timeout: 240_000, stdio: 'pipe' }
      );
      const output = execFileSync(binary, [path.join(root, 's')], {
        timeout: 120_000,
        encoding: 'utf8'
      });
      console.info(`native update bridge: ${output.trim()}`);
      const measured = JSON.parse(output) as {
        bytesPerRequest: number;
        answersAfterFailedAccept: boolean;
      };
      // Bytes, not blocks: 4,800 per request without the pool, at most 44 seen with it. The
      // block count reads up to 6.5 with nothing kept, by architecture and optimisation.
      expect(measured.bytesPerRequest).toBeLessThan(500);
      expect(measured.answersAfterFailedAccept).toBe(true);
    } finally {
      await removeTemporaryDirectory(root);
    }
  }, 390_000);
});
