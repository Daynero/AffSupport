/**
 * From observed evidence to the qualification record promote asks for.
 *
 * The record (`scripts/lib/native-update-qualification.mjs`) is a statement by
 * the release machine: these thirty-one scenarios passed for this exact source,
 * and here is the digest of what each one's evidence was. Where the scenarios
 * ran does not change who makes the statement. Evidence may come from a hosted
 * Mac or from this one; either way it arrives here as files, and this module:
 *
 *   1. judges every case itself, by the rules in `verdicts.mjs` -- a verdict
 *      that travelled with the evidence is never read;
 *   2. seals each case: a manifest naming every evidence file with its SHA-256
 *      and the conditions the rule found, so the digest in the record is the
 *      digest of exactly what was judged;
 *   3. derives the latency samples from the host's own receipts;
 *   4. assembles the record and holds it to the gate's own assertion before it
 *      is written anywhere a release would find it.
 *
 * A case the rules cannot judge (`REVIEWED_CASES`) enters only through a
 * written review beside the evidence (`_reviews/<case>.txt`, first word PASSED
 * or NOT-PASSED). Nothing here marks a case passed because it is inconvenient
 * to run.
 */
import { createHash } from 'node:crypto';
import {
  existsSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  renameSync,
  statSync,
  writeFileSync
} from 'node:fs';
import path from 'node:path';
import {
  NATIVE_UPDATE_QUALIFICATION_CASES,
  assertNativeUpdateQualification
} from '../lib/native-update-qualification.mjs';
import { SPARKLE } from '../lib/native-update-sdk.mjs';
import { REVIEWED_CASES, evidenceReader, judgeCase } from './verdicts.mjs';

const sha256 = bytes => createHash('sha256').update(bytes).digest('hex');

/** The rules' own identity: a record says which rule set judged it. */
export function rulesDigest() {
  return sha256(readFileSync(new URL('./verdicts.mjs', import.meta.url)));
}

/**
 * Every file of a case's evidence, relative, sorted. Dot-files are the stand's
 * stop markers and the manifest is what this writes; neither is evidence. The
 * media a scenario produced (`outputs/`) is not judged and not kept either: one
 * encode weighs more than every other file of a qualification together.
 */
export function evidenceFiles(directory) {
  const files = [];
  const walk = current => {
    let entries;
    try {
      entries = readdirSync(current).sort();
    } catch {
      return;
    }
    for (const entry of entries) {
      if (entry.startsWith('.') || entry === 'manifest.json' || entry === 'outputs') continue;
      const full = path.join(current, entry);
      const info = statSync(full);
      if (info.isDirectory()) walk(full);
      else if (info.isFile()) files.push(path.relative(directory, full));
    }
  };
  walk(directory);
  return files;
}

function review(root, name) {
  let text;
  try {
    text = readFileSync(path.join(root, '_reviews', `${name}.txt`), 'utf8').trim();
  } catch {
    return null;
  }
  const word = /^(PASSED|NOT-PASSED)\b/u.exec(text)?.[1];
  return word ? { status: word === 'PASSED' ? 'passed' : 'not-passed', text } : null;
}

/**
 * Judges one case and writes its manifest. Returns what the record needs.
 *
 * @param {string} root evidence root
 * @param {string} name case name
 * @param {string} sourceSha the source being qualified
 * @param {{now?: Date, origin?: string | null}} [options] `origin` says where the runs were observed
 */
