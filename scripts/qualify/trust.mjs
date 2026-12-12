/**
 * Static trust proofs of the published Mac packages.
 *
 * A qualification record says, per target, that the package users will get is
 * signed with the Developer ID, notarized and stapled, and names its digest.
 * Fixture builds prove the updater's behaviour; only the release's own packages
 * can prove this. They are inspected, never installed or launched: an x64
 * package is examined on an arm64 Mac without a line of it running.
 *
 * `packages` holds what the release published: for each target the update
 * archive (`.zip`) and the installer image (`.dmg`) under the names the signed
 * manifest gives them -- in the directory itself or one below it, which is how a
 * release keeps its second target (`x64/`). The manifest is `stable.json` there,
 * or the file named. Nothing is written beside the packages.
 */
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  realpathSync,
  rmSync,
  writeFileSync
} from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const TARGETS = ['macos-arm64', 'macos-x64'];
const sha256 = file => createHash('sha256').update(readFileSync(file)).digest('hex');

/** Runs a command and returns everything it said; a failing command's words are evidence too. */
function say(command, args) {
  try {
    return execFileSync(command, args, {
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'pipe'],
      timeout: 180_000
    });
  } catch (error) {
    const failed = /** @type {{stdout?: string, stderr?: string}} */ (error);
    return `${failed.stdout ?? ''}${failed.stderr ?? ''}`;
  }
}
/** codesign, spctl and stapler write to stderr; both streams are the answer. */
function both(command, args) {
  return say('/bin/sh', ['-c', 'exec "$0" "$@" 2>&1', command, ...args]);
}

