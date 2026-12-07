/**
 * Feature 051 operations: record a candidate on `next`, promote exactly those
 * bytes, roll production back, cancel a candidate, adopt what production serves
 * today, and say where everything stands.
 *
 * Nothing here rebuilds. Every bundle that reaches an origin comes from the
 * channel archive, is proven to still hash to its name, carries a signed
 * manifest that verifies, and is read back from the live origin before the state
 * says it is there. Writes to production happen only with `confirm`.
 */
import { spawnSync } from 'node:child_process';
import { readdir, readFile, stat } from 'node:fs/promises';
import path from 'node:path';
import { acquireWebReleaseLock } from '../web-only-lock.mjs';
import { readNativeUpdateQualification } from '../native-update-qualification.mjs';
import { liveIdentity } from './live.mjs';
import {
  appendHistory,
  archiveBundle,
  archivedBundle,
  ChannelError,
  channelDirectory,
  describeBundle,
  INDEX_PATH,
  MANIFEST_PATH,
  PREVIOUS_KEPT,
  pruneBundles,
  readState,
  sha256,
  verifiedManifest,
  writeState
} from './state.mjs';
import { readWebFile } from '../../release-web-meta.mjs';

export const WRANGLER = 'wrangler@4.112.0';
export const PRODUCTION_BRANCH = 'main';

/**
 * The default uploader: the pinned wrangler, no shell, output to the terminal.
 *
 * @param {{directory: string, project: string, branch: string, commitHash?: string | null, cwd?: string}} upload
 */
export function wranglerUpload({ directory, project, branch, commitHash = null, cwd = undefined }) {
  return spawnSync(
    'npx',
    [
      '--yes',
      WRANGLER,
      'pages',
      'deploy',
      directory,
      '--project-name',
      project,
      '--branch',
      branch,
      ...(commitHash ? ['--commit-hash', commitHash] : [])
    ],
    { shell: false, stdio: 'inherit', cwd }
  );
}

/** The default post-promotion smoke: the same live smoke the runner uses. */
export function liveSmoke({ root, channel }) {
  const result = spawnSync(
    process.execPath,
    // The channel already proved the manifest byte for byte; the checkout this
    // runs from may be on another commit, so only the served copy is judged.
    [
      'scripts/verify-live-smoke.mjs',
      '--served-only',
      ...(channel === 'next' ? ['--channel=next'] : [])
    ],
    { cwd: root, shell: false, stdio: 'inherit' }
  );
  return { ok: result.status === 0 };
}

/**
 * @param {{
 *   root?: string, dir?: string, binding: any, env?: NodeJS.ProcessEnv,
 *   upload?: typeof wranglerUpload, fetcher?: typeof fetch, now?: () => string,
 *   sleep?: (ms: number) => Promise<void>, smoke?: typeof liveSmoke,
 *   publicKeySpki?: string, liveAttempts?: number, liveDelayMs?: number,
 *   nativeUpdateQualification?: string
 * }} options
 */
export async function channelContext(options) {
  const root = options.root ?? process.cwd();
  const binding = options.binding;
  if (!binding?.previewSiteOrigin || !binding?.previewBranch)
    throw new ChannelError(
      'CHANNEL_UNSUPPORTED_TARGET',
      `${binding?.bindingId ?? 'this target'} has no preview address`
    );
  return {
    root,
    binding,
    dir: options.dir ?? (await channelDirectory(root, options.env)),
    upload: options.upload ?? wranglerUpload,
    fetcher: options.fetcher ?? fetch,
    now: options.now ?? (() => new Date().toISOString()),
    sleep: options.sleep ?? (ms => new Promise(resolve => setTimeout(resolve, ms))),
    smoke: options.smoke ?? liveSmoke,
    publicKeySpki: options.publicKeySpki,
    liveAttempts: options.liveAttempts ?? 36,
    liveDelayMs: options.liveDelayMs ?? 5000,
    nativeUpdateQualification: options.nativeUpdateQualification ?? null
  };
}