export function sealCase(root, name, sourceSha, { now = new Date(), origin = null } = {}) {
  const directory = path.join(root, name);
  const judged = judgeCase(name, evidenceReader(root), sourceSha);
  const reviewed = REVIEWED_CASES.includes(name) ? review(root, name) : null;
  const status =
    judged.status === 'review-required' ? (reviewed?.status ?? 'not-passed') : judged.status;
  const files = evidenceFiles(directory).map(relative => {
    const bytes = readFileSync(path.join(directory, relative));
    return { path: relative, bytes: bytes.length, sha256: sha256(bytes) };
  });
  // A passed case with nothing behind it is not a case: the digest would be of an empty list.
  const empty = files.length === 0;
  const verdict =
    judged.status === 'review-required'
      ? (reviewed?.text ?? 'NOT-PASSED: this case needs a written review and has none.')
      : status === 'passed' && !empty
        ? `PASSED by rule: every condition held (${judged.runs.join(', ') || 'derived evidence'}).`
        : `NOT-PASSED by rule: ${[
            ...judged.failed,
            ...judged.missing.map(run => `missing ${run}`),
            ...judged.unbound.map(run => `${run} is not of this source`),
            ...(empty ? ['no evidence files'] : [])
          ].join('; ')}.`;
  const manifest = {
    schemaVersion: 2,
    kind: 'native-update-case-evidence',
    case: name,
    status: empty ? 'not-passed' : status,
    sourceSha,
    judgedBy: judged.status === 'review-required' ? 'review' : 'rule',
    rulesSha256: rulesDigest(),
    judgedAt: now.toISOString(),
    ...(origin ? { origin } : {}),
    runs: judged.runs,
    failed: judged.failed,
    missing: judged.missing,
    unbound: judged.unbound,
    verdict,
    files
  };
  const bytes = `${JSON.stringify(manifest, null, 2)}\n`;
  mkdirSync(directory, { recursive: true });
  const target = path.join(directory, 'manifest.json');
  const temporary = `${target}.${process.pid}.tmp`;
  writeFileSync(temporary, bytes);
  renameSync(temporary, target);
  return {
    name,
    status: manifest.status,
    evidenceSha256: sha256(bytes),
    evidence: path.join(name, 'manifest.json'),
    verdict: verdict.split('\n')[0].slice(0, 300),
    ...(origin ? { origin } : {})
  };
}

/** True when every file a sealed manifest names is still the file it named. */
export function verifySealedCase(root, name) {
  const directory = path.join(root, name);
  let manifest;
  try {
    manifest = JSON.parse(readFileSync(path.join(directory, 'manifest.json'), 'utf8'));
  } catch {
    return { ok: false, reason: 'no-manifest', changed: [] };
  }
  const changed = [];
  for (const file of manifest.files ?? []) {
    let bytes;
    try {
      bytes = readFileSync(path.join(directory, file.path));
    } catch {
      changed.push(file.path);
      continue;
    }
    if (sha256(bytes) !== file.sha256) changed.push(file.path);
  }
  const present = new Set(evidenceFiles(directory));
  for (const file of manifest.files ?? []) present.delete(file.path);
  const added = [...present];
  return {
    ok: changed.length === 0 && added.length === 0,
    reason: changed.length ? 'changed' : added.length ? 'added' : null,
    changed,
    added
  };
}

export const LATENCY_DEFINITION =
  'readyMs = native receipt ui_visible − drained (safe idle → target ready and result visible in the real local UI); ' +
  'workMs = drained − consented (no workload: barrier only); downloadMs = predownload preparing → prepared from the loopback fixture; ' +
  'osConsentMs = 0 because no OS authorization was requested (run copy in a user-writable folder on the internal disk). ' +
  'Each sample is a fresh A install (update state reset) → B, one heavy process at a time.';

/**
 * Controlled A→B samples from each run's own native receipts (the host's clock).
 * A run counts only when it is one attempt, reached `ui_visible` with the UI's
 * success recorded, and the real page sent the acknowledgement.
 */
export function latencySamples(root) {
  const directory = path.join(root, 'latency');
  const samples = [];
  const rejected = [];
  let runs;
  try {
    runs = readdirSync(directory)
      .filter(name => /^s\d\d$/u.test(name))
      .sort();
  } catch {
    runs = [];
  }
  const evidence = evidenceReader(root);
  for (const run of runs) {
    const receipts = evidence.history('latency', run);
    if (!receipts.length) {
      rejected.push({ run, reason: 'no receipts' });
      continue;
    }
    const first = stage => receipts.find(receipt => receipt.stage === stage);
    const at = stage => first(stage)?.recordedAtMs;
    const attempts = new Set(receipts.map(receipt => receipt.attemptId).filter(Boolean));
    const acknowledged = evidence
      .ui('latency', run)
      .some(event => event.path === '/api/app-update/ack-visible');
    if (
      !at('ui_visible') ||
      !at('drained') ||
      !at('consented') ||
      attempts.size !== 1 ||
      !acknowledged ||
      first('ui_visible').uiSuccess !== true
    ) {
      rejected.push({ run, reason: 'incomplete', attempts: attempts.size, acknowledged });
      continue;
    }
    const probe = path.join(directory, run, 'probe.json');
    samples.push({
      run,
      readyMs: Math.round(at('ui_visible') - at('drained')),
      workMs: Math.round(at('drained') - at('consented')),
      osConsentMs: 0,
      downloadMs: Math.max(0, Math.round((at('prepared') ?? 0) - (at('preparing') ?? 0))),
      nativeReadyMs: Math.round((at('native_ready') ?? at('ui_visible')) - at('drained')),
      evidenceSha256: existsSync(probe) ? sha256(readFileSync(probe)) : null
    });
  }
  // A sample that was measured again leaves its first attempt set aside. The record names
  // it all the same: what the product said then, why it is no measurement, where it lies.
  const aside = path.join('_interrupted', 'latency');
  for (const name of evidence.list(aside).filter(entry => /^s\d\d-\d+$/u.test(entry))) {
    const last = evidence.history(aside, name).at(-1);
    const probe = path.join(root, aside, name, 'probe.json');
    rejected.push({
      run: name.slice(0, 3),
      reason: 'set aside',
      endedWith: last ? [last.stage, last.code].filter(Boolean).join(' ') : 'no receipts',
      why: evidence.text(path.join(aside, name, 'why-set-aside.txt'))?.trim() ?? null,
      evidence: path.join(aside, name),
      evidenceSha256: existsSync(probe) ? sha256(readFileSync(probe)) : null
    });
  }
  const sorted = samples.map(sample => sample.readyMs).sort((a, b) => a - b);
  return {
    definition: LATENCY_DEFINITION,
    samples,
    rejected,
    p95ReadyMs: sorted.length ? sorted[Math.ceil(sorted.length * 0.95) - 1] : null
  };
}

