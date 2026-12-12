import { execFile, spawnSync } from 'node:child_process';
import { existsSync, readdirSync, readFileSync, statfsSync } from 'node:fs';
import { mkdir, rename, writeFile } from 'node:fs/promises';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';
import { dependencyClosure, findDependencyDonor, mainCheckout } from './adapters/git-worktree.mjs';
import { activeReleaseMode } from './release-mode.mjs';
import { processExists } from './supervisor.mjs';
import { allowBypass, findNodeModulesProblems, nodeModulesGuardMessage } from '../assert-own-node-modules.mjs';

const exec = promisify(execFile);

/**
 * What the machine must have before a release spends an hour on it.
 *
 * Release 1.8.1 stopped twelve times and none of the stops was a product bug.
 * Five were things a few file reads could have said before the first build: the
 * runner started from a checkout whose dependencies were for another version, an
 * Intel input directory nobody had copied, a signing key that lived in the main
 * checkout only, a local `beta` days behind the remote one, and a port held by
 * another session's beta. Each was found by the step that needed it, one to
 * eight hours in, and each restart paid again for everything before it.
 *
 * Every check here is a read, takes milliseconds to seconds, and fails with one
 * sentence a person can act on (`message`, Ukrainian, shown to the owner as is)
 * and the concrete step that fixes it (`fix`). Nothing here builds, installs or
 * starts anything; the one network call -- refreshing `origin/beta` -- is
 * bounded and only ever downgrades to a warning.
 */

/** Signing and access material the release reads from `config/keys`. */
export const REQUIRED_KEYS = Object.freeze([
  'beta-agent-entitlement.private.pem',
  'release-manifest.private.pem',
  'supabase-release-cli.env',
  'space-read-production.env',
  'staging-db.env'
]);

/** Environment files the packaging and verification steps read. */
export const REQUIRED_ENV_FILES = Object.freeze(['.env', '.env.beta', '.env.production']);

/** The beta agent and the beta web server; a release's beta stack needs both. */
export const BETA_PORTS = Object.freeze([43140, 5175]);

const GIB = 1024 ** 3;
/** Two architectures of signed app, zip and DMG each, plus a worktree with its closure. */
export const MIN_WORK_DISK_BYTES = 20 * GIB;
/** The system volume: swap, caches and LaunchServices live there. */
export const MIN_SYSTEM_DISK_BYTES = 5 * GIB;

/**
 * @typedef {{id: string, ok: boolean, severity: 'error' | 'warning' | 'info', message: string, fix: string | null, durationMs: number, detail?: any, attention?: boolean, unverified?: boolean}} Check
 */

function pass(id, message, detail) {
  return { id, ok: true, severity: 'info', message, fix: null, detail };
}
function warn(id, message, fix, detail) {
  return { id, ok: true, severity: 'warning', message, fix, detail };
}
function refuse(id, message, fix, detail) {
  return { id, ok: false, severity: 'error', message, fix, detail };
}

async function git(cwd, args, timeoutMs = 20_000) {
  const { stdout } = await exec('git', args, { cwd, timeout: timeoutMs, maxBuffer: 64 * 1024 * 1024 });
  return stdout;
}

/** The first of `roots` that holds `relative`, or null. */
function firstHolding(roots, relative) {
  return roots.find(root => existsSync(path.join(root, relative))) ?? null;
}

export async function checkSource({ cwd, sourceSha }) {
  try {
    await git(cwd, ['rev-parse', '--verify', `${sourceSha}^{commit}`]);
    return pass('source', `Коміт релізу ${sourceSha.slice(0, 8)} є в репозиторії.`);
  } catch {
    return refuse(
      'source',
      `Коміт релізу ${sourceSha.slice(0, 8)} не знайдено в репозиторії.`,
      'Зроби git fetch origin і перевір sourceSha в intent.'
    );
  }
}