/**
 * Owner decision 2026-11-16: next may carry a build whose native updater was
 * enabled with its qualification deferred (`SOTY_NATIVE_UPDATES=
 * qualification-deferred-until-promote`). Production may not. A candidate whose
 * signed manifest advertises native updates is promoted only with a valid
 * qualification record for the exact source revision those descriptors name --
 * the revision the shipped Mac binaries were built from, which a later web-only
 * build on top does not change. The manifest, not a mutable flag, decides, so a
 * lost or edited channel record cannot let an unqualified updater through.
 *
 * @param {string} directory archived bundle
 * @param {string | null} file qualification record path
 * @param {string} [publicKeySpki]
 * @param {string[]} [search] directories to look in when no file is named
 * @returns {Promise<{sourceSha: string, recordSha256: string} | null>}
 */
export async function nativeUpdatePromotionGate(directory, file, publicKeySpki, search = []) {
  const manifest = verifiedManifest(await readWebFile(directory, MANIFEST_PATH), publicKeySpki);
  const descriptors = Object.values(manifest.nativeUpdates ?? {});
  if (descriptors.length === 0) return null;
  const sources = new Set(descriptors.map(candidate => candidate.sourceRevision));
  if (sources.size !== 1)
    throw new ChannelError(
      'CHANNEL_NATIVE_UPDATE_INVALID',
      'native update descriptors name different source revisions'
    );
  const [sourceSha] = sources;
  // A run that shipped the updater with a record froze it beside the runner;
  // promote finds it there, so nobody has to remember the flag.
  if (!file && search.length) {
    const { findQualificationRecord } = await import('../release/native-updates-plan.mjs');
    file = await findQualificationRecord(search, sourceSha, readNativeUpdateQualification);
  }
  if (!file)
    throw new ChannelError(
      'CHANNEL_NATIVE_UPDATE_QUALIFICATION_REQUIRED',
      `${manifest.version} ships the native macOS updater; promote it with --native-update-qualification=<record> for source ${sourceSha}`
    );
  let bytes;
  try {
    bytes = await readFile(file);
    await readNativeUpdateQualification(file, sourceSha);
  } catch (error) {
    throw new ChannelError(
      'CHANNEL_NATIVE_UPDATE_QUALIFICATION_REQUIRED',
      `the qualification record does not qualify source ${sourceSha} (${error instanceof Error ? error.message : 'unreadable'})`
    );
  }
  return { sourceSha, recordSha256: sha256(bytes) };
}

/** @param {any} ctx @param {'next'|'production'} channel */
function originOf(ctx, channel) {
  return channel === 'next' ? ctx.binding.previewSiteOrigin : ctx.binding.siteOrigin;
}

/** @param {any} ctx @param {'next'|'production'} channel */
function branchOf(ctx, channel) {
  return channel === 'next' ? ctx.binding.previewBranch : PRODUCTION_BRANCH;
}

/** Live bytes compared with a record; `null` when the origin is unreachable. */
async function liveMatches(ctx, channel, record) {
  try {
    const live = await liveIdentity(originOf(ctx, channel), ctx.fetcher);
    return (
      sha256(live.index) === record.indexDigest && sha256(live.manifest) === record.manifestDigest
    );
  } catch (error) {
    if (error instanceof ChannelError && error.code === 'CHANNEL_LIVE_UNREACHABLE') return null;
    throw error;
  }
}

/** Waits for Cloudflare to serve the record's bytes at an origin. */
async function waitForLive(ctx, channel, record) {
  for (let attempt = 0; attempt < ctx.liveAttempts; attempt += 1) {
    if (await liveMatches(ctx, channel, record)) return true;
    if (attempt < ctx.liveAttempts - 1) await ctx.sleep(ctx.liveDelayMs);
  }
  return false;
}

/**
 * Uploads an archived bundle to one channel and proves it is being served.
 * Failure after the upload started is `uncertain`: the provider may have
 * accepted it, so the caller reports rather than guesses.
 */
