/**
 * The candidate a thief of the updater key could publish.
 *
 * `wrong-publisher` has to show that a valid EdDSA signature is not enough: an
 * archive signed with the beta updater key but not by the Developer ID must be
 * refused. This makes that archive from fixture build B -- its bundle re-signed
 * ad hoc, zipped, signed with the beta updater key, and described with B's own
 * (correct) publisher team, exactly as a forger would describe it.
 *
 * Usage: node scripts/qualify/forge.mjs --root=<qualification root>
 *   reads  <root>/builds/arm64/B     writes <root>/builds/forged/
 */
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { withSparkle } from '../lib/native-update-sdk.mjs';
import { fixtureBuild } from './run-case.mjs';

export async function forge(root) {
  const builds = path.join(root, 'builds');
  const genuine = fixtureBuild(builds, 'B', 'arm64');
  const descriptor = JSON.parse(readFileSync(genuine.descriptor, 'utf8'));
  const out = path.join(builds, 'forged');
  rmSync(out, { recursive: true, force: true });
  mkdirSync(out, { recursive: true });
  const work = mkdtempSync(path.join(out, '.work-'));
  const archive = path.join(out, 'forged-adhoc.zip');
  try {
    execFileSync('/usr/bin/ditto', ['-x', '-k', genuine.archive, work]);
    const app = path.join(work, 'Soty Beta.app');
    execFileSync('/usr/bin/codesign', ['--force', '--deep', '--sign', '-', app], { stdio: 'pipe' });
    execFileSync('/usr/bin/ditto', ['-c', '-k', '--keepParent', app, archive]);
  } finally {
    rmSync(work, { recursive: true, force: true });
  }
  const seed = path.join(
    os.homedir(),
    'Library/Application Support/Soty/signing/updater-beta.seed'
  );
  const edSignature = await withSparkle(async sdk => {
    const tool = path.join(sdk, 'bin/sign_update');
    const value = execFileSync(tool, ['--ed-key-file', seed, '-p', archive], {
      encoding: 'utf8'
    }).trim();
    execFileSync(tool, ['--ed-key-file', seed, '--verify', archive, value]);
    return value;
  });
  const forged = {
    ...descriptor,
    archive: {
      // B's own address: the fixture serves whichever archive the descriptor beside it names.
      ...descriptor.archive,
      length: statSync(archive).size,
      sha256: createHash('sha256').update(readFileSync(archive)).digest('hex'),
      edSignature
    }
  };
  writeFileSync(`${archive}.native-update.json`, `${JSON.stringify(forged, null, 2)}\n`);
  return {
    forged: path.basename(archive),
    length: forged.archive.length,
    sha256: forged.archive.sha256
  };
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const root = process.argv.find(value => value.startsWith('--root='))?.slice(7);
  if (!root) throw new Error('QUALIFY_ROOT_REQUIRED');
  console.log(JSON.stringify(await forge(path.resolve(root)), null, 2));
}