/**
 * The dependency closure the release needs is installed somewhere usable.
 *
 * It does not have to be in the directory the runner was started from: the
 * worker borrows `node_modules` from whichever registered worktree has the same
 * closure (see `findDependencyDonor`). This check says which one, or that none
 * does -- which used to be discovered as a worker dying silently overnight.
 */
export async function checkDependencies({ cwd, sourceSha }) {
  let wanted;
  try {
    wanted = dependencyClosure(await git(cwd, ['show', `${sourceSha}:package-lock.json`]));
  } catch {
    return refuse(
      'dependencies',
      'Не вдалося прочитати package-lock.json релізного коміту.',
      'Перевір, що sourceSha існує локально (git fetch origin).'
    );
  }
  const donor = await findDependencyDonor({ cwd, closure: wanted }).catch(() => null);
  if (!donor)
    return refuse(
      'dependencies',
      'Залежності релізного коміту не встановлено в жодному воркдереві.',
      'Встанови залежності (npm ci) в окремому воркдереві на релізному коміті. Спільні node_modules не чіпай.'
    );
  return donor === cwd
    ? pass('dependencies', 'Залежності поточної копії збігаються з релізом.', { donor })
    : pass('dependencies', `Залежності візьму з ${donor}: у поточній копії вони інші.`, { donor });
}

/** Keys, environment files and the Intel inputs: from here or the main checkout. */
export async function checkPrivateInputs({ cwd }) {
  const roots = [cwd, await mainCheckout(cwd).catch(() => null)].filter(
    (root, index, all) => root && all.indexOf(root) === index
  );
  const missing = [];
  const sources = {};
  for (const relative of [
    ...REQUIRED_KEYS.map(name => `config/keys/${name}`),
    ...REQUIRED_ENV_FILES,
    'release/inputs/x64/approved-inputs.json'
  ]) {
    const root = firstHolding(roots, relative);
    if (root) sources[relative] = root;
    else missing.push(relative);
  }
  if (missing.length)
    return refuse(
      'private-inputs',
      `Бракує файлів для релізу: ${missing.join(', ')}.`,
      `Поклади їх у ${roots.at(-1) ?? cwd} (головна копія). Раннер сам скопіює їх у релізне воркдерево.`,
      { missing, sources }
    );
  return pass('private-inputs', 'Ключі, env-файли й Intel-входи на місці.', { sources });
}

/**
 * The commit is on the remote beta line, as the remote has it now.
 *
 * Refreshes `origin/beta` (bounded); a failed refresh is a warning, because
 * readiness will refuse on its own if the commit is really missing.
 */
export async function checkBetaLine({ cwd, sourceSha, env = process.env, fetch = true }) {
  const ref = env.BETA_BRANCH || 'origin/beta';
  let refreshed = true;
  if (fetch && ref === 'origin/beta') {
    try {
      await git(cwd, ['fetch', '--no-tags', 'origin', 'beta:refs/remotes/origin/beta'], 30_000);
    } catch {
      refreshed = false;
    }
  }
  try {
    await git(cwd, ['merge-base', '--is-ancestor', sourceSha, ref]);
  } catch {
    return refuse(
      'beta-line',
      `Коміт релізу ${sourceSha.slice(0, 8)} не входить у ${ref}.`,
      `Злий його в beta й запуш, або візьми як sourceSha поточний ${ref}.`,
      { ref, refreshed }
    );
  }
  if (!refreshed)
    return warn(
      'beta-line',
      `Не вдалося оновити ${ref} з GitHub; перевірено за локальною копією.`,
      'Перевір мережу: git fetch origin beta.',
      { ref, refreshed }
    );
  return pass('beta-line', `Коміт релізу входить у ${ref}.`, { ref, refreshed });
}