async function deployArchived(ctx, channel, record) {
  const directory = await archivedBundle(ctx.dir, record);
  // The bundle that leaves must still be the one that was described.
  const described = await describeBundle(directory, { publicKeySpki: ctx.publicKeySpki });
  if (
    described.indexDigest !== record.indexDigest ||
    described.manifestDigest !== record.manifestDigest
  )
    throw new ChannelError(
      'CHANNEL_ARCHIVE_CHANGED',
      'archived bundle no longer matches its record'
    );
  const result = await ctx.upload({
    directory,
    project: ctx.binding.cloudflareProject,
    branch: branchOf(ctx, channel)
  });
  if (result?.status !== 0)
    throw new ChannelError(
      'CHANNEL_DEPLOY_FAILED',
      `upload to ${originOf(ctx, channel)} did not confirm success; nothing was recorded`
    );
  if (!(await waitForLive(ctx, channel, record)))
    throw new ChannelError(
      'CHANNEL_LIVE_MISMATCH',
      `${originOf(ctx, channel)} does not serve ${record.version} yet; run status again in a minute`
    );
}

async function withLock(ctx, owner, work) {
  const lock = await acquireWebReleaseLock({ root: ctx.root, owner });
  try {
    return await work(lock);
  } finally {
    await lock.release();
  }
}

/**
 * Called by deploy-web after a successful upload to `next`.
 *
 * @param {any} options
 * @param {{directory: string, sourceSha: string, manifestSha?: string|null, kind: 'full'|'web-only'}} build
 */
export async function recordNextPublication(options, build) {
  const ctx = await channelContext(options);
  const described = await describeBundle(build.directory, { publicKeySpki: ctx.publicKeySpki });
  await archiveBundle(ctx.dir, build.directory, described.outputDigest);
  const state = await readState(ctx.dir);
  const record = {
    ...described,
    sourceSha: build.sourceSha,
    manifestSha: build.manifestSha ?? null,
    deployedAt: ctx.now(),
    kind: build.kind
  };
  const previous = state.next?.status === 'testing' ? state.next : null;
  state.next = {
    status: 'testing',
    build: record,
    builds: previous ? previous.builds + 1 : 1,
    startedAt: previous ? previous.startedAt : record.deployedAt
  };
  await writeState(ctx.dir, state);
  await appendHistory(ctx.dir, { op: 'publish', at: record.deployedAt, to: record, result: 'ok' });
  await pruneBundles(ctx.dir, state);
  return state;
}

/** How long a quick publication waits to see its bytes served: seconds, not minutes. */
export const QUICK_LIVE_ATTEMPTS = 6;

/**
 * The one way web bytes reach a Cloudflare Pages origin.
 *
 * Release 1.8.1 stopped at promote because production served a bundle the
 * channel had never seen: web fixes had gone out through paths that uploaded
 * and recorded nothing, so neither promote nor adopt-live could tell what
 * production was. Every publisher now comes through here, and every upload
 * leaves the bundle in the channel archive and a line in its history:
 *
 * - `full` / `web-only` on next: the release candidate (`state.next`), as
 *   deploy-web always recorded it.
 * - `next-quick` on next: archived and in history, but deliberately not a
 *   candidate -- next:quick keeps promote closed until a full release, and
 *   recording it as `state.next` would open it.
 * - `prod-hotfix` on production: the emergency web fix stays one command, and
 *   becomes production in the channel, the build it replaced moving to
 *   `previous` so rollback returns to it.
 *
 * The record is written once the provider accepted the upload, whether or not
 * the origin already serves it: the bytes are on their way, and a record that
 * waited for the CDN would be the drift this exists to prevent. `live` in the
 * result says whether they were seen. The caller holds the web release lock.
 *
 * @param {any} options channel options (root, binding, ...)
 * @param {{
 *   channel: 'next' | 'production', directory: string, sourceSha: string | null,
 *   manifestSha?: string | null, kind: 'full' | 'web-only' | 'next-quick' | 'prod-hotfix',
 *   commitHash?: string | null, cwd?: string
 * }} build
 * @returns {Promise<{record: object | null, live: boolean | null, recorded: boolean, warning?: string}>}
 */