/** The commit a package says it was built from, as the inspection quotes its release.json. */
function builtFrom(text) {
  try {
    const said = JSON.parse(/^## release\.json\n(\{.*\})$/mu.exec(text)?.[1] ?? '');
    return typeof said.sourceRevision === 'string' ? said.sourceRevision : '';
  } catch {
    return '';
  }
}

/** What one inspection text proves. Exported so the reading has its own test. */
export function readProof(text, descriptor, team) {
  return {
    developerId:
      /^Authority=Developer ID Application: /mu.test(text) &&
      text.includes('satisfies its Designated Requirement') &&
      /flags=0x[0-9a-f]+\([a-z,]*runtime[a-z,]*\)/u.test(text) &&
      team === descriptor.publisherTeamId,
    notarized: text.includes('source=Notarized Developer ID'),
    stapled:
      (text.match(/The validate action worked!/gu) ?? []).length === 2 &&
      text.includes('Notarization Ticket=stapled'),
    packageSha256: text.includes(`archive ${descriptor.archive.sha256}`)
      ? descriptor.archive.sha256
      : '',
    // Whose package this is: the record takes a proof only of the commit it qualifies.
    sourceRevision: builtFrom(text)
  };
}

/** A published file by its name: in `packages`, or in a directory directly below it. */
export function publishedFile(packages, name) {
  const below = readdirSync(packages, { withFileTypes: true })
    .filter(entry => entry.isDirectory() && !entry.name.startsWith('.'))
    .map(entry => path.join(packages, entry.name, name));
  const found = [path.join(packages, name), ...below].filter(file => existsSync(file));
  if (found.length !== 1)
    throw new Error(`QUALIFY_TRUST_PACKAGE_${found.length ? 'AMBIGUOUS' : 'MISSING'} ${name}`);
  // The real file: stapler refuses to look through a link.
  return realpathSync(found[0]);
}

/**
 * The manifest the release signed: `<packages>/stable.json`, or the file named.
 *
 * @param {string} packages directory with the published packages
 * @param {{manifest?: string}} [options]
 */
export function signedManifest(packages, { manifest: manifestFile } = {}) {
  return JSON.parse(readFileSync(manifestFile ?? path.join(packages, 'stable.json'), 'utf8'));
}

/**
 * @param {string} packages directory with the published packages
 * @param {string} evidence qualification evidence root; proofs go to `<evidence>/trust`
 * @param {{manifest?: string}} [options] the signed manifest, when it is not `<packages>/stable.json`
 */
export function trustProofs(packages, evidence, options = {}) {
  const manifest = signedManifest(packages, options);
  const out = path.join(evidence, 'trust');
  mkdirSync(out, { recursive: true });
  // Unpacked beside the evidence, on its volume: the packages' directory is the release's.
  const workRoot = `${path.resolve(evidence)}.trust-work`;
  mkdirSync(workRoot, { recursive: true });
  const proofs = [];
  for (const target of TARGETS) {
    const descriptor = manifest.nativeUpdates?.[target];
    const artifact = manifest.artifacts?.[target];
    if (!descriptor || !artifact) throw new Error(`QUALIFY_TRUST_MANIFEST_WITHOUT ${target}`);
    const archive = publishedFile(
      packages,
      path.basename(new URL(descriptor.archive.url).pathname)
    );
    const image = publishedFile(packages, path.basename(new URL(artifact.url).pathname));
    const work = mkdtempSync(path.join(workRoot, `${target}-`));
    let text;
    let team;
    try {
      execFileSync('/usr/bin/ditto', ['-x', '-k', archive, work]);
      const app = path.join(work, 'Soty.app');
      const details = both('/usr/bin/codesign', ['-dv', '--verbose=4', app]);
      team = /^TeamIdentifier=(.+)$/mu.exec(details)?.[1] ?? null;
      const release = JSON.parse(
        readFileSync(path.join(app, 'Contents/Resources/release.json'), 'utf8')
      );
      text = [
        `# trust inspection ${target} ${new Date().toISOString()} host=${os.arch()} macOS=${say('/usr/bin/sw_vers', ['-productVersion']).trim()}`,
        '## sha256',
        `archive ${sha256(archive)}`,
        `image ${sha256(image)}`,
        '## manifest descriptor',
        JSON.stringify({
          target: descriptor.target,
          version: descriptor.version,
          buildId: descriptor.buildId,
          sourceRevision: descriptor.sourceRevision,
          minimumSystemVersion: descriptor.minimumSystemVersion,
          archiveSha256: descriptor.archive.sha256,
          imageSha256: artifact.sha256
        }),
        '## codesign verify',
        both('/usr/bin/codesign', ['--verify', '--deep', '--strict', '--verbose=2', app])
          .trim()
          .split('\n')
          .slice(-3)
          .join('\n'),
        '## codesign details',
        details
          .split('\n')
          .filter(line =>
            /^(?:Identifier|Format|CodeDirectory|Authority|Timestamp|Runtime Version|Notarization)/u.test(
              line
            )
          )
          .map(line => line.replace(/^(Authority=Developer ID Application: ).*/u, '$1<redacted>'))
          .join('\n'),
        '## spctl execute',
        both('/usr/sbin/spctl', ['--assess', '--type', 'execute', '-vv', app])
          .replace(/(origin=Developer ID Application: ).*/u, '$1<redacted>')
          .trim(),
        '## stapler app',
        both('/usr/bin/xcrun', ['stapler', 'validate', app]).trim().split('\n').at(-1),
        '## stapler image',
        both('/usr/bin/xcrun', ['stapler', 'validate', image]).trim().split('\n').at(-1),
        '## spctl image',
        both('/usr/sbin/spctl', [
          '-a',
          '-t',
          'open',
          '--context',
          'context:primary-signature',
          '-v',
          image
        ])
          .replace(/(origin=Developer ID Application: ).*/u, '$1<redacted>')
          .trim(),
        '## release.json',
        JSON.stringify({
          channel: release.channel,
          buildId: release.buildId,
          sourceRevision: release.sourceRevision,
          target: release.target
        }),
        ''
      ].join('\n');
    } finally {
      rmSync(work, { recursive: true, force: true });
    }
    const file = path.join(out, `trust-${target}.txt`);
    writeFileSync(file, text);
    proofs.push({
      target,
      ...readProof(text, descriptor, team),
      dmgSha256: artifact.sha256,
      evidenceSha256: sha256(file),
      observation: `static inspection of ${manifest.version} on an ${os.arch()} host; nothing of the package was executed`
    });
  }
  rmSync(workRoot, { recursive: true, force: true });
  writeFileSync(path.join(out, 'trust.json'), `${JSON.stringify({ proofs }, null, 2)}\n`);
  return {
    proofs: proofs.map(({ target, developerId, notarized, stapled, packageSha256 }) => ({
      target,
      developerId,
      notarized,
      stapled,
      digest: Boolean(packageSha256)
    }))
  };
}