/** Whether something listens on 127.0.0.1:`port`. */
export function portInUse(port, host = '127.0.0.1') {
  return new Promise(resolve => {
    const server = createServer();
    server.once('error', error => resolve(/** @type {NodeJS.ErrnoException} */ (error).code === 'EADDRINUSE'));
    server.once('listening', () => server.close(() => resolve(false)));
    server.listen(port, host);
  });
}

async function portOwner(port) {
  try {
    const { stdout } = await exec('lsof', ['-nP', `-iTCP:${port}`, '-sTCP:LISTEN', '-Fpc'], { timeout: 5000 });
    const pid = Number(stdout.match(/^p(\d+)/mu)?.[1]);
    const name = stdout.match(/^c(.+)$/mu)?.[1] ?? null;
    if (!pid) return null;
    const { stdout: where } = await exec('lsof', ['-a', '-p', String(pid), '-d', 'cwd', '-Fn'], { timeout: 5000 }).catch(() => ({ stdout: '' }));
    return { pid, name, cwd: where.match(/^n(.+)$/mu)?.[1] ?? null };
  } catch {
    return null;
  }
}

/** A beta stack recorded as started by a live process for a different run. */
export function foreignBetaServices(directories, runId, isAlive = processExists) {
  const foreign = [];
  for (const directory of directories) {
    let names;
    try {
      names = readdirSync(directory).filter(name => name.endsWith('beta-service.json'));
    } catch {
      continue;
    }
    for (const name of names) {
      try {
        const record = JSON.parse(readFileSync(path.join(directory, name), 'utf8'));
        if (!record?.stackStarted) continue;
        const pids = [record.ownerPid, record.agentPid, record.webPid].filter(Number.isInteger);
        if (!pids.some(pid => isAlive(pid))) continue;
        // beta-up records the release that started it as `runId`.
        const owner = record.runId ?? record.ownerRunId ?? null;
        if (owner && owner === runId) continue;
        foreign.push({ file: path.join(directory, name), ownerRunId: owner, pids });
      } catch {
        // Unreadable records are the beta stop path's problem, not a verdict here.
      }
    }
  }
  return foreign;
}

/**
 * The beta ports are free, or held by this run's own stack.
 *
 * On 07.12 `beta_package` stopped because another session's performance bench
 * had a beta on 43140. That is not this release's to stop; it is a person's to
 * decide, so the check says who holds the port and from where.
 */
export async function checkBetaPorts({ runId, directories, ports = BETA_PORTS }) {
  const foreign = foreignBetaServices(directories, runId);
  const busy = [];
  for (const port of ports) {
    if (await portInUse(port)) busy.push({ port, owner: await portOwner(port) });
  }
  const ownStack = directories.some(directory => {
    try {
      return readdirSync(directory)
        .filter(name => name.endsWith('beta-service.json'))
        .some(name => (record => (record?.runId ?? record?.ownerRunId) === runId)(
              JSON.parse(readFileSync(path.join(directory, name), 'utf8'))
            ));
    } catch {
      return false;
    }
  });
  if (busy.length && !ownStack) {
    const who = busy
      .map(({ port, owner }) =>
        owner ? `${port} (${owner.name ?? 'процес'} ${owner.pid}${owner.cwd ? `, ${owner.cwd}` : ''})` : `${port}`
      )
      .join('; ');
    return refuse(
      'beta-ports',
      `Порти бети зайняті: ${who}.`,
      `Зупини чужу бету: npm run beta:down у її копії${busy[0].owner?.cwd ? ` (${busy[0].owner.cwd})` : ''}.`,
      { busy, foreign }
    );
  }
  if (foreign.length)
    return refuse(
      'beta-ports',
      `Працює чужа бета (${foreign.map(record => record.file).join(', ')}).`,
      'Зупини її: npm run beta:down у тій копії, що її підняла.',
      { busy, foreign }
    );
  return pass('beta-ports', 'Порти бети 43140 і 5175 вільні.', { busy, foreign });
}