export async function publishWeb(options, build) {
  const ctx = await channelContext(options);
  const quick = build.kind === 'next-quick';
  if ((build.kind === 'prod-hotfix') !== (build.channel === 'production'))
    throw new ChannelError(
      'CHANNEL_PUBLISH_INVALID',
      `${build.kind} does not go to ${build.channel}`
    );
  let described = null;
  try {
    described = await describeBundle(build.directory, { publicKeySpki: ctx.publicKeySpki });
  } catch (error) {
    // A quick build whose manifest the channel cannot read still publishes, as
    // it did before the channel knew about it; anything bound for a record does not.
    if (!quick) throw error;
  }
  const at = ctx.now();
  /** @type {any} a BuildRecord, or a quick one that never enters the state */
  const record = described && {
    ...described,
    sourceSha: build.sourceSha,
    manifestSha: build.manifestSha ?? null,
    deployedAt: at,
    kind: build.kind
  };
  // The bytes that leave are the archived copy, so the archive is what was served.
  const directory = described
    ? await archiveBundle(ctx.dir, build.directory, described.outputDigest)
    : build.directory;
  const result = await ctx.upload({
    directory,
    project: ctx.binding.cloudflareProject,
    branch: branchOf(ctx, build.channel),
    commitHash: build.commitHash ?? null,
    cwd: build.cwd
  });
  if (result?.status !== 0) {
    await appendHistory(ctx.dir, {
      op: 'publish',
      at,
      channel: build.channel,
      kind: build.kind,
      result: 'failed',
      ...(record ? { to: record } : {})
    });
    throw new ChannelError(
      'CHANNEL_DEPLOY_FAILED',
      `upload to ${originOf(ctx, build.channel)} did not confirm success; nothing was recorded`
    );
  }
  if (!record) {
    await appendHistory(ctx.dir, {
      op: 'publish',
      at,
      channel: build.channel,
      kind: build.kind,
      result: 'unrecorded'
    });
    return {
      record: null,
      live: null,
      recorded: false,
      warning: 'the bundle has no readable signed manifest; published without a channel record'
    };
  }
  const state = await readState(ctx.dir);
  if (build.kind === 'prod-hotfix') {
    if (state.production && state.production.outputDigest !== record.outputDigest)
      state.previous = [state.production, ...state.previous].slice(0, PREVIOUS_KEPT);
    state.production = record;
  } else if (!quick) {
    const previous = state.next?.status === 'testing' ? state.next : null;
    state.next = {
      status: 'testing',
      build: record,
      builds: previous ? previous.builds + 1 : 1,
      startedAt: previous ? previous.startedAt : record.deployedAt
    };
  }
  if (!quick) await writeState(ctx.dir, state);
  await appendHistory(ctx.dir, {
    op: build.kind === 'prod-hotfix' ? 'hotfix' : 'publish',
    at,
    channel: build.channel,
    to: record,
    result: 'ok'
  });
  await pruneBundles(ctx.dir, state);
  const live = await waitForLive(
    quick ? { ...ctx, liveAttempts: Math.min(ctx.liveAttempts, QUICK_LIVE_ATTEMPTS) } : ctx,
    build.channel,
    record
  );
  return {
    record,
    live,
    recorded: true,
    ...(live
      ? {}
      : {
          warning: `${originOf(ctx, build.channel)} does not serve the new bundle yet; check release:channel status in a minute`
        })
  };
}

/**
 * The emergency web fix: straight to production, recorded.
 *
 * Kept one command on purpose -- a broken site cannot wait for next and a full
 * release -- but it goes through {@link publishWeb}, so production after it is
 * what the channel says, and rollback returns to what it replaced.
 *
 * @param {any} options
 * @param {{confirm?: boolean, directory: string, sourceSha: string | null}} flags
 */