/**
 * The record, from sealed cases. Throws the gate's own error when it would not
 * be accepted -- unless `allowIncomplete`, which returns it for a status report
 * and marks nothing as qualified.
 *
 * @param {{
 *   root: string,
 *   sourceSha: string,
 *   release: {version: string, buildId: string, channel: string, run?: string},
 *   trust: Array<Record<string, unknown>>,
 *   intelEvidence: 'native' | 'static-intel-user-feedback-v1',
 *   intelObservation?: object,
 *   host: string,
 *   origins?: Record<string, string>,
 *   now?: Date,
 *   allowIncomplete?: boolean
 * }} options
 */
export function assembleRecord({
  root,
  sourceSha,
  release,
  trust,
  intelEvidence,
  intelObservation = null,
  host,
  origins = {},
  now = new Date(),
  allowIncomplete = false
}) {
  const cases = NATIVE_UPDATE_QUALIFICATION_CASES.map(name =>
    sealCase(root, name, sourceSha, { now, origin: origins[name] ?? null })
  );
  const latency = latencySamples(root);
  const record = {
    schemaVersion: 1,
    kind: 'native-update-qualification',
    sourceSha,
    sdkSha256: SPARKLE.sha256,
    targets: ['macos-arm64', 'macos-x64'],
    intelEvidence,
    recordedAt: now.toISOString(),
    host,
    release,
    rulesSha256: rulesDigest(),
    cases,
    latencySamples: latency.samples,
    latencyDefinition: latency.definition,
    latencyRejected: latency.rejected,
    trust,
    ...(intelObservation ? { intelObservation } : {})
  };
  const notPassed = cases.filter(entry => entry.status !== 'passed').map(entry => entry.name);
  // The gate reads that a package is signed, notarized and stapled. Whose package it has
  // to be is known only here: one built from another commit proves nothing about this one.
  const foreignTrust = trust
    .filter(proof => proof.sourceRevision !== sourceSha)
    .map(proof => String(proof.target));
  const reasons = [];
  try {
    assertNativeUpdateQualification(record, sourceSha);
  } catch (error) {
    reasons.push(error instanceof Error ? error.message : String(error));
  }
  if (foreignTrust.length)
    reasons.push(`QUALIFY_TRUST_OF_ANOTHER_SOURCE ${foreignTrust.join(' ')}`);
  const accepted = reasons.length === 0;
  const refusal = accepted ? null : reasons.join('; ');
  if (refusal && !allowIncomplete) throw new Error(refusal);
  return { record, accepted, refusal, notPassed, foreignTrust, p95ReadyMs: latency.p95ReadyMs };
}

/** Writes a record where the release runner and promote look for one, atomically. */
export function writeRecord(file, record) {
  mkdirSync(path.dirname(file), { recursive: true });
  const temporary = `${file}.${process.pid}.tmp`;
  writeFileSync(temporary, `${JSON.stringify(record, null, 2)}\n`, { mode: 0o600 });
  renameSync(temporary, file);
  return file;
}
