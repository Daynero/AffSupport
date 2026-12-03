#!/usr/bin/env node
/**
 * 080: copy one Google-Drive space of Soty into a NEW R2 space — operator only, no UI
 * (specs/080-space-copy-r2/spec.md). The old space is only read, ever.
 *
 *   node scripts/space-copy.mjs estimate      --source <team-id>
 *   node scripts/space-copy.mjs create-target --source <team-id> --name "Goor (R2)" [--owner <user-id>] [--key <k>] --yes
 *   node scripts/space-copy.mjs copy-metadata --run <run-id> [--only <domain>] --yes
 *   node scripts/space-copy.mjs copy-files    --run <run-id> [--concurrency 4] [--retry-failed] [--force-finish] --yes
 *   node scripts/space-copy.mjs copy-metadata --run <run-id> --yes          (again: the domains after the files)
 *   node scripts/space-copy.mjs verify        --run <run-id>
 *   node scripts/space-copy.mjs status        --run <run-id>
 *
 * Every writing command takes --dry-run (nothing is written; metadata domains run and roll
 * back) and otherwise needs --yes. Everything is resumable: run the same command again.
 *
 * Environment (or --env-file <path>; values are never printed or written anywhere):
 *   SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY            the database and the space-copy function
 *   R2_SPACE_BUCKET (soty-spaces-production|beta|dev)  copy-files only, with
 *   R2_SPACE_ACCOUNT_ID + R2_SPACE_ACCESS_KEY_ID + R2_SPACE_SECRET_ACCESS_KEY, or
 *   R2_CATALOG_ACCOUNT_ID + R2_CATALOG_VIDEO_ACCESS_KEY_ID + R2_CATALOG_VIDEO_SECRET_ACCESS_KEY
 */