export async function hotfix(options, { confirm = false, directory, sourceSha }) {
  const ctx = await channelContext(options);
  const described = await describeBundle(directory, { publicKeySpki: ctx.publicKeySpki });
  const state = await readState(ctx.dir);
  const plan = {
    from: state.production,
    to: { ...described, sourceSha },
    summary: `Викласти ${described.version} (збірка ${described.buildId}) просто на ${ctx.binding.siteOrigin}, повз next`
  };
  if (!confirm) return { confirmed: false, ...plan, state };
  return withLock(ctx, 'release-channel-hotfix', async () => {
    const published = await publishWeb(
      { ...options, dir: ctx.dir },
      { channel: 'production', directory, sourceSha, kind: 'prod-hotfix' }
    );
    const smoke = await ctx.smoke({ root: ctx.root, channel: 'production' });
    return { confirmed: true, ...plan, ...published, smoke, state: await readState(ctx.dir) };
  });
}

/** @param {any} options @param {{confirm?: boolean}} [flags] */
export async function promote(options, { confirm = false } = {}) {
  const ctx = await channelContext(options);
  const run = async () => {
    const state = await readState(ctx.dir);
    if (state.next?.status !== 'testing')
      throw new ChannelError('CHANNEL_NO_CANDIDATE', 'nothing is being tested on next');
    const candidate = state.next.build;
    const candidateDirectory = await archivedBundle(ctx.dir, candidate);
    const onNext = await liveMatches(ctx, 'next', candidate);
    if (onNext === null)
      throw new ChannelError('CHANNEL_LIVE_UNREACHABLE', `${originOf(ctx, 'next')} did not answer`);
    if (!onNext)
      throw new ChannelError(
        'CHANNEL_NEXT_DRIFTED',
        'next no longer serves the recorded candidate; publish it again before promoting'
      );
    // The build a rollback returns to must be what production serves now. A
    // release shipped some other way (before 051, or by hand) leaves the record
    // stale, and promoting over it would make "rollback" restore the wrong bytes.
    if (state.production && (await liveMatches(ctx, 'production', state.production)) !== true)
      throw new ChannelError(
        'CHANNEL_PRODUCTION_DRIFTED',
        `${ctx.binding.siteOrigin} does not serve the recorded production ${state.production.version}; run adopt-live --confirm first`
      );
    // Checked before the dry run answers, so the owner learns it before --confirm.
    const nativeUpdates = await nativeUpdatePromotionGate(
      candidateDirectory,
      ctx.nativeUpdateQualification,
      ctx.publicKeySpki,
      [path.join(path.dirname(ctx.dir), 'native-update-qualification')]
    );
    const plan = {
      from: state.production,
      to: candidate,
      nativeUpdates,
      summary: `Розкатати ${candidate.version} (збірка ${candidate.buildId}) на ${ctx.binding.siteOrigin}`
    };
    if (!confirm) return { confirmed: false, ...plan, state };
    const at = ctx.now();
    try {
      await deployArchived(ctx, 'production', candidate);
    } catch (error) {
      await appendHistory(ctx.dir, {
        op: 'promote',
        at,
        to: candidate,
        result:
          error instanceof ChannelError && error.code === 'CHANNEL_DEPLOY_FAILED'
            ? 'failed'
            : 'uncertain',
        code: /** @type {any} */ (error).code ?? null
      });
      throw error;
    }
    const promoted = { ...candidate, deployedAt: at };
    if (state.production && state.production.outputDigest !== promoted.outputDigest)
      state.previous = [state.production, ...state.previous].slice(0, PREVIOUS_KEPT);
    state.production = promoted;
    state.next = { ...state.next, status: 'promoted' };
    await writeState(ctx.dir, state);
    await appendHistory(ctx.dir, {
      op: 'promote',
      at,
      from: plan.from,
      to: promoted,
      ...(nativeUpdates ? { nativeUpdateQualification: nativeUpdates } : {}),
      result: 'ok'
    });
    await pruneBundles(ctx.dir, state);
    const smoke = await ctx.smoke({ root: ctx.root, channel: 'production' });
    return { confirmed: true, ...plan, state, smoke };
  };
  return confirm ? withLock(ctx, 'release-channel-promote', run) : run();
}