function freeBytes(target) {
  let probe = target;
  while (probe && !existsSync(probe)) probe = path.dirname(probe);
  const stats = statfsSync(probe || '/');
  return stats.bavail * stats.bsize;
}

export function checkDisk({ workDirectory, minWork = MIN_WORK_DISK_BYTES, minSystem = MIN_SYSTEM_DISK_BYTES, read = freeBytes }) {
  const work = read(workDirectory);
  const system = read('/');
  const gib = bytes => `${(bytes / GIB).toFixed(1)} ГБ`;
  if (work < minWork)
    return refuse(
      'disk',
      `Мало місця для збірки: ${gib(work)} вільно в ${workDirectory}, треба ${gib(minWork)}.`,
      !workDirectory.startsWith('/Volumes/')
        ? 'Збірка йде в TMPDIR. Вистав TMPDIR на зовнішній диск (як у release-runner.env) або звільни місце.'
        : 'Звільни місце: старі soty-release-worktree-* і DMG попередніх релізів.',
      { workDirectory, work, system }
    );
  if (system < minSystem)
    return refuse(
      'disk',
      `Мало місця на системному диску: ${gib(system)} вільно, треба ${gib(minSystem)}.`,
      'Звільни місце на внутрішньому диску (кеші, ~/Library/Caches).',
      { workDirectory, work, system }
    );
  return pass('disk', `Місця достатньо: ${gib(work)} для збірки, ${gib(system)} на системному.`, { work, system });
}

/** The volumes `package-dmg.sh` mounts, by architecture. */
export const SOTY_DMG_VOLUMES = Object.freeze(['/Volumes/Soty', '/Volumes/Soty-x64']);
/** The scratch image `package-dmg.sh` builds and mounts read-write. */
export const SOTY_SCRATCH_IMAGE = 'Soty-rw.dmg';

/** Mounted disk images: `[{imagePath, mountPoints, devices}]`. */
export function mountedImages() {
  const plist = spawnSync('hdiutil', ['info', '-plist'], { encoding: 'utf8', timeout: 10_000 });
  if (plist.status !== 0) return [];
  const json = spawnSync('plutil', ['-convert', 'json', '-o', '-', '-'], {
    input: plist.stdout,
    encoding: 'utf8',
    timeout: 10_000
  });
  if (json.status !== 0) return [];
  return (JSON.parse(json.stdout).images ?? []).map(image => {
    const entities = image['system-entities'] ?? [];
    return {
      imagePath: image['image-path'] ?? '',
      mountPoints: entities.map(entity => entity['mount-point']).filter(Boolean),
      devices: entities.map(entity => entity['dev-entry']).filter(Boolean)
    };
  });
}

/** A live `package-dmg.sh`, by program rather than by any shell mentioning it. */
export function dmgPackagingRunning() {
  return spawnSync('pgrep', ['-f', '^([^ ]*/)?zsh [^ ]*package-dmg\\.sh'], { encoding: 'utf8' }).status === 0;
}

/**
 * A Soty volume left mounted by a packaging run that died.
 *
 * `package-dmg.sh` refuses to start while `/Volumes/Soty` exists, and a failed
 * run leaves its read-write scratch image attached; the retry then calls
 * `package:mac`, which refuses because the zip already exists. Eight release
 * attempts stopped there (timings.md). The scratch image is detached here, and
 * only it: the volume name must be Soty's, the image must be the build's own
 * `Soty-rw.dmg`, no packaging may be running, and no other live release may hold
 * the machine. A Soty volume from any other image -- an installer somebody
 * opened -- is named, not touched.
 *
 * A volume left mounted stops packaging only when Finder lays the image out:
 * with a usable recorded window (scripts/dmg-window.sh) package-dmg.sh asks
 * Finder nothing, and the name being taken does not matter. Then it is said,
 * not refused.
 *
 * @param {{runId: string, cwd?: string, env?: NodeJS.ProcessEnv, images?: () => Array<{imagePath: string, mountPoints: string[], devices: string[]}>, packaging?: () => boolean, detach?: (device: string) => boolean, recorded?: (volume: string) => boolean, onDetach?: (entry: object) => void | Promise<void>}} options
 */
