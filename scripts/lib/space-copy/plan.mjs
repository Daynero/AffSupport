/**
 * 080: the pure decisions of scripts/space-copy.mjs — domain order, which files are still owed,
 * upload keys, what R2 must hold before a commit, the classification a commit carries, and the
 * verify comparison and report. No I/O here; tests/space-copy-script.test.ts covers it.
 */
import { partCount, partRange } from './content-id.mjs';

/** Metadata that needs no file: before copy-files. */
export const DOMAINS_BEFORE_FILES = Object.freeze([
  'members',
  'labels',
  'folders',
  'accounts',
  'tasks',
  'launch_setup'
]);
/** Metadata that points at copied files: after copy-files. */
export const DOMAINS_AFTER_FILES = Object.freeze([
  'attachments',
  'launches',
  'ranks',
  'restitch',
  'finalize'
]);

/** The same table as private.space_copy_prerequisites (held equal by a test). */
export const DOMAIN_PREREQUISITES = Object.freeze({
  members: [],
  labels: [],
  folders: [],
  launch_setup: [],
  accounts: ['labels'],
  tasks: ['members', 'labels', 'accounts'],
  attachments: ['files', 'tasks'],
  launches: ['files', 'tasks', 'accounts', 'launch_setup'],
  ranks: ['launches'],
  restitch: ['files', 'members'],
  finalize: [
    'members',
    'labels',
    'folders',
    'accounts',
    'tasks',
    'launch_setup',
    'files',
    'attachments',
    'launches',
    'ranks',
    'restitch'
  ]
});

/**
 * The domains to run now, in order: not done yet, and every prerequisite done before it (or,
 * in a real run, done by a domain earlier in this same list). A dry run changes nothing, so it
 * can only try what is runnable from what is already done.
 * @param {readonly string[]} done
 * @param {{ dryRun?: boolean, only?: string | null }} [options]
 */
export function domainsToRun(done, options = {}) {
  const finished = new Set(done);
  const order = [...DOMAINS_BEFORE_FILES, ...DOMAINS_AFTER_FILES];
  if (options.only && !order.includes(options.only))
    throw new Error(`Unknown domain ${options.only}`);
  /** @type {string[]} */
  const runnable = [];
  /** @type {{ domain: string, missing: string[] }[]} */
  const blocked = [];
  for (const domain of order) {
    if (finished.has(domain)) continue;
    if (options.only && domain !== options.only) continue;
    const missing = DOMAIN_PREREQUISITES[
      /** @type {keyof typeof DOMAIN_PREREQUISITES} */ (domain)
    ].filter(need => !finished.has(need));
    if (missing.length) {
      blocked.push({ domain, missing });
      continue;
    }
    runnable.push(domain);
    if (!options.dryRun) finished.add(domain);
  }
  return { runnable, blocked };
}

/** The upload idempotency key of one file's attempt (service_admit_space_upload's pattern). */
export function uploadKey(
  /** @type {string} */ runId,
  /** @type {string} */ oldId,
  /** @type {number} */ attempt
) {
  const key = `space-copy:${runId}:${oldId}:${attempt}`;
  if (!/^[A-Za-z0-9_:-]{16,200}$/u.test(key)) throw new Error('Invalid upload key');
  return key;
}

/**
 * Whether a file from service_space_copy_files is still owed. `copying` is an interrupted
 * attempt and is resumed; `failed` is retried only when asked.
 * @param {{ state?: string | null }} row
 * @param {{ retryFailed?: boolean }} [options]
 */
export function fileDecision(row, options = {}) {
  if (row.state === 'copied') return 'done';
  if (row.state === 'failed' && !options.retryFailed) return 'failed';
  return 'copy';
}

/** @param {readonly { state?: string | null, bytes?: string | number | null }[]} rows */
export function summarizeFiles(rows, options = {}) {
  const summary = { total: rows.length, done: 0, copy: 0, failed: 0, copyBytes: 0 };
  for (const row of rows) {
    const decision = fileDecision(row, options);
    summary[decision] += 1;
    if (decision === 'copy') summary.copyBytes += Number(row.bytes ?? 0);
  }
  return summary;
}

