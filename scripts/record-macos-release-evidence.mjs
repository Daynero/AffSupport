#!/usr/bin/env node
/**
 * Writes down what a hosted Mac build made, so the release runner can check
 * that the bytes it goes on with are the bytes that were built.
 *
 *   target --arch=<arch> --root=<target root> --image=<name>
 *          --trust=<developer-id|adhoc> --native-updates=<disabled|deferred>
 *          --package=<directory> --record=<file>
 *     One target, in its own job. Checks each file against the digest its
 *     packager wrote, checks the signing report against the trust that was
 *     asked for, gathers what was made into `--package` and describes it in
 *     `--record`. An ad-hoc build made the app and no image: its record names
 *     the archive and the signing summary, and the release machine makes the
 *     rest. `--image` is the image's name either way; the archive's follows it.
 *
 *   seal --records=<directory> --out=<file>
 *     After every target passed. Binds the records to this run and this commit
 *     and merges them into the one proof the runner reads. A proof exists only
 *     if this ran, and this runs only if both targets succeeded.
 *
 * Nothing here needs the build: `seal` runs on a machine that has only the
 * checkout.
 */
import { createHash } from 'node:crypto';
import { createReadStream } from 'node:fs';
import { copyFile, mkdir, readFile, readdir, stat, writeFile } from 'node:fs/promises';
import { execFileSync } from 'node:child_process';
import path from 'node:path';
import {
  MACOS_CLOUD_NATIVE_UPDATE_POLICIES,
  MACOS_CLOUD_SUMMARY,
  MACOS_CLOUD_TARGETS,
  MACOS_CLOUD_TRUSTS,
  validateMacosCloudEvidence
} from './lib/release/macos-cloud.mjs';

const [action, ...args] = process.argv.slice(2);
const option = name => args.find(arg => arg.startsWith(`--${name}=`))?.slice(name.length + 3);
const required = name => {
  const value = option(name);
  if (!value) throw new Error(`MACOS_EVIDENCE_ARGUMENT_REQUIRED: --${name}`);
  return value;
};
const sha256 = file =>
  new Promise((resolve, reject) => {
    const hash = createHash('sha256');
    const input = createReadStream(file);
    input.on('data', chunk => hash.update(chunk));
    input.once('error', reject);
    input.once('end', () => resolve(hash.digest('hex')));
  });
const head = () => execFileSync('git', ['rev-parse', 'HEAD'], { encoding: 'utf8' }).trim();
const runId = () => {
  const id = process.env.GITHUB_RUN_ID ?? '';
  if (!/^\d{1,32}$/u.test(id)) throw new Error('MACOS_EVIDENCE_RUN_UNKNOWN');
  return id;
};

/** A file the packager finished: present, and equal to the digest written beside it. */
async function sealed(file) {
  const recorded = (await readFile(`${file}.sha256`, 'utf8')).trim().split(/\s+/u)[0];
  const actual = await sha256(file);
  if (recorded !== actual)
    throw new Error(`MACOS_EVIDENCE_DIGEST_MISMATCH: ${path.basename(file)}`);
  return { name: path.basename(file), sha256: actual, bytes: (await stat(file)).size };
}

/** A file nothing wrote a digest beside: described as it is. */
const described = async file => ({
  name: path.basename(file),
  sha256: await sha256(file),
  bytes: (await stat(file)).size
});