export async function checkDmgVolumes({
  runId,
  cwd = process.cwd(),
  env = process.env,
  recorded = volume =>
    env.SOTY_DMG_WINDOW !== 'finder' &&
    spawnSync('zsh', ['scripts/dmg-window.sh', 'recording', volume], { cwd, env, timeout: 30_000, stdio: 'ignore' })
      .status === 0,
  images = mountedImages,
  packaging = dmgPackagingRunning,
  detach = device => spawnSync('hdiutil', ['detach', device], { timeout: 60_000 }).status === 0,
  onDetach = () => {}
}) {
  const soty = images().filter(image => image.mountPoints.some(point => SOTY_DMG_VOLUMES.includes(point)));
  if (!soty.length) return pass('dmg-volumes', 'Томи Soty-DMG не змонтовані.');
  const other = activeReleaseMode(env);
  const busy = packaging() || (other !== null && other.runId !== runId);
  const detached = [];
  if (!busy) {
    for (const image of soty) {
      if (path.basename(image.imagePath) !== SOTY_SCRATCH_IMAGE) continue;
      const device = image.devices.find(entry => /^\/dev\/disk\d+$/u.test(entry)) ?? image.devices[0];
      if (!device || !detach(device)) continue;
      const entry = { imagePath: image.imagePath, mountPoints: image.mountPoints, device };
      detached.push(entry);
      await onDetach({ type: 'dmg_detached', ...entry });
    }
  }
  const left = soty.filter(image => !detached.some(entry => entry.imagePath === image.imagePath));
  if (left.length) {
    const points = left.flatMap(image => image.mountPoints);
    const names = points.filter(point => SOTY_DMG_VOLUMES.includes(point)).map(point => path.basename(point));
    if (names.every(name => recorded(name)))
      return warn(
        'dmg-volumes',
        `Змонтовано том ${points.join(', ')}; пакування його не торкається: вікно образу записане, Finder не потрібен.`,
        `Відмонтуй, коли зручно: hdiutil detach ${points.join(' ')}.`,
        { left, detached, recorded: names }
      );
    return refuse(
      'dmg-volumes',
      `Змонтовано том ${points.join(', ')}, тож пакування DMG не стартує.`,
      busy ? 'Зараз іде пакування або інший реліз; дочекайся його кінця.' : `Відмонтуй вручну: hdiutil detach ${points.join(' ')}.`,
      { left, detached }
    );
  }
  return pass('dmg-volumes', `Відмонтовано залишений збіркою том ${detached.flatMap(entry => entry.mountPoints).join(', ')}.`, { detached });
}

/**
 * Room on the internal disk for the Mac step (mac-scratch.mjs): too little, and
 * the step works in release/ on the external disk instead -- about twenty
 * minutes slower, nothing more. A warning, never a refusal.
 *
 * @param {{env?: NodeJS.ProcessEnv, platform?: string, freeBytes?: (dir: string) => Promise<number>}} options
 */