/**
 * What R2 lists must be exactly the parts we sent: every part, in order, canonical sizes,
 * the same MD5s (space-storage/uploads.ts verifyListedParts, with our own MD5s as the truth).
 * @param {readonly { partNumber: number, etag: string, bytes: number }[]} listed
 * @param {readonly string[]} partMd5s
 * @param {number} totalBytes
 */
export function listedPartsMatch(listed, partMd5s, totalBytes) {
  if (listed.length !== partCount(totalBytes) || listed.length !== partMd5s.length) return false;
  return listed.every(
    (part, index) =>
      part.partNumber === index + 1 &&
      part.bytes === partRange(totalBytes, index + 1).bytes &&
      part.etag === partMd5s[index]
  );
}

const CATEGORIES = new Set(['video', 'image', 'archive', 'transcript', 'landing', 'other']);

/**
 * The classification a commit carries: the old row's own category when it has a valid one,
 * else one from the MIME type. classificationSource is 'mime' either way.
 * @param {{ category?: string | null, contentType: string, fileExtension?: string | null }} row
 */
export function classification(row) {
  const category =
    row.category && CATEGORIES.has(row.category)
      ? row.category
      : row.contentType.startsWith('video/')
        ? 'video'
        : row.contentType.startsWith('image/')
          ? 'image'
          : row.contentType === 'application/zip'
            ? 'archive'
            : 'other';
  return {
    category,
    classificationSource: 'mime',
    fileExtension:
      row.fileExtension && /^[a-z0-9][a-z0-9._+-]{0,31}$/u.test(row.fileExtension)
        ? row.fileExtension
        : null
  };
}

/** A database or provider failure → one short code for the map (never a message). */
export function failureCode(/** @type {unknown} */ error) {
  const text =
    error instanceof Error
      ? `${/** @type {any} */ (error).code ?? ''} ${error.message}`
      : String(error);
  const known =
    /\b(STORAGE_QUOTA_EXCEEDED|UPLOAD_EXPIRED|CHECKSUM_MISMATCH|STORAGE_UNAVAILABLE|NOT_FOUND|PERMISSION_DENIED|R2_PILOT_REQUIRED|WRONG_STATE|INVALID_INPUT|DRIVE_NOT_FOUND|DRIVE_FORBIDDEN|DRIVE_UNAVAILABLE|SIZE_MISMATCH|NEEDS_REAUTH|NETWORK)\b/u.exec(
      text
    );
  return known?.[1] ?? 'COPY_FAILED';
}

// Verify -------------------------------------------------------------------------------------

/** Tables whose target count must equal the source count. */
const EQUAL = [
  'team_members_all',
  'team_labels',
  'removed_labels',
  'team_tasks',
  'team_task_label_links',
  'team_task_agents',
  'team_agent_runs',
  'team_agent_labels',
  'team_accounts',
  'team_accounts_archived',
  'team_account_agents',
  'team_account_agents_archived',
  'team_account_two_factor',
  'team_agent_placements',
  'team_account_parent_history',
  'team_account_lifecycle_events',
  'team_agent_finance_values',
  'team_agent_finance_values_sum_cents',
  'team_agent_finance_events',
  'team_agent_transfer_events',
  'team_agent_finance_legacy',
  'team_account_preferences',
  'team_launch_offers',
  'team_launch_buyers',
  'team_launch_defaults',
  'team_launch_offer_defaults',
  'launch_name_templates',
  'team_launches',
  'team_launch_revisions',
  'team_launch_campaigns',
  'team_launch_assignments',
  'team_launch_assignment_events',
  'team_share_preferences',
  'team_launch_member_preferences',
  'team_restitch_defaults',
  'team_member_restitch_preferences'
];
/** Tables where the copy may hold fewer rows (what they point at was not copied). */
const AT_MOST = [
  'team_creative_ranks',
  'team_creative_launch_events',
  'team_restitch_sources',
  'team_material_label_links',
  'team_launch_generation_steps'
];

/**
 * Source against target, row by row, with what each should be.
 * @param {{ source: Record<string, number>, target: Record<string, number>,
 *   domains?: Record<string, Record<string, number>> | null,
 *   files: { copied: number } }} verify
 */