/** @param {any} options @param {{confirm?: boolean}} [flags] */
export async function rollback(options, { confirm = false } = {}) {
  const ctx = await channelContext(options);
  const run = async () => {
    const state = await readState(ctx.dir);
    const target = state.previous[0];
    if (!state.production || !target)
      throw new ChannelError(
        'CHANNEL_NO_PREVIOUS',
        'there is no earlier production build recorded to return to'
      );
    await archivedBundle(ctx.dir, target);
    const plan = {
      from: state.production,
      to: target,
      summary: `Повернути ${ctx.binding.siteOrigin} з ${state.production.version} на ${target.version}`
    };
    if (!confirm) return { confirmed: false, ...plan, state };
    const at = ctx.now();
    try {
      await deployArchived(ctx, 'production', target);
    } catch (error) {
      await appendHistory(ctx.dir, {
        op: 'rollback',
        at,
        to: target,
        result:
          /** @type {any} */ (error).code === 'CHANNEL_DEPLOY_FAILED' ? 'failed' : 'uncertain',
        code: /** @type {any} */ (error).code ?? null
      });
      throw error;
    }
    const from = state.production;
    state.production = { ...target, deployedAt: at };
    state.previous = state.previous.slice(1);
    await writeState(ctx.dir, state);
    await appendHistory(ctx.dir, { op: 'rollback', at, from, to: state.production, result: 'ok' });
    const smoke = await ctx.smoke({ root: ctx.root, channel: 'production' });
    return { confirmed: true, ...plan, state, smoke };
  };
  return confirm ? withLock(ctx, 'release-channel-rollback', run) : run();
}

/** @param {any} options @param {{confirm?: boolean}} [flags] */
export async function cancel(options, { confirm = false } = {}) {
  const ctx = await channelContext(options);
  const run = async () => {
    const state = await readState(ctx.dir);
    if (state.next?.status !== 'testing')
      throw new ChannelError('CHANNEL_NO_CANDIDATE', 'nothing is being tested on next');
    if (!state.production)
      throw new ChannelError(
        'CHANNEL_NO_PRODUCTION',
        'production is not recorded yet; run adopt-live first so next has something to return to'
      );
    await archivedBundle(ctx.dir, state.production);
    const plan = {
      from: state.next.build,
      to: state.production,
      summary: `Скасувати ${state.next.build.version} і показати на ${ctx.binding.previewSiteOrigin} поточний прод ${state.production.version}`
    };
    if (!confirm) return { confirmed: false, ...plan, state };
    const at = ctx.now();
    await deployArchived(ctx, 'next', state.production);
    state.next = { ...state.next, status: 'cancelled' };
    await writeState(ctx.dir, state);
    await appendHistory(ctx.dir, { op: 'cancel', at, from: plan.from, to: plan.to, result: 'ok' });
    return { confirmed: true, ...plan, state };
  };
  return confirm ? withLock(ctx, 'release-channel-cancel', run) : run();
}

/**
 * Finds, among bundles archived anywhere on this machine, the one production is
 * serving right now, and records it as production. This is how the first
 * promotion gets something to roll back to.
 *
 * @param {any} options @param {{confirm?: boolean, search?: string[]}} [flags]
 */