export async function checkMacScratch({ env = process.env, platform = process.platform, freeBytes = undefined }) {
  const scratch = await import('./mac-scratch.mjs');
  const { base } = scratch.macScratchBase(env, platform);
  if (!base) return pass('mac-scratch', 'Крок Mac працює в теці релізу, як вирішено.');
  let free;
  try {
    free = await (freeBytes ?? scratch.machineProbe.freeBytes)(base);
  } catch (error) {
    return warn('mac-scratch', `Не вдалося дізнатися вільне місце в ${base}.`, null, {
      error: error instanceof Error ? error.message : String(error)
    });
  }
  // The whole fast path: the app and, beside it, its disk image.
  const neededBytes = scratch.MAC_SCRATCH_TARGET_BYTES + (scratch.MAC_SCRATCH_IMAGE_BYTES ?? 0);
  const verdict = scratch.macScratchVerdict({ freeBytes: free, neededBytes });
  if (verdict.use) return pass('mac-scratch', `На внутрішньому диску досить місця для кроку Mac (${(free / 1024 ** 3).toFixed(1)} ГБ).`);
  return warn(
    'mac-scratch',
    `На внутрішньому диску мало місця (${(free / 1024 ** 3).toFixed(1)} ГБ): крок Mac піде повільним шляхом, у теці релізу (≈ +20 хв).`,
    `Звільни ${((neededBytes + scratch.MAC_SCRATCH_SPARE_BYTES - free) / 1024 ** 3).toFixed(1)} ГБ у ${base}, якщо хочеш швидкий шлях.`,
    { freeBytes: free, base, reason: 'reason' in verdict ? verdict.reason : null }
  );
}

export function checkReleaseMode({ runId, env = process.env }) {
  const active = activeReleaseMode(env);
  if (active && active.runId !== runId)
    return refuse(
      'release-mode',
      `Уже йде інший реліз (${active.runId.slice(0, 8)}, крок ${active.phase ?? 'невідомо'}).`,
      'Дочекайся його кінця або скасуй: npm run release -- cancel <runId>.',
      active
    );
  return pass('release-mode', 'Інших релізів на машині немає.');
}

/**
 * Every environment check, in the order a person would fix them.
 *
 * @param {{cwd: string, sourceSha: string, runId: string, runnerRoot: string, env?: NodeJS.ProcessEnv, fetch?: boolean, onEvent?: (entry: any) => void | Promise<void>, unattended?: boolean, intent?: any, resumedWithoutDecision?: boolean}} options
 *   `onEvent` hears every change preflight makes to the machine (today: a
 *   detached scratch DMG), so the caller can journal it. `unattended` adds
 *   the checks a night run needs (signing without a dialog, gh, Cloudflare,
 *   Supabase, power).
 * @returns {Promise<{ok: boolean, checks: Check[], nativeUpdates: {policy: string, record: string | null, reason: string} | null}>}
 */