export function compareCounts(verify) {
  const { source, target } = verify;
  /** @type {{ table: string, source: number, target: number, expected: string, ok: boolean }[]} */
  const rows = [];
  const num = (/** @type {unknown} */ value) => Number(value ?? 0);
  for (const table of EQUAL)
    rows.push({
      table,
      source: num(source[table]),
      target: num(target[table]),
      expected: '=',
      ok: num(source[table]) === num(target[table])
    });
  for (const table of AT_MOST)
    rows.push({
      table,
      source: num(source[table]),
      target: num(target[table]),
      expected: '<=',
      ok: num(target[table]) <= num(source[table])
    });
  const notCopied = num(verify.domains?.attachments?.attachments_not_copied);
  rows.push({
    table: 'team_task_attachments',
    source: num(source.team_task_attachments),
    target: num(target.team_task_attachments),
    expected: `= source - ${notCopied}`,
    ok: num(target.team_task_attachments) === num(source.team_task_attachments) - notCopied
  });
  rows.push({
    table: 'team_launch_generations',
    source: num(source.team_launch_generations),
    target: num(target.team_launch_generations),
    expected: `= finished (${num(source.team_launch_generations_finished)})`,
    ok: num(target.team_launch_generations) === num(source.team_launch_generations_finished)
  });
  rows.push({
    table: 'files_active',
    source: num(source.files_active),
    target: num(target.files_active),
    expected: `= copied (${num(verify.files.copied)})`,
    ok: num(target.files_active) === num(verify.files.copied)
  });
  rows.push({
    table: 'team_members_active',
    source: num(source.team_members_active),
    target: num(target.team_members_active),
    expected: '=',
    ok: num(source.team_members_active) === num(target.team_members_active)
  });
  return rows;
}

/**
 * @param {any} verify service_space_copy_verify's answer
 * @param {ReturnType<typeof compareCounts>} rows
 */
export function verifyProblems(verify, rows) {
  /** @type {string[]} */
  const problems = rows
    .filter(row => !row.ok)
    .map(
      row => `${row.table}: source ${row.source}, target ${row.target}, expected ${row.expected}`
    );
  const files = verify.files ?? {};
  if (Number(files.failed ?? 0) > 0) problems.push(`${files.failed} file(s) failed`);
  if (Number(files.notStarted ?? 0) > 0) problems.push(`${files.notStarted} file(s) not started`);
  if ((files.md5Mismatches ?? []).length)
    problems.push(`${files.md5Mismatches.length} MD5 mismatch(es) against Drive`);
  if ((files.sizeMismatches ?? []).length)
    problems.push(`${files.sizeMismatches.length} size mismatch(es)`);
  if (
    BigInt(files.copiedBytes ?? '0') !== BigInt(verify.storage?.objectBytes ?? '0') &&
    Number(files.copied ?? 0) > 0
  ) {
    // Same content twice in the space is stored once, so objects may hold less than files.
    if (BigInt(verify.storage?.objectBytes ?? '0') > BigInt(files.copiedBytes ?? '0'))
      problems.push('the space holds more object bytes than the copied files');
  }
  if (BigInt(verify.storage?.usageBytes ?? '0') > BigInt(verify.storage?.capacityBytes ?? '0'))
    problems.push('usage is over the capacity');
  if (Number(verify.launchesNamingUncopiedMaterials ?? 0) > 0)
    problems.push(
      `${verify.launchesNamingUncopiedMaterials} launch(es) still name a file that was not copied`
    );
  if (verify.sourceUntouched?.storageBackend !== 'drive')
    problems.push('the old space is no longer a Drive space');
  return problems;
}

const cell = (/** @type {unknown} */ value) =>
  String(value ?? '')
    .replace(/\|/gu, '\\|')
    .replace(/\n/gu, ' ');

/**
 * The verify report as Markdown (no secrets: ids, counts, names of the old space's files).
 * @param {any} verify
 * @param {ReturnType<typeof compareCounts>} rows
 * @param {string[]} problems
 * @param {string} at ISO time
 */