async function main() {
  if (action === 'target') {
    const arch = required('arch');
    const trust = required('trust');
    const nativeUpdates = required('native-updates');
    if (!MACOS_CLOUD_TARGETS.includes(arch)) throw new Error('MACOS_EVIDENCE_TARGET_INVALID');
    if (!MACOS_CLOUD_TRUSTS.includes(trust)) throw new Error('MACOS_EVIDENCE_TRUST_INVALID');
    if (!MACOS_CLOUD_NATIVE_UPDATE_POLICIES.includes(nativeUpdates))
      throw new Error('MACOS_EVIDENCE_POLICY_INVALID');
    const root = path.resolve(required('root'));
    const image = path.join(root, required('image'));
    const archive = image.replace(/\.dmg$/u, '.zip');
    const summary = path.join(root, MACOS_CLOUD_SUMMARY);
    const report = JSON.parse(await readFile(summary, 'utf8'));
    // Only a build that signed here made an image; an ad-hoc one stops at the app.
    const imaged = trust === 'developer-id';
    const signing = {
      identity: report.identity,
      teamId: report.teamId ?? null,
      notarized: report.notarized === true,
      stapled: report.stapled === true
    };
    // What was asked for is what was made: an ad-hoc package never stands in for
    // a Developer ID one, in either direction.
    if (
      trust === 'developer-id'
        ? !(signing.identity === 'developer-id' && signing.notarized && signing.stapled)
        : signing.identity !== 'adhoc'
    )
      throw new Error(
        `MACOS_EVIDENCE_TRUST_MISMATCH: asked for ${trust}, signed ${signing.identity}`
      );
    const record = {
      schemaVersion: 1,
      target: `macos-${arch}`,
      sourceSha: head(),
      workflowRunId: runId(),
      trust,
      nativeUpdates,
      ...(imaged ? { image: await sealed(image) } : {}),
      archive: await sealed(archive),
      summary: await described(summary),
      signing,
      runner: {
        label: process.env.MACOS_RUNNER_LABEL ?? null,
        arch: process.arch,
        os: process.env.ImageOS ?? null,
        image: process.env.ImageVersion ?? null
      },
      recordedAt: new Date().toISOString()
    };
    const packageDirectory = path.resolve(required('package'));
    await mkdir(packageDirectory, { recursive: true });
    for (const file of [
      ...(imaged ? [image, `${image}.sha256`] : []),
      archive,
      `${archive}.sha256`,
      summary
    ])
      await copyFile(file, path.join(packageDirectory, path.basename(file)));
    const recordFile = path.resolve(required('record'));
    await mkdir(path.dirname(recordFile), { recursive: true });
    await writeFile(recordFile, `${JSON.stringify(record, null, 2)}\n`);
    const main = record.image ?? record.archive;
    process.stdout.write(`${record.target}: ${main.name} ${main.sha256} (${main.bytes} bytes)\n`);
  } else if (action === 'seal') {
    const directory = path.resolve(required('records'));
    const sourceSha = head();
    const workflowRunId = runId();
    if (process.env.EXPECTED_SHA && process.env.EXPECTED_SHA !== sourceSha)
      throw new Error('MACOS_EVIDENCE_SOURCE_MISMATCH');
    const records = [];
    for (const name of (await readdir(directory)).filter(file => file.endsWith('.json')).sort())
      records.push(JSON.parse(await readFile(path.join(directory, name), 'utf8')));
    // Each record is this run's and this commit's, or it is not a record.
    for (const record of records)
      if (record.sourceSha !== sourceSha || record.workflowRunId !== workflowRunId)
        throw new Error(`MACOS_EVIDENCE_RECORD_UNBOUND: ${record.target}`);
    if (new Set(records.map(record => `${record.trust} ${record.nativeUpdates}`)).size !== 1)
      throw new Error('MACOS_EVIDENCE_RECORDS_DISAGREE');
    const proof = {
      schemaVersion: 1,
      sourceSha,
      workflowRunId,
      trust: records[0]?.trust,
      nativeUpdates: records[0]?.nativeUpdates,
      // This job runs only when every target's job succeeded.
      validation: 'passed',
      targets: Object.fromEntries(
        records.map(({ target, image, archive, summary, signing, runner, recordedAt }) => [
          target,
          { ...(image ? { image } : {}), archive, summary, signing, runner, recordedAt }
        ])
      ),
      sealedAt: new Date().toISOString()
    };
    // Written only if the runner would accept it.
    validateMacosCloudEvidence(proof, {
      sourceSha,
      workflowRunId,
      trust: proof.trust,
      nativeUpdates: proof.nativeUpdates
    });
    const out = path.resolve(required('out'));
    await mkdir(path.dirname(out), { recursive: true });
    await writeFile(out, `${JSON.stringify(proof, null, 2)}\n`);
    process.stdout.write(`sealed ${Object.keys(proof.targets).join(' + ')} for ${sourceSha}\n`);
  } else {
    throw new Error('MACOS_EVIDENCE_ACTION_INVALID');
  }
}

main().catch(error => {
  process.stderr.write(`${error instanceof Error ? error.message : String(error)}\n`);
  process.exit(1);
});