export async function inspectReleaseEnvironment({ cwd, sourceSha, runId, runnerRoot, env = process.env, fetch = true, onEvent = () => {}, unattended = false, intent = null, resumedWithoutDecision = false }) {
  const timed = async (id, run) => {
    const started = Date.now();
    let check;
    try {
      check = await run();
    } catch (error) {
      check = refuse(id, `Перевірку «${id}» не вдалося виконати: ${error instanceof Error ? error.message : String(error)}.`, null);
    }
    return { ...check, durationMs: Date.now() - started };
  };
  // beta-up writes its record in the checkout it runs in: for a release, the
  // run's own worktree, named in the run directory.
  const releaseWorktree = (() => {
    try {
      return JSON.parse(readFileSync(path.join(runnerRoot, runId, 'worktree.json'), 'utf8')).directory;
    } catch {
      return null;
    }
  })();
  const directories = [
    runnerRoot,
    path.join(cwd, 'release/automation'),
    ...(releaseWorktree ? [path.join(releaseWorktree, 'release/automation')] : [])
  ].filter(
    (directory, index, all) => all.indexOf(directory) === index
  );
  let nativeUpdates = null;
  const source = await timed('source', () => checkSource({ cwd, sourceSha }));
  const checks = [source];
  if (source.ok) {
    checks.push(await timed('dependencies', () => checkDependencies({ cwd, sourceSha })));
    checks.push(await timed('beta-line', () => checkBetaLine({ cwd, sourceSha, env, fetch })));
  }
  checks.push(
    await timed('own-node-modules', async () => {
      const found = findNodeModulesProblems(cwd);
      const problems = found.length > 0 && allowBypass(env, cwd, 'release preflight') ? [] : found;
      return problems.length === 0
        ? pass('own-node-modules', 'node_modules is this worktree\'s own.')
        : refuse('own-node-modules', nodeModulesGuardMessage(cwd, problems), `node scripts/worktree-new.mjs --repair "${cwd}"`);
    })
  );
  checks.push(await timed('private-inputs', () => checkPrivateInputs({ cwd })));
  checks.push(await timed('beta-ports', () => checkBetaPorts({ runId, directories })));
  checks.push(await timed('disk', () => checkDisk({ workDirectory: env.TMPDIR || tmpdir() })));
  checks.push(await timed('release-mode', () => checkReleaseMode({ runId, env })));
  checks.push(await timed('dmg-volumes', () => checkDmgVolumes({ runId, cwd, env, onDetach: onEvent })));
  checks.push(await timed('mac-scratch', () => checkMacScratch({ env })));
  // What a night run would otherwise stop and ask a person for (unattended.mjs).
  if (unattended) {
    const { inspectUnattended } = await import('./unattended.mjs');
    const roots = /** @type {string[]} */ ([cwd, await mainCheckout(cwd).catch(() => null)].filter(Boolean));
    checks.push(...(await inspectUnattended({ cwd, roots, env })));
    // What promote, after next, would otherwise discover an hour and a half in.
    const channel = await import('./channel-preflight.mjs');
    checks.push(await timed('channel-production', () => channel.checkChannelProduction({ root: cwd })));
    // Whether the macOS updater ships is decided now, said now (native-updates-plan.mjs).
    const plan = await import('./native-updates-plan.mjs');
    nativeUpdates =
      plan.readFrozenNativeUpdates(path.join(runnerRoot, runId)) ??
      (resumedWithoutDecision
        ? plan.legacyNativeUpdates(env)
        : await plan.resolveNativeUpdates({
            intent: intent ?? { sourceSha },
            env,
            directories: plan.qualificationDirectories(runnerRoot)
          }));
    const decision = nativeUpdates;
    checks.push(await timed('native-updates', () => nativeUpdatesReady({ cwd, sourceSha, env, decision, plan })));
    // A planned qualification runs on GitHub: its workflows must be there to dispatch.
    if (decision.policy === 'deferred' && decision.reason === 'intent-qualify') {
      const { checkQualifyWorkflows } = await import('./cloud-preflight.mjs');
      const qualify = await checkQualifyWorkflows({ cwd, env });
      if (qualify) checks.push(/** @type {Check} */ ({ ...qualify, durationMs: 0 }));
    }
  }
  return { ok: checks.every(check => check.ok), checks, nativeUpdates };
}

/**
 * The updater decision, and whether this machine and the build path can carry it out.
 *
 * - A tracked env overlay that sets the variable would beat the decision unseen.
 * - The Mac build on GitHub supports an updater that is off or deferred to
 *   promote; one qualified at packaging needs the record where it packages.
 * - Whenever the updater ships, its seed is needed here in both build modes:
 *   the descriptor and the manifest are signed on this Mac after the bytes come
 *   back, never on GitHub.
 *
 * @param {{cwd: string, sourceSha: string, env: NodeJS.ProcessEnv, decision: any, plan: any}} options
 */
