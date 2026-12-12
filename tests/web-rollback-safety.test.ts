import { createHash, generateKeyPairSync, sign } from 'node:crypto';
import { link, mkdir, mkdtemp, symlink, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { releaseManifestSigningPayload } from '../packages/shared/src/release.js';
import { assertRollbackManifest } from '../scripts/lib/web-rollback.mjs';
import { outputDigest, readWebFile } from '../scripts/release-web-meta.mjs';
import { removeTemporaryDirectory } from './support/temp-dir.js';

const directories: string[] = [];
async function temporaryBundle() {
  const root = await mkdtemp(path.join(os.tmpdir(), 'soty-rollback-safety-'));
  directories.push(root);
  const directory = path.join(root, 'bundle');
  await mkdir(directory);
  return { root, directory };
}

function signedManifest() {
  const { privateKey, publicKey } = generateKeyPairSync('ec', { namedCurve: 'prime256v1' });
  const unsigned = { schemaVersion: 1, channel: 'stable', version: '1.2.7', buildNumber: '72' };
  const signature = sign('sha256', Buffer.from(releaseManifestSigningPayload(unsigned)), {
    key: privateKey,
    dsaEncoding: 'ieee-p1363'
  }).toString('base64url');
  return {
    bytes: Buffer.from(JSON.stringify({ ...unsigned, signature }) + '\n'),
    publicKeySpki: publicKey.export({ format: 'der', type: 'spki' }).toString('base64')
  };
}

afterEach(async () => {
  await Promise.all(directories.splice(0).map(removeTemporaryDirectory));
});

describe('preserving the current signed agent channel during web rollback', () => {
  it('requires byte equality and a valid signature even when all three copies agree', () => {
    const { bytes, publicKeySpki } = signedManifest();
    expect(
      assertRollbackManifest({ local: bytes, archived: bytes, live: bytes, publicKeySpki })
    ).toMatchObject({ channel: 'stable', version: '1.2.7' });

    const invalid = Buffer.from(bytes.toString().replace('1.2.7', '1.2.8'));
    expect(() =>
      assertRollbackManifest({
        local: invalid,
        archived: invalid,
        live: invalid,
        publicKeySpki
      })
    ).toThrow('ROLLBACK_MANIFEST_INVALID');
  });

  it('refuses either an older archived channel or a different live channel', () => {
    const { bytes, publicKeySpki } = signedManifest();
    const changed = Buffer.from(bytes.toString().replace('1.2.7', '1.2.6'));
    expect(() =>
      assertRollbackManifest({ local: bytes, archived: changed, live: bytes, publicKeySpki })
    ).toThrow('ROLLBACK_CHANNEL_CHANGED');
    expect(() =>
      assertRollbackManifest({ local: bytes, archived: bytes, live: changed, publicKeySpki })
    ).toThrow('ROLLBACK_CHANNEL_CHANGED');
    // Even a whitespace-only rewrite changes the exact signed-channel artifact.
    expect(() =>
      assertRollbackManifest({
        local: bytes,
        archived: Buffer.from(bytes.toString().trim()),
        live: bytes,
        publicKeySpki
      })
    ).toThrow('ROLLBACK_CHANNEL_CHANGED');
  });
});

describe('archived bundle hashing', () => {
  it('streams large contents without changing the original canonical digest format', async () => {
    const { directory } = await temporaryBundle();
    const content = Buffer.alloc(3 * 1024 * 1024, 81);
    await mkdir(path.join(directory, 'assets'));
    await writeFile(path.join(directory, 'index.html'), '<h1>Soty</h1>');
    await writeFile(path.join(directory, 'assets', 'app.js'), content);
    const expected = createHash('sha256')
      .update(path.join('assets', 'app.js'))
      .update('\0')
      .update(content)
      .update('\0')
      .update('index.html')
      .update('\0')
      .update('<h1>Soty</h1>')
      .update('\0')
      .digest('hex');
    expect(await outputDigest(directory)).toBe(expected);
    expect(await readWebFile(directory, 'index.html')).toEqual(Buffer.from('<h1>Soty</h1>'));
  });

  it('refuses a file hardlink even if its bytes match an expected bundle', async () => {
    const { root, directory } = await temporaryBundle();
    const external = path.join(root, 'external.js');
    await writeFile(external, 'outside');
    await link(external, path.join(directory, 'app.js'));
    await expect(outputDigest(directory)).rejects.toThrow('WEB_ARTIFACT_UNSAFE');
    await expect(readWebFile(directory, 'app.js')).rejects.toThrow('WEB_ARTIFACT_UNSAFE');
  });

  it('refuses a directory link and an aliased bundle root', async () => {
    const { root, directory } = await temporaryBundle();
    const outside = path.join(root, 'outside');
    await mkdir(outside);
    await writeFile(path.join(outside, 'secret.js'), 'outside');
    await symlink(outside, path.join(directory, 'assets'), 'junction');
    await expect(outputDigest(directory)).rejects.toThrow('WEB_ARTIFACT_UNSAFE');
    await symlink(directory, path.join(root, 'alias'), 'junction');
    await expect(outputDigest(path.join(root, 'alias'))).rejects.toThrow('WEB_ARTIFACT_UNSAFE');
  });

  it('refuses traversal and oversized manifest reads', async () => {
    const { root, directory } = await temporaryBundle();
    await writeFile(path.join(root, 'outside.json'), '{}');
    await writeFile(path.join(directory, 'large.json'), '0123456789');
    await expect(readWebFile(directory, '../outside.json')).rejects.toThrow('WEB_ARTIFACT_UNSAFE');
    await expect(readWebFile(directory, 'large.json', 5)).rejects.toThrow('WEB_ARTIFACT_UNSAFE');
  });
});

// The orchestration tests of the old direct rollback went with it: the rollback
// command is release:channel rollback (tests/release-channel.test.ts), and the
// only writer of web bytes is the channel (tests/web-publish-contract.test.ts).