export function renderVerifyMarkdown(verify, rows, problems, at) {
  const run = verify.run ?? {};
  const files = verify.files ?? {};
  const storage = verify.storage ?? {};
  const lines = [
    `# Space copy verify — ${at}`,
    '',
    `- Run: \`${run.runId}\``,
    `- Source (Drive): \`${run.sourceTeamId}\` → target (R2): \`${run.targetTeamId}\` «${cell(run.targetName)}»`,
    `- Domains done: ${(run.domainsDone ?? []).join(', ') || '—'}`,
    `- Result: ${problems.length ? `**${problems.length} problem(s)**` : '**OK**'}`,
    '',
    '## Files',
    '',
    `| planned | copied | failed | not started | planned bytes | copied bytes |`,
    `|---|---|---|---|---|---|`,
    `| ${files.planned} | ${files.copied} | ${files.failed} | ${files.notStarted} | ${files.plannedBytes} | ${files.copiedBytes} |`,
    '',
    '## Storage of the new space',
    '',
    `- Objects: ${storage.objects}, bytes ${storage.objectBytes}; usage ${storage.usageBytes} of ${storage.capacityBytes}`,
    `- Usage by category: ${cell(JSON.stringify(storage.usage ?? {}))}`,
    `- Derivative jobs: ${cell(JSON.stringify(storage.derivativeJobs ?? {}))}`,
    '',
    '## Tables',
    '',
    '| table | source | target | expected | ok |',
    '|---|---|---|---|---|',
    ...rows.map(
      row =>
        `| ${row.table} | ${row.source} | ${row.target} | ${cell(row.expected)} | ${row.ok ? 'yes' : '**no**'} |`
    ),
    ''
  ];
  if (problems.length)
    lines.push('## Problems', '', ...problems.map(problem => `- ${cell(problem)}`), '');
  const listed = [
    ['Failed files', files.failures ?? []],
    ['MD5 mismatches', files.md5Mismatches ?? []],
    ['Size mismatches', files.sizeMismatches ?? []]
  ];
  for (const [title, items] of listed) {
    if (!items.length) continue;
    lines.push(
      `## ${title}`,
      '',
      ...items.map(
        (/** @type {any} */ item) =>
          `- \`${item.materialId}\` ${cell(item.name)} ${cell(item.code ?? item.driveMd5 ?? item.sourceBytes ?? '')}`
      ),
      ''
    );
  }
  if ((verify.membersNotPilots ?? []).length)
    lines.push(
      '## Members who are not R2 pilots (cannot open the new space yet)',
      '',
      ...verify.membersNotPilots.map((/** @type {string} */ id) => `- \`${id}\``),
      ''
    );
  return `${lines.join('\n')}\n`;
}

/** One-screen text of an estimate. @param {any} estimate */
export function renderEstimate(estimate) {
  const gib = (/** @type {unknown} */ bytes) =>
    `${(Number(bytes ?? 0) / 1024 ** 3).toFixed(2)} GiB`;
  const pilot = estimate.ownerPilot ?? {};
  const lines = [
    `Source «${estimate.source?.name}» (${estimate.source?.teamId}), owner ${estimate.source?.ownerId}`,
    `Connection ${estimate.connection?.id ?? '—'} state ${estimate.connection?.state ?? '—'}; other connections ${estimate.otherConnections}, their rows ${estimate.materialsOfOtherConnections}`,
    `Copy: ${estimate.copyFiles} files, ${gib(estimate.copyBytes)} (${estimate.copyBytes} bytes), ${estimate.copyFolders} folders`,
    `Largest: ${estimate.largestFile?.name ?? '—'} ${gib(estimate.largestFile?.bytes)}`,
    `Files without a Drive MD5: ${estimate.filesWithoutMd5}`,
    `Owner R2 pilot: ${pilot.isPilot ? 'yes' : 'NO'}, capacity ${gib(pilot.maxSpaceBytes)} → ${pilot.fits ? 'fits' : 'DOES NOT FIT'}`,
    `Members who are not R2 pilots: ${(estimate.membersNotPilots ?? []).length}`,
    `Skipped (listed): ${(estimate.skipped ?? []).length}; under skipped folders: ${estimate.skippedUnderSkippedFolders}`,
    'Plan:',
    ...Object.entries(estimate.plan ?? {})
      .sort(([a], [b]) => a.localeCompare(b))
      .map(
        ([key, value]) =>
          `  ${key}: ${/** @type {any} */ (value).count} (${gib(/** @type {any} */ (value).bytes)})`
      ),
    `Existing runs: ${(estimate.runs ?? []).length}`
  ];
  return lines.join('\n');
}