import { mkdir, mkdtemp, open, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import { parseEnvFile } from './lib/env-file.mjs';
import {
  hashFile,
  multipartObjectEtag,
  partCount,
  partRange
} from './lib/space-copy/content-id.mjs';
import {
  createDrive,
  createDriveTokens,
  createRpc,
  DriveError,
  RpcError
} from './lib/space-copy/io.mjs';
import {
  classification,
  compareCounts,
  domainsToRun,
  failureCode,
  fileDecision,
  listedPartsMatch,
  renderEstimate,
  renderVerifyMarkdown,
  summarizeFiles,
  uploadKey,
  verifyProblems
} from './lib/space-copy/plan.mjs';
import {
  createR2,
  createRemoteSigner,
  hasLocalR2Keys,
  R2Error,
  readR2Config
} from './lib/space-copy/r2.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const EVIDENCE = path.join(ROOT, 'specs/080-space-copy-r2/evidence');
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/u;

const { values: args, positionals } = parseArgs({
  allowPositionals: true,
  options: {
    source: { type: 'string' },
    run: { type: 'string' },
    name: { type: 'string' },
    owner: { type: 'string' },
    key: { type: 'string' },
    only: { type: 'string' },
    concurrency: { type: 'string', default: '4' },
    limit: { type: 'string' },
    tmp: { type: 'string' },
    'env-file': { type: 'string' },
    'retry-failed': { type: 'boolean', default: false },
    'force-finish': { type: 'boolean', default: false },
    'allow-overflow': { type: 'boolean', default: false },
    'dry-run': { type: 'boolean', default: false },
    yes: { type: 'boolean', default: false },
    json: { type: 'boolean', default: false }
  }
});
const command = positionals[0];
const dryRun = args['dry-run'];

async function environment() {
  /** @type {Record<string, string | undefined>} */
  const env = { ...process.env };
  if (args['env-file'])
    Object.assign(env, parseEnvFile(await readFile(args['env-file'], 'utf8')), process.env);
  return env;
}

function fail(/** @type {string} */ message) {
  console.error(message);
  process.exit(2);
}

function requireUuid(/** @type {string | undefined} */ value, /** @type {string} */ flag) {
  if (!value || !UUID.test(value)) fail(`${flag} <uuid> is required`);
  return /** @type {string} */ (value);
}

function requireWriteConsent(/** @type {string} */ host) {
  if (dryRun) return;
  if (!args.yes) fail(`This writes to ${host}. Re-run with --yes (or --dry-run to only look).`);
}

function print(/** @type {unknown} */ value) {
  console.log(typeof value === 'string' ? value : JSON.stringify(value, null, 2));
}

async function database() {
  const env = await environment();
  const url = env.SUPABASE_URL;
  const key = env.SUPABASE_SERVICE_ROLE_KEY;
  if (!url || !/^https?:\/\//u.test(url) || !key)
    fail('SUPABASE_URL and SUPABASE_SERVICE_ROLE_KEY are required');
  return {
    env,
    url: /** @type {string} */ (url),
    key: /** @type {string} */ (key),
    host: new URL(/** @type {string} */ (url)).host,
    rpc: createRpc({ url: /** @type {string} */ (url), key: /** @type {string} */ (key) })
  };
}

// estimate -------------------------------------------------------------------------------------

async function estimate() {
  const source = requireUuid(args.source, '--source');
  const { rpc } = await database();
  const value = await rpc.call('service_space_copy_estimate', { p_source: source });
  print(args.json ? value : renderEstimate(value));
  if (!args.json && value.skipped?.length) {
    console.log('\nSkipped:');
    for (const item of value.skipped)
      console.log(`  ${item.reason}\t${item.kind}\t${item.bytes ?? ''}\t${item.name}`);
  }
  return value;
}

// create-target ----------------------------------------------------------------------------------

async function createTarget() {
  const source = requireUuid(args.source, '--source');
  const name = args.name?.trim();
  if (!name) fail('--name "<new space name>" is required');
  const { rpc, host } = await database();
  const value = await rpc.call('service_space_copy_estimate', { p_source: source });
  const owner = args.owner ? requireUuid(args.owner, '--owner') : value.source.ownerId;
  const key = args.key ?? `space-copy-${source}`;
  if (!/^[A-Za-z0-9_-]{16,128}$/u.test(key)) fail('--key must be 16..128 of A-Z a-z 0-9 _ -');
  print(renderEstimate(value));
  if (!value.ownerPilot?.isPilot)
    fail('The owner is not an R2 pilot: add them to storage_r2_pilots first.');
  if (!value.ownerPilot?.fits && !args['allow-overflow'])
    fail(
      "The files do not fit the owner's R2 capacity. Raise max_space_bytes or pass --allow-overflow."
    );
  if (dryRun) {
    print(`\n[dry-run] would create «${name}» owned by ${owner} on ${host} with key ${key}`);
    return;
  }
  requireWriteConsent(host);
  const run = await rpc.call('service_space_copy_begin', {
    p_source: source,
    p_actor: owner,
    p_name: name,
    p_idempotency_key: key
  });
  print(run);
  print(`\nNext: node scripts/space-copy.mjs copy-metadata --run ${run.runId} --yes`);
}

// copy-metadata ----------------------------------------------------------------------------------

async function copyMetadata() {
  const runId = requireUuid(args.run, '--run');
  const { rpc, host } = await database();
  requireWriteConsent(host);
  const status = await rpc.call('service_space_copy_status', { p_run: runId });
  const { runnable, blocked } = domainsToRun(status.domainsDone ?? [], {
    dryRun,
    only: args.only ?? null
  });
  for (const domain of runnable) {
    const result = await rpc.call('service_space_copy_domain', {
      p_run: runId,
      p_domain: domain,
      p_dry_run: dryRun
    });
    print(`${domain}: ${result.state} ${JSON.stringify(result.counts ?? {})}`);
  }
  if (blocked.length)
    print(
      `Waiting: ${blocked.map(item => `${item.domain} (needs ${item.missing.join(', ')})`).join('; ')}` +
        (blocked.some(item => item.missing.includes('files'))
          ? '\nNext: copy-files, then copy-metadata again.'
          : '')
    );
  if (!runnable.length && !blocked.length) print('All metadata domains are done. Next: verify.');
}

// copy-files -------------------------------------------------------------------------------------

async function listFiles(/** @type {any} */ rpc, /** @type {string} */ runId) {
  /** @type {any[]} */
  const rows = [];
  let after = null;
  for (;;) {
    const page = await rpc.call('service_space_copy_files', {
      p_run: runId,
      p_after: after,
      p_limit: 1000
    });
    rows.push(...page);
    if (page.length < 1000) return rows;
    after = page[page.length - 1].materialId;
  }
}

/**
 * One file, start to bind. Resumable: the same upload key finds the same session, a committed
 * session answers its file, and the bind of an already bound row is a no-op.
 */
async function copyOne(/** @type {any} */ context, /** @type {any} */ row) {
  const { rpc, r2, drive, runId, targetTeamId, tmp } = context;
  const begun = await rpc.call('service_space_copy_file_begin', {
    p_run: runId,
    p_old: row.materialId,
    p_fresh: false
  });
  if (begun.state === 'copied') return 'already';
  if (!row.targetParentId)
    throw Object.assign(new Error('parent not copied'), { code: 'WRONG_STATE' });
  const local = path.join(tmp, row.materialId);
  try {
    // Bytes from Drive, checked against Drive's own MD5 of the whole file.
    const meta = await drive.metadata(row.driveFileId, row.resourceKey ?? null);
    if (meta.trashed) throw new DriveError('DRIVE_NOT_FOUND', 410);
    await drive.download(row.driveFileId, row.resourceKey ?? null, local);
    const bytes = meta.size ?? Number(row.bytes);
    let hashed;
    try {
      hashed = await hashFile(local, bytes);
    } catch {
      throw Object.assign(new Error('size'), { code: 'SIZE_MISMATCH' });
    }
    const expectedMd5 = meta.md5 ?? row.md5 ?? null;
    if (expectedMd5 && expectedMd5 !== hashed.md5)
      throw Object.assign(new Error('md5'), { code: 'CHECKSUM_MISMATCH' });

    const classified = classification(row);
    const admit = async (/** @type {number} */ attempt) =>
      rpc.call('service_admit_space_upload', {
        p_actor: context.actorId,
        p_input: {
          teamId: targetTeamId,
          parentMaterialId: row.targetParentId,
          name: row.name,
          contentType: row.contentType,
          bytes: String(bytes),
          contentId: hashed.contentId,
          sha256: hashed.sha256,
          ingress: 'explorer',
          idempotencyKey: uploadKey(runId, row.materialId, attempt),
          ...classified
        }
      });
    let answer;
    try {
      answer = await admit(begun.attempt);
    } catch (error) {
      if (
        !(error instanceof RpcError) ||
        !['UPLOAD_EXPIRED', 'CHECKSUM_MISMATCH'].includes(error.code)
      )
        throw error;
      // The old session is over (expired, or rejected): a new attempt, a new key.
      const fresh = await rpc.call('service_space_copy_file_begin', {
        p_run: runId,
        p_old: row.materialId,
        p_fresh: true
      });
      answer = await admit(fresh.attempt);
    }
    if (answer.kind === 'quota')
      throw Object.assign(new Error('quota'), { code: 'STORAGE_QUOTA_EXCEEDED', fatal: true });

    let materialId = answer.kind === 'exists' ? answer.materialId : null;
    if (answer.kind === 'session') {
      const session = answer;
      const objectKey = session.objectKey;
      const call = (
        /** @type {string} */ name,
        /** @type {Record<string, unknown>} */ extra = {}
      ) =>
        rpc.call(name, {
          p_upload: session.uploadId,
          p_team: targetTeamId,
          p_actor: context.actorId,
          ...extra
        });
      let alreadyThere = false;
      if (session.state === 'completing') {
        const head = await r2.head(objectKey);
        alreadyThere = Boolean(head && head.bytes === bytes);
      }
      if (!alreadyThere) {
        let uploadId = session.r2UploadId;
        if (!uploadId) {
          const opened = await r2.createMultipart(objectKey, row.contentType);
          const attached = await rpc.call('service_attach_space_upload', {
            p_upload: session.uploadId,
            p_actor: context.actorId,
            p_r2_upload_id: opened
          });
          uploadId = attached.r2UploadId ?? opened;
          if (uploadId !== opened)
            await r2.abortMultipart(objectKey, opened).catch(() => undefined);
        }
        const handle = await open(local, 'r');
        try {
          for (let number = 1; number <= partCount(bytes); number += 1) {
            const range = partRange(bytes, number);
            const body = Buffer.alloc(range.bytes);
            if (range.bytes) await handle.read(body, 0, range.bytes, range.start);
            for (let attempt = 0; ; attempt += 1) {
              try {
                await r2.uploadPart(objectKey, uploadId, number, body, hashed.partMd5s[number - 1]);
                break;
              } catch (error) {
                if (!(error instanceof R2Error) || !error.retryable || attempt >= 4) throw error;
                await new Promise(resolve => setTimeout(resolve, 1000 * 2 ** attempt));
              }
            }
          }
        } finally {
          await handle.close();
        }
        const listed = await r2.listParts(objectKey, uploadId);
        if (!listedPartsMatch(listed, hashed.partMd5s, bytes))
          throw Object.assign(new Error('parts'), { code: 'CHECKSUM_MISMATCH' });
        await call('service_mark_space_upload_completing', {
          p_content_id: hashed.contentId,
          p_object_etag: multipartObjectEtag(hashed.partMd5s)
        });
        try {
          await r2.completeMultipart(objectKey, uploadId, hashed.partMd5s);
        } catch (error) {
          // Completed by an earlier try of our own: the object is there.
          const head = await r2.head(objectKey);
          if (!head || head.bytes !== bytes) throw error;
        }
      }
      const committed = await call('service_complete_space_upload', { p_input: classified });
      materialId = committed.id;
    }
    if (!materialId) throw Object.assign(new Error('no material'), { code: 'WRONG_STATE' });
    await rpc.call('service_space_copy_bind_file', {
      p_run: runId,
      p_old: row.materialId,
      p_material: materialId,
      p_info: { md5: hashed.md5, contentId: hashed.contentId, sha256: hashed.sha256 }
    });
    return 'copied';
  } finally {
    await rm(local, { force: true });
  }
}

async function copyFiles() {
  const runId = requireUuid(args.run, '--run');
  const { rpc, url, key, host, env } = await database();
  requireWriteConsent(host);
  const status = await rpc.call('service_space_copy_status', { p_run: runId });
  if (!(status.domainsDone ?? []).includes('folders'))
    fail('Copy the folders first: copy-metadata --run … --yes');
  const rows = await listFiles(rpc, runId);
  const options = { retryFailed: args['retry-failed'] };
  const summary = summarizeFiles(rows, options);
  print(
    `Files: ${summary.total}; done ${summary.done}; to copy ${summary.copy} (${(summary.copyBytes / 1024 ** 3).toFixed(2)} GiB); failed and not retried ${summary.failed}`
  );
  let owed = rows.filter(row => fileDecision(row, options) === 'copy');
  if (args.limit) owed = owed.slice(0, Math.max(0, Number(args.limit)));
  if (dryRun) {
    for (const row of owed.slice(0, 50))
      print(`  [dry-run] ${row.bytes}\t${row.name} → ${row.targetParentId ?? 'PARENT NOT COPIED'}`);
    if (owed.length > 50) print(`  … and ${owed.length - 50} more`);
    return;
  }
  const r2 = createR2(
    hasLocalR2Keys(env) ? readR2Config(env) : { presign: createRemoteSigner({ url, key, runId }) }
  );
  const drive = createDrive({ tokens: createDriveTokens({ url, key, runId }) });
  const tmp = args.tmp
    ? path.resolve(args.tmp)
    : await mkdtemp(path.join(tmpdir(), 'soty-space-copy-'));
  await mkdir(tmp, { recursive: true });
  const context = {
    rpc,
    r2,
    drive,
    runId,
    targetTeamId: status.targetTeamId,
    actorId: status.actorId,
    tmp
  };
  const concurrency = Math.min(8, Math.max(1, Number(args.concurrency) || 4));
  let next = 0;
  let copied = 0;
  let failed = 0;
  let stop = false;
  const started = Date.now();
  async function worker() {
    while (!stop && next < owed.length) {
      const row = owed[next++];
      try {
        const outcome = await copyOne(context, row);
        copied += 1;
        print(`ok   ${copied + failed}/${owed.length} ${outcome} ${row.bytes}\t${row.name}`);
      } catch (error) {
        failed += 1;
        const code = failureCode(error);
        print(`FAIL ${copied + failed}/${owed.length} ${code}\t${row.name}`);
        await rpc
          .call('service_space_copy_file_failed', {
            p_run: runId,
            p_old: row.materialId,
            p_code: code
          })
          .catch(() => undefined);
        if (/** @type {any} */ (error)?.fatal) stop = true;
      }
    }
  }
  try {
    await Promise.all(Array.from({ length: concurrency }, worker));
  } finally {
    if (!args.tmp) await rm(tmp, { recursive: true, force: true });
  }
  print(
    `Copied ${copied}, failed ${failed} in ${Math.round((Date.now() - started) / 1000)} s${stop ? ' (stopped: quota)' : ''}`
  );
  if (failed === 0 || args['force-finish']) {
    try {
      const finished = await rpc.call('service_space_copy_finish_files', {
        p_run: runId,
        p_force: args['force-finish']
      });
      print(
        `Files domain done: ${JSON.stringify(finished)}. Next: copy-metadata --run ${runId} --yes`
      );
    } catch (error) {
      print(
        `Files are not all copied yet (${failureCode(error)}): run copy-files again, or --retry-failed / --force-finish.`
      );
    }
  } else {
    print(
      'Some files failed: run copy-files again with --retry-failed, or accept them with --force-finish.'
    );
    process.exitCode = 1;
  }
}

// verify / status --------------------------------------------------------------------------------

async function verify() {
  const runId = requireUuid(args.run, '--run');
  const { rpc } = await database();
  const value = await rpc.call('service_space_copy_verify', { p_run: runId });
  const rows = compareCounts(value);
  const problems = verifyProblems(value, rows);
  const at = new Date().toISOString();
  await mkdir(EVIDENCE, { recursive: true });
  const stamp = at.replace(/[:.]/gu, '-');
  const base = path.join(EVIDENCE, `verify-${runId.slice(0, 8)}-${stamp}`);
  await writeFile(
    `${base}.json`,
    `${JSON.stringify({ at, problems, comparison: rows, verify: value }, null, 2)}\n`
  );
  await writeFile(`${base}.md`, renderVerifyMarkdown(value, rows, problems, at));
  print(problems.length ? `Problems:\n- ${problems.join('\n- ')}` : 'Verify: OK');
  print(`Report: ${path.relative(ROOT, base)}.{json,md}`);
  if (problems.length) process.exitCode = 1;
}

async function status() {
  const runId = requireUuid(args.run, '--run');
  const { rpc } = await database();
  print(await rpc.call('service_space_copy_status', { p_run: runId }));
}

const commands = {
  estimate,
  'create-target': createTarget,
  'copy-metadata': copyMetadata,
  'copy-files': copyFiles,
  verify,
  status
};

if (!command || !Object.hasOwn(commands, command)) {
  fail(
    `Usage: node scripts/space-copy.mjs <${Object.keys(commands).join('|')}> [options] (see the header of this file)`
  );
}
try {
  await commands[/** @type {keyof typeof commands} */ (command)]();
} catch (error) {
  // Codes only: a message could carry a URL or a provider body.
  console.error(
    `space-copy ${command} failed: ${failureCode(error)}${error instanceof RpcError ? ` (${error.code})` : ''}`
  );
  process.exitCode = 1;
}