export async function nativeUpdatesReady({ cwd, sourceSha, env, decision, plan }) {
  const overriding = plan.overlaysSettingNativeUpdates(cwd);
  if (overriding.length)
    return refuse(
      'native-updates',
      `${overriding.join(', ')} задає SOTY_NATIVE_UPDATES*: кроки релізу побачили б його замість рішення старту.`,
      'Прибери змінну з цього файла: автооновлення вирішує старт релізу (intent.nativeUpdates або запис кваліфікації).'
    );
  const cloud = await import('./macos-cloud.mjs');
  if (
    env.SOTY_RELEASE_MACOS_BUILD !== 'local' &&
    !cloud.MACOS_CLOUD_NATIVE_UPDATE_POLICIES.includes(decision.policy)
  )
    return refuse(
      'native-updates',
      'Mac-збірка на GitHub не пакує з уже кваліфікованим автооновленням: запис кваліфікації потрібен там, де пакують.',
      'SOTY_RELEASE_MACOS_BUILD=local для цього релізу, або прибери запис кваліфікації — тоді реліз піде без автооновлення.'
    );
  if (decision.policy !== 'disabled') {
    const { nativeUpdateInputsPreflight } = await import('../native-update-inputs.mjs');
    try {
      await nativeUpdateInputsPreflight(cwd, sourceSha, plan.applyNativeUpdates({ ...env }, decision), {
        publishesToNext: true
      });
    } catch (error) {
      const code = (error instanceof Error ? error.message : String(error)).split(':')[0];
      const fixes = {
        NATIVE_UPDATE_KEY_REQUIRED:
          'Поклади seed оновлювача: ~/Library/Application Support/Soty/signing/updater-stable.seed (звичайний файл, права 0600).',
        NATIVE_UPDATE_KEY_INVALID: 'Файл seed оновлювача пошкоджено: потрібні 32 байти в base64.',
        NATIVE_UPDATE_KEY_PIN_MISMATCH:
          'Seed не відповідає ключу в config/native-updates.json: це не той ключ оновлювача.'
      };
      return refuse(
        'native-updates',
        `Автооновлення macOS не можна підписати на цьому Mac (${code}).`,
        /** @type {Record<string, string>} */ (fixes)[code] ??
          'Або вимкни автооновлення для цього релізу: SOTY_NATIVE_UPDATES=disabled.',
        { error: code }
      );
    }
  }
  return plan.nativeUpdatesCheck(decision, { sourceSha });
}

/** The first failing check, as the one sentence to show. */
export function firstRefusal(report) {
  return report.checks.find(check => !check.ok) ?? null;
}

/**
 * `<runDir>/preflight.json`, the format the monitor reads: on failure it shows
 * the first error's `message` as is and `fix` under details.
 */
/**
 * @param {string} directory
 * @param {{runId: string, sourceSha: string, report: {checks: object[]}, gates?: {checks: object[]} | null}} options
 */
export async function writePreflightReport(directory, { runId, sourceSha, report, gates = null }) {
  await mkdir(directory, { recursive: true, mode: 0o700 });
  const target = path.join(directory, 'preflight.json');
  const temporary = `${target}.${process.pid}.tmp`;
  const checks = [...report.checks, ...(gates?.checks ?? [])];
  const value = {
    schemaVersion: 1,
    runId,
    sourceSha,
    checkedAt: new Date().toISOString(),
    ok: checks.every(check => check.ok),
    checks
  };
  await writeFile(temporary, `${JSON.stringify(value, null, 2)}\n`, { mode: 0o600 });
  await rename(temporary, target);
  return value;
}

/**
 * Adds checks to `<runDir>/preflight.json`, replacing any with the same id.
 *
 * The environment checks are written by `start`, the gates later by the
 * worker's preflight step; the monitor reads one file either way.
 *
 * @param {string} directory
 * @param {{runId: string, sourceSha: string, checks: object[]}} update
 */
export async function mergePreflightChecks(directory, { runId, sourceSha, checks }) {
  const target = path.join(directory, 'preflight.json');
  let existing = [];
  try {
    const previous = JSON.parse(readFileSync(target, 'utf8'));
    if (previous.sourceSha === sourceSha) existing = previous.checks ?? [];
  } catch {
    // Nothing yet, or unreadable: start a fresh report.
  }
  const ids = new Set(checks.map(check => check.id));
  return writePreflightReport(directory, {
    runId,
    sourceSha,
    report: { checks: [...existing.filter(check => !ids.has(check.id)), ...checks] }
  });
}
