#!/usr/bin/env node
/**
 * Ties the release machine's signing of a Mac app to the hosted build's.
 *
 *   check <built signing.json> <App.app>
 *     Before anything is signed: the app that was unpacked is the app the
 *     hosted build's summary describes -- every file it signed is here with the
 *     digest it left. Signing and a wait for Apple are not spent on an app that
 *     is not the one that was built.
 *
 *   merge <built signing.json> <finished signing.json>
 *     After: prints the one summary a release keeps, from the pinned upstream
 *     bytes to the shipped ones (lib/macos-signing-summary.mjs,
 *     `chainSigningSummaries`). Refuses two summaries that do not meet.
 *
 * Part of scripts/finish-mac-package.sh.
 */
import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { chainSigningSummaries, readSigningSummary } from './lib/macos-signing-summary.mjs';

const [action, builtFile, subject] = process.argv.slice(2);

async function summary(file, label) {
  const read = await readSigningSummary(file);
  if (!read.ok) throw new Error(`SIGNING_CHAIN_SUMMARY_INVALID: ${label} ${read.error}`);
  return read.value;
}

async function main() {
  if (!builtFile || !subject) throw new Error('SIGNING_CHAIN_ARGUMENTS');
  const built = await summary(builtFile, 'built');
  if (built.identity !== 'adhoc') throw new Error('SIGNING_CHAIN_BUILT_NOT_ADHOC');
  if (action === 'check') {
    // An attestation of nothing proves nothing about the app.
    if (!built.files.length) throw new Error('SIGNING_CHAIN_FILES_MISMATCH');
    for (const file of built.files) {
      const bytes = await readFile(path.join(subject, file.path)).catch(() => null);
      if (!bytes || createHash('sha256').update(bytes).digest('hex') !== file.after)
        throw new Error(`SIGNING_CHAIN_BROKEN: ${file.path}`);
    }
    process.stdout.write(`${built.files.length} signed files are the ones the build left\n`);
  } else if (action === 'merge') {
    process.stdout.write(
      `${JSON.stringify(chainSigningSummaries(built, await summary(subject, 'finished')))}\n`
    );
  } else throw new Error('SIGNING_CHAIN_ACTION_INVALID');
}

main().catch(error => {
  process.stderr.write(`${error instanceof Error ? error.message : String(error)}\n`);
  process.exit(1);
});