export async function adoptLive(options, { confirm = false, search = [] } = {}) {
  const ctx = await channelContext(options);
  const live = await liveIdentity(ctx.binding.siteOrigin, ctx.fetcher);
  const wantIndex = sha256(live.index);
  const wantManifest = sha256(live.manifest);
  const candidates = [];
  for (const root of search) {
    if (
      await stat(path.join(root, INDEX_PATH)).then(
        () => true,
        () => false
      )
    ) {
      candidates.push(root);
      continue;
    }
    const entries = await readdir(root).catch(() => []);
    for (const name of entries) {
      const directory = path.join(root, name);
      if (
        !(await stat(directory).then(
          info => info.isDirectory(),
          () => false
        ))
      )
        continue;
      candidates.push(directory);
    }
  }
  for (const directory of candidates) {
    let index;
    let manifest;
    try {
      index = await readWebFile(directory, INDEX_PATH, 2 * 1024 * 1024);
      manifest = await readWebFile(directory, MANIFEST_PATH);
    } catch {
      continue;
    }
    if (sha256(index) !== wantIndex || sha256(manifest) !== wantManifest) continue;
    const described = await describeBundle(directory, { publicKeySpki: ctx.publicKeySpki });
    const record = {
      ...described,
      sourceSha: null,
      manifestSha: null,
      deployedAt: ctx.now(),
      kind: /** @type {const} */ ('adopted')
    };
    if (!confirm) return { confirmed: false, found: directory, record };
    return withLock(ctx, 'release-channel-adopt', async () => {
      await archiveBundle(ctx.dir, directory, record.outputDigest);
      const state = await readState(ctx.dir);
      if (state.production && state.production.outputDigest !== record.outputDigest)
        state.previous = [state.production, ...state.previous].slice(0, PREVIOUS_KEPT);
      state.production = record;
      await writeState(ctx.dir, state);
      await appendHistory(ctx.dir, {
        op: 'adopt',
        at: record.deployedAt,
        to: record,
        result: 'ok'
      });
      return { confirmed: true, found: directory, record, state };
    });
  }
  throw new ChannelError(
    'CHANNEL_LIVE_UNMATCHED',
    `none of ${candidates.length} archived bundles is what ${ctx.binding.siteOrigin} serves`
  );
}

/** @param {any} options */
export async function status(options) {
  const ctx = await channelContext(options);
  const state = await readState(ctx.dir);
  const [onNext, onProduction] = await Promise.all([
    state.next
      ? liveMatches(
          ctx,
          'next',
          state.next.status === 'cancelled' && state.production
            ? state.production
            : state.next.build
        )
      : null,
    state.production ? liveMatches(ctx, 'production', state.production) : null
  ]);
  return {
    state,
    live: { next: onNext, production: onProduction },
    origins: { next: originOf(ctx, 'next'), production: originOf(ctx, 'production') }
  };
}

/** Plain-language summary for the owner. @param {Awaited<ReturnType<typeof status>>} report */
export function describeStatus(report) {
  const { state, live, origins } = report;
  const lines = [];
  const name = (/** @type {any} */ r) =>
    `${r.version} (збірка ${r.buildId}, ${r.kind === 'adopted' ? 'записано' : 'викладено'} ${r.deployedAt.slice(0, 16).replace('T', ' ')} UTC)`;
  lines.push(
    state.production
      ? `Прод ${origins.production}: ${name(state.production)}${live.production === false ? ' — УВАГА: сайт зараз віддає щось інше' : live.production === null ? ' — сайт не відповів' : ''}`
      : `Прод ${origins.production}: ще не записаний (потрібен adopt-live)`
  );
  if (!state.next) lines.push(`Тест ${origins.next}: кандидата немає`);
  else if (state.next.status === 'testing')
    lines.push(
      `Тест ${origins.next}: ${name(state.next.build)}, збірка №${state.next.builds} цього кандидата${live.next === false ? ' — УВАГА: next віддає щось інше' : live.next === null ? ' — next не відповів' : ''}`
    );
  else
    lines.push(
      `Тест ${origins.next}: останній кандидат ${state.next.build.version} — ${state.next.status === 'promoted' ? 'розкочено' : 'скасовано'}`
    );
  lines.push(
    state.previous[0]
      ? `Відкат поверне: ${name(state.previous[0])}`
      : 'Відкат: немає попередньої версії'
  );
  return lines.join('\n');
}
